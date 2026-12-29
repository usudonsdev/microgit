/**
 * PowerPoint（pptx・pptm・potx）の差分ドライバ（docs/structured-diff.md §3.3）。
 *
 * - スライドの並びは ppt/presentation.xml の p:sldIdLst の順（r:id を presentation.xml.rels で部品に直す）
 * - スライドの対応づけは、中身の指紋（図形の文字と画像）で diffSequences。消えた指紋と同じものが別の位置に足されていたら
 *   「並べ替え」（moved）。残りの消えた・足されたスライドのうち、文字が似ているもの（similarity が 0.4 以上）は「変更」
 * - スライドの中の図形は cNvPr の id で、無ければ名前で対応づける。文字の変更・位置や大きさの変更・画像の差し替えを見る。
 *   グループ（p:grpSp）の中の図形は平らに並べる（再帰を使わない）
 * - ノートは本文のプレースホルダ（ph type="body"）の文字を比べる
 * - 図形の書式は、塗りつぶし・線・効果・形・文字の書式・表の書式のどれが変わったかを出す。スライドの背景・アニメーション・切り替えも見る。
 *   テーマやレイアウトを変えたことによる見た目の変化は、図形の書式には出ない（otherParts に部品の変更として出る）
 * - 位置と大きさは POS_TOLERANCE までの違いを同じとみなす（LibreOffice は保存のたびに大きさが 360 EMU ずつ変わる）
 * 信頼できないファイルを読むので、ZIP は上限つきで開く（ZipReader）。上限を超えたら DiffLimitError を投げる（worker.ts が結果に直す）。
 */
import { DiffDriver, DiffFormatError, DiffInput, DiffLimits, ShapeChange, SlideBox, SlideChange, SlidePicture, SlidesDiff, baseOf, extOf } from './types';
import { ZipReader, looksLikeZip, otherPartChanges } from './zip';
import { XmlElement, childrenNamed, descendants, findAll, firstChild, isElement, localName, parseRels, parseXml, serialize, textContent } from './xml';
import { mediaUri } from './slidePreview';
import { SeqOp, diffInline, diffSequences, pairRuns, similarity } from './seq';

const EXTS = new Set(['pptx', 'pptm', 'potx']);
const MAIN_DEFAULT = 'ppt/presentation.xml';

interface Shape {
    id: string;
    name: string;
    text: string;
    /** 位置と大きさ（a:xfrm）：x・y・幅・高さ（EMU） */
    pos: number[];
    /** 位置が書いていないとき、レイアウトから分かった位置（絵のためだけ。比べない） */
    place?: number[];
    /** 回転と反転 */
    turn: string;
    /** 書式の観点ごとの指紋 */
    look: Record<string, string>;
    /** 文字の書式の並びの、文字の数（どの語が太字か）。文字が同じときだけ比べる */
    runLens: string;
    /** 画像（p:pic）なら、参照先の部品の中身の指紋 */
    media?: string;
    isPic: boolean;
    ph?: string;
    /** プレースホルダの番号（レイアウトの同じ番号の場所を使う） */
    phIdx?: string;
    /** スライドの形で見せるときの見た目 */
    view: { fill?: string; color?: string; size?: number; bold?: boolean; align?: 'center' | 'right'; mediaPart?: string; table?: boolean };
}

/** レイアウトかマスターの図形と、背景 */
type Layer = Shape[] & { bg?: string };

interface Slide {
    /** 背景の色（絵のためだけに使う） */
    bg?: string;
    part: string;
    title?: string;
    shapes: Shape[];
    notes?: string;
    /** 対応づけに使う中身の指紋 */
    key: string;
    text: string;
    /** スライド全体（背景・アニメーション・切り替え）の指紋 */
    look: Record<string, string>;
}

/** 位置・大きさの違いをこれまで同じとみなす（EMU。12700 で 1 ポイント）。保存のたびの丸めの揺れを変更にしない */
const POS_TOLERANCE = 1270;

/** 図形ごとの変更（スライドの絵に印を付ける） */
type Marks = ('added' | 'deleted' | 'modified' | undefined)[];

/** スライドの絵を作る枚数・1 枚の図形の数・画像の合計の上限 */
const MAX_PICTURES = 40;
const MAX_BOXES = 80;
const PICTURE_BYTES = 4 * 1024 * 1024;

interface Deck {
    zip: ZipReader;
    /** スライドの大きさ（EMU） */
    size: { w: number; h: number };
    slides: Slide[];
    known: Set<string>;
}

