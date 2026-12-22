/**
 * Excel ブックの、セル以外の部分の差分（xlsx.ts が使う）。VS Code に依存しない。
 * 条件付き書式・入力規則・リンク・コメント・グラフ・画像・図形・名前の定義・列の幅・印刷の設定・保護・フィルター。
 *
 * 考え方：それぞれを FeatureItem（種類・場所・説明・指紋）の列にして、旧と新を compareItems で比べる。
 * 旧の場所と式は、行・列の挿入と削除に合わせて新の番地へ移してから比べる（map。セルの式と同じ。table.ts）ので、
 * 行を挿入しただけで「条件付き書式の範囲が変わった」にはしない。
 * グラフの中の数値の写し（numCache・strCache）は、セルの値が変われば変わるので比べない。
 */
import { ZipReader } from './zip';
import { XmlElement, childrenNamed, descendants, findAll, firstChild, isElement, localName, parseRels, parseXml, serialize, textContent } from './xml';
import { boolAttr, colorText, dxfText, richText } from './xlsxFormat';
import { a1 } from './table';
import { FeatureChange, FeatureKind } from './types';

export interface FeatureItem {
    kind: FeatureKind;
    /** 場所（セルの範囲・名前・グラフの番号）。同じ種類で同じ場所なら、同じものの変更とみなす */
    where: string;
    /** 利用者に見せる説明 */
    text: string;
    /** 比べる指紋（text より細かい。text が同じでも sig が違えば変更） */
    sig: string;
    /** 位置と大きさ（EMU。左上・右下のセルの中のずれ）。POS_TOLERANCE までの違いは同じとみなす */
    pos?: number[];
    /**
     * 右下のセル：[行・列の挿入に合わせて移した番地, 元の番地]。グラフの範囲の中に行を足したとき、一緒に伸びる設定なら前者、
     * 大きさを保つ設定なら後者になる。どちらも利用者が大きさを変えたのではない
     */
    ends?: string[];
}

/** 保存のたびの丸めの揺れ（LibreOffice は 360 EMU ずつ変える）を変更にしない。1270 EMU は 0.1 ポイント */
const POS_TOLERANCE = 1270;
/** 場所が「グラフ 1」のような並び順の番号の種類。1 つ消すと番号がずれるので、中身を先に対応づける */
const ORDINAL_KINDS = new Set<FeatureKind>(['chart', 'image', 'shape']);

/** シートの XML のうち、セルの部分（sheetData）を除いた残りがこれより大きければ読まない（DOM にするため） */
const MAX_TAIL = 32 * 1024 * 1024;

const OPERATORS: Record<string, string> = {
    lessThan: '<', lessThanOrEqual: '≦', equal: '=', notEqual: '≠', greaterThanOrEqual: '≧', greaterThan: '>',
    between: '範囲内', notBetween: '範囲外', containsText: 'を含む', notContains: 'を含まない', beginsWith: 'で始まる', endsWith: 'で終わる',
};
const CF_TYPES: Record<string, string> = {
    cellIs: 'セルの値', expression: '数式', colorScale: 'カラースケール', dataBar: 'データバー', iconSet: 'アイコン', top10: '上位・下位',
    uniqueValues: '一意の値', duplicateValues: '重複する値', containsText: '文字列', notContainsText: '文字列', beginsWith: '文字列', endsWith: '文字列',
    containsBlanks: '空白', notContainsBlanks: '空白以外', containsErrors: 'エラー', notContainsErrors: 'エラー以外', timePeriod: '日付', aboveAverage: '平均',
};
const DV_TYPES: Record<string, string> = {
    whole: '整数', decimal: '小数', list: 'リスト', date: '日付', time: '時刻', textLength: '文字の長さ', custom: '数式', none: 'すべて',
};

type MapFormula = (f: string) => string;

/** 空白区切りの範囲（A1:B2 D1）を、範囲ごとに移して並べる。消えた範囲は落とす */
function mapRanges(sqref: string, map: MapFormula): string {
    return sqref.split(/\s+/).filter(Boolean).map(map).filter((r) => !r.includes('#REF!')).sort().join(' ');
}

function between(op: string | undefined): boolean { return op === 'between' || op === 'notBetween'; }

