/**
 * 画面（ポップアップ・履歴の画面）と Service Worker の間の約束。
 *
 * なぜ書き込みの操作を Service Worker で走らせるか: ポップアップは、利用者が外をクリックすると閉じて、
 * 途中の処理ごと消える。Service Worker なら閉じても続く。読むだけの問い合わせ（一覧・版の中身）は、
 * 大きいデータをメッセージで運ばないよう、ページが IndexedDB と OPFS を直接読む。
 *
 * 同じ PC の中の同時実行は、Engine の中で Web Locks（runtime.ts の LOCK_NAME）が 1 つずつにする。
 */
import { EngineError, type FetchResult, type PublishResult, type ScanResult } from '../core/engine.js';
import { getEngine, openFolder } from './runtime.js';

export type OpName = 'scan' | 'publish' | 'fetch' | 'restore' | 'createTeam' | 'joinTeam' | 'checkWritable' | 'setDeviceName' | 'resetDevice' | 'refresh';

export interface OpRequest { type: 'vereve-op'; op: OpName; args?: Record<string, unknown> }
export type OpResponse = { ok: true; result: unknown } | { ok: false; code: string; message: string };

export interface Status {
    /** setup: はじめの設定が要る / permission: 許可が要る / team: チームの問題 / error: その他の失敗 / ok */
    state: 'setup' | 'permission' | 'team' | 'error' | 'ok';
    message: string;
    deviceName: string | null;
    folderName: string | null;
    teamName: string | null;
    unpublished: number;
    incoming: number;
    lastScanAt: string | null;
    lastScan: Pick<ScanResult, 'record' | 'tooLarge' | 'deferred' | 'unreadable' | 'files' | 'warning'> & { changes: number; adopted: number } | null;
    lastPublish: (PublishResult & { at: string }) | null;
    lastFetch: (FetchResult & { at: string }) | null;
    busy: OpName | null;
    updatedAt: string;
}

export const EMPTY_STATUS: Status = {
    state: 'setup', message: 'はじめの設定をしてください。', deviceName: null, folderName: null, teamName: null,
    unpublished: 0, incoming: 0, lastScanAt: null, lastScan: null, lastPublish: null, lastFetch: null, busy: null, updatedAt: '',
};

export async function readStatus(): Promise<Status> {
    const got = await chrome.storage.local.get('status');
    return { ...EMPTY_STATUS, ...(got.status as Partial<Status> | undefined) };
}

async function patchStatus(p: Partial<Status>): Promise<Status> {
    const s = { ...(await readStatus()), ...p, updatedAt: new Date().toISOString() };
    await chrome.storage.local.set({ status: s });
    return s;
}

/** バッジ（ツールバーのアイコンの右下）: 許可が要れば「!」、まだ共有していない記録があればその数 */
export async function updateBadge(s: Status): Promise<void> {
    if (!chrome.action?.setBadgeText) { return; }
    let text = '';
    let color = '#1a73e8';
    let title = 'verEve Folder History';
    if (s.state === 'permission' || s.state === 'team' || s.state === 'error') {
        text = '!';
        color = '#c5221f';
        title = `verEve: ${s.message}`;
    } else if (s.state === 'setup') {
        text = '';
    } else if (s.unpublished > 0) {
        text = s.unpublished > 99 ? '99+' : String(s.unpublished);
        title = `verEve: まだ共有していない記録が ${s.unpublished} 件あります`;
    }
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setTitle({ title });
}

