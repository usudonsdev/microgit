/**
 * 敵対的レビュー（2026-12-15）で見つかった穴の回帰試験。どれも直す前は失敗し、直した後に通る。
 *   H1 復元が、記録されていない今の中身を上書きする / H2 前のフォルダ（別のチーム）の記録が新しいチームへ漏れる /
 *   H3 他人の記録のパスで履歴のフォルダや予約名へ書かせる / M1 除外したフォルダの下を「消した」と記録する /
 *   M2 Unicode の正規化（NFC・NFD）と大文字小文字 / M3 ID を作り直すと未共有の記録が出せなくなる /
 *   B1 改名（move）が使えないフォルダ / LOW: 巨大なファイル・__proto__・未来の時刻・同じ連番・一時名の片付け
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineError } from '../../src/core/engine.js';
import { randomHex, sha256 } from '../../src/core/hash.js';
import { MemVfs } from '../../src/core/memvfs.js';
import { encodeJson, HISTORY_DIR, recordFileName } from '../../src/core/model.js';
import { blobText, makeDevice, text, type Device } from './helpers.js';

const isHistory = (p: string) => p.startsWith(`${HISTORY_DIR}/`);

async function codeOf(p: Promise<unknown>): Promise<string> {
    try { await p; return 'ok'; } catch (e) { return e instanceof EngineError ? e.code : `other:${(e as Error).message}`; }
}

async function twoDevices(folderA = new MemVfs()): Promise<{ a: Device; b: Device }> {
    const a = await makeDevice('Aさん', folderA);
    await a.engine.createTeam('営業チーム');
    const b = await makeDevice('Bさん');
    await a.folder.copyTo(b.folder);
    await b.engine.joinTeam();
    return { a, b };
}

/** 細工した記録を、ある端末の log に置く（名前は中身のハッシュ） */
async function plant(folder: MemVfs, rec: Record<string, unknown>): Promise<string> {
    const bytes = encodeJson(rec);
    const h = await sha256(bytes);
    await folder.write(`${HISTORY_DIR}/log/${String(rec.device)}/${recordFileName(Number(rec.seq), h)}`, bytes);
    return h;
}
const fakeRec = (device: string, seq: number, parent: string | null, time: string, changes: unknown[]) =>
    ({ format: 1, type: 'vereve.snapshot', device, author: '細工', seq, parent, time, reason: 'save', changes });

// ---------------- H1 ----------------

test('H1: 今の中身が大きさの上限を超えて記録できないときは、戻さない（今の中身を守る）', async () => {
    const a = await makeDevice('Aさん', new MemVfs(), { maxFileMB: 1 });
    await a.folder.writeText('a.bin', 'v1');
    await a.engine.scan();
    const [v1] = await a.engine.versions('a.bin');
    const big = new Uint8Array(1024 * 1024 + 5).fill(7);
    await a.folder.write('a.bin', big);
    assert.equal(await codeOf(a.engine.restore('a.bin', v1.file!, v1.record)), 'not-recorded');
    assert.equal((await a.folder.stat('a.bin'))!.size, big.byteLength, '今の中身はそのまま');
});

test('H1: 読んでいる途中で変わり続けるファイルは、戻さない（索引の古い版を信じない）', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('a.txt', 'v1');
    await a.engine.scan();
    await a.folder.writeText('a.txt', 'v2');
    await a.engine.scan();
    const vs = await a.engine.versions('a.txt');
    const v1 = vs.find((v) => v.seq === 1)!;
    const v2 = vs.find((v) => v.seq === 2)!;
    // 利用者が保存し直し、その後も保存が続いている（読むたびに書き換わる）
    await a.folder.writeText('a.txt', 'v3-0');
    let n = 0;
    a.folder.onRead = (p) => { if (p === 'a.txt') { void a.folder.writeText('a.txt', `v3-${++n}`); } };
    // 索引は v2 のまま。ディスクは v3。v1 に戻すと、記録されていない v3 を消してしまう
    assert.equal(await codeOf(a.engine.restore('a.txt', v1.file!, v1.record)), 'changed');
    // 逆: 索引が「もう v2」と言っても、ディスクは違う。「すでにその版」と答えて何もしないのも誤り
    assert.equal(await codeOf(a.engine.restore('a.txt', v2.file!, v2.record)), 'changed');
    a.folder.onRead = null;
    assert.match(await a.folder.readText('a.txt'), /^v3-/);
});