function condition(op: string | undefined, f: string[]): string {
    if (between(op)) { return `${f[0] ?? ''} 〜 ${f[1] ?? ''} の${OPERATORS[op!]}`; }
    return `${op ? OPERATORS[op] ?? op : ''} ${f[0] ?? ''}`.trim();
}

/** シートの XML（セルの部分を除いた残り）から読む */
export function sheetItems(tail: string, zip: ZipReader, part: string, dxfs: readonly XmlElement[], map: MapFormula, warnings: string[]): FeatureItem[] {
    if (tail.length > MAX_TAIL) { warnings.push('シートの設定が大きすぎるので、条件付き書式などは比べていない'); return []; }
    const items: FeatureItem[] = [];
    const root = parseXml(tail);
    const add = (kind: FeatureKind, where: string, text: string, sig = text) => { if (where) { items.push({ kind, where, text, sig }); } };
    const rels = parseRels(zip.readText(relsOf(part)), dirOf(part));

    for (const cf of childrenNamed(root, 'conditionalFormatting')) {
        const where = mapRanges(cf.attrs.sqref ?? '', map);
        for (const r of childrenNamed(cf, 'cfRule')) {
            const type = r.attrs.type ?? '';
            const f = childrenNamed(r, 'formula').map((x) => map(textContent(x)));
            const look = r.attrs.dxfId !== undefined ? dxfText(dxfs[Number(r.attrs.dxfId)]) : '';
            const bits = [CF_TYPES[type] ?? type];
            if (type === 'cellIs') { bits.push(condition(r.attrs.operator, f)); } else if (r.attrs.text) { bits.push(`「${r.attrs.text}」`); } else if (f.length) { bits.push(f.join('、')); }
            if (type === 'top10') { bits.push(`${boolAttr(r.attrs.bottom) ? '下位' : '上位'} ${r.attrs.rank ?? ''}${boolAttr(r.attrs.percent) ? '%' : ''}`); }
            if (type === 'aboveAverage') { bits.push(boolAttr(r.attrs.aboveAverage, true) ? 'より上' : 'より下'); }
            if (type === 'timePeriod' && r.attrs.timePeriod) { bits.push(r.attrs.timePeriod); }
            for (const g of ['colorScale', 'dataBar', 'iconSet']) {
                const e = firstChild(r, g);
                if (!e) { continue; }
                const stops = childrenNamed(e, 'cfvo').map((v) => `${v.attrs.type}${v.attrs.val !== undefined ? ' ' + v.attrs.val : ''}`);
                bits.push([e.attrs.iconSet ?? '', ...stops, ...childrenNamed(e, 'color').map(colorText)].filter(Boolean).join('、'));
            }
            if (boolAttr(r.attrs.stopIfTrue)) { bits.push('（ここで止める）'); }
            add('conditionalFormat', where, `${bits.filter(Boolean).join(' ')}${look ? ` → ${look}` : ''}`);
        }
    }
    const dvs = firstChild(root, 'dataValidations');
    for (const v of dvs ? childrenNamed(dvs, 'dataValidation') : []) {
        const type = v.attrs.type ?? 'none';
        const f1 = firstChild(v, 'formula1');
        const f2 = firstChild(v, 'formula2');
        const op = v.attrs.operator ?? 'between';
        const isCompare = type !== 'list' && type !== 'custom' && type !== 'none';
        const fs = [f1, f2].map((x) => (x ? map(textContent(x)) : ''));
        const cond = isCompare ? condition(op, fs) : fs[0];
        // 入力のときの案内とエラーの文（表示するときだけ）
        const note = [
            boolAttr(v.attrs.showInputMessage) ? [v.attrs.promptTitle, v.attrs.prompt].filter(Boolean).join('：') : '',
            boolAttr(v.attrs.showErrorMessage) ? [v.attrs.errorTitle, v.attrs.error].filter(Boolean).join('：') : '',
        ].filter(Boolean).join(' / ');
        add('validation', mapRanges(v.attrs.sqref ?? '', map), `${DV_TYPES[type] ?? type} ${cond}${note ? `（${note}）` : ''}`.trim());
    }
    // 拡張（x14）：Excel は、別のシートを参照する入力規則や新しい条件付き書式をここに書く
    const ext = firstChild(root, 'extLst');
    if (ext) {
        const rest: string[] = [];
        for (const e of childrenNamed(ext, 'ext')) {
            const dvx = firstChild(e, 'dataValidations');
            for (const v of dvx ? childrenNamed(dvx, 'dataValidation') : []) {
                const type = v.attrs.type ?? 'none';
                const fs = ['formula1', 'formula2'].map((n) => { const x = firstChild(v, n); return x ? map(textContent(x)) : ''; });
                const sq = firstChild(v, 'sqref');
                const cond = type === 'list' || type === 'custom' || type === 'none' ? fs[0] : condition(v.attrs.operator ?? 'between', fs);
                add('validation', mapRanges(sq ? textContent(sq) : '', map), `${DV_TYPES[type] ?? type} ${cond}`.trim());
            }
            if (!dvx) { rest.push(serialize(e).replace(/ (?:[A-Za-z0-9]+:)?(?:uid|id)="[^"]*"/g, '')); }
        }
        // 中身は読まないが、変わったことは出す。式の番地は移せないので、行・列の挿入だけでも出ることがある
        if (rest.length) { add('setting', '拡張の設定', '（中身は読んでいない）', rest.join('')); }
    }
    const links = firstChild(root, 'hyperlinks');
    for (const h of links ? childrenNamed(links, 'hyperlink') : []) {
        const id = Object.entries(h.attrs).find(([k]) => k.includes(':') && localName(k) === 'id')?.[1];
        const target = [id ? rels.get(id)?.target ?? '' : '', h.attrs.location ? `#${map(h.attrs.location)}` : ''].join('');
        add('link', mapRanges(h.attrs.ref ?? '', map), target);
    }
    // 設定：シートに 1 つずつ
    const auto = firstChild(root, 'autoFilter');
    if (auto) { add('setting', 'フィルター', mapRanges(auto.attrs.ref ?? '', map), `${mapRanges(auto.attrs.ref ?? '', map)}${auto.children.filter(isElement).map(serialize).join('')}`); }
    const prot = firstChild(root, 'sheetProtection');
    if (prot && boolAttr(prot.attrs.sheet)) { add('setting', 'シートの保護', 'あり', `あり ${attrsText(prot, /^(hash|salt|password|spinCount|algorithmName)/)}`); }
    const pr = firstChild(root, 'sheetPr');
    const tab = pr ? colorText(firstChild(pr, 'tabColor')) : '';
    if (tab) { add('setting', '見出しの色', tab); }
    const pane = findAll(root, 'pane')[0];
    if (pane && /^frozen/.test(pane.attrs.state ?? '')) { add('setting', 'ウィンドウ枠の固定', `上 ${Number(pane.attrs.ySplit ?? 0)} 行・左 ${Number(pane.attrs.xSplit ?? 0)} 列`); }
    const page: string[] = [];
    const ps = firstChild(root, 'pageSetup');
    if (ps) {
        if (ps.attrs.orientation === 'landscape') { page.push('横向き'); }
        if (ps.attrs.paperSize) { page.push(`用紙 ${ps.attrs.paperSize}`); }
        if (ps.attrs.scale && ps.attrs.scale !== '100') { page.push(`${ps.attrs.scale}%`); }
    }
    const hf = firstChild(root, 'headerFooter');
    for (const c of hf ? hf.children.filter(isElement) : []) {
        const t = textContent(c);
        if (t) { page.push(`${localName(c.name)}：${t}`); }
    }
    if (page.length) { add('setting', '印刷の設定', page.join('、')); }

    // コメント（メモ）
    for (const r of rels.values()) {
        if (r.external || !/\/comments$/.test(r.type)) { continue; }
        const xml = zip.readText(r.target);
        if (!xml) { continue; }
        const c = parseXml(xml);
        const authors = findAll(c, 'author').map(textContent);
        for (const m of findAll(c, 'comment')) {
            const author = authors[Number(m.attrs.authorId ?? 0)] ?? '';
            add('comment', mapRanges(m.attrs.ref ?? '', map), `${author ? author + '：' : ''}${richText(m)}`);
        }
    }
    // グラフ・画像・図形
    for (const d of [firstChild(root, 'drawing')]) {
        const id = d ? Object.entries(d.attrs).find(([k]) => localName(k) === 'id')?.[1] : undefined;
        const target = id ? rels.get(id) : undefined;
        if (target && !target.external && zip.has(target.target)) { items.push(...drawingItems(zip, target.target, map)); }
    }
    return items;
}

function attrsText(el: XmlElement, skip: RegExp): string {
    return Object.keys(el.attrs).sort().filter((k) => !skip.test(k)).map((k) => `${k}=${el.attrs[k]}`).join(' ');
}

function relsOf(part: string): string {
    const i = part.lastIndexOf('/');
    return i < 0 ? `_rels/${part}.rels` : `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels`;
}

function dirOf(part: string): string { const i = part.lastIndexOf('/'); return i < 0 ? '' : part.slice(0, i); }

/** シートの部品から関係で結ばれていて、ここで読む部品（otherParts に出さない）。コメントの表示用の vmlDrawing も含む */
export function featureParts(zip: ZipReader, sheetPart: string): string[] {
    const out = [relsOf(sheetPart)];
    for (const r of parseRels(zip.readText(relsOf(sheetPart)), dirOf(sheetPart)).values()) {
        if (r.external) { continue; }
        if (/\/(comments|vmlDrawing)$/.test(r.type)) { out.push(r.target); }
        if (!/\/drawing$/.test(r.type)) { continue; }
        out.push(r.target, relsOf(r.target));
        for (const c of parseRels(zip.readText(relsOf(r.target)), dirOf(r.target)).values()) {
            if (!c.external && /\/(chart|image)$/.test(c.type)) { out.push(c.target); }
        }
    }
    return out;
}

const CHART_TYPES: Record<string, string> = {
    barChart: '棒', bar3DChart: '3-D 棒', lineChart: '折れ線', line3DChart: '3-D 折れ線', pieChart: '円', pie3DChart: '3-D 円', doughnutChart: 'ドーナツ',
    areaChart: '面', area3DChart: '3-D 面', scatterChart: '散布図', bubbleChart: 'バブル', radarChart: 'レーダー', stockChart: '株価', surfaceChart: '等高線', surface3DChart: '3-D 等高線', ofPieChart: '補助円',
};

/** 描画の部品（グラフ・画像・図形）。場所は左上のセル */
function drawingItems(zip: ZipReader, part: string, map: MapFormula): FeatureItem[] {
    const out: FeatureItem[] = [];
    const rels = parseRels(zip.readText(relsOf(part)), dirOf(part));
    const root = parseXml(zip.readText(part)!);
    const count: Record<string, number> = {};
    for (const anchor of root.children.filter(isElement)) {
        const from = firstChild(anchor, 'from');
        const num = (n: string) => Number(from && firstChild(from, n) ? textContent(firstChild(from, n)!) : NaN);
        const cell = from && Number.isInteger(num('row')) && Number.isInteger(num('col')) ? map(a1(num('row') + 1, num('col') + 1)) : '';
        const at = cell && !cell.includes('#REF!') ? cell : '';
        // 右下のセル（大きさ）と、セルの中のずれ
        const to = firstChild(anchor, 'to');
        const val = (e: XmlElement | undefined, n: string) => { const x = e ? firstChild(e, n) : undefined; return x ? Number(textContent(x)) || 0 : 0; };
        const rawEnd = to ? a1(val(to, 'row') + 1, val(to, 'col') + 1) : '';
        const ends = [to ? map(rawEnd) : '', rawEnd];
        const ext = firstChild(anchor, 'ext');
        const pos = [val(from, 'colOff'), val(from, 'rowOff'), val(to, 'colOff'), val(to, 'rowOff'), Number(ext?.attrs.cx ?? 0) || 0, Number(ext?.attrs.cy ?? 0) || 0];
        const name = [...descendants(anchor)].find((e) => localName(e.name) === 'cNvPr')?.attrs.name ?? '';
        const ref = (local: string, attr: string) => {
            const e = findAll(anchor, local)[0];
            const id = e ? Object.entries(e.attrs).find(([k]) => k.includes(':') && localName(k) === attr)?.[1] : undefined;
            const r = id ? rels.get(id) : undefined;
            return r && !r.external ? r.target : undefined;
        };
        const push = (kind: FeatureKind, label: string, text: string, sig: string) => {
            count[kind] = (count[kind] ?? 0) + 1;
            // 名前は保存のたびに変わりうるので、場所は種類ごとの番号にする
            out.push({ kind, where: `${label} ${count[kind]}`, text: `${text}${at ? `（${at}）` : ''}`, sig: `${sig}\u0001${at}`, pos, ends });
        };
        const chart = ref('chart', 'id');
        const image = ref('blip', 'embed');
        if (chart && zip.has(chart)) {
            const c = readChart(parseXml(zip.readText(chart)!), map);
            push('chart', 'グラフ', c.text, `${c.text}\u0001${c.look}`);
        } else if (image) {
            push('image', '画像', name, `${zip.fingerprint(image) ?? ''}\u0001${lookOf(anchor)}`);
        } else {
            const text = richText(anchor);
            push('shape', '図形', text || name, `${text || name}\u0001${lookOf(anchor)}`);
        }
    }
    return out;
}

/** 画像・図形の見た目（塗り・線・形・文字の書式など）の指紋。名前・番号・関係の番号と、位置（anchor で見る）は外す */
function lookOf(anchor: XmlElement): string {
    const body = anchor.children.filter(isElement).find((e) => /^(sp|pic|grpSp|cxnSp|graphicFrame)$/.test(localName(e.name)));
    if (!body) { return ''; }
    return serialize(body)
        .replace(/<(?:\w+:)?cNvPr\b[^<>]*>/g, '').replace(/ r:(?:embed|link|id)="[^"]*"/g, '')
        .replace(/<a:(?:off|ext|chOff|chExt) [^<>]*>/g, '').replace(/ (?:lang|altLang|dirty|err|noProof)="[^"]*"/g, '');
}

/** グラフの種類・題・系列（参照するセルの範囲）。look は、数値の写しを除いた見た目の設定の指紋 */
function readChart(root: XmlElement, map: MapFormula): { text: string; look: string } {
    const chart = firstChild(root, 'chart') ?? root;
    const plot = firstChild(chart, 'plotArea');
    const kinds: string[] = [];
    const series: string[] = [];
    const formula = (el: XmlElement | undefined) => {
        const f = el ? findAll(el, 'f')[0] : undefined;
        return f ? map(textContent(f)) : '';
    };
    for (const g of plot ? plot.children.filter(isElement) : []) {
        const ln = localName(g.name);
        if (!CHART_TYPES[ln]) { continue; }
        const dir = firstChild(g, 'barDir')?.attrs.val === 'bar' ? '横' : '';
        kinds.push(`${dir}${CHART_TYPES[ln]}`);
        for (const s of childrenNamed(g, 'ser')) {
            const val = formula(firstChild(s, 'val') ?? firstChild(s, 'yVal'));
            const cat = formula(firstChild(s, 'cat') ?? firstChild(s, 'xVal'));
            series.push([formula(firstChild(s, 'tx')), val, cat ? `横 ${cat}` : ''].filter(Boolean).join(' '));
        }
    }
    const titleEl = firstChild(chart, 'title');
    const title = titleEl ? richText(titleEl) : '';
    const text = `${kinds.join('・') || 'グラフ'}グラフ${title ? `「${title}」` : ''}${series.length ? ` 系列：${series.join(' / ')}` : ''}`;
    // それ以外の設定（軸・凡例・積み上げ・色など）は、数値の写しと式（上で比べる）・言語・拡張を外した全体の指紋で比べる
    const look = serialize(root)
        .replace(/<c:(numCache|strCache|multiLvlStrCache)>[\s\S]*?<\/c:\1>/g, '')
        .replace(/<c:f>[^<]*<\/c:f>/g, '')
        .replace(/<c:lang [^<>]*>|<c:date1904 [^<>]*>|<c:externalData[\s\S]*?<\/c:externalData>/g, '')
        // 軸の番号は保存のたびに振り直される
        .replace(/<c:(?:axId|crossAx) [^<>]*>/g, '').replace(/ sourceLinked="[^"]*"/g, '')
        .replace(/ (?:lang|altLang|dirty|err|xmlns:\w+)="[^"]*"/g, '')
        .replace(/srgbClr val="([0-9a-fA-F]{6})"/g, (_m, c: string) => `srgbClr val="${c.toUpperCase()}"`);
    return { text, look };
}

/** 名前の定義。シートごとの名前は「シート!名前」 */
export function nameItems(wb: XmlElement, sheetNames: readonly string[], map: MapFormula, renamed: (sheet: string) => string): FeatureItem[] {
    const out: FeatureItem[] = [];
    const list = firstChild(wb, 'definedNames');
    for (const d of list ? childrenNamed(list, 'definedName') : []) {
        const raw = d.attrs.name ?? '';
        if (/_FilterDatabase$/.test(raw)) { continue; } // フィルターが自動で作る
        const label = raw === '_xlnm.Print_Area' ? '印刷範囲' : raw === '_xlnm.Print_Titles' ? '印刷のタイトル' : raw;
        const local = d.attrs.localSheetId !== undefined ? sheetNames[Number(d.attrs.localSheetId)] : undefined;
        const text = map(textContent(d));
        out.push({ kind: 'name', where: `${local ? renamed(local) + '!' : ''}${label}`, text, sig: text });
    }
    return out;
}

/**
 * 旧と新を比べる。①場所も中身も同じものを除く ②同じ場所で残ったもの → 変更 ③中身が同じで場所が違うもの → 場所の変更 ④残り → 追加・削除。
 * 種類ごとに、鍵の一覧で対応づける（線形）
 */
export function compareItems(a: readonly FeatureItem[], b: readonly FeatureItem[]): FeatureChange[] {
    const out: FeatureChange[] = [];
    let ra = [...a];
    let rb = [...b];
    const match = (key: (x: FeatureItem) => string | undefined, onMatch: (o: FeatureItem, n: FeatureItem) => void) => {
        const byKey = new Map<string, FeatureItem[]>();
        for (const x of ra) { const k = key(x); if (k === undefined) { continue; } const l = byKey.get(k); if (l) { l.push(x); } else { byKey.set(k, [x]); } }
        for (const l of byKey.values()) { l.reverse(); }
        const usedA = new Set<FeatureItem>();
        rb = rb.filter((n) => {
            const k = key(n);
            const o = k === undefined ? undefined : byKey.get(k)?.pop();
            if (!o) { return true; }
            usedA.add(o);
            onMatch(o, n);
            return false;
        });
        ra = ra.filter((x) => !usedA.has(x));
    };
    const S = '\u0002';
    const samePos = (o: FeatureItem, n: FeatureItem) => (!o.ends || !n.ends || o.ends.includes(n.ends[1])) && (!o.pos || !n.pos || o.pos.every((v, k) => Math.abs(v - n.pos![k]) <= POS_TOLERANCE));
    const modified = (o: FeatureItem, n: FeatureItem) => out.push({
        kind: n.kind, status: 'modified', where: n.where, old: o.text, new: n.text,
        ...(o.text === n.text ? { note: o.sig === n.sig || sameLook(o, n) ? '位置・大きさが変わった' : '見た目の設定が変わった' } : {}),
    });
    /** 指紋の最初の部分（場所を除いたもの）が同じか */
    const sameLook = (o: FeatureItem, n: FeatureItem) => ORDINAL_KINDS.has(n.kind) && o.sig.split('\u0001').slice(0, -1).join() === n.sig.split('\u0001').slice(0, -1).join();
    const onSame = (o: FeatureItem, n: FeatureItem) => { if (!samePos(o, n)) { modified(o, n); } };
    match((x) => [x.kind, x.where, x.sig].join(S), onSame);
    // 並び順の番号の種類は、番号が変わっても中身が同じなら同じもの（前のグラフを消すと番号がずれる）
    match((x) => (ORDINAL_KINDS.has(x.kind) ? [x.kind, x.sig].join(S) : undefined), onSame);
    match((x) => [x.kind, x.where].join(S), modified);
    match((x) => (ORDINAL_KINDS.has(x.kind) ? undefined : [x.kind, x.sig].join(S)), (o, n) => out.push({ kind: n.kind, status: 'modified', where: n.where, oldWhere: o.where, old: o.text, new: n.text }));
    for (const n of rb) { out.push({ kind: n.kind, status: 'added', where: n.where, new: n.text }); }
    for (const o of ra) { out.push({ kind: o.kind, status: 'deleted', where: o.where, old: o.text }); }
    return out;
}
