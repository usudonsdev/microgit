/**
 * 拡張機能の裏方（service worker）。
 *   - Drive の画面のボタン（content.ts）から「このファイルを開く」を受け、拡張機能の画面を新しいタブで開く
 *   - ツールバーのアイコンを押したとき、今のタブの URL にファイルの ID があればそれを、無ければ入口の画面を開く
 * ファイルの中身には触らない（中身を読むのは app.html の画面だけ）。
 */
import { fileIdFromUrl, validFileId } from './core/driveurl.ts';

function openApp(id?: string): void {
    void chrome.tabs.create({ url: chrome.runtime.getURL(id ? `app.html?id=${encodeURIComponent(id)}` : 'app.html') });
}

chrome.runtime.onMessage.addListener((msg: unknown, sender) => {
    // 受けるのは、この拡張機能の content script からの「開く」だけ
    if (sender.id !== chrome.runtime.id || !sender.tab) { return; }
    const m = msg as { type?: string; id?: string };
    if (m?.type === 'open' && validFileId(m.id)) { openApp(m.id); }
});

chrome.action.onClicked.addListener((tab) => {
    const id = tab.url ? fileIdFromUrl(tab.url) : null;
    openApp(id ?? undefined);
});