test('H1: 読めないファイル・記録しない設定のファイルは、戻さない', async () => {
    class Locked extends MemVfs {
        locked = new Set<string>();
        override async open(path: string) { return this.locked.has(path) ? null : super.open(path); }
    }
    const folder = new Locked();
    const a = await makeDevice('Aさん', folder);
    await folder.writeText('a.txt', 'v1');
    await folder.writeText('b.bak', 'v1');
    await a.engine.scan();
    const [va] = await a.engine.versions('a.txt');
    const [vb] = await a.engine.versions('b.bak');
    await folder.writeText('a.txt', 'v2');
    folder.locked.add('a.txt');
    assert.equal(await codeOf(a.engine.restore('a.txt', va.file!, va.record)), 'changed');
    assert.equal(await folder.readText('a.txt'), 'v2');
    a.settings.excludes.push('*.bak');
    await folder.writeText('b.bak', 'v2');
    assert.equal(await codeOf(a.engine.restore('b.bak', vb.file!, vb.record)), 'not-recorded');
    assert.equal(await folder.readText('b.bak'), 'v2');
});

// ---------------- H2 ----------------

test('H2: フォルダを選び直して別のチームに入っても、前のフォルダの記録は新しいチームに出さない', async () => {
    const { a } = await twoDevices();
    await a.folder.writeText('給与表-秘.xlsx', '社外秘');
    await a.engine.scan();
    await a.engine.publish();
    // 別のチームの共有フォルダ（C が作った）を選び直す
    const c = await makeDevice('Cさん');
    await c.engine.createTeam('別の会社');
    const f2 = new MemVfs();
    await c.folder.copyTo(f2);
    a.folder = f2;
    await a.engine.forgetIndex();
    await f2.writeText('議事録.txt', 'B チームの議事録');
    await a.engine.scan();
    await a.engine.joinTeam();
    await f2.writeText('議事録.txt', '直した');
    await a.engine.scan();
    const r = await a.engine.publish();
    assert.ok(r.published >= 1);
    // 新しいチームの共有フォルダには、前のフォルダのファイルの記録が 1 つも無い
    const recs = await Promise.all(f2.allFiles(`${HISTORY_DIR}/log`).map((p) => f2.readText(p)));
    assert.ok(recs.every((s) => !s.includes('給与表')), '前のチームのファイル名が漏れていない');
    assert.ok(recs.some((s) => s.includes('議事録')));
});

test('H2: 同じフォルダで目印が別のチームに変わって入り直しても、それまでの記録は出さない', async () => {
    const a = await makeDevice('Aさん');
    await a.engine.createTeam('T1');
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.folder.writeText('y.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.writeText('z.txt', '出す前');
    await a.engine.scan();
    const c = await makeDevice('Cさん');
    await c.engine.createTeam('T2');
    await a.folder.write(`${HISTORY_DIR}/team.json`, await c.folder.read(`${HISTORY_DIR}/team.json`));
    await a.engine.joinTeam();
    assert.equal(await a.engine.unpublishedCount(), 0, '入る前の記録は新しいチームに出さない（この PC の中だけに残る）');
    assert.equal((await a.engine.versions('x.txt')).length, 1, '記録は消えない');
    await a.folder.writeText('z.txt', '入った後');
    await a.engine.scan();
    assert.equal(await a.engine.unpublishedCount(), 1);
});

test('H2: はじめてチームを作るときは、そのフォルダで先に記録した分も出す', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.createTeam('T1');
    assert.equal(await a.engine.unpublishedCount(), 1);
});

