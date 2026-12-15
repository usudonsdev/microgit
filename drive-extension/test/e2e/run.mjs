#!/usr/bin/env node
/**
 * E2E 試験: 本物の Chromium に、試験用に組み立てた拡張機能（dist-e2e/）を読み込み、2 台の PC を 2 つのプロフィールで真似る。
 * 共有フォルダは OPFS の中のフォルダ（testhooks.ts）。Drive for desktop の同期は、片方の中身をもう片方へ写して真似る。
 *
 * 流れ: はじめの設定 → 保存の記録（ボタンと、alarms による自動の確認）→ 共有に出す → 取り込む（同期待ち → 全部届く）
 *       → 本文を Drive が運んでも自分の保存にしない → 前の版に戻す・元に戻す → 相手の版を取り込み、系列が 2 つ並ぶ
 *       → チームの目印が違うと書き込みを断る。途中で画面写真（1280x800）を撮る（ふだんは .e2e-shots/。
 *       --store-screenshots を付けたときだけ、ストア用の store/screenshots/ を撮り直す）。
 *
 * 使い方: npm run e2e（PLAYWRIGHT_BROWSERS_PATH が要ることがある）。--headed で画面を出す。--no-alarm で 30 秒待つ試験を飛ばす。
 *         ストア用の写真を撮り直す: npm run e2e -- --store-screenshots
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'dist-e2e');
const TMP = path.join(ROOT, '.e2e-tmp');
// 画面写真は、ふだんは .e2e-shots/（git に入れない）に撮る。ストアに出す写真（store/screenshots/）を撮り直すのは
// --store-screenshots を付けたときだけ（試験を流すたびに、登録用の写真が差分として出ないように）
const storeShots = process.argv.includes('--store-screenshots');
const SHOTS = path.join(ROOT, storeShots ? 'store/screenshots' : '.e2e-shots');
const headed = process.argv.includes('--headed');
const skipAlarm = process.argv.includes('--no-alarm');

if (!fs.existsSync(path.join(EXT, 'testhooks.js'))) {
    console.error('dist-e2e が無い。npm run build:e2e を先に流す（npm run e2e なら自動）');
    process.exit(1);
}
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });

const errors = [];
let step = 0;
function log(msg) { console.log(`[${++step}] ${msg}`); }

async function launch(name) {
    const ctx = await chromium.launchPersistentContext(path.join(TMP, name), {
        channel: 'chromium',
        headless: !headed,
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        colorScheme: 'light',
        args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--lang=ja'],
    });
    let [sw] = ctx.serviceWorkers();
    if (!sw) { sw = await ctx.waitForEvent('serviceworker'); }
    const id = new URL(sw.url()).host;
    const watch = (p, label) => {
        p.on('pageerror', (e) => errors.push(`${name} ${label}: ${e.message}`));
        p.on('console', (m) => { if (m.type() === 'error') { errors.push(`${name} ${label} console: ${m.text()}`); } });
    };
    ctx.on('page', (p) => watch(p, 'page'));
    for (const p of ctx.pages()) { watch(p, 'page'); }
    sw.on('console', (m) => { if (m.type() === 'error') { errors.push(`${name} sw console: ${m.text()}`); } });
    return { name, ctx, id, sw, url: (p) => `chrome-extension://${id}/${p}` };
}

async function openApp(dev, hash) {
    const page = await dev.ctx.newPage();
    await page.goto(dev.url(`app.html#${hash}`));
    await page.waitForSelector('#main h1');
    return page;
}

async function lastToast(page, re, timeout = 20_000) {
    const t = page.locator('#toasts .toast', { hasText: re });
    await t.first().waitFor({ timeout });
    return (await t.first().textContent()) ?? '';
}

async function clearToasts(page) {
    await page.locator('#toasts .toast').evaluateAll((els) => els.forEach((e) => e.remove()));
}

async function hook(page, fn, ...args) {
    return page.evaluate(([f, a]) => globalThis.__vereveTest[f](...a), [fn, args]);
}

async function status(page) {
    return page.evaluate(async () => (await chrome.storage.local.get('status')).status);
}

/** 状態（chrome.storage.local の status）が pred を満たすまで待つ。waitForFunction は非同期の関数の Promise を真とみなすので使わない */
async function waitStatus(page, pred, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
        const s = await status(page);
        if (s && pred(s)) { return s; }
        if (Date.now() > end) { throw new Error(`状態が期待どおりにならない: ${JSON.stringify(s)}`); }
        await new Promise((r) => setTimeout(r, 1000));
    }
}

