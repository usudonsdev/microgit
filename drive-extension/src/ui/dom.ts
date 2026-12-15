/**
 * 画面を作る小さな道具。innerHTML を使わない（ファイル名・他の人の名前など外から来た文字を、HTML として解釈させないため）。
 */
type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | ((ev: Event) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) { continue; }
        if (typeof v === 'function') { el.addEventListener(k.replace(/^on/, ''), v); continue; }
        if (k === 'className') { el.className = String(v); continue; }
        if (v === true) { el.setAttribute(k, ''); continue; }
        el.setAttribute(k, String(v));
    }
    for (const c of children.flat()) {
        if (c === null || c === undefined || c === false) { continue; }
        el.append(c instanceof Node ? c : String(c));
    }
    return el;
}

export function clear(el: Element): void {
    while (el.firstChild) { el.firstChild.remove(); }
}

export function formatTime(iso: string | null | undefined): string {
    if (!iso) { return '—'; }
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) { return '—'; }
    return d.toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatAgo(iso: string | null | undefined): string {
    if (!iso) { return 'まだ'; }
    const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) { return 'たった今'; }
    if (s < 3600) { return `${Math.floor(s / 60)} 分前`; }
    if (s < 86400) { return `${Math.floor(s / 3600)} 時間前`; }
    return formatTime(iso);
}

export function formatSize(n: number | undefined): string {
    if (n === undefined) { return '—'; }
    if (n < 1024) { return `${n} バイト`; }
    if (n < 1024 * 1024) { return `${(n / 1024).toFixed(1)} KB`; }
    if (n < 1024 * 1024 * 1024) { return `${(n / 1024 / 1024).toFixed(1)} MB`; }
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 画面の下に短い知らせを出す。action を渡すとボタン（例:「元に戻す」）を付ける */
export function toast(message: string, kind: 'info' | 'error' = 'info', action?: { label: string; run: () => void }): void {
    let box = document.getElementById('toasts');
    if (!box) {
        box = h('div', { id: 'toasts', 'aria-live': 'polite', role: 'status' });
        document.body.append(box);
    }
    const item = h('div', { className: `toast toast-${kind}` }, h('span', {}, message));
    if (action) {
        item.append(h('button', { type: 'button', className: 'link', onclick: () => { item.remove(); action.run(); } }, action.label));
    }
    item.append(h('button', { type: 'button', className: 'close', 'aria-label': '閉じる', onclick: () => item.remove() }, '×'));
    box.append(item);
    setTimeout(() => item.remove(), action ? 20_000 : 8000);
}

/** 色を系列（端末）ごとに決める（同じ端末は同じ色）。色だけに頼らず名前も必ず出す */
const LANE_COLORS = ['#1a73e8', '#188038', '#a142f4', '#e37400', '#d01884', '#129eaf', '#795548', '#5f6368'];
export function laneColor(device: string, own: boolean): string {
    if (own) { return LANE_COLORS[0]; }
    let x = 0;
    for (let i = 0; i < device.length; i++) { x = (x * 31 + device.charCodeAt(i)) >>> 0; }
    return LANE_COLORS[1 + (x % (LANE_COLORS.length - 1))];
}
