/**
 * 拡張機能テスト（VS Code の中で流す）。verEve を有効にして、VS Code の編集機能で保存し、過去に戻るコマンドで
 * ワークスペースが戻るかを確かめる（#14）。
 * 観点：保存した 2 つの時点を行き来でき、あとから作ったファイルは消え、日本語の名前も戻る。3 MiB のファイルも戻る。
 * 保存の時間の計測（環境変数で走る。既定は飛ばす）。Overlay Status に、使ったバックエンドと速い記録の前提が出る。
 * 実行は npm test（node ./out/test/runTest.js）。node scripts/run-unit-tests.mjs では流れない。
 * 環境変数（どれも任意。付けないときは既定の動き）:
 *   MICROGIT_TEST_BACKEND_SETTING=auto / kernel / nodejs   設定 vereve.overlayBackend をその値にしてから試す
 *   MICROGIT_TEST_EXPECT_BACKEND=kernel / nodejs           使ったバックエンドが、その値であることも確かめる（kernel のときは checkout の記録も見る）
 *   MICROGIT_TEST_SAVE_BENCH=<回数>                        保存の時間の計測を、その回数だけ行う（0 か未設定なら飛ばす）
 *   MICROGIT_TEST_SAVE_BENCH_OUT=<パス>                    計測の 1 回ごとの記録を、そのパスに JSON で書く
 * どのバックエンドを使うかは、ファイルの有無で決まる（suite の説明を参照）。
 */
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * verEve を有効にして、VS Code の編集機能で保存し、過去に戻るコマンドでワークスペースが戻るかを確かめる（#14）。
 *
 * どのバックエンド（カーネル版か Node.js 版か）を使うかは環境しだい:
 *   - Windows で guest/.cache/qemu-win と guest/out/x86_64/Image があればカーネル版（QEMU）
 *   - Linux で guest/out/<arch>/init があり、非特権のユーザー名前空間が使えればカーネル版（VM なし）
 *   - どれも無い（CI の test ジョブなど）なら Node.js 版
 * 環境変数 MICROGIT_TEST_EXPECT_BACKEND（kernel / nodejs）を付けると、使ったバックエンドも確かめる。
 * 環境変数 MICROGIT_TEST_BACKEND_SETTING（auto / kernel / nodejs）を付けると、設定 vereve.overlayBackend をその値にしてから試す。
 */
