/**
 * ツールバーのアイコンを押すと出る小さな画面。今の状態と、よく使う 3 つの操作（共有に出す・取り込む・履歴を見る）。
 */
import { callOp, errorMessage, requestFolderPermission } from './ui/client.js';
import { clear, formatAgo, h } from './ui/dom.js';
import { readStatus, type Status } from './platform/ops.js';
import type { FetchResult, PublishResult } from './core/engine.js';

const root = document.getElementById('app')!;
const live = document.getElementById('live')!;

function openApp(hash: string): void {
    void chrome.tabs.create({ url: chrome.runtime.getURL(`app.html#${hash}`) });
    window.close();
}

function say(msg: string): void { live.textContent = msg; }

async function run(label: string, fn: () => Promise<string>): Promise<void> {
    say(`${label}…`);
    try { say(await fn()); } catch (e) { say(errorMessage(e)); }
    await render(await readStatus());
}

function publishMessage(r: PublishResult): string {
    return r.published ? `${r.published} 件の記録を共有フォルダに出しました。Drive の同期が終わると、チームの人が取り込めます。` : '共有に出す記録はありませんでした。';
}

function fetchMessage(r: FetchResult): string {
    const parts = [r.imported ? `${r.imported} 件を取り込みました。` : '新しく取り込む記録はありませんでした。'];
    if (r.pending.length) { parts.push(`${r.pending.length} 件は同期待ちです。Drive の同期が終わってから、もう一度押してください。`); }
    return parts.join('');
}

async function render(s: Status): Promise<void> {
    clear(root);
    const busy = s.busy !== null;
    if (s.state === 'setup') {
        root.append(
            h('p', {}, '選んだフォルダを約 1 分ごとに確かめ、変わったファイルの版を、この PC に残します。はじめに、記録するフォルダを選んでください。'),
            h('button', { type: 'button', className: 'primary', onclick: () => openApp('setup') }, 'はじめの設定をする'),
        );
        return;
    }
    root.append(h('dl', { className: 'facts' },
        h('dt', {}, 'フォルダ'), h('dd', {}, s.folderName ?? '—'),
        h('dt', {}, 'チーム'), h('dd', {}, s.teamName ?? 'まだ参加していません'),
        h('dt', {}, '最後の確認'), h('dd', {}, formatAgo(s.lastScanAt)),
    ));
    if (s.state !== 'ok') {
        root.append(h('p', { className: 'alert', role: 'alert' }, s.message));
    }
    if (s.state === 'permission') {
        root.append(h('button', {
            type: 'button', className: 'primary', onclick: async () => {
                // ポップアップの中で許可を頼む。だめなら履歴の画面を開いて、そこで頼む
                if (await requestFolderPermission()) { await run('確認しています', async () => { await callOp('scan'); return '許可しました。記録を再開します。'; }); } else { openApp('grant'); }
            },
        }, 'フォルダへのアクセスを許可する'));
    }
    root.append(h('div', { className: 'counts' },
        h('div', { className: 'count' }, h('strong', {}, String(s.unpublished)), h('span', {}, 'まだ共有していない記録')),
        h('div', { className: 'count' }, h('strong', {}, String(s.incoming)), h('span', {}, 'チームの新しい記録')),
    ));
    const canShare = s.state === 'ok' && s.teamName !== null;
    root.append(h('div', { className: 'actions' },
        h('button', { type: 'button', className: 'primary', disabled: busy || !canShare || s.unpublished === 0, onclick: () => run('共有に出しています', async () => publishMessage(await callOp<PublishResult>('publish'))) }, '共有に出す'),
        h('button', { type: 'button', disabled: busy || !canShare, onclick: () => run('取り込んでいます', async () => fetchMessage(await callOp<FetchResult>('fetch'))) }, '共有から取り込む'),
        h('button', { type: 'button', disabled: busy || s.state === 'permission', onclick: () => run('確認しています', async () => { const r = await callOp<{ record: string | null }>('scan', { peek: true }); return r.record ? '変更を記録しました。' : '変更はありませんでした。'; }) }, '今すぐ確認'),
        h('button', { type: 'button', onclick: () => openApp('files') }, '履歴を見る'),
    ));
    if (busy) { say('作業中です…'); }
}

chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.status) { void readStatus().then(render); } });
void readStatus().then(render).then(() => callOp('refresh').catch(() => undefined));
