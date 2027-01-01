/**
 * Office の XML を、要素の入れ子を数えながら読む小さな道具（DOMParser に頼らない。Node の単体試験でも同じに動くため）。
 * 名前空間の接頭辞（w:・a:・p:）は、どれが付いていても同じ要素と見なす。
 */
import { decodeXml } from './xlsx.ts';

export { decodeXml };

export function attrsOf(tag: string): Map<string, string> {
    const m = new Map<string, string>();
    for (const a of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) { m.set(a[1], decodeXml(a[2] ?? a[3] ?? '')); }
    return m;
}

/** 接頭辞を外した属性（w:val → val。r:embed は r:embed のまま残し、embed でも引ける） */
export function attr(tag: string, name: string): string | undefined {
    for (const [k, v] of attrsOf(tag)) {
        if (k === name || k.slice(k.indexOf(':') + 1) === name) { return v; }
    }
    return undefined;
}

export interface El {
    /** 接頭辞を外した名前 */
    name: string;
    /** 開きタグ（属性を読む） */
    open: string;
    /** 中身（自己完結のタグなら空） */
    inner: string;
}

/**
 * xml の直下（names のどれかの中に入っていない）にある、names の要素を順に返す。
 * 同じ名前の入れ子（段落の中の図形の中の段落など）は、外側の 1 つとして返す。
 */
export function children(xml: string, names: string[]): El[] {
    const want = new Set(names);
    const re = /<(\/?)(?:[\w.-]+:)?([\w.-]+)\b([^>]*?)(\/?)>/g;
    const out: El[] = [];
    let depth = 0;
    let cur: { name: string; open: string; start: number } | null = null;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml))) {
        const [all, close, name, , self] = m;
        if (!want.has(name)) { continue; }
        if (close) {
            if (depth > 0 && --depth === 0 && cur) {
                out.push({ name: cur.name, open: cur.open, inner: xml.slice(cur.start, m.index) });
                cur = null;
            }
            continue;
        }
        if (self) {
            if (depth === 0) { out.push({ name, open: all, inner: '' }); }
            continue;
        }
        if (depth === 0) { cur = { name, open: all, start: re.lastIndex }; }
        depth++;
    }
    return out;
}

/** 最初に見つかった要素の中身（無ければ null） */
export function first(xml: string, name: string): El | null {
    return children(xml, [name])[0] ?? findDeep(xml, name);
}

function findDeep(xml: string, name: string): El | null {
    const re = new RegExp(`<(?:[\\w.-]+:)?${name}\\b([^>]*?)(/?)>`);
    const m = re.exec(xml);
    if (!m) { return null; }
    if (m[2]) { return { name, open: m[0], inner: '' }; }
    const rest = xml.slice(m.index);
    const el = children(rest, [name])[0];
    return el ?? null;
}
