/**
 * 画面から操作を頼む。基本は Service Worker に頼む（ops.ts の冒頭のなぜ）。
 *
 * 権限の逃げ道: Service Worker から見てフォルダの許可が無い（permission）のに、このページでは許可がある場合、
 * このページで同じ操作を走らせる。なぜ: 許可がページと Service Worker で共有されるかは、ローカルのフォルダでは
 * 【未検証】（OPFS では共有されることを実測した。docs/drive-extension-design.md §4.3）。
 */
import { EngineError } from '../core/engine.js';
import { runOp, toResponse, type OpName, type OpResponse } from '../platform/ops.js';
import { loadFolderHandle } from '../platform/idbmeta.js';

export async function callOp<T = unknown>(op: OpName, args: Record<string, unknown> = {}): Promise<T> {
    let res: OpResponse | undefined;
    try {
        res = await chrome.runtime.sendMessage({ type: 'vereve-op', op, args });
    } catch (e) {
        res = { ok: false, code: 'no-worker', message: (e as Error).message };
    }
    if (!res || (!res.ok && (res.code === 'permission' || res.code === 'no-worker'))) {
        const h = await loadFolderHandle();
        if (!res || res.code === 'no-worker' || (h && (await h.queryPermission({ mode: 'readwrite' })) === 'granted')) {
            try {
                return await runOp(op, args) as T;
            } catch (e) {
                res = toResponse(e);
            }
        }
    }
    if (!res.ok) { throw new EngineError(res.code as never, res.message); }
    return res.result as T;
}

/**
 * フォルダの許可を頼む（利用者がボタンを押した直後に呼ぶこと。押した操作が無いと Chrome が断る）。
 * 戻り値は、許可されたかどうか。
 */
export async function requestFolderPermission(): Promise<boolean> {
    const h = await loadFolderHandle();
    if (!h) { return false; }
    try {
        if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') { return true; }
        return (await h.requestPermission({ mode: 'readwrite' })) === 'granted';
    } catch {
        return false;
    }
}

export function errorMessage(e: unknown): string {
    return (e as Error)?.message ?? String(e);
}
