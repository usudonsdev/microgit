/**
 * Excel の書式の読み方（xlsx.ts が使う）。VS Code に依存しない。
 * - 書式は「同じ見た目なら同じ文字列」になるよう、既定の値と書き方の違いをならしてから比べる。
 *   LibreOffice は保存のたびに charset や既定の属性（horizontal="general" など）を足すので、XML をそのまま比べると、
 *   保存し直しただけで全部のセルが「書式の変更」になった（LibreOffice 24.2 の実際の保存で確かめた。2026-12-22）
 * - 日付・時刻の書式のセルは、中身（1900 年からの日数）を日付の文字にして見せる。比べるのは中身の数値のまま
 */
import { XmlElement, childrenNamed, firstChild, isElement, localName } from './xml';

/** 真偽の属性・要素（b="1"、<b/>、<b val="true"/>）。無ければ def */
export function boolAttr(v: string | undefined, def = false): boolean {
    if (v === undefined) { return def; }
    return !(v === '0' || v.toLowerCase() === 'false' || v === 'off' || v === 'none');
}

function flag(el: XmlElement, name: string): boolean {
    const c = firstChild(el, name);
    return !!c && boolAttr(c.attrs.val, true);
}

/** 色。書き方の違い（大文字小文字、アルファの有無）をならす */
export function colorText(c: XmlElement | undefined): string {
    if (!c || boolAttr(c.attrs.auto)) { return ''; }
    if (c.attrs.rgb) { return `#${c.attrs.rgb.toUpperCase().slice(-6)}`; }
    const tint = c.attrs.tint && Number(c.attrs.tint) !== 0 ? `(${Number(c.attrs.tint).toFixed(2)})` : '';
    if (c.attrs.theme !== undefined) { return `テーマ色${c.attrs.theme}${tint}`; }
    // 64・65 は「既定の前景・背景」
    if (c.attrs.indexed !== undefined) { return Number(c.attrs.indexed) >= 64 ? '' : `色${c.attrs.indexed}${tint}`; }
    return '';
}

/** フォント（名前・大きさ・太字など）。charset・family・scheme は見た目を決めないので見ない */
export function fontText(f: XmlElement | undefined): string {
    if (!f) { return ''; }
    const parts: string[] = [];
    const name = (firstChild(f, 'name') ?? firstChild(f, 'rFont'))?.attrs.val;
    if (name) { parts.push(name); }
    const sz = firstChild(f, 'sz')?.attrs.val;
    if (sz) { parts.push(`${Number(sz)}pt`); }
    if (flag(f, 'b')) { parts.push('太字'); }
    if (flag(f, 'i')) { parts.push('斜体'); }
    const u = firstChild(f, 'u');
    if (u && boolAttr(u.attrs.val, true)) { parts.push(u.attrs.val === 'double' ? '二重下線' : '下線'); }
    if (flag(f, 'strike')) { parts.push('取り消し線'); }
    const va = firstChild(f, 'vertAlign')?.attrs.val;
    if (va && va !== 'baseline') { parts.push(va === 'superscript' ? '上付き' : '下付き'); }
    const color = colorText(firstChild(f, 'color'));
    if (color) { parts.push(color); }
    return parts.join(' ');
}

/** 塗りつぶし。dxf（条件付き書式）の単色は bgColor に色が入る */
export function fillText(f: XmlElement | undefined, dxf = false): string {
    if (!f) { return ''; }
    const g = firstChild(f, 'gradientFill');
    if (g) {
        return `グラデーション ${g.attrs.degree ?? ''} ${childrenNamed(g, 'stop').map((s) => `${s.attrs.position}:${colorText(firstChild(s, 'color'))}`).join(' ')}`.trim();
    }
    const p = firstChild(f, 'patternFill');
    if (!p) { return ''; }
    const type = p.attrs.patternType ?? (dxf ? 'solid' : 'none');
    if (type === 'none') { return ''; }
    const fg = colorText(firstChild(p, 'fgColor'));
    const bg = colorText(firstChild(p, 'bgColor'));
    if (type === 'solid') { return (dxf ? bg || fg : fg || bg) || 'solid'; }
    return [type, fg, bg].filter(Boolean).join(' ');
}

const SIDES: [string, string][] = [['left', '左'], ['right', '右'], ['top', '上'], ['bottom', '下'], ['diagonal', '斜め']];

