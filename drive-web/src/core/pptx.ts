/**
 * PowerPoint（.pptx）のスライドを「かたまり」（図形の中の段落・表の行・画像・グラフ・ノート）の並びにし、
 * スライドどうしを対応付けて比べる（設計 §5.3。段 2）。
 *
 * - スライドの順番は ppt/presentation.xml の sldIdLst（parts.ts の slideOrder）
 * - 図形（<p:sp>）の段落は <a:t> をつなぐ。<a:br/> は改行。置き場所（<p:ph type>）でタイトル・サブタイトル・本文と呼ぶ。ほかは図形の名前
 * - グループ（<p:grpSp>）は中の図形を順に読む
 * - 画像（<p:pic>）は画像の部品のハッシュで、表（<a:tbl>）は行ごと、グラフは部品のハッシュで見る
 * - ノート（話す人のメモ）はスライドのつながりの notesSlide から読む
 * - スライドの対応付け: 部品の名前（slide3.xml）は保存で振り直されることがあるので、名前では対応付けない。
 *   1) 中身が同じスライドを Myers の差分で順に対応付け（同じ）、2) 残りで中身が同じものは「移動」、
 *   3) 残りで文字が似ているもの（Dice 0.3 以上）は「変えた」（位置も違えば移動も付ける）、4) 余りは「入れた」「消した」
 * やらないこと: 図形の位置・大きさ・色・アニメーション・切り替えの違い。スライドの見た目の描画（設計 §5.3）。
 */
import { blockDiff, blockKey, similarity, type Block, type BlockChange } from './textdiff.ts';
import { matchSequences } from './seqdiff.ts';
import { attr, children, decodeXml, type El } from './xmlscan.ts';

export interface SlideContext {
    rels: Map<string, { target: string; type: string }>;
    partHash: Map<string, string>;
}

export interface Slide {
    /** 1 から */
    no: number;
    part: string;
    title: string;
    blocks: Block[];
}

const PH_LABEL: Record<string, string> = { title: 'タイトル', ctrTitle: 'タイトル', subTitle: 'サブタイトル', body: '本文', obj: '本文', dt: '日付', ftr: 'フッター', sldNum: 'スライド番号' };

function paraText(inner: string): string {
    let out = '';
    for (const m of inner.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)|<(?:\w+:)?(br)\b[^>]*?\/>/g)) {
        out += m[2] ? '\n' : decodeXml(m[1] ?? '');
    }
    return out;
}

function shapeLabel(el: El): string {
    const ph = /<(?:\w+:)?ph\b[^>]*>/.exec(el.inner);
    if (ph) {
        const type = attr(ph[0], 'type') ?? 'body';
        if (PH_LABEL[type]) { return PH_LABEL[type]; }
    }
    const nv = /<(?:\w+:)?cNvPr\b[^>]*>/.exec(el.inner);
    return (nv ? attr(nv[0], 'name') : undefined) ?? '図形';
}

function textBlocks(inner: string, label: string, kind: string): Block[] {
    const tx = children(inner, ['txBody'])[0];
    if (!tx) { return []; }
    return children(tx.inner, ['p']).map((p) => paraText(p.inner).replace(/\s+$/u, '')).filter((t) => t.trim()).map((text) => ({ kind, label, text }));
}

function shapes(xml: string, ctx: SlideContext, kind = '段落'): Block[] {
    const out: Block[] = [];
    for (const el of children(xml, ['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp'])) {
        if (el.name === 'grpSp') { out.push(...shapes(el.inner, ctx, kind)); continue; }
        const label = shapeLabel(el);
        if (el.name === 'sp') { out.push(...textBlocks(el.inner, label, kind)); continue; }
        if (el.name === 'pic') {
            const blip = /<(?:\w+:)?blip\b[^>]*>/.exec(el.inner);
            const id = blip ? attr(blip[0], 'r:embed') ?? attr(blip[0], 'embed') : undefined;
            const part = id ? ctx.rels.get(id)?.target : undefined;
            if (part) { out.push({ kind: '画像', label, text: part.split('/').pop() ?? part, media: ctx.partHash.get(part) }); }
            continue;
        }
        if (el.name === 'graphicFrame') {
            const tbl = children(el.inner, ['tbl'])[0];
            if (tbl) {
                for (const tr of children(tbl.inner, ['tr'])) {
                    const cells = children(tr.inner, ['tc']).map((tc) => children(tc.inner, ['p']).map((p) => paraText(p.inner)).join('\n').trim());
                    if (cells.some((c) => c)) { out.push({ kind: '表の行', label, text: cells.join(' │ ') }); }
                }
                continue;
            }
            const chart = /<(?:\w+:)?chart\b[^>]*>/.exec(el.inner);
            const id = chart ? attr(chart[0], 'r:id') ?? attr(chart[0], 'id') : undefined;
            const part = id ? ctx.rels.get(id)?.target : undefined;
            if (part) { out.push({ kind: 'グラフ', label, text: part.split('/').pop() ?? part, media: ctx.partHash.get(part) }); }
        }
    }
    return out;
}