export const pptxDriver: DiffDriver = {
    id: 'pptx',
    version: 5,
    label: 'PowerPoint',
    matches: (path, head) => EXTS.has(extOf(path)) && (head.length === 0 || looksLikeZip(head)),
    async diff(input: DiffInput, ctx): Promise<SlidesDiff> {
        const base = baseOf(pptxDriver, input);
        const limits = ctx.limits;
        const oldZip = input.oldBytes ? new ZipReader(input.oldBytes, limits) : undefined;
        const newZip = input.newBytes ? new ZipReader(input.newBytes, limits) : undefined;
        const oldDeck = oldZip ? readDeck(oldZip) : undefined;
        const newDeck = newZip ? readDeck(newZip) : undefined;

        if (!oldDeck || !newDeck) {
            const deck = (newDeck ?? oldDeck)!;
            const added = !!newDeck;
            const oneBudget = { bytes: PICTURE_BYTES };
            const all = deck.slides.map((s, i): SlideChange => ({
                status: added ? 'added' : 'deleted',
                ...(added ? { newIndex: i } : { oldIndex: i }),
                ...(s.title ? { title: s.title } : {}),
                shapes: [],
                ...(i < MAX_PICTURES ? { [added ? 'after' : 'before']: pictureOf(deck, s, [], oneBudget, limits) } : {}),
            }));
            const truncated = all.length > limits.maxChanges;
            const slides = truncated ? all.slice(0, limits.maxChanges) : all;
            const summary = `${added ? '追加' : '削除'}（${deck.slides.length} 枚のスライド）`;
            return { ...base, kind: 'slides', summary, slides, ...truncInfo(truncated, base.warnings, limits) };
        }

        const all = compareDecks(oldDeck, newDeck, limits);
        const { slides, truncated } = capSlides(all, limits);
        const known = (n: string) => oldDeck.known.has(n) || newDeck.known.has(n);
        const otherParts = otherPartChanges(oldZip, newZip, known);
        const changed = slides.some((s) => s.status !== 'unchanged');
        return {
            ...base,
            kind: 'slides',
            status: !changed && otherParts.length === 0 ? 'unchanged' : 'modified',
            summary: summarize(all, otherParts.length),
            slides,
            ...(otherParts.length ? { otherParts } : {}),
            ...truncInfo(truncated, base.warnings, limits),
        };
    },
};

function truncInfo(truncated: boolean, warnings: string[], limits: DiffLimits): { truncated?: boolean } {
    if (!truncated) { return {}; }
    warnings.push(`変更が多いので、最初の ${limits.maxChanges} 件だけ表示する`);
    return { truncated: true };
}

/** 変更（変わったスライドと図形）の数が maxChanges を超えたら、そこで打ち切る */
function capSlides(all: SlideChange[], limits: DiffLimits): { slides: SlideChange[]; truncated: boolean } {
    let n = 0;
    for (let i = 0; i < all.length; i++) {
        if (all[i].status === 'unchanged') { continue; }
        n += 1 + all[i].shapes.length;
        if (n > limits.maxChanges) { return { slides: all.slice(0, i), truncated: true }; }
    }
    return { slides: all, truncated: false };
}

function slideList(nums: number[], verb: string): string {
    return nums.length <= 3 ? `スライド ${nums.join('・')} を${verb}` : `${nums.length} 枚のスライドを${verb}`;
}

function summarize(all: SlideChange[], otherCount: number): string {
    const mod: number[] = [];
    const add: number[] = [];
    const del: number[] = [];
    let moved = 0;
    for (const s of all) {
        if (s.status === 'modified') { mod.push(s.newIndex! + 1); }
        if (s.status === 'added') { add.push(s.newIndex! + 1); }
        if (s.status === 'deleted') { del.push(s.oldIndex! + 1); }
        if (s.status === 'moved') { moved++; if (s.shapes.length || s.notesChange || s.aspects) { mod.push(s.newIndex! + 1); } }
    }
    const parts: string[] = [];
    if (mod.length) { parts.push(slideList(mod, '変更')); }
    if (add.length) { parts.push(slideList(add, '追加')); }
    if (del.length) { parts.push(slideList(del, '削除')); }
    if (moved) { parts.push(`スライドの並べ替え ${moved}`); }
    if (parts.length === 0) {
        return otherCount ? `スライドは同じ。ほかの部品の変更 ${otherCount} 件` : '変更なし（スライドの文字・位置・書式・画像は同じ）';
    }
    if (otherCount) { parts.push(`ほかの部品の変更 ${otherCount} 件`); }
    return parts.join('、');
}

// ---------- 比較 ----------

/** スライドを、図形を実際の位置に置いた小さな絵にする */
function pictureOf(deck: Deck, s: Slide, marks: Marks, budget: { bytes: number }, limits: DiffLimits): SlidePicture {
    const { w, h } = deck.size;
    const boxes: SlideBox[] = [];
    s.shapes.slice(0, MAX_BOXES).forEach((x, i) => {
        // 位置の無い図形（レイアウトにも無い）は置けない
        const pos = x.pos.length === 4 ? x.pos : x.place;
        if (!pos) { return; }
        const v = x.view;
        const image = v.mediaPart ? mediaUri(deck.zip, v.mediaPart, budget, limits.maxPixels) : undefined;
        boxes.push({
            x: pos[0] / w, y: pos[1] / h, w: pos[2] / w, h: pos[3] / h,
            ...(x.text ? { text: x.text.slice(0, 600) } : {}),
            ...(v.size ? { size: (v.size * 127) / w } : {}), // 100 分の 1 ポイント → EMU → 幅に対する割合
            ...(v.bold ? { bold: true } : {}), ...(v.align ? { align: v.align } : {}),
            ...(v.fill ? { fill: v.fill } : {}), ...(v.color ? { color: v.color } : {}), ...(image ? { image } : {}),
            kind: x.isPic ? 'image' : v.table ? 'table' : x.text || x.ph ? 'text' : 'other',
            ...(marks[i] ? { change: marks[i] } : {}),
        });
    });
    return { ratio: h / w, boxes, ...(s.bg ? { bg: s.bg } : {}) };
}