export function borderText(b: XmlElement | undefined): string {
    if (!b) { return ''; }
    const parts: string[] = [];
    for (const [n, label] of SIDES) {
        const s = firstChild(b, n) ?? (n === 'left' ? firstChild(b, 'start') : n === 'right' ? firstChild(b, 'end') : undefined);
        if (!s || !s.attrs.style || s.attrs.style === 'none') { continue; }
        const dir = n === 'diagonal' ? `${boolAttr(b.attrs.diagonalUp) ? '/' : ''}${boolAttr(b.attrs.diagonalDown) ? '\\' : ''}` : '';
        parts.push(`${label}${dir}:${s.attrs.style}${colorText(firstChild(s, 'color'))}`);
    }
    return parts.join(' ');
}

/** 属性のうち、既定の値（defaults）と違うものだけを並べる */
function nonDefaults(el: XmlElement | undefined, defaults: Record<string, string>): string {
    if (!el) { return ''; }
    const norm = (v: string) => (v === 'true' ? '1' : v === 'false' ? '0' : v);
    return Object.keys(el.attrs).sort()
        .filter((k) => norm(el.attrs[k]) !== (defaults[k] ?? '0'))
        .map((k) => `${k}=${norm(el.attrs[k])}`).join(' ');
}

export function alignmentText(a: XmlElement | undefined): string {
    return nonDefaults(a, { horizontal: 'general', vertical: 'bottom' });
}

export function protectionText(p: XmlElement | undefined): string {
    return nonDefaults(p, { locked: '1' });
}

/** 数値の書式。yyyy\-mm\-dd と yyyy-mm-dd は同じ見た目なので、記号の前の \ を外してならす（\. と \, は意味が変わるので外さない） */
export function normNumFmt(code: string): string {
    if (/^general$/i.test(code.trim())) { return 'General'; }
    return code.replace(/\\([-/ :()])/g, '$1');
}

/** 書式の要素（styles.xml の dxf）の見た目を 1 行に（条件付き書式の表示用） */
export function dxfText(d: XmlElement | undefined): string {
    if (!d) { return ''; }
    const parts: string[] = [];
    const add = (label: string, s: string) => { if (s) { parts.push(`${label} ${s}`); } };
    add('文字', fontText(firstChild(d, 'font')));
    add('塗り', fillText(firstChild(d, 'fill'), true));
    add('罫線', borderText(firstChild(d, 'border')));
    const nf = firstChild(d, 'numFmt')?.attrs.formatCode;
    add('数値の書式', nf ? normNumFmt(nf) : '');
    return parts.join('、');
}

/** 書式が表す日付・時刻の部分 */
export type DateKind = 'date' | 'time' | 'datetime' | 'elapsed';

