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

/** 文字を 1 つ入れてもらう窓。やめたら null */
export function promptDialog(title: string, label: string, ok: string, initial = ''): Promise<string | null> {
    return new Promise((resolve) => {
        const input = h('input', { type: 'text', class: 'input', value: initial, 'data-testid': 'prompt-input', maxlength: 60 });
        const done = (v: string | null) => { d.close(); resolve(v); };
        const d = h('dialog', { class: 'dlg' },
            h('form', { method: 'dialog', onsubmit: (e: Event) => { e.preventDefault(); done(input.value.trim() || null); } },
                h('h2', {}, title),
                h('label', { class: 'field' }, label, input),
                h('div', { class: 'dlg-actions' },
                    h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'やめる'),
                    h('button', { type: 'submit', class: 'btn btn-primary', 'data-testid': 'prompt-ok' }, ok))));
        d.addEventListener('close', () => { d.remove(); resolve(null); });
        document.body.append(d);
        d.showModal();
        input.focus();
    });
}
