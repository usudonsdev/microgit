#!/usr/bin/env node
/**
 * Chrome ウェブストアの掲載用の画像を、見本（?demo=）から撮る（npm run store-shots。先に npm run build）。
 * 出来るもの: drive-web/.store-shots/（git に入れない）
 *   1-graph.png  2-excel.png  3-word.png  4-powerpoint.png  5-video.png   スクリーンショット 1280×800（ストアの決まりの大きさ【確認】）
 *   promo-small.png                                                     小さなプロモーション タイル 440×280【確認】
 * どれも見本の作り物のファイルだけを映す（利用者のファイル・アカウントは映らない）。
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const out = join(root, '.store-shots');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'ja-JP', timezoneId: 'Asia/Tokyo',
});
let [worker] = ctx.serviceWorkers();
if (!worker) { worker = await ctx.waitForEvent('serviceworker'); }
const base = `chrome-extension://${new URL(worker.url()).host}/app.html`;
const page = await ctx.newPage();
const idle = () => page.waitForFunction(() => !document.querySelector('.app.is-busy'));
// 知らせ（「見本の編集を上げました」など）は写さない
const shot = async (name) => {
    await page.addStyleTag({ content: '.toast { display: none !important; }' });
    await page.screenshot({ path: join(out, name) });
};
async function open(demo) {
    await page.goto(`${base}?demo=${demo}`);
    await page.getByTestId('import').click();
    await idle();
}
async function commit(nth) {
    await page.getByTestId('nav-commits').click();
    await page.getByTestId('commit-row').nth(nth).locator('.commit-title').click();
}

try {
    // 1. ブランチの図（Excel の見本に「案A」を作り、見本の編集を 2 回上げる）
    await open('1');
    await page.getByTestId('nav-branches').click();
    await page.getByTestId('new-branch').click();
    await page.getByTestId('prompt-input').fill('案A 強気の見込み');
    await page.getByTestId('form-ok').click();
    await idle();
    for (let i = 0; i < 2; i++) { await page.getByTestId('demo-edit').click(); await idle(); }
    await page.getByTestId('nav-graph').click();
    await page.getByTestId('row').first().waitFor();
    await page.waitForTimeout(300);
    await shot('1-graph.png');

    // 2. Excel のセルの差分（経費に行を挿入した版。挿入した行だけが出る）
    await page.getByTestId('nav-branches').click();
    await page.locator('[data-branch="案A 強気の見込み"] .sha-link').click();
    await page.getByTestId('row-note').waitFor();
    await page.getByTestId('cell-row').first().scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -160));
    await shot('2-excel.png');

    // 3. Word の本文の差分
    await open('docx');
    await commit(1);
    await page.getByTestId('doc-diff').waitFor();
    await page.getByTestId('doc-diff').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -120));
    await shot('3-word.png');

    // 4. PowerPoint のスライドの差分
    await open('pptx');
    await commit(1);
    await page.getByTestId('doc-diff').waitFor();
    await page.getByTestId('doc-diff').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -120));
    await shot('4-powerpoint.png');

    // 5. 動画の場面の差分（B を E に差し替えた版）
    await open('video');
    await commit(1);
    await page.locator('[data-testid="video-diff"]:not([aria-busy])').waitFor({ timeout: 30000 });
    await page.getByTestId('video-diff').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -120));
    await shot('5-video.png');

    // 小さなプロモーション タイル（440×280）: アイコンと名前と一言
    const icon = readFileSync(join(root, 'static/icons/icon128.png')).toString('base64');
    const css = readFileSync(join(root, 'static/style.css'), 'utf8').match(/:root\s*{[^}]*}/)?.[0] ?? '';
    await page.setViewportSize({ width: 440, height: 280 });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css}
        body { margin: 0; width: 440px; height: 280px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 12px;
               font-family: system-ui, "Noto Sans JP", sans-serif; background: linear-gradient(135deg, #f4f0fb, #e8f1fb); color: #28272d; }
        img { width: 96px; height: 96px; } h1 { margin: 0; font-size: 28px; } p { margin: 0; font-size: 15px; color: #535158; }</style>
        <img src="data:image/png;base64,${icon}" alt=""><h1>verEve ファイル履歴</h1><p>名前を変えずに、版とブランチを残す</p>`);
    await page.screenshot({ path: join(out, 'promo-small.png') });
    console.log(`画像を ${out} に作りました`);
} finally {
    await ctx.close();
}
