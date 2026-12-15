#!/usr/bin/env node
/**
 * アイコン（store/icon.svg）から PNG を作る。作った PNG はリポジトリに入れる（ビルドのたびに作らない。CI でブラウザを要らなくするため）。
 *   static/icons/icon{16,32,48,128}.png  … 拡張機能の中のアイコン
 *   store/promo-440x280.png               … ストアの小さなプロモーション タイル
 * Chrome ウェブストアの決まり: 128px のアイコンは、絵を 96px にして周りに 16px の透明な余白を付ける。
 * 使い方: npm run icons（Playwright の Chromium を使う。PLAYWRIGHT_BROWSERS_PATH が要ることがある）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = fs.readFileSync(path.join(ROOT, 'store/icon.svg'), 'utf8');
const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shot(html, w, h, out) {
    await page.setViewportSize({ width: w, height: h });
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${html}</body></html>`);
    await page.waitForLoadState('load');
    await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
    console.log('wrote', path.relative(ROOT, out));
}

fs.mkdirSync(path.join(ROOT, 'static/icons'), { recursive: true });
for (const s of [16, 32, 48]) {
    await shot(`<img src="${dataUrl}" width="${s}" height="${s}" style="display:block">`, s, s, path.join(ROOT, `static/icons/icon${s}.png`));
}
await shot(`<img src="${dataUrl}" width="96" height="96" style="display:block;margin:16px">`, 128, 128, path.join(ROOT, 'static/icons/icon128.png'));
await shot(`<div style="width:440px;height:280px;background:linear-gradient(135deg,#eef2ff,#f6f0ff);display:flex;align-items:center;gap:24px;padding:0 32px;box-sizing:border-box;font-family:'Noto Sans CJK JP','Noto Sans JP','IPAPGothic',sans-serif;color:#1f1f1f">
  <img src="${dataUrl}" width="112" height="112">
  <div><div style="font-size:30px;font-weight:700;line-height:1.25">verEve<br>フォルダ履歴</div>
  <div style="font-size:16px;margin-top:10px;color:#444">保存のたびに記録。<br>いつでも前の版へ。</div></div></div>`, 440, 280, path.join(ROOT, 'store/promo-440x280.png'));
await browser.close();