function compareDecks(oldDeck: Deck, newDeck: Deck, limits: DiffLimits): SlideChange[] {
    const a = oldDeck.slides;
    const b = newDeck.slides;
    const budget = { bytes: PICTURE_BYTES };
    let pictures = 0;
    /** 変わったスライドに、前後の絵を付ける */
    const withPictures = (c: SlideChange, marks: [Marks, Marks]): SlideChange => {
        if (c.status === 'unchanged' || pictures >= MAX_PICTURES) { return c; }
        pictures++;
        if (c.oldIndex !== undefined && c.status !== 'moved') { c.before = pictureOf(oldDeck, a[c.oldIndex], marks[0], budget, limits); }
        if (c.newIndex !== undefined) { c.after = pictureOf(newDeck, b[c.newIndex], marks[1], budget, limits); }
        return c;
    };
    const compareSlide = (x: Slide, y: Slide, i: number, j: number, s: 'modified' | 'moved') => {
        const { change, marks } = compareSlides(x, y, i, j, s);
        return withPictures(change, marks);
    };
    const ops = diffSequences(a.map((s) => s.key), b.map((s) => s.key));
    // 並べ替え：消えたスライドと同じ指紋のスライドが別の位置に足されていたら、1 件の moved にする
    const insByKey = new Map<string, number[]>();
    for (const o of ops) {
        if (o.op !== 'ins') { continue; }
        const list = insByKey.get(b[o.b].key);
        if (list) { list.push(o.b); } else { insByKey.set(b[o.b].key, [o.b]); }
    }
    const movedTo = new Map<number, number>(); // 新の位置 → 旧の位置
    const movedFrom = new Set<number>();
    for (const o of ops) {
        if (o.op !== 'del') { continue; }
        const list = insByKey.get(a[o.a].key);
        if (list && list.length) { const nb = list.shift()!; movedTo.set(nb, o.a); movedFrom.add(o.a); }
    }
    const rest: SeqOp[] = ops.filter((o) => !(o.op === 'del' && movedFrom.has(o.a)) && !(o.op === 'ins' && movedTo.has(o.b)));
    const paired = pairRuns(rest, (i, j) => similarity(a[i].text, b[j].text) >= 0.4);
    // 並べ替えたスライドは、新の位置の順に差し込む
    const out: SlideChange[] = [];
    const movedNew = [...movedTo.keys()].sort((x, y) => x - y);
    let mi = 0;
    const emitMovedBefore = (limit: number) => {
        while (mi < movedNew.length && movedNew[mi] < limit) {
            const nb = movedNew[mi++];
            out.push(compareSlide(a[movedTo.get(nb)!], b[nb], movedTo.get(nb)!, nb, 'moved'));
        }
    };
    for (const o of paired) {
        if (o.op !== 'del') { emitMovedBefore(o.b); }
        if (o.op === 'eq' || o.op === 'mod') {
            out.push(compareSlide(a[o.a], b[o.b], o.a, o.b, 'modified'));
        } else if (o.op === 'del') {
            out.push(withPictures({ status: 'deleted', oldIndex: o.a, ...(a[o.a].title ? { title: a[o.a].title } : {}), shapes: [] }, [[], []]));
        } else {
            out.push(withPictures({ status: 'added', newIndex: o.b, ...(b[o.b].title ? { title: b[o.b].title } : {}), shapes: [] }, [[], []]));
        }
    }
    emitMovedBefore(Infinity);
    return out;
}

/** 対応づけた 2 枚のスライドを比べる。何も変わっていなければ unchanged（図形の一覧は空） */
function compareSlides(a: Slide, b: Slide, oldIndex: number, newIndex: number, ifChanged: 'modified' | 'moved'): { change: SlideChange; marks: [Marks, Marks] } {
    const { list: shapes, marks } = compareShapes(a.shapes, b.shapes);
    const title = b.title ?? a.title;
    const res: SlideChange = { status: ifChanged, oldIndex, newIndex, ...(title ? { title } : {}), shapes };
    if ((a.notes ?? '') !== (b.notes ?? '')) {
        res.notesChange = { oldText: a.notes, newText: b.notes, inline: diffInline(a.notes ?? '', b.notes ?? '') };
    }
    const aspects = changedAspects(a.look, b.look);
    if (orderChanged(a.shapes, b.shapes)) { aspects.push('図形の重なりの順'); }
    if (aspects.length) { res.aspects = aspects; }
    if (ifChanged === 'modified' && shapes.length === 0 && !res.notesChange && !res.aspects) { res.status = 'unchanged'; }
    return { change: res, marks };
}

/** 指紋の違う観点の名前 */
function changedAspects(a: Record<string, string>, b: Record<string, string>): string[] {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => (a[k] ?? '') !== (b[k] ?? ''));
}