// ---------------- H3 ----------------

test('H3: 他の人の記録で、履歴のフォルダ・一時ファイルの名前には書かせない（取り込まない・戻さない）', async () => {
    const { a, b } = await twoDevices();
    const dev = randomHex(16);
    await plant(b.folder, fakeRec(dev, 1, null, '2026-12-15T00:00:00Z', [{ op: 'delete', path: `${HISTORY_DIR}/team.json` }]));
    const f = await b.engine.fetch();
    assert.equal(f.imported, 0);
    assert.equal(f.discarded.length, 1);
    assert.equal(await codeOf(b.engine.restore(`${HISTORY_DIR}/team.json`, null, null)), 'unsafe-path');
    assert.equal(await codeOf(b.engine.restore('~$報告書.docx', null, null)), 'unsafe-path');
    assert.ok(await b.folder.stat(`${HISTORY_DIR}/team.json`), '目印は消えていない');
    void a;
});

test('H3: フォルダに無い Windows の予約名には戻さない。今ある名前（その OS で使えている）なら戻せる', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('CON.txt', 'v1');
    await a.folder.writeText('a?.txt', 'v1');
    await a.engine.scan();
    const [vc] = await a.engine.versions('CON.txt');
    const [vq] = await a.engine.versions('a?.txt');
    await a.folder.remove('CON.txt');
    await a.folder.writeText('a?.txt', 'v2');
    await a.engine.scan();
    assert.equal(await codeOf(a.engine.restore('CON.txt', vc.file!, vc.record)), 'unsafe-path');
    assert.equal(await a.folder.stat('CON.txt'), null);
    assert.equal(await codeOf(a.engine.restore('a?.txt', vq.file!, vq.record)), 'ok');
    assert.equal(await a.folder.readText('a?.txt'), 'v1');
});

// ---------------- M1 ----------------

test('H3: 他の端末が捨てる名前（制御文字）のファイルは、自分でも記録しない（記録ごと捨てられて鎖が切れないように）', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('a\u0001b.txt', 'x');
    await a.folder.writeText('ok.txt', 'x');
    assert.deepEqual((await a.engine.scan()).changes.map((c) => c.path), ['ok.txt']);
});

test('M1: 記録済みのフォルダを後から除外しても、その下のファイルを「消した」と記録しない', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('node_modules/pkg/index.js', 'x');
    await a.folder.writeText('build/out.js', 'y');
    await a.folder.writeText('本文.txt', 'z');
    await a.engine.scan();
    const before = await a.engine.unpublishedCount();
    a.settings.excludes.push('node_modules/', 'build');
    const r = await a.engine.scan();
    assert.equal(r.record, null, '削除を記録しない');
    assert.equal(await a.engine.unpublishedCount(), before);
    const files = await a.engine.files();
    assert.equal(files.find((f) => f.path === 'node_modules/pkg/index.js')?.present, false, '追跡をやめただけ');
});

// ---------------- M2 ----------------

const NFD = 'が.txt'; // 「が.txt」を Mac が返す形（濁点を分けた形）
const NFC = 'が.txt';

test('M2: Mac の NFD の名前は NFC で記録し、Windows の人の NFC の版を自分の保存にしない。戻すときは今ある名前に書く', async () => {
    const { a, b } = await twoDevices();
    // B（Windows）が NFC の名前で記録して出す
    await b.folder.writeText(NFC, '版 1');
    await b.engine.scan();
    await b.engine.publish();
    await b.folder.copyTo(a.folder, isHistory);
    await a.engine.fetch();
    // Drive が A（Mac）に本文を運ぶ。A のディスクの上では NFD の名前
    await a.folder.writeText(NFD, '版 1');
    const r = await a.engine.scan();
    assert.deepEqual(r.adopted, [NFC], '他の人の版を自分の保存にしない');
    assert.equal(r.record, null);
    // A が直して保存（Mac なので名前は NFD のまま）。記録のパスは NFC
    await a.folder.writeText(NFD, '版 2');
    const r2 = await a.engine.scan();
    assert.deepEqual(r2.changes.map((c) => c.path), [NFC]);
    const vs = await a.engine.versions(NFC);
    assert.equal(vs.length, 2, 'B の版と A の版が同じファイルとしてまとまる');
    const vb = vs.find((v) => !v.own)!;
    assert.equal(await codeOf(a.engine.restore(NFC, vb.file!, vb.record)), 'ok');
    assert.deepEqual(a.folder.allFiles().filter((p) => !isHistory(p)), [NFD], '同じ名前のファイルを 2 つ作らない');
    assert.equal(await a.folder.readText(NFD), '版 1');
});