async function clickStatus(page, name) {
    await page.locator('#statusbar').getByRole('button', { name, exact: true }).click();
}

async function scanNow(page) {
    await clickStatus(page, '今すぐ確認');
    return lastToast(page, /変更/);
}

async function setup(dev, deviceName, folder, { beforeTeam } = {}) {
    // インストール直後に開くタブ（onInstalled）とは別に、はじめの設定を開く
    const page = await openApp(dev, 'setup');
    await page.getByRole('heading', { name: 'はじめに' }).waitFor();
    if (dev.name === 'A') { await page.screenshot({ path: path.join(SHOTS, '5-setup.png') }); }
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByLabel('この PC の名前').fill(deviceName);
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByRole('heading', { name: 'フォルダを選ぶ' }).waitFor();
    await hook(page, 'useOpfsFolder', folder);
    if (beforeTeam) { await beforeTeam(page); }
    // 差し込んだフォルダで画面を描き直す（戻って進む）
    await page.getByRole('button', { name: '戻る' }).click();
    await page.getByRole('button', { name: '次へ' }).click();
    await page.getByText('✓ このフォルダに書き込めます。').waitFor();
    await page.getByRole('button', { name: '次へ', exact: true }).click();
    await page.getByRole('heading', { name: 'チーム' }).waitFor();
    return page;
}

const V1 = ['2026 年度 第 3 四半期 報告書', '', '売上: 1,200 万円', '前年比: 105%', '課題: 新規の顧客が少ない', '次の手: 展示会に出る'].join('\n');
const V2 = ['2026 年度 第 3 四半期 報告書', '', '売上: 1,250 万円（確定）', '前年比: 109%', '課題: 新規の顧客が少ない', '次の手: 展示会に出る', '次の手: 紹介の仕組みを作る'].join('\n');
const V3 = V2.replace('次の手: 展示会に出る', '次の手: 12 月の展示会に出る（B さん担当）');