/** 数値の書式が日付・時刻なら、その種類。色 [Red]・引用 "年"・エスケープは外して見る */
export function dateKind(fmt: string): DateKind | undefined {
    if (!fmt || fmt === 'General') { return undefined; }
    const first = fmt.split(';')[0];
    if (/\[(h+|m+|s+)\]/i.test(first)) { return 'elapsed'; }
    const s = first.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '').replace(/[_*]./g, '').replace(/general/gi, '').replace(/AM\/PM|A\/P/gi, 'h');
    if (/[#0?@]/.test(s.replace(/[sS]\.0+/g, 's'))) { return undefined; }
    const time = /[hs]/i.test(s);
    const date = /[ydge]/i.test(s) || (/m/i.test(s) && !time);
    if (date && time) { return 'datetime'; }
    return date ? 'date' : time ? 'time' : undefined;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 日数（Excel の通し番号）を日付・時刻の文字に。範囲の外・数値でなければ undefined */
export function serialToText(raw: string, kind: DateKind, date1904: boolean): string | undefined {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n) || n < 0 || n > 2_958_466) { return undefined; }
    const totalSec = Math.round(n * 86400);
    if (kind === 'elapsed') { return `${Math.floor(totalSec / 3600)}:${pad(Math.floor(totalSec / 60) % 60)}:${pad(totalSec % 60)}`; }
    const day = Math.floor(totalSec / 86400);
    const sec = totalSec % 86400;
    const time = `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`;
    if (kind === 'time') { return day > 0 ? undefined : time; }
    // Excel は 1900-02-29（実在しない）を 60 日目に数えるので、それより前は 1 日ずらす
    if (!date1904 && day === 60) { return `1900-02-29${kind === 'datetime' ? ' ' + time : ''}`; }
    const unixDays = date1904 ? day - 24107 : day - 25569 + (day < 60 ? 1 : 0);
    const d = new Date(unixDays * 86_400_000);
    const date = `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    return kind === 'date' && sec === 0 ? date : `${date} ${time}`;
}

/**
 * 数値を、書式を付けた形に（よく使う形だけ：桁区切り・小数の桁・%・前後に付く文字）。分からない書式なら undefined。
 * 表の形で見せるときに使う。比べるのは元の値
 */
export function formatNumber(raw: string, fmt: string | undefined): string | undefined {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) { return undefined; }
    if (!fmt || fmt === 'General') { return Number.isInteger(n) ? (Number.isSafeInteger(n) ? String(n) : raw) : String(Number(n.toPrecision(15))); }
    if (/\[[<>=]/.test(fmt)) { return undefined; } // 条件つきの書式
    const sections = fmt.split(';');
    const neg = n < 0 && sections.length > 1 && sections[1] !== '';
    const zero = n === 0 && !!sections[2];
    const s = (zero ? sections[2] : neg ? sections[1] : sections[0]).replace(/\[\$([^\]-]*)[^\]]*\]/g, '"$1"').replace(/\[[^\]]*\]/g, '').replace(/_./g, '').replace(/\*./g, '');
    const plain = (x: string) => x.replace(/"([^"]*)"/g, '$1').replace(/\\(.)/g, '$1');
    const bare = s.replace(/"[^"]*"|\\./g, '');
    if ((zero || neg) && /^[-+() ]*$/.test(bare)) { return plain(s); } // 0 のときは「-」とだけ出す、など
    const m = /^((?:"[^"]*"|\\.|[^0#?"\\])*)([#0?,]+(?:\.([0#?]+))?)((?:"[^"]*"|\\.|[^0#?"\\])*)$/.exec(s);
    if (!m || /[eE/@]/.test(m[1].replace(/"[^"]*"/g, '') + m[4].replace(/"[^"]*"/g, '')) || /,$/.test(m[2].split('.')[0])) { return undefined; }
    if (m[4].replace(/"[^"]*"/g, '').includes(',')) { return undefined; } // 千の単位で割る書式
    const percent = /%/.test(m[4].replace(/"[^"]*"/g, '')) || /%/.test(m[1].replace(/"[^"]*"/g, ''));
    const dec = m[3] ?? '';
    // 0.285 × 100 が 28.499… になるので、15 桁に丸めてから、文字のまま渡す（数で渡すと 1.005 などの四捨五入が Excel と合わない）
    const v = String(Number((Math.abs(n) * (percent ? 100 : 1)).toPrecision(15)));
    const body = n === 0 && !/0/.test(m[2]) ? '' : new Intl.NumberFormat('en-US', {
        minimumFractionDigits: Math.min(20, (dec.match(/0/g) ?? []).length), maximumFractionDigits: Math.min(20, dec.length),
        useGrouping: m[2].includes(','), minimumIntegerDigits: Math.min(21, Math.max(1, (m[2].split('.')[0].match(/0/g) ?? []).length)),
    }).format(v as unknown as number);
    return `${n < 0 && !neg ? '-' : ''}${plain(m[1])}${body}${plain(m[4])}`;
}

/** 画面に出る形の値（日付・桁区切り・%） */
export function displayValue(c: { v?: string; d?: string; t?: string; style?: string }): string {
    if (c.d) { return c.d; }
    if (c.v === undefined) { return ''; }
    return (c.t ?? 'n') === 'n' ? formatNumber(c.v, c.style) ?? c.v : c.v;
}

/** 要素の子孫の文字のうち、名前が local の要素の中身をつなぐ（段落は改行で区切る） */
export function richText(el: XmlElement): string {
    let s = '';
    let paras = 0;
    const stack = [...el.children].reverse();
    while (stack.length) {
        const c = stack.pop()!;
        if (!isElement(c)) { continue; }
        const ln = localName(c.name);
        if (ln === 'rPh') { continue; }
        if (ln === 'p' && paras++ > 0) { s += '\n'; }
        if (ln === 't') { s += c.children.filter((x): x is string => typeof x === 'string').join(''); continue; }
        for (let k = c.children.length - 1; k >= 0; k--) { stack.push(c.children[k]); }
    }
    return s;
}