/** 今の状態を数え直して保存し、バッジを直す。重い処理（フォルダを歩く）はしない */
export async function refreshStatus(extra: Partial<Status> = {}, peek = false): Promise<Status> {
    const engine = await getEngine();
    const p: Partial<Status> = { ...extra };
    try {
        const dev = await engine.deviceOrNull();
        p.deviceName = dev?.name ?? null;
        const team = await engine.myTeam();
        p.teamName = team?.name ?? null;
        p.unpublished = await engine.unpublishedCount();
        const { handle } = await openFolder();
        p.folderName = handle.name;
        if (!dev) {
            p.state = 'setup'; p.message = 'はじめの設定をしてください。';
        } else if (!team) {
            p.state = 'ok'; p.message = '記録しています（チームにはまだ参加していません）。';
        } else {
            const ts = await engine.teamStatus();
            if (ts.state === 'match') {
                p.state = 'ok';
                p.message = ts.warnings[0] ?? '記録しています。';
            } else {
                p.state = 'team';
                p.message = ts.state === 'mismatch' ? `選んだフォルダは別のチーム（「${ts.folderTeam?.name}」）のものです。`
                    : ts.state === 'unsupported' ? 'フォルダの履歴が新しい形式です。拡張機能を更新してください。'
                        : ts.state === 'none' ? '共有フォルダにチームの目印が見つかりません（同期の途中か、消された可能性）。'
                            : ts.state === 'invalid' ? `共有フォルダの目印が壊れています（${ts.warnings.join('、')}）。`
                                : 'まだチームに参加していません。';
            }
            if (peek && ts.state === 'match') { p.incoming = await engine.peekIncoming(); }
        }
    } catch (e) {
        const err = e as EngineError;
        if (err.code === 'no-folder' || err.code === 'no-device') {
            p.state = 'setup'; p.message = 'はじめの設定をしてください。';
        } else if (err.code === 'permission') {
            p.state = 'permission'; p.message = err.message;
        } else {
            p.state = 'error'; p.message = err.message || String(e);
        }
    }
    const s = await patchStatus(p);
    await updateBadge(s);
    return s;
}

/** 操作を 1 つ走らせる。Service Worker からも、権限の都合でページからも呼ぶ */
export async function runOp(op: OpName, args: Record<string, unknown> = {}): Promise<unknown> {
    const engine = await getEngine();
    // 「数え直す」だけ（refresh）は作業中の印を付けない（ポップアップを開くたびに「作業中」と出さないため）
    if (op === 'refresh') { return refreshStatus({}, true); }
    await patchStatus({ busy: op });
    try {
        switch (op) {
            case 'scan': {
                const r = await engine.scan();
                await refreshStatus({
                    lastScanAt: new Date().toISOString(),
                    lastScan: {
                        record: r.record, changes: r.changes.length, adopted: r.adopted.length, tooLarge: r.tooLarge.slice(0, 20),
                        deferred: r.deferred.slice(0, 20), unreadable: r.unreadable.slice(0, 20), files: r.files, warning: r.warning,
                    },
                }, Boolean(args.peek));
                return r;
            }
            case 'publish': {
                const r = await engine.publish();
                await refreshStatus({ lastPublish: { ...r, at: new Date().toISOString() } });
                return r;
            }
            case 'fetch': {
                const r = await engine.fetch();
                await refreshStatus({ lastFetch: { ...r, at: new Date().toISOString() } }, true);
                return r;
            }
            case 'restore': {
                const r = await engine.restore(String(args.path), (args.file as string | null) ?? null, (args.record as string | null) ?? null);
                await refreshStatus();
                return r;
            }
            case 'createTeam': { const r = await engine.createTeam(String(args.name ?? '')); await refreshStatus({}, true); return r; }
            case 'joinTeam': { const r = await engine.joinTeam(); await refreshStatus({}, true); return r; }
            case 'checkWritable': { await engine.checkWritable(); return true; }
            case 'setDeviceName': { const r = await engine.ensureDevice(String(args.name ?? '')); await refreshStatus(); return r; }
            case 'resetDevice': { const r = await engine.resetDeviceId(); await refreshStatus(); return r; }
        }
        throw new Error(`知らない操作: ${String(op)}`);
    } catch (e) {
        await refreshStatus();
        throw e;
    } finally {
        await patchStatus({ busy: null });
    }
}

export function toResponse(e: unknown): OpResponse {
    if (e instanceof EngineError) { return { ok: false, code: e.code, message: e.message }; }
    const err = e as { name?: string; message?: string };
    if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        return { ok: false, code: 'permission', message: 'フォルダを使う許可がありません。「許可する」を押してください。' };
    }
    return { ok: false, code: 'error', message: err?.message ?? String(e) };
}
