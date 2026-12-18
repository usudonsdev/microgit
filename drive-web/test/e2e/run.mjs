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
    await page.getByTestId('row').first().waitFor();
    expect((await page.getByTestId('row').count()) === 4, '4 版');
    expect((await toast()).includes('4 個'), await toast());
    expect((await page.getByTestId('status').textContent()).includes('記録済み'), 'status');
    await shot('imported');
    ok('Drive に残っていた 4 版を取り込む');

    // 3 番目（12/8 佐藤: 経費を変えた）を選ぶ → シート「経費」が変わった
    await page.getByTestId('row').nth(1).click();
    await page.getByTestId('diff-row').first().waitFor();
    const rows = await page.locator('[data-testid=diff-row]:not(.st-same)').allTextContents();
    expect(rows.some((r) => r.includes('シート「経費」')), rows.join(' | '));
    expect(!rows.some((r) => r.includes('画像')), '画像は変わっていない');
    const layer = await page.getByTestId('layer-size').textContent();
    expect(/KB|B（/.test(layer) && !layer.includes('MB'), layer);
    await shot('diff');
    ok('選んだ版の差分が、シートの名前で出る。層は KB 単位');

    await page.getByTestId('new-branch').click();
    await page.getByTestId('prompt-input').fill('案A 強気の見込み');
    await page.getByTestId('prompt-ok').click();
    await waitIdle();
    expect((await toast()).includes('案A'), await toast());
    await page.getByTestId('demo-edit').click();
    await waitIdle();
    await page.getByTestId('demo-edit').click();
    await waitIdle();
    expect((await page.getByTestId('row').count()) === 6, '6 版');
    const chips = await page.getByTestId('branch-chip').allTextContents();
    expect(chips.includes('案A 強気の見込み') && chips.some((c) => c.startsWith('本線')), chips.join(','));
    await shot('branch');
    ok('ブランチを作り、見本の編集を 2 回上げる（Drive の本線は変わらない）');

    await page.getByTestId('adopt').click();
    await page.getByTestId('confirm-ok').click();
    await waitIdle();
    expect((await toast()).includes('採用'), await toast());
    await shot('adopted');
    ok('ブランチを本線に採用する（合流の線が出る）');

    // いちばん古い版に戻す
    await page.getByTestId('row').last().click();
    await page.getByTestId('restore').click();
    await page.getByTestId('confirm-ok').click();
    await waitIdle();
    expect((await toast()).includes('選んだ版'), await toast());
    expect((await page.getByTestId('row').count()) === 8, '8 版');
    await shot('restored');
    ok('前の版に戻す（今の版は消えずに残る）');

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
        await page.getByTestId('row').nth(2).click();
        await page.getByTestId('diff-row').first().waitFor();
        await page.screenshot({ path: join(process.env.SHOT_DIR, 'drive-web-demo.png') });
    }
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