test('M2: 大文字小文字だけが違う名前で届いた他の人の版を、自分の保存にしない。同じ名前に見える 2 つは知らせる', async () => {
    const { a, b } = await twoDevices();
    await b.folder.writeText('Report.txt', '中身');
    await b.engine.scan();
    await b.engine.publish();
    await b.folder.copyTo(a.folder, isHistory);
    await a.engine.fetch();
    await a.folder.writeText('report.txt', '中身');
    const r = await a.engine.scan();
    assert.deepEqual(r.adopted, ['report.txt']);
    assert.equal(r.record, null);
    await a.folder.writeText('REPORT.txt', '別');
    const r2 = await a.engine.scan();
    assert.match(r2.warning ?? '', /REPORT\.txt/);
});

// ---------------- M3 ----------------

test('M3: ID を作り直しても、まだ共有していない記録は新しい ID で出せる', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.writeText('x.txt', '2');
    await a.engine.scan();
    await a.folder.writeText('y.txt', '1');
    await a.engine.scan();
    assert.equal(await a.engine.unpublishedCount(), 2);
    const old = (await a.engine.device()).id;
    const dev = await a.engine.resetDeviceId();
    assert.notEqual(dev.id, old);
    assert.equal(await a.engine.unpublishedCount(), 2, '未共有の記録は自分の記録のまま');
    assert.equal((await a.engine.publish()).published, 2);
    await a.folder.copyTo(b.folder, isHistory);
    const f = await b.engine.fetch();
    assert.equal(f.imported, 3, '共有済みの 1 件（古い ID）と、作り直した 2 件');
    assert.equal((await b.engine.versions('x.txt')).length, 2);
    // A の手元でも、同じ版が 2 回並ばない
    assert.equal((await a.engine.versions('x.txt')).length, 2);
});

// ---------------- B1 ----------------

class NoMoveVfs extends MemVfs {
    renames = 0;
    override async rename(): Promise<void> { this.renames++; throw new TypeError('h.move is not a function'); }
}

test('B1: 改名（move）が使えないフォルダでも、写しで代えて、チームを作り・共有に出し・取り込める', async () => {
    const { a, b } = await twoDevices(new NoMoveVfs());
    assert.ok((a.folder as NoMoveVfs).renames >= 1, 'team.json の改名を試した');
    assert.equal((await a.engine.teamStatus()).state, 'match');
    await a.folder.writeText('報告.txt', '中身');
    await a.engine.scan();
    const r = await a.engine.publish();
    assert.equal(r.published, 1);
    assert.ok(r.renameFallbacks >= 2, '記録とチャンクを写しで書いた');
    assert.match(r.renameError ?? '', /move is not a function/);
    assert.ok(!a.folder.allFiles().some((p) => p.includes('/.tmp-') || p.startsWith(`${HISTORY_DIR}/.tmp-`)), '一時名が残っていない');
    await a.folder.copyTo(b.folder, isHistory);
    assert.equal((await b.engine.fetch()).imported, 1);
    const [v] = await b.engine.versions('報告.txt');
    assert.equal(await blobText(await b.engine.readVersion(v.file!)), '中身');
});

// ---------------- LOW ----------------

