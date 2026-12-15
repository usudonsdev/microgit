/**
 * ブラウザの上で Engine を組み立てる（ページと Service Worker で共通）。
 * ローカルの保存場所は OPFS（navigator.storage.getDirectory()）の中の「vereve」フォルダ。
 *
 * なぜ OPFS か: 共有フォルダの外（設計 §2）で、拡張機能だけが読み書きでき、大きいバイト列を速く置ける。
 * unlimitedStorage の権限があるので、容量の上限はディスクの空きまで（chrome.storage や IndexedDB に
 * チャンクを入れるより速く、構造も共有フォルダと同じ chunks/hh/hash にできる）。
 */
import { DEFAULT_SETTINGS, Engine, EngineError, type Settings } from '../core/engine.js';
import { HandleVfs } from './handlevfs.js';
import { IdbMeta, loadFolderHandle, saveFolderHandle } from './idbmeta.js';

export const LOCK_NAME = 'vereve-engine';

let engine: Engine | null = null;
let lastBeat = 0;

export async function getSettings(): Promise<Settings> {
    const got = await chrome.storage.local.get('settings');
    const s = (got.settings ?? {}) as Partial<Settings>;
    return {
        excludes: Array.isArray(s.excludes) ? s.excludes.filter((x) => typeof x === 'string') : DEFAULT_SETTINGS.excludes,
        maxFileMB: typeof s.maxFileMB === 'number' && s.maxFileMB > 0 ? s.maxFileMB : DEFAULT_SETTINGS.maxFileMB,
        intervalMin: typeof s.intervalMin === 'number' && s.intervalMin >= 0.5 ? s.intervalMin : DEFAULT_SETTINGS.intervalMin,
    };
}

export async function saveSettings(s: Settings): Promise<void> {
    await chrome.storage.local.set({ settings: s });
}

/**
 * 共有フォルダを開く。権限が無ければ 'permission' の EngineError。
 * 罠: Service Worker の中では requestPermission を呼べない（利用者の操作が要る）。queryPermission だけを見て、
 * granted でなければ画面（ポップアップ・履歴の画面）で許可してもらう。
 */
export async function openFolder(): Promise<{ handle: FileSystemDirectoryHandle; vfs: HandleVfs }> {
    const handle = await loadFolderHandle();
    if (!handle) { throw new EngineError('no-folder', 'まだフォルダを選んでいません。はじめの設定をしてください。'); }
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
        throw new EngineError('permission', `フォルダ「${handle.name}」を使う許可が切れています。「許可する」を押してください。`);
    }
    return { handle, vfs: new HandleVfs(handle) };
}

async function localRoot(): Promise<FileSystemDirectoryHandle> {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle('vereve', { create: true });
}

export async function getEngine(): Promise<Engine> {
    if (engine) { return engine; }
    const local = new HandleVfs(await localRoot());
    engine = new Engine({
        meta: new IdbMeta(),
        local,
        // 操作のたびに新しい HandleVfs を作る（フォルダのハンドルのキャッシュを古いまま使わないため）
        folder: async () => (await openFolder()).vfs,
        settings: getSettings,
        lock: <T>(fn: () => Promise<T>) => navigator.locks.request(LOCK_NAME, fn) as Promise<T>,
        heartbeat: () => {
            // Service Worker は 30 秒何もしないと止められる。拡張機能の API を呼ぶと延びる（Chrome 110 以降）
            const now = Date.now();
            if (now - lastBeat > 10_000 && typeof chrome !== 'undefined' && chrome.runtime?.getPlatformInfo) {
                lastBeat = now;
                void chrome.runtime.getPlatformInfo();
            }
        },
    });
    return engine;
}

/** 全部消す（履歴・索引・端末・フォルダの選択・設定）。共有フォルダには触らない */
export async function clearEverything(): Promise<void> {
    const e = await getEngine();
    await e.clearLocal();
    await saveFolderHandle(null);
    const root = await navigator.storage.getDirectory();
    await root.removeEntry('vereve', { recursive: true }).catch(() => undefined);
    engine = null;
    await chrome.storage.local.clear();
}
