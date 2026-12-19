// 拡張機能（dist/）を本物の Chromium に読み込んで通す: 見本（?demo=）で 取り込み → 差分 → ブランチ → 上げる → 採用 → 戻す → 取り出す、
// Word・PowerPoint・音声・動画の差分、Drive の画面のボタン（drive.google.com はネットにつながず、Playwright の route で偽のページを返す）。
// 画面写真は .e2e-shots/（git に入れない）。console のエラー・CSP の違反があれば失敗にする。
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shots = join(root, '.e2e-shots');
const dist = join(root, 'dist');
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });
// 拡張機能を読み込めるのは、新しい headless（channel: 'chromium'）と永続のプロフィールだけ
const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    viewport: { width: 1360, height: 860 }, deviceScaleFactor: Number(process.env.DSF ?? 1), acceptDownloads: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo',
});
await ctx.addInitScript(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__lastDownload = this.download; } return click.call(this); };
});
let [worker] = ctx.serviceWorkers();
if (!worker) { worker = await ctx.waitForEvent('serviceworker'); }
const extId = new URL(worker.url()).host;
const base = `chrome-extension://${extId}/app.html`;
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) { problems.push(`console: ${m.text()}`); } });
page.on('response', (r) => { if (r.status() >= 400) { problems.push(`http ${r.status()}: ${r.url()}`); } });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
let step = 0;
const ok = (what) => console.log(`ok ${++step} - ${what}`);
const shot = (name) => page.screenshot({ path: join(shots, `${String(step).padStart(2, '0')}-${name}.png`) });
const toast = () => page.getByTestId('toast').textContent();
async function waitIdle() { await page.waitForFunction(() => !document.querySelector('.app.is-busy')); }
function expect(cond, msg) { if (!cond) { throw new Error(msg); } }