test('LOW: 「__proto__」という名前のファイルも記録できる（索引は Map）', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('__proto__', '1');
    await a.folder.writeText('constructor', '1');
    assert.equal((await a.engine.scan()).changes.length, 2);
    assert.equal((await a.engine.scan()).record, null, '変わっていなければ記録しない');
    await a.folder.writeText('__proto__', '2');
    assert.deepEqual((await a.engine.scan()).changes.map((c) => c.path), ['__proto__']);
    assert.ok(await a.engine.currentFile('__proto__'));
});

test('LOW: 未来の時刻の記録は、受け取った時刻で抑えて並べる', async () => {
    const { a } = await twoDevices();
    await plant(a.folder, fakeRec(randomHex(16), 1, null, '2099-01-01T00:00:00Z', [{ op: 'delete', path: 'p.txt' }]));
    assert.equal((await a.engine.fetch()).imported, 1);
    await a.folder.writeText('p.txt', '後から書いた');
    await a.engine.scan();
    const vs = await a.engine.versions('p.txt');
    assert.equal(vs[0].own, true, '後から書いた自分の版が先頭');
    assert.ok(!vs.some((v) => v.time.startsWith('2099')));
    assert.ok(!(await a.engine.files()).some((f) => f.lastTime.startsWith('2099')));
});

test('LOW: 大きすぎる記録・目印は読まない。同じ連番の別の記録は 1 つだけ取り込む', async () => {
    const { a } = await twoDevices();
    const dev = randomHex(16);
    await a.folder.write(`${HISTORY_DIR}/log/${dev}/${recordFileName(1, 'c'.repeat(64))}`, new Uint8Array(4 * 1024 * 1024 + 1));
    let f = await a.engine.fetch();
    assert.match(f.discarded[0]?.reason ?? '', /大きすぎる/);
    await a.folder.remove(`${HISTORY_DIR}/log/${dev}`, true);
    await plant(a.folder, fakeRec(dev, 1, null, '2026-12-15T00:00:00Z', [{ op: 'delete', path: 'a.txt' }]));
    await plant(a.folder, fakeRec(dev, 1, null, '2026-12-15T00:00:01Z', [{ op: 'delete', path: 'b.txt' }]));
    f = await a.engine.fetch();
    assert.equal(f.imported, 1);
    assert.ok(f.warnings.some((w) => w.includes('同じ連番')));
    assert.equal((await a.engine.fetch()).imported, 0, '次の取り込みでも、もう 1 つを取り込まない');
    // 目印が大きすぎる
    await a.folder.write(`${HISTORY_DIR}/team.json`, text(' '.repeat(70 * 1024)));
    assert.equal((await a.engine.teamStatus()).state, 'invalid');
});

test('LOW: 途中で止まって残った自分の一時名は、次に共有に出すときに片付ける（他の端末の一時名は残す）', async () => {
    const { a } = await twoDevices(new NoMoveVfs());
    await a.folder.writeText('x.txt', '中身');
    await a.engine.scan();
    // 1 回目: 改名が使えず、写しの書き込みも失敗した（一時名が残る）
    a.folder.beforeWrite = (p) => { if (p.includes('/chunks/') && !p.includes('/.tmp-')) { throw new Error('書けない'); } };
    await assert.rejects(a.engine.publish());
    a.folder.beforeWrite = null;
    const leftovers = a.folder.allFiles(HISTORY_DIR).filter((p) => p.includes('/.tmp-'));
    assert.ok(leftovers.length >= 1);
    const dir = leftovers[0].slice(0, leftovers[0].lastIndexOf('/'));
    await a.folder.writeText(`${dir}/.tmp-ffffffff-other`, '他の端末の書きかけ');
    const r = await a.engine.publish();
    assert.equal(r.published, 1);
    assert.ok(r.tmpCleaned >= 1);
    assert.deepEqual(a.folder.allFiles(HISTORY_DIR).filter((p) => p.includes('/.tmp-')), [`${dir}/.tmp-ffffffff-other`]);
});