/** 両方の版にある図形（id と名前で対応）の、重なりの順（文書の順）が入れ替わったか */
function orderChanged(a: Shape[], b: Shape[]): boolean {
    const key = (s: Shape) => `${s.isPic ? 'p' : 's'}:${s.id}:${s.name}`;
    // 番号も名前も同じ図形が複数あると、どれがどれか決められないので、順を見ない
    const unique = (list: Shape[]) => new Set(list.map(key)).size === list.length;
    if (!unique(a) || !unique(b)) { return false; }
    const at = new Map(a.map((s, i) => [key(s), i]));
    let last = -1;
    for (const s of b) {
        const i = at.get(key(s));
        if (i === undefined) { continue; }
        if (i < last) { return true; }
        last = i;
    }
    return false;
}

function samePos(a: Shape, b: Shape): boolean {
    return a.turn === b.turn && a.pos.length === b.pos.length && a.pos.every((v, i) => Math.abs(v - b.pos[i]) <= POS_TOLERANCE);
}

function compareShapes(a: Shape[], b: Shape[]): { list: ShapeChange[]; marks: [Marks, Marks] } {
    const marks: [Marks, Marks] = [[], []];
    const matchOf = new Map<number, number>(); // 新 → 旧
    const used = new Set<number>();
    // 鍵（id か名前）ごとに、まだ使っていない旧の図形の番号を並べておく。図形ごとに旧を全部見ない（O(n²) にしない。レビュー #1）
    const tryMatch = (keyOf: (x: Shape) => string | undefined) => {
        const byKey = new Map<string, number[]>();
        a.forEach((x, k) => {
            if (used.has(k)) { return; }
            const key = keyOf(x);
            if (key === undefined) { return; }
            const list = byKey.get(key);
            if (list) { list.push(k); } else { byKey.set(key, [k]); }
        });
        for (let j = 0; j < b.length; j++) {
            if (matchOf.has(j)) { continue; }
            const key = keyOf(b[j]);
            const list = key === undefined ? undefined : byKey.get(key);
            while (list && list.length && used.has(list[0])) { list.shift(); }
            const i = list?.shift();
            if (i !== undefined) { matchOf.set(j, i); used.add(i); }
        }
    };
    tryMatch((x) => (x.id ? `${x.isPic ? 'p' : 's'}:${x.id}` : undefined));
    tryMatch((x) => (x.name ? x.name : undefined));
    const out: ShapeChange[] = [];
    for (let j = 0; j < b.length; j++) {
        const y = b[j];
        const i = matchOf.get(j);
        if (i === undefined) {
            marks[1][j] = 'added';
            out.push({ status: 'added', name: y.name, ...(y.text ? { newText: y.text } : {}) });
            continue;
        }
        const x = a[i];
        const c: ShapeChange = { status: 'modified', name: y.name || x.name };
        let changed = false;
        if (x.text !== y.text) {
            Object.assign(c, { oldText: x.text, newText: y.text, inline: diffInline(x.text, y.text) });
            changed = true;
        } else if (x.isPic && y.isPic && x.media !== y.media) {
            c.newText = '画像を差し替え';
            changed = true;
        }
        const aspects = changedAspects(x.look, y.look);
        if (x.text === y.text && x.runLens !== y.runLens && !aspects.includes('文字の書式')) { aspects.push('文字の書式'); }
        if (aspects.length) { c.formatAspects = aspects; changed = true; }
        if (!samePos(x, y)) { c.moved = true; changed = true; }
        if (changed) { out.push(c); marks[0][i] = 'modified'; marks[1][j] = 'modified'; }
    }
    for (let i = 0; i < a.length; i++) {
        if (!used.has(i)) { marks[0][i] = 'deleted'; out.push({ status: 'deleted', name: a[i].name, ...(a[i].text ? { oldText: a[i].text } : {}) }); }
    }
    return { list: out, marks };
}

// ---------- 読み込み ----------

function relsPathOf(part: string): string {
    const i = part.lastIndexOf('/');
    return i < 0 ? `_rels/${part}.rels` : `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels`;
}

function dirOf(part: string): string {
    const i = part.lastIndexOf('/');
    return i < 0 ? '' : part.slice(0, i);
}

/** 接頭辞つきの属性（r:id・r:embed など）を、接頭辞を無視して探す */
function prefixedAttr(el: XmlElement, local: string): string | undefined {
    for (const k of Object.keys(el.attrs)) {
        if (k.includes(':') && localName(k) === local) { return el.attrs[k]; }
    }
    return undefined;
}

function findMainPart(zip: ZipReader): string {
    for (const r of parseRels(zip.readText('_rels/.rels'), '').values()) {
        if (!r.external && /\/officeDocument$/.test(r.type) && zip.has(r.target)) { return r.target; }
    }
    if (zip.has(MAIN_DEFAULT)) { return MAIN_DEFAULT; }
    throw new DiffFormatError('PowerPoint のプレゼンテーション（ppt/presentation.xml）が見つからない');
}

