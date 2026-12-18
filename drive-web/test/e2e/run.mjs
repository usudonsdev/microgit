// 見本（?demo=1）を本物の Chromium で通す: 取り込み → 差分 → ブランチ → 上げる → 採用 → 戻す → 取り出す。
// 画面写真は .e2e-shots/（git に入れない）。console のエラー・CSP の違反があれば失敗にする。
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../../scripts/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shots = join(root, '.e2e-shots');
mkdirSync(shots, { recursive: true });
const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: Number(process.env.DSF ?? 1), acceptDownloads: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
await ctx.addInitScript(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__lastDownload = this.download; } return click.call(this); };
});
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) { problems.push(`console: ${m.text()}`); } });
// 設定が無いときの config.json の 404 は想定どおり。それ以外の 4xx・5xx は失敗にする
page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/config.json')) { problems.push(`http ${r.status()}: ${r.url()}`); } });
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
    ok('設定が無ければ、見本への案内が出る');

    await page.goto(`${base}?demo=1`);
    await page.getByTestId('import').waitFor();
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

    expect(problems.length === 0, problems.join('\n'));
    ok('console のエラー・CSP の違反が無い');
} catch (e) {
    await page.screenshot({ path: join(shots, 'fail.png') }).catch(() => {});
    console.error(`not ok ${step + 1} - ${e.stack ?? e.message}`);
    if (problems.length) { console.error(problems.join('\n')); }
    process.exitCode = 1;
} finally {
    await browser.close();
    server.close();
}
