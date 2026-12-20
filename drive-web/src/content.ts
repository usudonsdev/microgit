/**
 * Drive の画面（drive.google.com）と、Office のファイルを開いた Google の編集画面（docs.google.com の rtpof=true）に、
 * 「verEve の履歴」のボタンを 1 つ出す。押すと、拡張機能の画面（app.html?id=<ファイルの ID>）を新しいタブで開く。
 *
 * Drive の画面の作り（クラス名など）には頼らない。頼るのは次の 2 つだけ（Google が画面を変えても壊れにくいように）:
 *   1. URL にファイルの ID がある（プレビュー・編集画面）
 *   2. 一覧で 1 つだけ選ばれている行（aria-selected="true" と data-id を持つ要素。支援技術のための属性なので変わりにくい）
 * どちらでも分からなければボタンを出さない（ツールバーのアイコンからも開ける）。
 * ページの文字（ファイル名など）は読まない。ID だけを拡張機能に渡す。
 * ボタンは Shadow DOM の中に置き、ページの CSS と混ざらないようにする。
 */
import { fileIdFromUrl, validFileId } from './core/driveurl.ts';

function selectedId(): string | null {
    if (location.hostname !== 'drive.google.com') { return null; }
    const sel = document.querySelectorAll('[aria-selected="true"][data-id]');
    if (sel.length !== 1) { return null; }
    const id = sel[0].getAttribute('data-id');
    return validFileId(id) ? id : null;
}

function currentId(): string | null {
    const u = new URL(location.href);
    if (u.hostname === 'docs.google.com' && u.searchParams.get('rtpof') !== 'true') { return null; }
    return fileIdFromUrl(location.href) ?? selectedId();
}

const host = document.createElement('div');
host.setAttribute('data-vereve', '');
const shadow = host.attachShadow({ mode: 'closed' });
const style = document.createElement('style');
style.textContent = `button{position:fixed;right:24px;bottom:24px;z-index:2147483646;display:flex;align-items:center;gap:6px;
  padding:8px 14px;border-radius:999px;border:1px solid #c4c4c8;background:#fff;color:#28272d;font:600 13px system-ui,sans-serif;
  box-shadow:0 2px 8px rgba(0,0,0,.18);cursor:pointer}button:hover{background:#f0f0f2}button:focus-visible{outline:2px solid #1f75cb;outline-offset:2px}
  @media (prefers-color-scheme: dark){button{background:#232128;color:#ececef;border-color:#434248}button:hover{background:#333238}}`;
const btn = document.createElement('button');
btn.type = 'button';
btn.textContent = 'verEve の履歴';
btn.title = 'このファイルの版とブランチを verEve で開く';
btn.setAttribute('data-testid', 'vereve-open');
shadow.append(style, btn);

let shownFor: string | null = null;
btn.addEventListener('click', () => {
    if (!shownFor) { return; }
    void chrome.runtime.sendMessage({ type: 'open', id: shownFor });
});

function update(): void {
    const id = currentId();
    shownFor = id;
    if (id && !host.isConnected) { document.documentElement.append(host); }
    if (!id && host.isConnected) { host.remove(); }
}

// Drive は 1 ページのアプリで、URL と選択はページを読み直さずに変わる。軽い確認を 1 秒ごとと、操作のたびに行う
update();
setInterval(update, 1000);
for (const ev of ['click', 'keyup', 'popstate']) { window.addEventListener(ev, () => setTimeout(update, 50), true); }