const a = await launch('A');
const b = await launch('B');
try {
    // ---------------- A: はじめの設定（チームを作る） ----------------
    log('A: はじめの設定でチームを作る');
    let pa = await setup(a, '山田のノート PC', 'shared');
    await pa.getByText('まだチームの目印がありません').waitFor();
    await pa.getByLabel('チームの名前').fill('営業部 2026 年度');
    await pa.getByRole('button', { name: 'チームを作る' }).click();
    await pa.getByRole('heading', { name: '完了' }).waitFor();
    assert.ok((await hook(pa, 'list')).includes('.microgit-history/team.json'), 'team.json を書いた');
    await pa.getByRole('button', { name: '履歴を見る' }).click();
    await pa.getByRole('heading', { name: 'ファイルと履歴' }).waitFor();

    log('A: 保存を記録する（今すぐ確認）。一時ファイルは記録しない');
    await hook(pa, 'writeText', '報告書.txt', V1);
    await hook(pa, 'writeText', '~$報告書.docx', 'owner file');
    await hook(pa, 'writeText', '議事録/12 月 15 日 定例.md', '# 定例\n- 予算の確認\n- 展示会の準備');
    assert.match(await scanNow(pa), /記録しました/);
    await hook(pa, 'writeText', '報告書.txt', V2);
    await hook(pa, 'writeText', '見積書.csv', '品名,数量,単価\nノート PC,3,150000\nモニター,3,30000');
    await clearToasts(pa);
    assert.match(await scanNow(pa), /記録しました/);
    let st = await status(pa);
    assert.equal(st.unpublished, 2);
    assert.equal(st.state, 'ok');

    if (!skipAlarm) {
        log('A: ボタンを押さなくても、alarms の確認で記録する（履歴の画面を閉じて、最大 75 秒待つ）');
        // 履歴の画面が開いていると FileSystemObserver が先に記録しうるので、ポップアップの画面に移ってから書く
        // インストール直後に開いたタブ（onInstalled）も含め、履歴の画面を全部閉じる
        for (const p of a.ctx.pages()) { if (p.url().includes('/app.html')) { await p.close(); } }
        const bg = await a.ctx.newPage();
        await bg.goto(a.url('popup.html'));
        pa = bg;
        await bg.evaluate(async () => {
            // popup.html には試験の仕掛けが無いので、OPFS のフォルダに直接書く（利用者がアプリで保存した、を真似る）
            const root = await navigator.storage.getDirectory();
            const d = await (await (await root.getDirectoryHandle('vereve-test-shared')).getDirectoryHandle('shared')).getDirectoryHandle('議事録');
            const w = await (await d.getFileHandle('12 月 15 日 定例.md')).createWritable();
            await w.write('# 定例\n- 予算の確認\n- 展示会の準備\n- 次回は 1 月 9 日');
            await w.close();
        });
        const t0 = Date.now();
        st = await waitStatus(pa, (x) => x.unpublished === 3, 75_000);
        console.log(`    ${Math.round((Date.now() - t0) / 1000)} 秒で記録した`);
        assert.equal(st.unpublished, 3);
        await bg.close();
        pa = await openApp(a, 'files');

        log('A: 履歴の画面が開いている間は、FileSystemObserver（あれば）で、ボタンを押さなくてもすぐ記録する');
        const hasObserver = await pa.evaluate(() => typeof FileSystemObserver !== 'undefined');
        await pa.waitForTimeout(1500); // 見張りを始めるまで待つ
        await hook(pa, 'writeText', '議事録/12 月 15 日 定例.md', '# 定例\n- 予算の確認\n- 展示会の準備\n- 次回は 1 月 9 日（金）');
        if (hasObserver) {
            const t1 = Date.now();
            await waitStatus(pa, (x) => x.unpublished === 4, 20_000);
            console.log(`    FileSystemObserver で ${Math.round((Date.now() - t1) / 1000)} 秒で記録した`);
        } else {
            console.log('    FileSystemObserver が無いので、ボタンで記録する');
            await scanNow(pa);
        }
    }
    const expectedA = skipAlarm ? 2 : 4;

    log('A: ファイルの一覧（画面写真）');
    await pa.goto(a.url('app.html#files'));
    await pa.getByRole('link', { name: '報告書.txt' }).waitFor();
    assert.equal(await pa.getByRole('link', { name: /報告書\.docx/ }).count(), 0, '一時ファイルは一覧に無い');

    log('A: ポップアップから共有に出す');
    const popup = await a.ctx.newPage();
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(a.url('popup.html'));
    await popup.getByRole('button', { name: '共有に出す' }).click();
    await popup.locator('#live', { hasText: '共有フォルダに出しました' }).waitFor();
    assert.match(await popup.locator('#live').textContent(), new RegExp(`${expectedA} 件`));
    st = await status(pa);
    assert.equal(st.unpublished, 0);
    const sharedA = await hook(pa, 'list');
    assert.equal(sharedA.filter((p) => /\/log\/[0-9a-f]{32}\/\d{8}-[0-9a-f]{64}\.json$/.test(p)).length, expectedA);
    assert.ok(!sharedA.some((p) => p.includes('.tmp-') || p.endsWith('.crswap')), '一時名が残っていない');
    await popup.close();

    // ---------------- B: 参加して取り込む（まず記録だけが届く） ----------------
    log('B: はじめの設定でチームに参加する（Drive が目印と記録だけ先に運んだ）');
    const dumpA = await hook(pa, 'dump');
    const isHist = (p) => p.startsWith('.microgit-history/');
    const firstWave = dumpA.filter((f) => f.path.endsWith('team.json') || f.path.includes('/log/'));
    let pb = await setup(b, '佐藤のデスクトップ', 'shared', { beforeTeam: (p) => hook(p, 'load', firstWave) });
    await pb.getByText('営業部 2026 年度').waitFor();
    await pb.getByRole('button', { name: 'このチームに参加する' }).click();
    await pb.getByRole('heading', { name: '完了' }).waitFor();

    log('B: 取り込む → チャンクがまだなので同期待ち（保留）');
    await pb.goto(b.url('app.html#share'));
    await pb.getByRole('heading', { name: 'チームとの共有' }).waitFor();
    await waitStatus(pb, (x) => x.incoming > 0, 15_000);
    await clickStatus(pb, '共有から取り込む');
    assert.match(await lastToast(pb, /同期待ち/), new RegExp(`${expectedA} 件は同期待ち`));
    st = await status(pb);
    assert.equal(st.lastFetch.imported, 0);
    assert.equal(st.lastFetch.pending.length, expectedA);

    log('B: 残り（チャンクと文書の本文）が届いた → 取り込める。本文は B の保存にしない');
    await hook(pb, 'load', dumpA.filter((f) => !firstWave.includes(f)));
    await clearToasts(pb);
    await clickStatus(pb, '共有から取り込む');
    assert.match(await lastToast(pb, /取り込みました/), new RegExp(`${expectedA} 件を取り込みました`));
    await clearToasts(pb);
    assert.match(await scanNow(pb), /変更はありませんでした/);
    st = await status(pb);
    assert.equal(st.unpublished, 0, 'Drive が運んだ本文を自分の記録にしていない');

    log('B: A の前の版に戻す → 元に戻す');
    await pb.goto(b.url(`app.html#file/${encodeURIComponent('報告書.txt')}`));
    await pb.getByRole('heading', { name: '報告書.txt' }).waitFor();
    const rows = pb.locator('table.versions tbody tr');
    assert.equal(await rows.count(), 2);
    await rows.nth(1).getByRole('button', { name: 'この版に戻す' }).click();
    await pb.getByRole('dialog').getByRole('button', { name: 'この版に戻す' }).click();
    await lastToast(pb, /戻しました/);
    assert.equal(await hook(pb, 'readText', '報告書.txt'), V1);
    await pb.locator('#toasts').getByRole('button', { name: '元に戻す' }).click();
    await lastToast(pb, /元に戻しました/);
    assert.equal(await hook(pb, 'readText', '報告書.txt'), V2);

    log('B: 編集して共有に出す');
    await hook(pb, 'writeText', '報告書.txt', V3);
    await pb.goto(b.url('app.html#files'));
    await clearToasts(pb);
    assert.match(await scanNow(pb), /記録しました/);
    await clickStatus(pb, '共有に出す');
    await lastToast(pb, /共有に出しました/);

    // ---------------- A: B の版を取り込み、系列が 2 つ並ぶ ----------------
    log('A: B の記録を取り込み、2 つの系列が並ぶ');
    const dumpB = await hook(pb, 'dump');
    await hook(pa, 'load', dumpB.filter((f) => isHist(f.path)));
    await pa.goto(a.url('app.html#share'));
    await clickStatus(pa, '共有から取り込む');
    await lastToast(pa, /取り込みました/);
    await hook(pa, 'load', dumpB.filter((f) => f.path === '報告書.txt')); // Drive が本文を運んだ
    await clearToasts(pa);
    assert.match(await scanNow(pa), /変更はありませんでした/);
    await pa.goto(a.url(`app.html#file/${encodeURIComponent('報告書.txt')}`));
    await pa.getByRole('heading', { name: '報告書.txt' }).waitFor();
    const legend = await pa.locator('.legend li').allTextContents();
    assert.deepEqual(legend.sort(), ['佐藤のデスクトップ', '山田のノート PC（この PC）'].sort());
    await clearToasts(pa);
    await pa.screenshot({ path: path.join(SHOTS, '2-timeline.png') });

    log('A: 違いを見る（画面写真）');
    const top = pa.locator('table.versions tbody tr').first();
    await top.getByRole('button', { name: '前の版との違い' }).click();
    await pa.locator('.diff-lines').waitFor();
    assert.ok(await pa.locator('.diff-lines .add').count() > 0);
    await pa.locator('.diff').scrollIntoViewIfNeeded();
    await pa.evaluate(() => window.scrollTo(0, document.querySelector('.diff').offsetTop - 140));
    await clearToasts(pa);
    await pa.screenshot({ path: path.join(SHOTS, '3-diff.png') });

    log('A: ファイルの一覧と共有の画面（画面写真）');
    await pa.goto(a.url('app.html#files'));
    await pa.getByRole('link', { name: '報告書.txt' }).waitFor();
    await clearToasts(pa);
    await pa.screenshot({ path: path.join(SHOTS, '1-files.png') });

    log('A: ポップアップ（画面写真。履歴の画面に重ねて 1280x800 にする）');
    await hook(pa, 'writeText', '見積書.csv', '品名,数量,単価\nノート PC,4,150000\nモニター,4,30000');
    await clearToasts(pa);
    await scanNow(pa);
    await clearToasts(pa);
    const pop2 = await a.ctx.newPage();
    await pop2.setViewportSize({ width: 380, height: 340 });
    await pop2.goto(a.url('popup.html'));
    await pop2.getByRole('button', { name: '共有に出す' }).waitFor();
    await pop2.waitForTimeout(300);
    const popPng = (await pop2.locator('body').screenshot()).toString('base64');
    const bgPng = (await pa.screenshot()).toString('base64');
    await pop2.close();
    const comp = await a.ctx.newPage();
    await comp.setViewportSize({ width: 1280, height: 800 });
    await comp.setContent(`<body style="margin:0"><img src="data:image/png;base64,${bgPng}" style="position:absolute;inset:0;filter:brightness(0.75)">
      <img src="data:image/png;base64,${popPng}" style="position:absolute;top:12px;right:24px;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.35)"></body>`);
    await comp.screenshot({ path: path.join(SHOTS, '4-popup.png') });
    await comp.close();

    // ---------------- チームの目印が違うフォルダには書かない ----------------
    log('A: 目印が別のチームに書き換わったら、共有に出すのを断る');
    const team = JSON.parse(await hook(pa, 'readText', '.microgit-history/team.json'));
    await hook(pa, 'writeText', '.microgit-history/team.json', JSON.stringify({ ...team, teamId: 'f'.repeat(32), name: '別のチーム' }));
    const before = (await hook(pa, 'list')).length;
    await pa.reload();
    await pa.getByRole('heading', { name: 'ファイルと履歴' }).waitFor();
    await pa.evaluate(() => chrome.runtime.sendMessage({ type: 'vereve-op', op: 'publish' })).then((r) => {
        assert.equal(r.ok, false);
        assert.equal(r.code, 'team-mismatch');
    });
    assert.equal((await hook(pa, 'list')).length, before, '何も書いていない');
    await pa.locator('#statusbar .alert', { hasText: '別のチーム' }).waitFor();
    await hook(pa, 'writeText', '.microgit-history/team.json', JSON.stringify(team));

    log('A: 設定の画面（オプションの入口 options.html から移る。ストレージの使用量と、改名の診断が出る）');
    await pa.goto(a.url('options.html'));
    await pa.waitForURL(/app\.html#settings$/);
    await pa.getByText(/この PC の履歴が使っている容量/).waitFor();
    // OPFS では move() が使える（実測）。写しで代えたなら、ここに回数が出る
    await pa.locator('#diag-rename', { hasText: '改名（move）が使えました' }).waitFor();

    log('暗い表示でも崩れない（画面写真は撮らない。読めることだけ確かめる）');
    await pa.emulateMedia({ colorScheme: 'dark' });
    await pa.goto(a.url('app.html#files'));
    const bg = await pa.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(bg, 'rgb(31, 31, 31)');

    const unexpected = errors.filter((e) => !/Failed to load resource/.test(e));
    assert.deepEqual(unexpected, [], 'ページと Service Worker にエラーが出ていない');
    console.log(`\nE2E: OK（${step} 段階）。画面写真: ${path.relative(ROOT, SHOTS)}/`);
} catch (e) {
    console.error('\nE2E: 失敗', e);
    if (errors.length) { console.error('ページのエラー:', errors); }
    for (const [d, n] of [[a, 'A'], [b, 'B']]) {
        for (const [i, p] of d.ctx.pages().entries()) {
            await p.screenshot({ path: path.join(TMP, `fail-${n}-${i}.png`) }).catch(() => undefined);
        }
    }
    process.exitCode = 1;
} finally {
    await a.ctx.close();
    await b.ctx.close();
}

// ストアに出す組み立て（dist/。試験用の仕掛けなし）も、Chrome が読み込めて、ポップアップが出ること
if (!process.exitCode && fs.existsSync(path.join(ROOT, 'dist/manifest.json'))) {
    log('ストア用の組み立て（dist/）を読み込み、ポップアップが出て、試験用の仕掛けが無いことを確かめる');
    const dir = path.join(ROOT, 'dist');
    const ctx = await chromium.launchPersistentContext(path.join(TMP, 'store'), {
        channel: 'chromium', headless: !headed, locale: 'ja-JP', args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, '--lang=ja'],
    });
    try {
        let [sw] = ctx.serviceWorkers();
        if (!sw) { sw = await ctx.waitForEvent('serviceworker'); }
        const p = await ctx.newPage();
        const pe = [];
        p.on('pageerror', (e) => pe.push(e.message));
        await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
        await p.getByRole('button', { name: 'はじめの設定をする' }).waitFor();
        assert.equal(await p.evaluate(() => typeof globalThis.__vereveTest), 'undefined');
        const m = await p.evaluate(() => chrome.runtime.getManifest());
        assert.deepEqual([...m.permissions].sort(), ['alarms', 'storage', 'unlimitedStorage']);
        // 名前はブラウザの表示言語で決まる（ヘッドレスでは --lang が効かず英語になることがある）
        assert.ok(['verEve フォルダ履歴', 'verEve Folder History'].includes(await p.evaluate(() => chrome.i18n.getMessage('extName'))));
        assert.deepEqual(pe, []);
        console.log('    OK');
    } catch (e) {
        console.error('ストア用の組み立ての確認: 失敗', e);
        process.exitCode = 1;
    } finally {
        await ctx.close();
    }
}