function readDeck(zip: ZipReader): Deck {
    const main = findMainPart(zip);
    const mainRelsPath = relsPathOf(main);
    const known = new Set<string>([main, mainRelsPath, '[Content_Types].xml']);
    const rels = parseRels(zip.readText(mainRelsPath), dirOf(main));
    const pres = parseXml(zip.readText(main)!);
    const list = firstChild(pres, 'sldIdLst');
    const slides: Slide[] = [];
    // スライドへのリンクは、リンク先の中身ではなく、どのスライドかで比べる（リンク先を編集しただけで、リンク元を変更にしない）
    const ids = new Map<string, string>();
    const masters = new Map<string, Layer>();
    const theme = themeColors(zip);
    for (const sid of list ? childrenNamed(list, 'sldId') : []) {
        const t = rels.get(prefixedAttr(sid, 'id') ?? '');
        if (t) { ids.set(t.target, sid.attrs.id ?? ''); }
    }
    for (const sid of list ? childrenNamed(list, 'sldId') : []) {
        const rid = prefixedAttr(sid, 'id');
        const target = rid ? rels.get(rid) : undefined;
        if (!target || target.external || !zip.has(target.target)) { continue; }
        slides.push(readSlide(zip, target.target, known, ids, masters, theme));
    }
    const sz = firstChild(pres, 'sldSz');
    const size = { w: Number(sz?.attrs.cx) || 9_144_000, h: Number(sz?.attrs.cy) || 6_858_000 };
    return { slides, known, zip, size };
}

function readSlide(zip: ZipReader, part: string, known: Set<string>, slideIds: Map<string, string>, masters: Map<string, Layer>, theme: Map<string, string>): Slide {
    known.add(part);
    const relsPath = relsPathOf(part);
    known.add(relsPath);
    const rels = parseRels(zip.readText(relsPath), dirOf(part));
    const root = parseXml(zip.readText(part)!);
    // 関係の番号（rId）は保存のたびに振り直されうるので、指す先の中身の指紋に直してから比べる
    const mediaOf = (rid: string) => {
        const r = rels.get(rid);
        if (!r || r.external) { return r ? `外部:${r.target}` : undefined; }
        if (/\/slide$/.test(r.type)) { return `スライド:${slideIds.get(r.target) ?? r.target}`; }
        if (/\/(image|media|video|audio)$/.test(r.type)) { known.add(r.target); }
        return zip.fingerprint(r.target);
    };
    const shapes = readShapes(root, mediaOf, theme);
    for (const x of shapes) {
        const m = x.view.mediaPart ? rels.get(x.view.mediaPart) : undefined;
        x.view.mediaPart = m && !m.external ? m.target : undefined;
    }
    // 位置の書いていないプレースホルダは、レイアウト、無ければマスターの同じ場所にある（絵を描くときの位置だけに使う）
    const inherited = placeholderShapes(zip, rels, masters, theme);
    for (const x of shapes) {
        if (x.ph === undefined || (x.pos.length === 4 && x.view.size && x.view.align)) { continue; }
        const base = inherited.filter((y) => y.ph !== undefined && ((x.phIdx !== undefined && y.phIdx === x.phIdx) || samePlaceholder(x.ph!, y.ph)));
        if (x.pos.length !== 4) { x.place = base.find((y) => y.pos.length === 4)?.pos; }
        x.view.size ??= base.find((y) => y.view.size)?.view.size ?? (/title/i.test(x.ph) ? 4000 : 2000);
        x.view.align ??= base.find((y) => y.view.align)?.view.align;
    }
    let notes: string | undefined;
    for (const r of rels.values()) {
        if (r.external || !/\/notesSlide$/.test(r.type) || !zip.has(r.target)) { continue; }
        known.add(r.target);
        known.add(relsPathOf(r.target));
        const ns = readShapes(parseXml(zip.readText(r.target)!), () => undefined, theme);
        notes = ns.filter((s) => s.ph === 'body').map((s) => s.text).join('\n');
        break;
    }
    const title = shapes.find((s) => s.ph === 'title' || s.ph === 'ctrTitle')?.text || undefined;
    const text = shapes.map((s) => s.text).filter((t) => t).join('\n');
    const key = shapes.map((s) => `${s.text}\u0001${s.isPic ? `${s.name}\u0001${s.media ?? ''}` : ''}`).join('\u0002');
    const cSld = firstChild(root, 'cSld');
    const bg = cSld ? firstChild(cSld, 'bg') : undefined;
    const look: Record<string, string> = {
        '背景': bg ? normXml(bg, mediaOf) : '',
        'アニメーション': firstChild(root, 'timing') ? normXml(firstChild(root, 'timing')!, mediaOf).replace(/ (?:id|spid|grpId)="[^"]*"/g, '') : '',
        '画面の切り替え': findAll(root, 'transition').slice(0, 1).map((e) => normXml(e, mediaOf)).join(''),
        '非表示': root.attrs.show === '0' || root.attrs.show === 'false' ? '1' : '',
    };
    const back = backgroundOf(root, theme) ?? inherited.bg;
    return { ...(back ? { bg: back } : {}), part, title, shapes, notes, key, text, look };
}