try {
    await page.goto(base);
    await page.getByTestId('demo-link').waitFor();
    await page.getByTestId('url-input').fill('https://example.com/x');
    await page.getByTestId('url-open').click();
    await page.getByRole('alert').filter({ hasText: 'URL として読めません' }).waitFor();
    await page.getByTestId('url-input').fill('https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view?usp=sharing');
    await page.getByTestId('url-open').click();
    await page.getByTestId('no-config').waitFor();
    expect(new URL(page.url()).searchParams.get('id') === '1AbCdEfGhIjKlMn', page.url());
    ok('入口: 使い方と見本への案内。Drive の URL を貼ると開く（設定の無い開発用の作りでは、その旨を出す）');

    await page.goto(`${base}?demo=1`);
    await page.getByTestId('import').waitFor();
    expect(!(await page.getByTestId('sign-out').count()), '見本にはサインアウトが無い');
    expect((await page.getByTestId('file-name').textContent()) === '2026年度 予算.xlsx', 'ファイル名');
    await shot('empty');
    ok('見本のファイルが開く（まだ記録がない）');

    await page.getByTestId('import').click();
    await waitIdle();
    await page.getByTestId('tree-row').first().waitFor();
    expect((await toast()).includes('4 個'), await toast());
    expect((await page.getByTestId('status').textContent()).includes('記録済み'), 'status');
    const parts = await page.getByTestId('tree-row').allTextContents();
    expect(parts.some((t) => t.includes('シート「経費」')), parts.join(' | '));
    await shot('overview');
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').first().waitFor();
    expect((await page.getByTestId('commit-row').count()) === 4, '4 版');
    await shot('commits');
    ok('Drive に残っていた 4 版を取り込む（概要に部品の一覧、コミットの一覧に 4 件）');

    // 2 番目（12/8 佐藤: 経費を変えた）を開く → シート「経費」が変わった
    await page.getByTestId('commit-row').nth(1).locator('.commit-title').click();
    await page.getByTestId('diff-row').first().waitFor();
    const rows = await page.locator('[data-testid=diff-row]:not(.st-same)').allTextContents();
    expect(rows.some((r) => r.includes('シート「経費」')), rows.join(' | '));
    expect(!rows.some((r) => r.includes('画像')), '画像は変わっていない');
    // セルの差分: 外注費 30 → 45、合計（=SUM）137
    const cells = await page.getByTestId('cell-row').allTextContents();
    expect(cells.some((t) => t.startsWith('B3') && t.includes('30') && t.includes('45')), cells.join(' | '));
    expect(cells.some((t) => t.startsWith('B5') && t.includes('=SUM(B2:B4)') && t.includes('137')), cells.join(' | '));
    const layer = await page.getByTestId('layer-size').textContent();
    expect(/KB|B（/.test(layer) && !layer.includes('MB'), layer);
    await shot('diff');
    ok('コミットの差分が、シートの名前とセルの番地で出る（式も）。層は KB 単位');

    await page.getByTestId('nav-branches').click();
    await page.getByTestId('new-branch').click();
    await page.getByTestId('prompt-input').fill('案A 強気の見込み');
    await page.getByTestId('form-ok').click();
    await waitIdle();
    expect((await toast()).includes('案A'), await toast());
    await page.getByTestId('demo-edit').click();
    await waitIdle();
    await page.getByTestId('demo-edit').click();
    await waitIdle();
    const ab = await page.locator('[data-branch="案A 強気の見込み"] .ahead-behind').textContent();
    // 2 回目の見本の編集は、経費に行を挿入した。挿入した行だけが「入れた」で、下の広告費は動いただけ（変わったにならない）
    await page.locator('[data-branch="案A 強気の見込み"] .sha-link').click();
    await page.getByTestId('row-note').waitFor();
    const note = await page.getByTestId('row-note').textContent();
    expect(note.includes('1 行挿入') && note.includes('4'), note);
    const rowCells = await page.getByTestId('cell-row').allTextContents();
    expect(!rowCells.some((t) => t.includes('広告費')), rowCells.join(' | '));
    await shot('row-insert');
    await page.getByTestId('nav-branches').click();
    expect(ab.replace(/\s/g, '') === '0|2', `進み・遅れ ${ab}`);
    await shot('branches');
    await page.getByTestId('nav-graph').click();
    await page.getByTestId('row').first().waitFor();
    expect((await page.getByTestId('row').count()) === 6, '6 版');
    const chips = await page.getByTestId('branch-chip').allTextContents();
    expect(chips.includes('案A 強気の見込み') && chips.includes('本線'), chips.join(','));
    await shot('graph');
    ok('ブランチを作り、見本の編集を 2 回上げる（Drive の本線は変わらない。本線より 2 版進む）');

    await page.getByTestId('nav-compare').click();
    await page.getByTestId('compare-go').click();
    await page.getByTestId('diff-row').first().waitFor();
    expect((await page.getByTestId('commit-row').count()) === 2, '先にだけある版 2 件');
    await shot('compare');
    ok('本線とブランチを比べる');

    await page.getByTestId('nav-branches').click();
    await page.getByTestId('adopt').click();
    await page.getByTestId('confirm-ok').click();
    await waitIdle();
    expect((await toast()).includes('採用'), await toast());
    await page.getByTestId('detail').waitFor();
    await shot('adopted');
    ok('ブランチを本線に採用する（採用のコミットが開く）');

    // いちばん古い版に戻す
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').last().locator('.commit-title').click();
    await page.getByTestId('commit-options').click();
    await page.getByTestId('restore').click();
    await page.getByTestId('confirm-ok').click();
    await waitIdle();
    expect((await toast()).includes('選んだ版'), await toast());
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').first().waitFor();
    expect((await page.getByTestId('commit-row').count()) === 8, '8 版');
    await shot('restored');
    ok('前の版に戻す（今の版は消えずに残る）');

    await page.getByTestId('commit-row').nth(2).locator('.commit-title').click();
    await page.getByTestId('commit-options').click();
    const dl = page.waitForEvent('download');
    await page.getByTestId('download').click();
    const d = await dl;
    // この Chromium と Playwright では、blob のダウンロードの suggestedFilename が「download」になる（素のページでも同じ）。
    // 名前は a 要素の download 属性で、中身はファイルで確かめる
    const name = await page.evaluate(() => window.__lastDownload);
    expect(typeof name === 'string' && name.startsWith('2026年度 予算 (') && name.endsWith(').xlsx'), String(name));
    const bytes = readFileSync(await d.path());
    expect(bytes.length > 2_000_000 && bytes[0] === 0x50 && bytes[1] === 0x4b, `取り出した中身 ${bytes.length}`);
    ok('版を取り出す（ダウンロード）');

    const storage = await page.getByTestId('storage').textContent();
    console.log(`   ${storage}`);
    if (process.env.SHOT_DIR) {
        await page.getByTestId('nav-commits').click();
        await page.getByTestId('commit-row').nth(5).locator('.commit-title').click();
        await page.getByTestId('diff-row').first().waitFor();
        await page.locator('[data-testid=layer-stack] summary').click();
        await page.screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-commit.png'), fullPage: true });
        await page.getByTestId('nav-graph').click();
        await page.getByTestId('row').first().waitFor();
        await page.screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-graph.png') });
    }

    // Word の見本: 12/8 の版（表の 300 → 320、節「スケジュール」を足した）
    await page.goto(`${base}?demo=docx`);
    await page.getByTestId('import').click();
    await waitIdle();
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').nth(1).locator('.commit-title').click();
    await page.getByTestId('doc-diff').waitFor();
    const blocks = await page.getByTestId('block-change').allTextContents();
    expect(blocks.length === 3, blocks.join(' | '));
    expect((await page.locator('[data-testid=block-change] del').first().textContent()) === '300', 'del 300');
    expect((await page.locator('[data-testid=block-change] ins').first().textContent()) === '320', 'ins 320');
    expect(blocks.some((t) => t.includes('見出し 1') && t.includes('スケジュール')), blocks.join(' | '));
    await shot('docx');
    if (process.env.SHOT_DIR) { await page.getByTestId('doc-diff').screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-docx.png') }); }
    ok('Word: 本文の差分を段落・表の行ごとに出し、変わった所に色を付ける');

    // PowerPoint の見本: 12/8 の版（「提案」を前へ動かし、スライド「スケジュール」を足した）と 12/12 の版（費用を直し、参考資料を消した）
    await page.goto(`${base}?demo=pptx`);
    await page.getByTestId('import').click();
    await waitIdle();
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').nth(1).locator('.commit-title').click();
    await page.getByTestId('doc-diff').waitFor();
    let slides = await page.getByTestId('slide-change').allTextContents();
    expect(slides.length === 2 && slides.some((t) => t.includes('動かした')) && slides.some((t) => t.includes('スケジュール') && t.includes('足した')), slides.join(' | '));
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').nth(0).locator('.commit-title').click();
    await page.getByTestId('doc-diff').waitFor();
    slides = await page.getByTestId('slide-change').allTextContents();
    expect(slides.some((t) => t.includes('費用') && t.includes('変えた')) && slides.some((t) => t.includes('参考資料') && t.includes('消した')), slides.join(' | '));
    // ブランチに見本の編集を上げ、本線と比べると、まとめのスライドの言葉の違いが出る
    await page.getByTestId('nav-branches').click();
    await page.getByTestId('new-branch').click();
    await page.getByTestId('prompt-input').fill('言い回し');
    await page.getByTestId('form-ok').click();
    await waitIdle();
    await page.getByTestId('demo-edit').click();
    await waitIdle();
    await page.getByTestId('nav-compare').click();
    await page.getByTestId('compare-go').click();
    await page.getByTestId('doc-diff').waitFor();
    slides = await page.getByTestId('slide-change').allTextContents();
    expect(slides.length === 1 && slides[0].includes('まとめ'), slides.join(' | '));
    expect((await page.locator('[data-testid=slide-change] ins').first().textContent()).includes('案 1'), 'ins 案 1');
    await shot('pptx');
    if (process.env.SHOT_DIR) {
        await page.getByTestId('nav-commits').click();
        await page.getByTestId('commit-row').nth(1).locator('.commit-title').click();
        await page.getByTestId('doc-diff').waitFor();
        await page.getByTestId('doc-diff').screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-pptx.png') });
    }
    ok('PowerPoint: スライドごとに、変えた・足した・消した・動かしたを出す');

    // 音声: 見本の 4 版（足した・消した＋曲名・音量）を取り込み、波形と区間とタグの違いを出す（Web Audio で WAV を読む）
    await page.goto(`${base}?demo=audio`);
    await page.getByTestId('import').click();
    await waitIdle();
    await page.getByTestId('nav-commits').click();
    // 一覧は新しい順: 0 音量 / 1 消した＋曲名 / 2 足した / 3 最初
    await page.getByTestId('commit-row').nth(2).locator('.commit-title').click();
    await page.getByTestId('audio-diff').waitFor();
    let regions = await page.getByTestId('audio-region').allTextContents();
    expect(regions.length === 1 && regions[0].includes('足した') && regions[0].includes('0:04.0') && regions[0].includes('2.0 秒'), regions.join(' | '));
    expect(await page.getByTestId('wave-before').isVisible() && await page.getByTestId('wave-after').isVisible(), '波形が 2 つ');
    // 聞き比べのボタンは、鳴らせなくても（自動再生の決まり）画面を壊さない
    await page.getByTestId('play-after').first().click();
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').nth(1).locator('.commit-title').click();
    await page.getByTestId('audio-diff').waitFor();
    regions = await page.getByTestId('audio-region').allTextContents();
    expect(regions.length === 1 && regions[0].includes('消した') && regions[0].includes('0:10.0'), regions.join(' | '));
    const tags = await page.getByTestId('audio-tags').textContent();
    expect(tags.includes('曲名') && tags.includes('よりみちのうた（短く）'), tags);
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').nth(0).locator('.commit-title').click();
    await page.getByTestId('audio-diff').waitFor();
    regions = await page.getByTestId('audio-region').allTextContents();
    expect(regions.length === 1 && regions[0].includes('音量') && regions[0].includes('+6'), regions.join(' | '));
    await shot('audio');
    if (process.env.SHOT_DIR) {
        await page.getByTestId('nav-commits').click();
        await page.getByTestId('commit-row').nth(1).locator('.commit-title').click();
        await page.getByTestId('audio-diff').waitFor();
        await page.getByTestId('audio-diff').screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-audio.png') });
    }
    ok('音声: 波形を並べ、足した・消した・音量だけ変えた区間を秒で出し、タグの違いも出す');

    // 動画: 見本の 4 版（D を挟む・B を E に差し替える・頭の 1 秒を切る。同梱の webm）を取り込み、場面の区間と見本の絵、音の区間を出す
    await page.goto(`${base}?demo=video`);
    await page.getByTestId('import').click();
    await waitIdle();
    await page.getByTestId('nav-commits').click();
    const videoDone = page.locator('[data-testid="video-diff"]:not([aria-busy])');
    const sceneOf = async (nth) => {
        await page.getByTestId('nav-commits').click();
        // 一覧は新しい順: 0 頭を切った / 1 差し替えた / 2 挟んだ / 3 最初
        await page.getByTestId('commit-row').nth(nth).locator('.commit-title').click();
        await videoDone.waitFor({ timeout: 30000 });
        return page.getByTestId('video-region').allTextContents();
    };
    regions = await sceneOf(2);
    expect(regions.length === 1 && regions[0].includes('足した') && regions[0].includes('0:03.0') && regions[0].includes('3.0 秒'), regions.join(' | '));
    expect(await page.getByTestId('band-before').isVisible() && await page.getByTestId('band-after').isVisible(), '時間の帯が 2 つ');
    expect(await page.locator('[data-testid="video-region"] img.video-thumb').count() === 1, '足した場面の見本の絵が 1 枚（前の版の側は無い）');
    const audioOfVideo = await page.getByTestId('video-audio-region').allTextContents();
    expect(audioOfVideo.length === 1 && audioOfVideo[0].includes('足した'), `動画の音の区間: ${audioOfVideo.join(' | ')}`);
    // 見比べのボタンで、欄の中の動画が出る
    await page.getByTestId('play-after').first().click();
    await page.getByTestId('video-player').waitFor();
    regions = await sceneOf(1);
    expect(regions.length === 1 && regions[0].includes('変えた') && regions[0].includes('0:06.0'), regions.join(' | '));
    expect(await page.locator('[data-testid="video-region"] img.video-thumb').count() === 2, '差し替えた場面の見本の絵が前後 2 枚');
    regions = await sceneOf(0);
    expect(regions.length === 1 && regions[0].includes('消した') && regions[0].includes('0:00.0') && regions[0].includes('1.0 秒'), regions.join(' | '));
    await shot('video');
    if (process.env.SHOT_DIR) {
        regions = await sceneOf(1);
        await page.getByTestId('video-diff').screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-video.png') });
    }
    ok('動画: 場面ごとに足した・差し替えた・消したを秒で出し、見本の絵と音の区間も出す');

    // Drive の画面のボタン: 偽の Drive のページ（プレビューの URL・一覧で 1 つ選んだ状態）で出て、押すと拡張機能の画面が開く
    await ctx.route('https://drive.google.com/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<!doctype html><title>Drive</title><div role="grid"><div role="row" data-id="1RowSelectedId01" aria-selected="false">a.xlsx</div><div role="row" data-id="1RowOtherId00002" aria-selected="false">b.docx</div></div>' }));
    await ctx.route('https://docs.google.com/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Sheets</title><p>sheet</p>' }));
    const dpage = await ctx.newPage();
    dpage.on('pageerror', (e) => problems.push(`drive pageerror: ${e.message}`));
    await dpage.goto('https://drive.google.com/drive/folders/1FolderIdXXXXXX');
    await dpage.waitForTimeout(1500);
    expect((await dpage.locator('[data-vereve]').count()) === 0, 'フォルダの一覧で何も選んでいなければボタンは出ない');
    await dpage.evaluate(() => document.querySelector('[data-id="1RowSelectedId01"]').setAttribute('aria-selected', 'true'));
    await dpage.locator('[data-vereve]').waitFor({ state: 'attached', timeout: 3000 });
    // ボタンは閉じた Shadow DOM の中。見えている位置（右下）を押す
    const vp = dpage.viewportSize();
    const opened = ctx.waitForEvent('page');
    await dpage.mouse.click(vp.width - 70, vp.height - 40);
    const app = await opened;
    await app.waitForLoadState();
    expect(app.url() === `${base}?id=1RowSelectedId01`, app.url());
    await app.getByTestId('no-config').waitFor();
    await app.close();
    await dpage.goto('https://docs.google.com/spreadsheets/d/1NativeSheetId0/edit');
    await dpage.waitForTimeout(1500);
    expect((await dpage.locator('[data-vereve]').count()) === 0, 'Google スプレッドシートそのものには出さない');
    await dpage.goto('https://docs.google.com/spreadsheets/d/1OfficeXlsxId00/edit?rtpof=true&sd=true');
    await dpage.locator('[data-vereve]').waitFor({ state: 'attached', timeout: 3000 });
    await dpage.screenshot({ path: join(shots, '11-drive-button.png') });
    await dpage.close();
    ok('Drive の画面のボタン: 1 つ選んだとき・Office のファイルを開いたときだけ出て、押すとそのファイルで拡張機能の画面が開く');

    expect(problems.length === 0, problems.join('\n'));
    ok('console のエラー・CSP の違反が無い');
} catch (e) {
    await page.screenshot({ path: join(shots, 'fail.png') }).catch(() => {});
    console.error(`not ok ${step + 1} - ${e.stack ?? e.message}`);
    if (problems.length) { console.error(problems.join('\n')); }
    process.exitCode = 1;
} finally {
    await ctx.close();
}
