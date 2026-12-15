/**
 * 履歴の画面（拡張機能のページ app.html）。# のあとで画面を切り替える:
 *   #setup はじめの設定 / #files ファイル一覧 / #file/<パス> ファイルの版 / #share 共有 / #settings 設定 / #grant 許可
 *
 * このページが開いている間は、FileSystemObserver（Chrome にあれば）でフォルダの変化を受け、すぐに確認を頼む。
 * なぜページだけか: FileSystemObserver は Service Worker には無い（2026-12-15 に Chrome 158 で実測）。
 */
import type { FetchResult, PublishResult } from './core/engine.js';
import { HISTORY_DIR } from './core/model.js';
import { loadFolderHandle } from './platform/idbmeta.js';
import { readStatus, type Status } from './platform/ops.js';
import { callOp, errorMessage, requestFolderPermission } from './ui/client.js';
import { clear, formatAgo, h, toast } from './ui/dom.js';
import { renderFile, renderFiles } from './ui/files.js';
import { renderSettings } from './ui/settings.js';
import { renderSetup } from './ui/setup.js';
import { renderShare } from './ui/share.js';

const main = document.getElementById('main')!;
const statusBar = document.getElementById('statusbar')!;
const nav = document.getElementById('nav')!;

function go(hash: string): void {
    if (location.hash === `#${hash}`) { void route(); } else { location.hash = hash; }
}

async function route(): Promise<void> {
    const hash = decodeURIComponent(location.hash.slice(1)) || 'files';
    clear(main);
    for (const a of nav.querySelectorAll('a')) {
        const target = a.getAttribute('href')!.slice(1);
        a.toggleAttribute('aria-current', hash === target || (target === 'files' && hash.startsWith('file/')));
    }
    try {
        const st = await readStatus();
        if (st.state === 'setup' && hash !== 'setup' && hash !== 'settings') { renderSetup(main, go); return; }
        if (hash === 'setup') { renderSetup(main, go); }
        else if (hash === 'grant') { renderGrant(); }
        else if (hash === 'share') { await renderShare(main, () => void route()); }
        else if (hash === 'settings') { await renderSettings(main, go); }
        else if (hash.startsWith('file/')) { await renderFile(main, hash.slice(5), go); }
        else { await renderFiles(main, go); }
    } catch (e) {
        main.append(h('p', { className: 'alert' }, errorMessage(e)));
    }
    document.title = `${main.querySelector('h1')?.textContent ?? '履歴'} - verEve フォルダ履歴`;
}

function renderGrant(): void {
    main.append(
        h('h1', {}, 'フォルダへのアクセスの許可'),
        h('p', {}, 'Chrome を起動し直したときなどに、選んだフォルダを使う許可が切れることがあります。下のボタンを押して、許可してください。許可するまで、保存の記録は止まっています。'),
        h('div', { className: 'actions' }, h('button', {
            type: 'button', className: 'primary', onclick: async () => {
                if (await requestFolderPermission()) {
                    toast('許可しました。記録を再開します。');
                    await callOp('scan', { peek: true }).catch(() => undefined);
                    go('files');
                } else {
                    toast('許可されませんでした。フォルダが移動・削除されていたら、設定から選び直してください。', 'error');
                }
            },
        }, '許可する')),
    );
}

function renderStatus(s: Status): void {
    clear(statusBar);
    const busy = s.busy !== null;
    const canShare = s.state === 'ok' && s.teamName !== null;
    const run = (_label: string, fn: () => Promise<string>) => async () => {
        try { toast(await fn()); } catch (e) { toast(errorMessage(e), 'error'); }
        void route();
    };
    statusBar.append(
        h('div', { className: 'status-facts' },
            h('span', {}, 'フォルダ: ', h('strong', {}, s.folderName ?? '—')),
            h('span', {}, 'チーム: ', h('strong', {}, s.teamName ?? '未参加')),
            h('span', {}, '最後の確認: ', formatAgo(s.lastScanAt)),
            h('span', {}, 'まだ共有していない記録: ', h('strong', {}, String(s.unpublished)), ' 件'),
            h('span', {}, 'チームの新しい記録: ', h('strong', {}, String(s.incoming)), ' 件'),
            busy ? h('span', { className: 'busy' }, '作業中…') : null,
        ),
        h('div', { className: 'status-actions' },
            s.state === 'permission' ? h('button', { type: 'button', className: 'primary', onclick: () => go('grant') }, '許可する') : null,
            h('button', { type: 'button', disabled: busy || s.state === 'setup' || s.state === 'permission', onclick: run('確認', async () => { const r = await callOp<{ record: string | null }>('scan', { peek: true }); return r.record ? '変更を記録しました。' : '変更はありませんでした。'; }) }, '今すぐ確認'),
            h('button', { type: 'button', disabled: busy || !canShare || s.unpublished === 0, onclick: run('共有', async () => { const r = await callOp<PublishResult>('publish'); return r.published ? `${r.published} 件を共有に出しました。` : '共有に出す記録はありませんでした。'; }) }, '共有に出す'),
            h('button', { type: 'button', disabled: busy || !canShare, onclick: run('取り込み', async () => { const r = await callOp<FetchResult>('fetch'); return r.imported ? `${r.imported} 件を取り込みました。` + (r.pending.length ? `${r.pending.length} 件は同期待ちです。` : '') : r.pending.length ? `${r.pending.length} 件は同期待ちです。Drive の同期が終わってから、もう一度押してください。` : '新しく取り込む記録はありませんでした。'; }) }, '共有から取り込む'),
        ),
    );
    if (s.state !== 'ok' && s.state !== 'setup') {
        statusBar.append(h('p', { className: 'alert', role: 'alert' }, s.message));
    }
}

/** ページが開いている間、フォルダの変化を見張る（あれば）。変化が落ち着いてから 3 秒後に確認を頼む */
let observer: FileSystemObserver | null = null;
async function watchFolder(): Promise<void> {
    if (typeof FileSystemObserver === 'undefined' || observer) { return; }
    const handle = await loadFolderHandle();
    if (!handle || (await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') { return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        observer = new FileSystemObserver((records) => {
            // 履歴のフォルダの中の変化（共有に出す・Drive が運んだ記録）は、保存ではないので見ない
            if (records.every((r) => r.relativePathComponents[0] === HISTORY_DIR)) { return; }
            clearTimeout(timer);
            timer = setTimeout(() => { void callOp('scan', { peek: true }).catch(() => undefined); }, 3000);
        });
        await observer.observe(handle, { recursive: true });
    } catch {
        observer = null; // 対応していないフォルダ（ネットワーク上など）なら、alarms の確認だけで動く
    }
}

let lastState: Status['state'] | null = null;
chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local' || !c.status) { return; }
    void readStatus().then((s) => {
        renderStatus(s);
        if (lastState === 'setup' && s.state !== 'setup') { void watchFolder(); }
        lastState = s.state;
    });
});

window.addEventListener('hashchange', () => void route());
void (async () => {
    const s = await readStatus();
    lastState = s.state;
    renderStatus(s);
    await route();
    await callOp('refresh').catch(() => undefined);
    void watchFolder();
})();
