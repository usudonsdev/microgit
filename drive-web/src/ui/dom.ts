/**
 * DOM を作る小さな道具。文字列から HTML を作らない（innerHTML を使わない。scripts/static-checks.mjs が止める）。
 * ファイル名・コミットの説明・作者の名前は他の人が書いたものなので、必ず文字（textContent）として入れる。
 */

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | EventListener | undefined | null>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) { continue; }
        if (k.startsWith('on') && typeof v === 'function') { el.addEventListener(k.slice(2), v); continue; }
        if (k === 'class') { el.className = String(v); continue; }
        el.setAttribute(k, v === true ? '' : String(v));
    }
    append(el, children);
    return el;
}

const SVG = 'http://www.w3.org/2000/svg';
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...children: Child[]): SVGElementTagNameMap[K] {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) { el.setAttribute(k, String(v)); }
    append(el, children);
    return el;
}

function append(el: Element, children: Child[]): void {
    for (const c of children) {
        if (c === null || c === undefined || c === false) { continue; }
        el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
}

export function clear(el: Element): void {
    while (el.firstChild) { el.firstChild.remove(); }
}

export function formatBytes(n: number): string {
    if (n < 1024) { return `${n} B`; }
    if (n < 1024 * 1024) { return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`; }
    if (n < 1024 * 1024 * 1024) { return `${(n / 1024 / 1024).toFixed(1)} MB`; }
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const DATE = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function formatTime(iso: string): string {
    return DATE.format(new Date(iso));
}

/** 確かめの窓（<dialog>）。true なら「はい」 */
export function confirmDialog(title: string, body: string[], ok: string, danger = false): Promise<boolean> {
    return new Promise((resolve) => {
        const d = h('dialog', { class: 'dlg', 'data-testid': 'confirm' },
            h('h2', {}, title),
            ...body.map((p) => h('p', {}, p)),
            h('div', { class: 'dlg-actions' },
                h('button', { type: 'button', class: 'btn', onclick: () => { d.close(); resolve(false); } }, 'やめる'),
                h('button', { type: 'button', class: danger ? 'btn btn-danger' : 'btn btn-primary', 'data-testid': 'confirm-ok', onclick: () => { d.close(); resolve(true); } }, ok)));
        d.addEventListener('close', () => { d.remove(); resolve(false); });
        document.body.append(d);
        d.showModal();
    });
}

const REL = new Intl.RelativeTimeFormat('ja-JP', { numeric: 'auto' });
/** 「3 日前」のような言い方（GitLab の一覧と同じく、正確な日時は title で出す） */
export function formatRelative(iso: string, now = Date.now()): string {
    const sec = Math.round((Date.parse(iso) - now) / 1000);
    const abs = Math.abs(sec);
    if (abs < 60) { return 'たった今'; }
    if (abs < 3600) { return REL.format(Math.round(sec / 60), 'minute'); }
    if (abs < 86400) { return REL.format(Math.round(sec / 3600), 'hour'); }
    if (abs < 86400 * 30) { return REL.format(Math.round(sec / 86400), 'day'); }
    if (abs < 86400 * 365) { return REL.format(Math.round(sec / 86400 / 30), 'month'); }
    return REL.format(Math.round(sec / 86400 / 365), 'year');
}

/** 時刻の表示: 相対の言い方と、title に正確な日時 */
export function timeAgo(iso: string): HTMLElement {
    return h('time', { datetime: iso, title: formatTime(iso) }, formatRelative(iso));
}

const AVATAR_COLORS = ['#e7e4f2', '#e1f1f5', '#fbe5e1', '#e9f3fc', '#ecf4ee', '#fdf1dd', '#f4f0ff'];
const AVATAR_INK = ['#4f3a92', '#1f5e6d', '#a02e1c', '#1f5a99', '#24663b', '#8f4700', '#5b3c9c'];
/** 名前の頭文字の丸（顔写真は使わない。Drive の表示名だけを持つため） */
export function avatar(name: string, size = 24): HTMLElement {
    let n = 0;
    for (const ch of name) { n = (n * 31 + ch.codePointAt(0)!) >>> 0; }
    const i = n % AVATAR_COLORS.length;
    return h('span', {
        class: 'avatar', 'aria-hidden': 'true',
        style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px;background:${AVATAR_COLORS[i]};color:${AVATAR_INK[i]}`,
    }, [...name.trim()][0] ?? '?');
}