/** p:spTree の中の図形を、文書の順に平らに集める（グループは中身を展開。再帰を使わない） */
function samePlaceholder(a: string, b: string): boolean {
    const n = (x: string) => (x === 'ctrTitle' ? 'title' : x === 'obj' || x === 'subTitle' ? 'body' : x);
    return n(a) === n(b);
}

/** スライドのレイアウトとマスターの図形（レイアウトが先） */
function placeholderShapes(zip: ZipReader, slideRels: ReturnType<typeof parseRels>, cache: Map<string, Layer>, theme: Map<string, string>): Layer {
    const out: Layer = [];
    let rels = slideRels;
    for (const kind of [/\/slideLayout$/, /\/slideMaster$/]) {
        const r = [...rels.values()].find((x) => !x.external && kind.test(x.type));
        if (!r || !zip.has(r.target)) { break; }
        let shapes = cache.get(r.target);
        if (!shapes) {
            const root = parseXml(zip.readText(r.target)!);
            shapes = readShapes(root, () => undefined, theme);
            // マスターの既定の文字（題名は中央、など）
            const styles = firstChild(root, 'txStyles');
            for (const x of styles ? shapes : []) {
                const l = firstChild(firstChild(styles!, /title/i.test(x.ph ?? '') ? 'titleStyle' : 'bodyStyle') ?? styles!, 'lvl1pPr');
                if (!l || x.ph === undefined) { continue; }
                x.view.align ??= l.attrs.algn === 'ctr' ? 'center' : l.attrs.algn === 'r' ? 'right' : undefined;
                x.view.size ??= Number(firstChild(l, 'defRPr')?.attrs.sz) || undefined;
            }
            shapes.bg = backgroundOf(root, theme);
            cache.set(r.target, shapes);
        }
        for (const x of shapes) { out.push(x); }
        out.bg ??= shapes.bg;
        rels = parseRels(zip.readText(relsPathOf(r.target)), dirOf(r.target));
    }
    return out;
}

/** テーマの色（accent1 など → #RRGGBB）。絵のためだけに使う */
function themeColors(zip: ZipReader): Map<string, string> {
    const out = new Map<string, string>();
    const part = zip.names().filter((n) => /^ppt\/theme\/theme\d+\.xml$/.test(n)).sort()[0];
    const xml = part ? zip.readText(part) : undefined;
    const scheme = xml ? findAll(parseXml(xml), 'clrScheme')[0] : undefined;
    for (const c of scheme ? scheme.children.filter(isElement) : []) {
        const v = c.children.find(isElement);
        const hex = v?.attrs.lastClr ?? v?.attrs.val ?? '';
        if (/^[0-9a-fA-F]{6}$/.test(hex)) { out.set(localName(c.name), `#${hex}`); }
    }
    for (const [a, b] of [['tx1', 'dk1'], ['bg1', 'lt1'], ['tx2', 'dk2'], ['bg2', 'lt2']]) { const v = out.get(b); if (v) { out.set(a, v); } }
    return out;
}

/** 単色（srgbClr・schemeClr）を #RRGGBB に。濃さの調整は無視する */
function solidColor(parent: XmlElement | undefined, theme: Map<string, string>): string | undefined {
    const c = parent?.children.find(isElement);
    if (!c) { return undefined; }
    const v = c.attrs.val ?? '';
    if (localName(c.name) === 'srgbClr') { return /^[0-9a-fA-F]{6}$/.test(v) ? `#${v}` : undefined; }
    return localName(c.name) === 'schemeClr' ? theme.get(v) : undefined;
}

/** 背景の色。グラデーションは最初の色。画像や模様は unknown。書いていなければ undefined（レイアウト・マスターのを使う） */
function backgroundOf(root: XmlElement, theme: Map<string, string>): string | undefined {
    const cSld = firstChild(root, 'cSld');
    const bg = cSld ? firstChild(cSld, 'bg') : undefined;
    if (!bg) { return undefined; }
    const pr = firstChild(bg, 'bgPr');
    const stops = pr ? firstChild(pr, 'gradFill') : undefined;
    return (pr ? solidColor(firstChild(pr, 'solidFill'), theme) ?? (stops ? solidColor(findAll(stops, 'gs')[0], theme) : undefined) : solidColor(firstChild(bg, 'bgRef'), theme)) ?? 'unknown';
}

/** スライドの絵に使う見た目 */
function shapeView(el: XmlElement, spPr: XmlElement | undefined, isPic: boolean, theme: Map<string, string>): Shape['view'] {
    const rpr = findAll(el, 'rPr')[0] ?? findAll(el, 'defRPr')[0];
    const ppr = findAll(el, 'pPr')[0] ?? findAll(el, 'lvl1pPr')[0];
    const styled = firstChild(el, 'style');
    const noFill = spPr ? firstChild(spPr, 'noFill') : undefined;
    const blip = isPic ? findAll(el, 'blip')[0] : undefined;
    const algn = ppr?.attrs.algn;
    return {
        fill: solidColor(spPr ? firstChild(spPr, 'solidFill') : undefined, theme) ?? (noFill || !styled ? undefined : solidColor(firstChild(styled, 'fillRef'), theme)),
        color: solidColor(rpr ? firstChild(rpr, 'solidFill') : undefined, theme) ?? (styled ? solidColor(firstChild(styled, 'fontRef'), theme) : undefined),
        size: Number(rpr?.attrs.sz) || undefined,
        bold: rpr?.attrs.b === '1' || rpr?.attrs.b === 'true' || undefined,
        align: algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : undefined,
        mediaPart: blip ? prefixedAttr(blip, 'embed') : undefined,
        table: findAll(el, 'tbl').length > 0 || undefined,
    };
}

