/**
 * Word（.docx）の本文を「かたまり」（段落・見出し・箇条書き・表の行・画像）の並びにする（設計 §5.2。段 2）。
 *
 * 読むのは word/document.xml と、そのつながり（word/_rels/document.xml.rels。画像の部品を引くため）。
 *   - 段落の文字は <w:t> をつなぐ。<w:tab/> はタブ、<w:br/> は改行。段落の設定（<w:pPr>）の中のタブ位置は文字にしない
 *   - 変更履歴: 挿入（<w:ins>）の文字は入れ、削除（<w:delText>）の文字は入れない（すべて承諾したときの本文）
 *   - フィールドの命令（<w:instrText>）は入れない。表示されている結果の文字だけ
 *   - 見出しは段落のスタイル（Heading1・見出し 1・Title）で、箇条書きは <w:numPr> で見分ける
 *   - 表は行ごとに 1 つのかたまり（セルの文字を「 │ 」でつなぐ）。入れ子の表は外側のセルの文字に含める
 *   - 画像は 1 つのかたまり（文字はファイル名、media は画像の部品のハッシュ。同じ名前で差し替えても分かる）
 *   - 空の段落は飛ばす（改行だけの行で差分が埋まらないように）
 * やらないこと: ヘッダー・フッター・脚注・コメント・テキストボックスの位置。書式（太字・色）の違い。
 */
import type { Block } from './textdiff.ts';
import { attr, children, decodeXml, type El } from './xmlscan.ts';

export interface DocContext {
    /** r:embed の ID → 部品の名前 */
    rels: Map<string, string>;
    /** 部品の名前 → 中身のハッシュ */
    partHash: Map<string, string>;
}

const HEADING = /^(?:heading|見出し|見出し\s*)\s*(\d)$/i;

/** 段落の中の文字（変更履歴は承諾した形。タブ・改行を入れる） */
export function runText(inner: string): string {
    const body = inner.replace(/<(?:\w+:)?pPr\b[\s\S]*?<\/(?:\w+:)?pPr>/g, '');
    let out = '';
    for (const m of body.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)|<(?:\w+:)?(tab|br|cr)\b[^>]*?\/>/g)) {
        if (m[2] === 'tab') { out += '\t'; } else if (m[2]) { out += '\n'; } else { out += decodeXml(m[1] ?? ''); }
    }
    return out;
}

function images(inner: string, ctx: DocContext): Block[] {
    const out: Block[] = [];
    for (const m of inner.matchAll(/<(?:\w+:)?(?:blip|imagedata)\b[^>]*>/g)) {
        const id = attr(m[0], 'r:embed') ?? attr(m[0], 'r:id') ?? attr(m[0], 'embed') ?? attr(m[0], 'id');
        const part = id ? ctx.rels.get(id) : undefined;
        if (part) { out.push({ kind: '画像', label: '', text: part.split('/').pop() ?? part, media: ctx.partHash.get(part) }); }
    }
    return out;
}

function paragraph(el: El, ctx: DocContext): Block[] {
    const style = /<(?:\w+:)?pStyle\b[^>]*>/.exec(el.inner);
    const sid = style ? attr(style[0], 'val') ?? '' : '';
    const h = HEADING.exec(sid.replace(/\s+/g, ' ').trim());
    const isTitle = /^(title|表題)$/i.test(sid);
    const list = /<(?:\w+:)?numPr\b/.test(el.inner);
    const text = runText(el.inner).replace(/\s+$/u, '');
    const out: Block[] = [];
    if (text.trim()) {
        out.push({ kind: h || isTitle ? '見出し' : list ? '箇条書き' : '段落', label: h ? `見出し ${h[1]}` : isTitle ? '表題' : '', text });
    }
    out.push(...images(el.inner, ctx));
    return out;
}

function table(el: El, ctx: DocContext): Block[] {
    const out: Block[] = [];
    for (const tr of children(el.inner, ['tr'])) {
        const cells = children(tr.inner, ['tc']).map((tc) => children(tc.inner, ['p', 'tbl']).map((p) => (p.name === 'p' ? runText(p.inner) : table(p, ctx).map((b) => b.text).join(' / '))).join('\n').trim());
        if (cells.some((c) => c)) { out.push({ kind: '表の行', label: '', text: cells.join(' │ ') }); }
        out.push(...images(tr.inner, ctx));
    }
    return out;
}

function blocksOf(xml: string, ctx: DocContext): Block[] {
    const out: Block[] = [];
    for (const el of children(xml, ['p', 'tbl', 'sdt'])) {
        if (el.name === 'p') { out.push(...paragraph(el, ctx)); }
        else if (el.name === 'tbl') { out.push(...table(el, ctx)); }
        else {
            // 内容のコントロール（目次など）: 中の段落・表を読む
            const content = children(el.inner, ['sdtContent'])[0];
            if (content) { out.push(...blocksOf(content.inner, ctx)); }
        }
    }
    return out;
}

/** word/document.xml の本文を、かたまりの並びにする */
export function parseDocument(xml: string, ctx: DocContext): Block[] {
    const body = children(xml, ['body'])[0];
    return blocksOf(body ? body.inner : xml, ctx);
}