suite('verEve Overlay backend (save → jump)', function () {
    this.timeout(300_000);

    let root: string;
    let shadow: string;

    /** shadow（.microgit/shadow）の HEAD のハッシュを返す。最初のコミットの前は undefined。 */
    const shadowHead = (): string | undefined => {
        try {
            // 最初のコミットの前は HEAD が無い。その失敗の stderr は出さない
            return execFileSync('git', ['-C', shadow, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        } catch {
            return undefined;
        }
    };

    /** vereve.internal.lastSave の戻り値。processed は処理を終えた保存の数、head は最後に作ったコミット。 */
    type LastSave = { processed: number; head?: string };
    /** テスト専用の内部コマンド vereve.internal.lastSave で、最後の保存の状態を拡張機能から受け取る。 */
    const lastSave = async () => (await vscode.commands.executeCommand<LastSave>('vereve.internal.lastSave'))!;

    /**
     * 保存ジョブ（キュー）が shadow にコミットを作るまで待つ。
     * 保存の処理の最中は Git を起動しない（#61）。テストは拡張機能と同じプロセスで動くので、ここで Git を起動すると
     * その間（execFileSync なら Windows で 30〜40 ms、非同期の execFile でも Linux の fork の数 ms）ループが止まり、
     * verEve は agent の応答を読めず、層づくりの「通信」が長く測られていた。保存の数と最後のコミットは拡張機能から受け取る
     */
    async function waitForNewHead(before: LastSave, timeoutMs = 60_000): Promise<string> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const now = await lastSave();
            if (now.processed > before.processed && now.head && now.head !== before.head) { return now.head; }
            await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('shadow commit did not appear');
    }

    /**
     * 保存した直後にディスクにあった中身（コミット:パス → バイト列）。VS Code は Windows では文書の改行を CRLF に
     * そろえて保存するので、入力した文字列ではなく、ディスクの中身と比べる（ADR-0012：保存したバイト列がそのまま戻る）
     */
    const savedBytes = new Map<string, Buffer>();
    /** コミット head のファイル rel の中身が、保存したときのバイト列と同じかを確かめる（editAndSave が覚えたもの）。 */
    const assertRestored = (head: string, rel: string) => {
        const want = savedBytes.get(`${head}:${rel}`);
        assert.ok(want, `${head}:${rel} の保存した中身を覚えていない`);
        const got = fs.readFileSync(path.join(root, ...rel.split('/')));
        assert.ok(got.equals(want), `${rel} が保存したときと違う（${got.length} バイト、期待 ${want.length} バイト。先頭 ${JSON.stringify(got.subarray(0, 16).toString())}）`);
    };

    /** VS Code の編集機能でファイルを書き換えて保存する（onDidSaveTextDocument が発火する） */
    async function editAndSave(rel: string, text: string): Promise<string> {
        const abs = path.join(root, ...rel.split('/'));
        if (!fs.existsSync(abs)) {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, '');
        }
        const before = await lastSave();
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
        const edit = new vscode.WorkspaceEdit();
        edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
        assert.ok(await vscode.workspace.applyEdit(edit));
        assert.ok(await doc.save());
        const head = await waitForNewHead(before);
        savedBytes.set(`${head}:${rel}`, fs.readFileSync(abs));
        return head;
    }

    suiteSetup(async () => {
        const folders = vscode.workspace.workspaceFolders;
        assert.ok(folders, 'ワークスペースが開かれていません。');
        root = folders[0].uri.fsPath;
        shadow = path.join(root, '.microgit', 'shadow');
        assert.ok(!fs.existsSync(shadow), 'verEve を有効にする前から .microgit/shadow がある（ほかのテストが作った？）');
        const setting = process.env.MICROGIT_TEST_BACKEND_SETTING;
        if (setting) {
            await vscode.workspace.getConfiguration().update('vereve.overlayBackend', setting, vscode.ConfigurationTarget.Workspace);
        }
        await vscode.commands.executeCommand('vereve.enable');
    });

    test('保存した 2 つの時点を行き来でき、あとから作ったファイルは消え、日本語の名前も戻る', async () => {
        const h1 = await editAndSave('kb/メモ.txt', 'v1\n');
        const h2 = await editAndSave('kb/メモ.txt', 'v2\n');
        const h3 = await editAndSave('kb/later.txt', 'created later\n');
        assert.notStrictEqual(h1, h2);
        assert.notStrictEqual(h2, h3);

        await vscode.commands.executeCommand('vereve.jumpToCommit', h1);
        assertRestored(h1, 'kb/メモ.txt');
        if (process.platform === 'win32') {
            // VS Code は Windows では CRLF で保存する。以前は shadow が LF に変えて記録し、戻すと LF になっていた（ADR-0012）
            assert.ok(savedBytes.get(`${h1}:kb/メモ.txt`)!.includes('\r\n'), 'Windows で保存した中身が CRLF でない');
        }
        assert.ok(!fs.existsSync(path.join(root, 'kb', 'later.txt')), 'h1 の時点には無いファイルが残っている');
        assert.strictEqual(shadowHead(), h1);

        await vscode.commands.executeCommand('vereve.jumpToCommit', h3);
        assert.strictEqual(fs.readFileSync(path.join(root, 'kb', 'メモ.txt'), 'utf8').replace(/\r\n/g, '\n'), 'v2\n');
        assertRestored(h2, 'kb/メモ.txt');
        assertRestored(h3, 'kb/later.txt');
        assert.strictEqual(shadowHead(), h3);
    });

    test('3 MiB のファイルも保存して過去へ戻せる', async () => {
        // macOS の Virtualization.framework は、virtio-console の JSON 1 行が約 64 KiB を超えると
        // 停止した。stage / readChunk が実際の VSIX の中でも分割することを回帰確認する。
        const large = 'a'.repeat(3 * 1024 * 1024 + 7);
        const largeHead = await editAndSave('kb/large.txt', large);
        const smallHead = await editAndSave('kb/large.txt', 'small\n');

        await vscode.commands.executeCommand('vereve.jumpToCommit', largeHead);
        assert.strictEqual(fs.readFileSync(path.join(root, 'kb', 'large.txt'), 'utf8'), large);
        assertRestored(largeHead, 'kb/large.txt');

        await vscode.commands.executeCommand('vereve.jumpToCommit', smallHead);
        assertRestored(smallHead, 'kb/large.txt');
    });

    // VS Code の外で保存されたファイルの記録（vereve.externalSaves.enabled、docs/external-saves.md）
    test('VS Code の外で保存したファイルを記録し、一時ファイル・無視するファイル・エディタの保存の二重・過去に戻る操作の書き込みは記録しない', async function () {
        this.timeout(120_000);
        await vscode.workspace.getConfiguration().update('vereve.externalSaves.enabled', true, vscode.ConfigurationTarget.Workspace);
        // 監視は設定の変更の通知で作られ、OS の監視が動き出すまで少しかかる。その前に書いた変更は届かない
        await new Promise((r) => setTimeout(r, 1500));
        try {
            /** 監視の通知が届き、書き終わりの判定（1 秒）と記録が終わるのに十分な時間だけ待って、記録が増えていないことを確かめる */
            const assertNoNewRecord = async (label: string) => {
                const before = await lastSave();
                await new Promise((r) => setTimeout(r, 4000));
                await vscode.commands.executeCommand('vereve.internal.waitForSaves');
                const after = await lastSave();
                // 記録の列に足されてもいない（中身が同じで結果が unchanged になる場合も数える）
                assert.strictEqual(after.processed, before.processed, `${label}：記録の列に足された`);
            };
            const showBytes = (head: string, rel: string) =>
                execFileSync('git', ['-C', shadow, 'cat-file', 'blob', `${head}:${rel}`], { maxBuffer: 64 * 1024 * 1024 });

            // 1. VS Code を通さずに書いたバイナリ（Excel の保存の代わり）は記録される。中身はそのままのバイト列
            const bin1 = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x0d, 0x0a, 0x01]);
            let before = await lastSave();
            fs.mkdirSync(path.join(root, 'ext'), { recursive: true });
            fs.writeFileSync(path.join(root, 'ext', 'book.xlsx'), bin1);
            const e1 = await waitForNewHead(before, 30_000);
            assert.ok(showBytes(e1, 'ext/book.xlsx').equals(bin1), '記録した中身が書いたバイト列と違う');

            // 2. 少しずつ書き足す（書き出しの途中）ファイルは、書き終わってから 1 回だけ記録される
            before = await lastSave();
            const growing = path.join(root, 'ext', 'movie.bin');
            fs.writeFileSync(growing, Buffer.alloc(1024, 1));
            for (let i = 0; i < 4; i++) {
                await new Promise((r) => setTimeout(r, 400));
                fs.appendFileSync(growing, Buffer.alloc(1024, 2 + i));
            }
            const e2 = await waitForNewHead(before, 30_000);
            assert.strictEqual(showBytes(e2, 'ext/movie.bin').length, 5 * 1024, '書き出しの途中で記録された');
            await assertNoNewRecord('書き終わったあと');

            // 3. ロックファイル・一時ファイル・.gitignore で無視されるファイルは記録しない
            before = await lastSave();
            fs.writeFileSync(path.join(root, '.gitignore'), 'ignored-out/\n');
            await waitForNewHead(before, 30_000); // .gitignore 自体は VS Code の外の保存として記録される
            fs.writeFileSync(path.join(root, 'ext', '~$book.xlsx'), 'lock');
            fs.writeFileSync(path.join(root, 'ext', '~WRL0001.tmp'), 'tmp');
            fs.mkdirSync(path.join(root, 'ignored-out'), { recursive: true });
            fs.writeFileSync(path.join(root, 'ignored-out', 'build.js'), 'out');
            await assertNoNewRecord('一時ファイル・無視するファイル');

            // 構造を理解した差分：VS Code の外で保存した CSV の、1 つ前の保存との差（docs/structured-diff.md）
            before = await lastSave();
            fs.writeFileSync(path.join(root, 'ext', 'data.csv'), 'id,name\n1,a\n');
            const c1 = await waitForNewHead(before, 30_000);
            before = await lastSave();
            fs.writeFileSync(path.join(root, 'ext', 'data.csv'), 'id,name\n1,b\n2,c\n');
            const c2 = await waitForNewHead(before, 30_000);
            assert.notStrictEqual(c1, c2);
            await vscode.commands.executeCommand('vereve.showStructuredDiff', c2, 'ext/data.csv');
            const sd = await vscode.commands.executeCommand<{ kind: string; summary: string }>('vereve.internal.lastStructuredDiff');
            assert.ok(sd, '差分の結果が無い');
            assert.strictEqual(sd.kind, 'table');
            assert.match(sd.summary, /1 行追加、1 セル変更/);
            // 履歴の一覧に出す要約にも入る
            assert.strictEqual(await vscode.commands.executeCommand('vereve.internal.diffSummary', c2), sd.summary);

            // 履歴の図で保存を選ぶと差分が返り、フォルダは戻らない（戻すのは「この時点に戻す」だけ）
            const picked = await vscode.commands.executeCommand<{ files: { path: string }[]; path: string; diff: { kind: string; sheets: { preview?: { rows: unknown[] } }[] } }>('vereve.internal.loadCommitDiff', c2);
            assert.deepStrictEqual([picked.path, picked.files.length, picked.diff.kind], ['ext/data.csv', 1, 'table']);
            assert.strictEqual(picked.diff.sheets[0].preview?.rows.length, 3);
            await vscode.commands.executeCommand('vereve.showGraph');
            assert.strictEqual(shadowHead(), c2);

            // 4. エディタで保存したファイルは、監視の通知で二重に記録しない
            await editAndSave('ext/note.txt', 'editor save\n');
            await assertNoNewRecord('エディタの保存のあと');

            // 5. 過去に戻る操作がワークスペースに書いたファイルは記録しない
            await vscode.commands.executeCommand('vereve.jumpToCommit', e1);
            assert.ok(fs.readFileSync(path.join(root, 'ext', 'book.xlsx')).equals(bin1));
            await assertNoNewRecord('過去に戻ったあと');
            assert.strictEqual(shadowHead(), e1);
        } finally {
            await vscode.workspace.getConfiguration().update('vereve.externalSaves.enabled', undefined, vscode.ConfigurationTarget.Workspace);
        }
    });

    // 外の保存の記録と、過去へ戻る操作・まとめて先に記録する処理との組み合わせ（docs/external-saves.md §3.10）
    test('外のツールが同じ中身を書き直しても巻き戻らず、過去へ戻る最中の保存も記録し、書き出し中のファイルは消さない', async function () {
        this.timeout(90_000);
        await vscode.workspace.getConfiguration().update('vereve.externalSaves.enabled', true, vscode.ConfigurationTarget.Workspace);
        await new Promise((r) => setTimeout(r, 1500));
        const at = (rel: string) => path.join(root, 'mix', rel);
        const writeAndWait = async (rel: string, text: string) => { const b = await lastSave(); fs.writeFileSync(at(rel), text); return waitForNewHead(b, 20_000); };
        try {
            fs.mkdirSync(path.join(root, 'mix'), { recursive: true });
            const first = await writeAndWait('report.csv', 'a,1\n');
            await writeAndWait('report.csv', 'a,2\n');
            await editAndSave('mix/other.txt', 'あとから保存したファイル\n');
            // 外のツールが、以前と同じ中身に書き直す。HEAD を戻すと other.txt がワークスペースから消える
            const again = await writeAndWait('report.csv', 'a,1\n');
            assert.notStrictEqual(again, first, '外の保存で過去へ巻き戻った');
            assert.ok(fs.existsSync(at('other.txt')), 'ほかのファイルが消えた');
            assert.strictEqual(fs.readFileSync(at('report.csv'), 'utf8'), 'a,1\n');

            // 書き出しの途中のファイル（記録より新しい中身）は、過去へ戻っても書き換えない・消さない
            const out = fs.openSync(at('report.csv'), 'a');
            fs.writeSync(out, 'b,1\n');
            await new Promise((r) => setTimeout(r, 500)); // 通知は届くが、書き終わりの判定（1 秒）はまだ
            // 落ちたときに、通知と更新時刻のどちらが遅れたのか分かるように
            const age = (rel: string) => { const st = fs.statSync(at(rel)); return `更新から ${Math.round(Date.now() - st.mtimeMs)} ms、変更から ${Math.round(Date.now() - st.ctimeMs)} ms、${st.size} バイト`; };
            const ageBefore = age('report.csv');
            const jump = vscode.commands.executeCommand('vereve.jumpToCommit', first);
            fs.writeFileSync(at('during.txt'), '戻る最中の保存\n');
            await jump;
            fs.writeSync(out, 'b,2\n');
            fs.closeSync(out);
            assert.strictEqual(fs.readFileSync(at('report.csv'), 'utf8'), 'a,1\nb,1\nb,2\n', `書き出し中のファイルが失われた（戻る直前：${ageBefore}）`);
            // 続けて戻っても、直前に verEve が書いたファイルを「使用中」と取り違えない
            const show = (rel: string) => { try { return execFileSync('git', ['-C', shadow, 'show', `HEAD:mix/${rel}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return undefined; } };
            const deadline = Date.now() + 20_000;
            while (Date.now() < deadline && !(show('during.txt') && show('report.csv')?.includes('b,2'))) { await new Promise((r) => setTimeout(r, 300)); }
            assert.strictEqual(show('during.txt'), '戻る最中の保存\n', '過去へ戻る最中の保存が記録されていない');
            assert.strictEqual(show('report.csv'), 'a,1\nb,1\nb,2\n');
            await vscode.commands.executeCommand('vereve.jumpToCommit', again);
            assert.ok(fs.existsSync(at('other.txt')));
            await vscode.commands.executeCommand('vereve.jumpToCommit', first);
            assert.ok(!fs.existsSync(at('other.txt')), '続けて戻ったとき、前の時点のファイルが残った');
            assert.strictEqual(fs.readFileSync(at('report.csv'), 'utf8'), 'a,1\n');

            // 監視の通知がまだ届いていない（書いた直後に戻る）ときも同じ。macOS は通知が遅く、CI で書き出し中のファイルが書き換わった
            const late = fs.openSync(at('report.csv'), 'a');
            fs.writeSync(late, 'c,1\n');
            const lateAge = age('report.csv');
            await vscode.commands.executeCommand('vereve.jumpToCommit', again);
            fs.writeSync(late, 'c,2\n');
            fs.closeSync(late);
            assert.strictEqual(fs.readFileSync(at('report.csv'), 'utf8'), 'a,1\nc,1\nc,2\n', `通知の届く前の、書き出し中のファイルが失われた（戻る直前：${lateAge}）`);
            const until = Date.now() + 20_000;
            while (Date.now() < until && !show('report.csv')?.includes('c,2')) { await new Promise((r) => setTimeout(r, 300)); }
            assert.strictEqual(show('report.csv'), 'a,1\nc,1\nc,2\n', '書き終わったファイルが記録されていない');
        } finally {
            await vscode.workspace.getConfiguration().update('vereve.externalSaves.enabled', undefined, vscode.ConfigurationTarget.Workspace);
        }
    });

    // 保存 1 回の処理の段階ごとの時間（#37）。MICROGIT_TEST_SAVE_BENCH=<回数> のときだけ走る計測
    // （MICROGIT_TEST_SAVE_BENCH_OUT=<パス> で、1 回ごとの記録を JSON に書く）
    const benchSaves = Number(process.env.MICROGIT_TEST_SAVE_BENCH ?? '0');
    (benchSaves > 0 ? test : test.skip)(`保存 ${benchSaves} 回の段階ごとの時間を計る`, async function () {
        this.timeout(0);
        await vscode.commands.executeCommand('vereve.internal.waitForSaves');
        await vscode.commands.executeCommand('vereve.internal.saveTimings', true);
        const files = Array.from({ length: 20 }, (_, i) => `bench/dir${i % 4}/file${i}.ts`);
        const heads: Array<{ head: string; rel: string }> = [];
        for (let n = 0; n < benchSaves; n++) {
            const rel = files[n % files.length];
            const head = await editAndSave(rel, `// ${rel}\n${'x'.repeat(200)}\n// save ${n}\n`);
            heads.push({ head, rel });
            await vscode.commands.executeCommand('vereve.internal.waitForSaves');
        }
        // 過去に戻る操作の時間（#41）：途中の時点と最後の時点を 5 回ずつ行き来し、戻った中身が保存したときと同じか確かめる
        const travels: number[] = [];
        const middle = heads[Math.floor(heads.length / 2)];
        const last = heads[heads.length - 1];
        for (let i = 0; i < 10; i++) {
            const to = i % 2 === 0 ? middle : last;
            const t0 = performance.now();
            await vscode.commands.executeCommand('vereve.jumpToCommit', to.head);
            travels.push(performance.now() - t0);
            assertRestored(to.head, to.rel);
        }
        // 最後の時点に戻して、ほかのテストに影響しないようにする
        if (shadowHead() !== last.head) { await vscode.commands.executeCommand('vereve.jumpToCommit', last.head); }
        type T = { stages: Record<string, number>; commitPhases?: Record<string, number>; recordedMs?: number; restorableMs?: number; totalMs: number; result: string; recorder?: string; layer?: string };
        const all = await vscode.commands.executeCommand<T[]>('vereve.internal.saveTimings');
        const out = process.env.MICROGIT_TEST_SAVE_BENCH_OUT;
        if (out) { fs.writeFileSync(out, JSON.stringify({ platform: `${process.platform}-${process.arch}`, saves: all, travels }, null, 2)); }
        // 中央値（p50）と 95 パーセンタイル（p95）。saveTiming.ts の SaveTimingLog.summary と同じ求め方。
        const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] ?? 0; };
        const names = ['queue', 'policy', 'write', 'ensure', 'commit', 'layer', 'fileLog', 'overlay', 'logFile', 'ui'];
        const windowSize = Math.min(20, all.length);
        // 段階ごとの時間の表を console に出す（最初の区間と最後の区間に使う）。
        const table = (label: string, items: T[]) => {
            const row = (n: string, xs: number[]) => `  ${n.padEnd(11)} p50 ${pct(xs, 0.5).toFixed(1).padStart(7)}  p95 ${pct(xs, 0.95).toFixed(1).padStart(7)}`;
            console.log(`[save-bench] ${label}（${items.length} 回、recorder=${[...new Set(items.map((i) => i.recorder))].join('/')} layer=${[...new Set(items.map((i) => i.layer))].join('/')}）`);
            for (const n of names) { console.log(row(n, items.map((i) => i.stages[n] ?? 0))); }
            console.log(row('recorded', items.map((i) => i.recordedMs ?? 0)));
            console.log(row('restorable', items.map((i) => i.restorableMs ?? 0)));
            console.log(row('total', items.map((i) => i.totalMs)));
            // 記録（commit）の中の内訳（#45）
            const phaseNames = [...new Set(items.flatMap((i) => Object.keys(i.commitPhases ?? {})))];
            for (const n of phaseNames) { console.log(row(`  c.${n}`, items.map((i) => i.commitPhases?.[n] ?? 0))); }
        };
        table('最初の区間', all.slice(0, windowSize));
        table('最後の区間', all.slice(-windowSize));
        console.log(`[save-bench] 過去に戻る操作 10 回：p50 ${pct(travels, 0.5).toFixed(1)}  p95 ${pct(travels, 0.95).toFixed(1)}  最初 ${travels[0].toFixed(1)} ms`);
        assert.strictEqual(all.length, benchSaves);
        // 既定の永続性では、速い記録の保存 1 回の fsync はジャーナルへの 1 回だけ（ADR-0014）。起動して最初の記録だけは
        // ジャーナルのファイルを作るので、ディレクトリの fsync が 1 回増える（Linux・macOS）。中央値で見る
        // （保存のたびの処理がジャーナルを閉じていたとき、CI の Linux・macOS で 2 回になった）
        const fsyncs = all.filter((i) => i.result === 'created' && i.recorder === 'fast' && i.commitPhases?.fsyncCount !== undefined)
            .map((i) => i.commitPhases!.fsyncCount);
        if (fsyncs.length > 0) { assert.strictEqual(pct(fsyncs, 0.5), 1, `保存 1 回の fsync の回数の中央値が 1 でない: ${JSON.stringify(fsyncs.slice(0, 10))}`); }
    });

    test('Overlay Status で、使ったバックエンドが分かる', async () => {
        await vscode.commands.executeCommand('vereve.overlayStatus');
        const status = vscode.workspace.textDocuments.map((d) => d.getText()).find((t) => t.startsWith('active='));
        assert.ok(status, 'Overlay Status の文書が開かれていない');
        const active = /^active=(\w+)/.exec(status)![1];
        console.log(`[overlayBackend.test] active backend = ${active}`);
        console.log(status.split('\n').slice(0, 12).map((l) => `  ${l}`).join('\n'));
        // 保存の記録は、Git のコマンドを起動しない速い記録で行われたはず（#32）。shadow は改行の変換を止めているので
        // （ADR-0012）、Windows の core.autocrlf=true でも速い記録の前提を満たす
        assert.match(status, /^microCommit=fast:[1-9]\d* git:0$/m, '保存の記録に Git のコマンドが使われた（速い記録の前提から外れた）');
        const expected = process.env.MICROGIT_TEST_EXPECT_BACKEND;
        if (expected) {
            assert.strictEqual(active, expected);
            if (expected === 'kernel') {
                // 起動だけ成功して checkout が失敗すると、Node.js 版で操作を続けたあと Status のために
                // カーネル版が再起動し、active=kernel だけは表示される。実際に反映まで使えた証拠も要る。
                assert.ok(status.includes('lastCheckout:'), 'カーネル版で成功した checkout の記録が無い');
            }
        }
    });
});