function readShapes(root: XmlElement, mediaOf: (rid: string) => string | undefined, theme: Map<string, string>): Shape[] {
    const tree = findAll(root, 'spTree')[0];
    if (!tree) { return []; }
    const out: Shape[] = [];
    // グループを動かす・拡大すると、中の図形の xfrm はそのままで見た目の位置が変わるので、グループの変換を掛けた位置で比べる
    interface Xf { sx: number; sy: number; dx: number; dy: number; turn: string }
    const stack: { el: XmlElement; xf: Xf }[] = tree.children.filter(isElement).reverse().map((el) => ({ el, xf: { sx: 1, sy: 1, dx: 0, dy: 0, turn: '' } }));
    while (stack.length) {
        const { el, xf } = stack.pop()!;
        const ln = localName(el.name);
        if (ln === 'grpSp' || ln === 'AlternateContent' || ln === 'Choice') {
            // グループと互換用の入れ物：中身を順に辿る（AlternateContent は最初の Choice だけ）
            const kids = ln === 'AlternateContent' ? el.children.filter(isElement).filter((c) => localName(c.name) === 'Choice').slice(0, 1) : el.children.filter(isElement);
            let inner = xf;
            const g = ln === 'grpSp' ? firstChild(el, 'grpSpPr') : undefined;
            const gx = g ? firstChild(g, 'xfrm') : undefined;
            if (gx) {
                const v = (n: string, a: string) => Number(firstChild(gx, n)?.attrs[a] ?? 0) || 0;
                const sx = v('chExt', 'cx') ? v('ext', 'cx') / v('chExt', 'cx') : 1;
                const sy = v('chExt', 'cy') ? v('ext', 'cy') / v('chExt', 'cy') : 1;
                inner = {
                    sx: xf.sx * sx, sy: xf.sy * sy,
                    dx: xf.dx + xf.sx * (v('off', 'x') - v('chOff', 'x') * sx), dy: xf.dy + xf.sy * (v('off', 'y') - v('chOff', 'y') * sy),
                    turn: xf.turn + turnOf(gx),
                };
            }
            for (let k = kids.length - 1; k >= 0; k--) { stack.push({ el: kids[k], xf: inner }); }
            continue;
        }
        if (ln !== 'sp' && ln !== 'pic' && ln !== 'graphicFrame' && ln !== 'cxnSp') { continue; }
        const s = readShape(el, ln === 'pic', mediaOf, theme);
        if (s.pos.length) { s.pos = [xf.dx + xf.sx * s.pos[0], xf.dy + xf.sy * s.pos[1], xf.sx * s.pos[2], xf.sy * s.pos[3]]; }
        s.turn = xf.turn + s.turn;
        out.push(s);
    }
    return out;
}

/** 回転と反転 */
function turnOf(xfrm: XmlElement): string {
    const t = [xfrm.attrs.rot, xfrm.attrs.flipH, xfrm.attrs.flipV].map((v) => (!v || v === '0' || v === 'false' ? '' : v)).join(',');
    return t === ',,' ? '' : t;
}

function readShape(el: XmlElement, isPic: boolean, mediaOf: (rid: string) => string | undefined, theme: Map<string, string>): Shape {
    const nv = el.children.find((c): c is XmlElement => isElement(c) && localName(c.name).startsWith('nv'));
    const cnv = nv ? firstChild(nv, 'cNvPr') : undefined;
    const nvPr = nv ? firstChild(nv, 'nvPr') : undefined;
    const phEl = nvPr ? firstChild(nvPr, 'ph') : undefined;
    const ph = phEl ? phEl.attrs.type ?? 'obj' : undefined;
    const spPr = firstChild(el, 'spPr');
    const xfrm = spPr ? firstChild(spPr, 'xfrm') : firstChild(el, 'xfrm');
    let pos: number[] = [];
    let turn = '';
    if (xfrm) {
        const off = firstChild(xfrm, 'off');
        const ext = firstChild(xfrm, 'ext');
        pos = [off?.attrs.x, off?.attrs.y, ext?.attrs.cx, ext?.attrs.cy].map((v) => Number(v ?? 0) || 0);
        turn = turnOf(xfrm);
    }
    let media: string | undefined;
    if (isPic) {
        const blip = findAll(el, 'blip')[0];
        const rid = blip ? prefixedAttr(blip, 'embed') ?? prefixedAttr(blip, 'link') : undefined;
        media = rid ? mediaOf(rid) : undefined;
    }
    return { id: cnv?.attrs.id ?? '', name: cnv?.attrs.name ?? '', text: shapeText(el), pos, turn, ...shapeLook(el, spPr, mediaOf), media, isPic, ph, phIdx: phEl?.attrs.idx, view: shapeView(el, spPr, isPic, theme) };
}

