/**
 * Service Worker（拡張機能の裏で動く部分）。
 *
 * - chrome.alarms で決まった間隔ごとに共有フォルダを見て、変わったファイルを記録する（定期の確認。保存のたびではない）
 * - 画面からの操作（共有に出す・取り込む・戻す など）を受けて走らせる（ops.ts）
 * - バッジで「許可が要る」「まだ共有していない数」を知らせる
 *
 * 制限（docs/drive-extension-design.md §6）: Chrome が動いていない間は記録しない。alarms の最小間隔は 30 秒なので、
 * 30 秒より短い間に 2 回保存すると、最後の中身だけが記録される。
 */
import { refreshStatus, runOp, toResponse, type OpRequest, type OpResponse } from './platform/ops.js';
import { getSettings } from './platform/runtime.js';

const ALARM = 'vereve-scan';

async function scheduleAlarm(): Promise<void> {
    const s = await getSettings();
    const period = Math.max(0.5, s.intervalMin);
    const cur = await chrome.alarms.get(ALARM);
    if (!cur || cur.periodInMinutes !== period) {
        await chrome.alarms.create(ALARM, { periodInMinutes: period, delayInMinutes: Math.min(period, 0.5) });
    }
}

let scanning = false;
async function backgroundScan(): Promise<void> {
    if (scanning) { return; }
    scanning = true;
    try {
        // 同時に走らないことは Engine の Web Locks が守る（Service Worker が止められると鍵も外れる）
        await runOp('scan', { peek: true });
    } catch {
        // 失敗は refreshStatus がバッジと状態に出している（許可切れ・フォルダが無い など）
    } finally {
        scanning = false;
    }
}

chrome.runtime.onInstalled.addListener((d) => {
    void scheduleAlarm();
    void refreshStatus();
    if (d.reason === 'install') {
        void chrome.tabs.create({ url: chrome.runtime.getURL('app.html#setup') });
    }
});

chrome.runtime.onStartup.addListener(() => {
    void scheduleAlarm();
    void backgroundScan();
});

chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) { void backgroundScan(); }
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) { void scheduleAlarm(); }
});

chrome.runtime.onMessage.addListener((msg: OpRequest, sender, sendResponse: (r: OpResponse) => void) => {
    // 自分の拡張機能のページからのメッセージだけを受ける（content script を持たないので、他から来ることは無いはず）
    if (sender.id !== chrome.runtime.id || !msg || msg.type !== 'vereve-op') { return false; }
    runOp(msg.op, msg.args ?? {}).then(
        (result) => sendResponse({ ok: true, result }),
        (e) => sendResponse(toResponse(e)),
    );
    return true; // 応答は後で返す
});

// Service Worker が起き直したとき（止められた後）にも、間隔の設定を確かめる。
// 止められた操作の「作業中」の印が残らないよう消す（鍵は Service Worker が止まると外れている）
void scheduleAlarm();
void refreshStatus({ busy: null });