/** スライド 1 枚（と、あればノート）の XML を、かたまりの並びにする */
export function parseSlide(xml: string, ctx: SlideContext, notesXml?: string | null): Block[] {
    const tree = children(xml, ['spTree'])[0];
    const out = shapes(tree ? tree.inner : xml, ctx);
    if (notesXml) {
        const nt = children(notesXml, ['spTree'])[0];
        for (const el of children(nt ? nt.inner : notesXml, ['sp'])) {
            const ph = /<(?:\w+:)?ph\b[^>]*>/.exec(el.inner);
            if (ph && (attr(ph[0], 'type') ?? 'body') === 'body') { out.push(...textBlocks(el.inner, 'ノート', 'ノート')); }
        }
    }
    return out;
}

export function slideTitle(blocks: Block[]): string {
    return (blocks.find((b) => b.label === 'タイトル') ?? blocks.find((b) => b.kind !== '画像'))?.text.split('\n')[0] ?? '（文字の無いスライド）';
}

export interface SlideChange {
    state: 'added' | 'removed' | 'changed' | 'moved';
    before?: { no: number; title: string };
    after?: { no: number; title: string };
    /** 変えたスライドの中の差分 */
    changes: BlockChange[];
    /** 中身を変え、位置も動いた */
    moved?: boolean;
}

const slideKey = (s: Slide): string => s.blocks.map(blockKey).join('\u0001');
const slideText = (s: Slide): string => s.blocks.map((b) => `${b.text}${b.media ?? ''}`).join('\n');

export function diffSlides(before: Slide[], after: Slide[]): SlideChange[] {
    const ka = before.map(slideKey);
    const kb = after.map(slideKey);
    const matched = matchSequences(ka, kb) ?? [];
    const usedA = new Set(matched.map(([i]) => i));
    const usedB = new Set(matched.map(([, j]) => j));
    const out: SlideChange[] = [];
    const info = (s: Slide) => ({ no: s.no, title: s.title });
    // 2) 中身が同じで位置が違う: 移動
    for (let j = 0; j < after.length; j++) {
        if (usedB.has(j)) { continue; }
        const i = ka.findIndex((k, x) => !usedA.has(x) && k === kb[j]);
        if (i >= 0) { usedA.add(i); usedB.add(j); out.push({ state: 'moved', before: info(before[i]), after: info(after[j]), changes: [] }); }
    }
    // 3) 似ているもの: 変えた
    const cand: [number, number, number][] = [];
    // 残ったスライドどうしを総当たりで比べる。多すぎるとき（入れ替えた資料など）は組にせず、足した・消したで出す
    const restA = before.length - usedA.size;
    const restB = after.length - usedB.size;
    for (let j = 0; j < after.length && restA * restB <= 20_000; j++) {
        if (usedB.has(j)) { continue; }
        for (let i = 0; i < before.length; i++) {
            if (usedA.has(i)) { continue; }
            const sc = similarity(slideText(before[i]), slideText(after[j]));
            if (sc >= 0.3) { cand.push([sc, i, j]); }
        }
    }
    cand.sort((x, y) => y[0] - x[0]);
    for (const [, i, j] of cand) {
        if (usedA.has(i) || usedB.has(j)) { continue; }
        usedA.add(i);
        usedB.add(j);
        // 位置が動いたか: 前後の対応したスライドの間に入っているか（ここでは、変えなかったスライドとの順番で見る）
        const before_i = matched.filter(([a]) => a < i).length;
        const before_j = matched.filter(([, b]) => b < j).length;
        out.push({ state: 'changed', before: info(before[i]), after: info(after[j]), changes: blockDiff(before[i].blocks, after[j].blocks), ...(before_i !== before_j ? { moved: true } : {}) });
    }
    for (let j = 0; j < after.length; j++) { if (!usedB.has(j)) { out.push({ state: 'added', after: info(after[j]), changes: after[j].blocks.map((b, k) => ({ state: 'added' as const, afterIndex: k, after: b })) }); } }
    for (let i = 0; i < before.length; i++) { if (!usedA.has(i)) { out.push({ state: 'removed', before: info(before[i]), changes: before[i].blocks.map((b, k) => ({ state: 'removed' as const, beforeIndex: k, before: b })) }); } }
    // 後の版の順に並べ、消したスライドは前の版の位置の近くに置く
    const pos = (c: SlideChange) => (c.after ? c.after.no : (c.before!.no - 0.5));
    return out.sort((x, y) => pos(x) - pos(y));
}