/**
 * 比べない属性：言語・校正の印・編集中の印。b="0" や algn="l" のような「既定に見える値」は外さない
 * （レイアウトの中央揃えを左揃えに直した、のような本当の変更がこれで書かれるため）
 */
const NOISE_ATTR = / (?:lang|altLang|dirty|err|noProof|smtClean|smtId|kumimoji|bmk)="[^"]*"/g;

/** XML を比べる形に：関係の番号は指す先の指紋に、比べない属性と拡張の入れ物（extLst）は外す */
function normXml(el: XmlElement, mediaOf: (rid: string) => string | undefined): string {
    return serialize(el)
        .replace(/ r:(?:embed|link|id|pict)="([^"]*)"/g, (_m, id: string) => ` ref="${mediaOf(id) ?? ''}"`)
        .replace(NOISE_ATTR, '')
        .replace(/<(a|p):extLst>[\s\S]*?<\/\1:extLst>|<(?:a|p):extLst\/>/g, '')
        .replace(/srgbClr val="([0-9a-fA-F]{6})"/g, (_m, c: string) => `srgbClr val="${c.toUpperCase()}"`)
        // 位置 0 のタブだけの並び：何も変えない（LibreOffice が保存のときに足す）
        .replace(/<a:tabLst><a:tab(?: algn="l")? pos="0"\/><\/a:tabLst>/g, '')
        .replace(/<a:(?:latin|ea|cs|sym)\/>|<a:(?:latin|ea|cs|sym) typeface=""\/>/g, '');
}

const FILLS = new Set(['solidFill', 'gradFill', 'blipFill', 'pattFill', 'noFill', 'grpFill']);

/** 図形の書式を、観点ごとの指紋に */
function shapeLook(el: XmlElement, spPr: XmlElement | undefined, mediaOf: (rid: string) => string | undefined): { look: Record<string, string>; runLens: string } {
    const kids = spPr ? spPr.children.filter(isElement) : [];
    const pick = (f: (ln: string) => boolean) => kids.filter((c) => f(localName(c.name))).map((c) => normXml(c, mediaOf)).join('');
    const style = firstChild(el, 'style');
    // 画像の切り抜き・明るさなど（画像そのものは media で比べる）
    const blipFill = firstChild(el, 'blipFill');
    // 文字の書式：同じ書式の文字の並びをつないだ列。文字の中身の変更は text で見るので、look では書式の並びだけを比べる。
    // 文字が同じときは、並びごとの文字の数（lens）も比べる（太字にする語を変えた、を見つける）
    const runs: string[] = [];
    const lens: number[] = [];
    for (const p of findAll(el, 'p')) {
        const ppr = firstChild(p, 'pPr');
        runs.push(`P${ppr ? normXml(ppr, mediaOf) : ''}`);
        lens.push(0);
        for (const r of p.children.filter(isElement)) {
            const ln = localName(r.name);
            if (ln !== 'r' && ln !== 'fld') { continue; }
            const rpr = firstChild(r, 'rPr');
            const k = rpr ? normXml(rpr, mediaOf).replace('<a:rPr/>', '') : '';
            if (runs[runs.length - 1] !== k) { runs.push(k); lens.push(0); }
            lens[lens.length - 1] += findAll(r, 't').reduce((n, t) => n + textContent(t).length, 0);
        }
    }
    const tbl = findAll(el, 'tbl')[0];
    const bodyPr = findAll(el, 'bodyPr')[0];
    const look = {
        '塗りつぶし': pick((n) => FILLS.has(n)),
        '線': pick((n) => n === 'ln'),
        '形': pick((n) => n === 'prstGeom' || n === 'custGeom'),
        '効果': pick((n) => /^(effectLst|effectDag|scene3d|sp3d)$/.test(n)),
        '図形のスタイル': style ? normXml(style, mediaOf) : '',
        '画像の調整': blipFill ? normXml(blipFill, () => '') : '',
        '文字の書式': runs.join('\u0001'),
        // 自動の縮小の割合（fontScale など）は、文字の量で変わる計算の結果なので外す
        '文字の配置': bodyPr ? normXml(bodyPr, mediaOf).replace(/ (?:fontScale|lnSpcReduction)="[^"]*"/g, '') : '',
        '表の書式': tbl ? [...findAll(tbl, 'tblPr'), ...findAll(tbl, 'gridCol'), ...findAll(tbl, 'tcPr')].map((e) => normXml(e, mediaOf)).join('') : '',
    };
    return { look, runLens: lens.join(',') };
}

/** 図形の文字。段落（a:p）を改行でつなぐ。表（a:tbl）のセルの段落も同じ */
function shapeText(el: XmlElement): string {
    const paras: string[] = [];
    for (const p of findAll(el, 'p')) {
        let s = '';
        for (const d of descendants(p)) {
            const ln = localName(d.name);
            if (ln === 't') { s += textContent(d); } else if (ln === 'br') { s += '\n'; }
        }
        paras.push(s);
    }
    return paras.join('\n');
}