export interface FormField {
    name: string;
    label: string;
    type: 'text' | 'select' | 'file';
    value?: string;
    options?: { value: string; label: string }[];
    testid?: string;
    help?: string;
}

/** いくつかの欄を入れてもらう窓。やめたら null。file の欄は File を返す */
export function formDialog(title: string, fields: FormField[], ok: string, testid?: string): Promise<Record<string, string | File> | null> {
    return new Promise((resolve) => {
        const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
        const body = fields.map((f) => {
            let el: HTMLInputElement | HTMLSelectElement;
            if (f.type === 'select') {
                el = h('select', { class: 'select', name: f.name, 'data-testid': f.testid },
                    ...(f.options ?? []).map((o) => h('option', { value: o.value, selected: o.value === f.value }, o.label)));
            } else {
                el = h('input', { type: f.type, class: f.type === 'file' ? 'file-input' : 'input', name: f.name, value: f.type === 'text' ? f.value ?? '' : undefined, maxlength: f.type === 'text' ? 200 : undefined, 'data-testid': f.testid });
            }
            inputs.set(f.name, el);
            return h('label', { class: 'field' }, h('span', { class: 'field-label' }, f.label), el, f.help ? h('span', { class: 'field-help' }, f.help) : null);
        });
        const done = (v: Record<string, string | File> | null) => { d.close(); resolve(v); };
        const d = h('dialog', { class: 'dlg', 'data-testid': testid },
            h('form', { method: 'dialog', onsubmit: (e: Event) => {
                e.preventDefault();
                const out: Record<string, string | File> = {};
                for (const f of fields) {
                    const el = inputs.get(f.name)!;
                    if (f.type === 'file') {
                        const file = (el as HTMLInputElement).files?.[0];
                        if (!file) { el.focus(); return; }
                        out[f.name] = file;
                    } else {
                        out[f.name] = el.value.trim();
                    }
                }
                done(out);
            } },
                h('h2', {}, title),
                ...body,
                h('div', { class: 'dlg-actions' },
                    h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'やめる'),
                    h('button', { type: 'submit', class: 'btn btn-confirm', 'data-testid': 'form-ok' }, ok))));
        d.addEventListener('close', () => { d.remove(); resolve(null); });
        document.body.append(d);
        d.showModal();
        inputs.values().next().value?.focus();
    });
}

/** ボタンを押すと開く選択肢の一覧（GitLab の「操作 ▾」）。外を押すか Esc で閉じる */
export function dropdown(label: Node | string, items: ({ label: string; onclick: () => void; testid?: string; danger?: boolean } | null)[], attrs: { testid?: string; primary?: boolean } = {}): HTMLElement {
    const menu = h('div', { class: 'dd-menu', role: 'menu', hidden: true });
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); };
    const outside = (e: Event) => { if (!wrap.contains(e.target as Node)) { close(); } };
    for (const it of items) {
        if (!it) { continue; }
        menu.append(h('button', { type: 'button', role: 'menuitem', class: `dd-item${it.danger ? ' dd-danger' : ''}`, 'data-testid': it.testid, onclick: () => { close(); it.onclick(); } }, it.label));
    }
    const btn = h('button', {
        type: 'button', class: `btn${attrs.primary ? ' btn-confirm' : ''} dd-toggle`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-testid': attrs.testid,
        onclick: () => {
            if (menu.hidden) { menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); document.addEventListener('click', outside, true); } else { close(); }
        },
        onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Escape') { close(); } },
    }, label, h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾'));
    const wrap = h('div', { class: 'dd' }, btn, menu);
    return wrap;
}
