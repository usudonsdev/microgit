/**
 * Excel ブック（xlsx・xlsm）の差分ドライバ（docs/structured-diff.md §3.1）。VS Code に依存しない。
 *
 * 読むもの：ブック（xl/workbook.xml：シートの名前・順序・sheetId）、関係（xl/_rels/workbook.xml.rels）、
 * 共有文字列（xl/sharedStrings.xml）、書式（xl/styles.xml の cellXfs と、そこから参照する numFmt・font・fill・border）、
 * シート（xl/worksheets/*.xml のセル・式・結合セル）。比べ方は table.ts。
 * - シートは sheetId で対応づける（名前を変えても同じシート）。無ければ名前で
 * - 共有文字列は番号ではなく中身で比べる（番号は保存のたびに振り直されうる）
 * - 共有の式（t="shared"）は、セルごとの式に展開してから比べる
 * - 書式は番号ではなく、参照先の中身（数値の書式・フォント・塗りつぶし・罫線・配置）で比べる
 * シートの XML は大きくなりうるので、DOM にせず正規表現で走査する（セル・行・結合セルだけ）。
 * セル以外の部分（条件付き書式・入力規則・名前の定義・グラフ・コメントなど）は xlsxFeatures.ts。
 * 他のシートへの参照を含む式は、そのシートの行・列の挿入と削除・改名に合わせて参照を移してから比べる（2 周目。prepareForeignRefs）。
 * 解釈しない部品（ピボット・マクロなど）は otherParts に「変わった」とだけ出す。
 */
import { otherPartChanges, looksLikeZip, ZipReader } from './zip';
import { childrenNamed, decodeEntities, firstChild, parseRels, parseXml, textContent, XmlElement, localName, isElement } from './xml';
import { alignGrids, cellKey, colName, diffGrids, Grid, GridAlignment, dropOwnSheet, plainSheetQuotes, sheetQualifier, setComparisonFormula, shiftFormula, parseA1 } from './table';
import { alignmentText, borderText, boolAttr, dateKind, DateKind, fillText, fontText, normNumFmt, protectionText, serialToText } from './xlsxFormat';
import { buildSheetPreview } from './sheetPreview';
import { compareItems, featureParts, nameItems, sheetItems } from './xlsxFeatures';
import { CellSnapshot, DiffContext, DiffDriver, DiffInput, DiffLimitError, DiffFormatError, FeatureChange, SheetDiff, TableDiff, baseOf, extOf } from './types';

interface SheetInfo { name: string; sheetId: string; part: string; index: number; state?: string }

interface Book {
    zip: ZipReader;
    sheets: SheetInfo[];
    known: Set<string>;
    styleSigs: string[];
    styleAspects: Map<string, Record<string, string>>;
    numFmts: string[];
    /** 書式の番号 → 日付・時刻の書式ならその種類 */
    dateKinds: (DateKind | undefined)[];
    date1904: boolean;
    shared: string[];
    /** 条件付き書式の見た目（styles.xml の dxfs） */
    dxfs: XmlElement[];
    wb: XmlElement;
}

/** シート 1 枚。tail は XML のうちセルの部分を除いた残り */
interface SheetData { grid: Grid; tail: string; hiddenRows: number[] }

function emptySheet(): SheetData { return { grid: { rows: 0, cols: 0, cells: new Map(), merges: [] }, tail: '', hiddenRows: [] }; }

const BUILTIN_NUMFMT: Record<number, string> = {
    0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
    14: 'yyyy/m/d', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy/m/d h:mm',
    37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

function readBook(buf: Buffer, ctx: DiffContext): Book {
    const zip = new ZipReader(buf, ctx.limits);
    const known = new Set<string>(['[Content_Types].xml', '_rels/.rels']);
    // ブックの部品の場所（ふつうは xl/workbook.xml）
    let wbPart = 'xl/workbook.xml';
    const rootRels = parseRels(zip.readText('_rels/.rels'), '');
    for (const r of rootRels.values()) {
        if (/officeDocument$/.test(r.type) && !r.external) { wbPart = r.target; }
    }
    const wbXml = zip.readText(wbPart);
    if (!wbXml) { throw new DiffFormatError('ブック（workbook.xml）が無い。xlsx ではないか、壊れている'); }
    known.add(wbPart);
    const wbDir = wbPart.includes('/') ? wbPart.slice(0, wbPart.lastIndexOf('/')) : '';
    const relsPart = `${wbDir ? wbDir + '/' : ''}_rels/${wbPart.split('/').pop()}.rels`;
    known.add(relsPart);
    const rels = parseRels(zip.readText(relsPart), wbDir);
    const wb = parseXml(wbXml);
    const sheetsEl = firstChild(wb, 'sheets');
    const sheets: SheetInfo[] = [];
    for (const s of sheetsEl ? childrenNamed(sheetsEl, 'sheet') : []) {
        const rid = Object.entries(s.attrs).find(([k]) => localName(k) === 'id' && k.includes(':'))?.[1];
        const rel = rid ? rels.get(rid) : undefined;
        if (!rel || rel.external || !/worksheet$/.test(rel.type)) { continue; } // グラフシートなどは otherParts へ
        sheets.push({ name: s.attrs.name ?? '', sheetId: s.attrs.sheetId ?? '', part: rel.target, index: sheets.length, state: s.attrs.state });
        known.add(rel.target);
        for (const x of featureParts(zip, rel.target)) { known.add(x); }
    }
    for (const r of rels.values()) { if (/\/calcChain$/.test(r.type)) { known.add(r.target); } } // 計算の順の覚え書き。中身から作り直される
    const wbPr = firstChild(wb, 'workbookPr');
    const date1904 = boolAttr(wbPr?.attrs.date1904);

    // 共有文字列（ふりがな rPh は外す）
    const shared: string[] = [];
    for (const r of rels.values()) {
        if (/sharedStrings$/.test(r.type)) {
            known.add(r.target);
            const xml = zip.readText(r.target);
            if (xml) {
                const sst = parseXml(xml);
                for (const si of childrenNamed(sst, 'si')) { shared.push(siText(si)); }
            }
        }
    }

    // 書式
    const styleSigs: string[] = [];
    const styleAspects = new Map<string, Record<string, string>>();
    const numFmts: string[] = [];
    const dxfs: XmlElement[] = [];
    for (const r of rels.values()) {
        if (!/styles$/.test(r.type)) { continue; }
        known.add(r.target);
        const xml = zip.readText(r.target);
        if (!xml) { continue; }
        const st = parseXml(xml);
        const custom = new Map<number, string>();
        const nf = firstChild(st, 'numFmts');
        for (const f of nf ? childrenNamed(nf, 'numFmt') : []) { custom.set(Number(f.attrs.numFmtId), f.attrs.formatCode ?? ''); }
        const list = (parent: string, child: string) => {
            const p = firstChild(st, parent);
            return p ? childrenNamed(p, child) : [];
        };
        // 同じ見た目なら同じ文字列になる形にしてから比べる（xlsxFormat.ts。保存のたびに変わる書き方の違いを変更にしない）
        const fonts = list('fonts', 'font').map(fontText);
        const fills = list('fills', 'fill').map((e) => fillText(e));
        const borders = list('borders', 'border').map(borderText);
        dxfs.push(...list('dxfs', 'dxf'));
        const xfs = firstChild(st, 'cellXfs');
        for (const xf of xfs ? childrenNamed(xfs, 'xf') : []) {
            const id = Number(xf.attrs.numFmtId ?? 0);
            const fmt = normNumFmt(custom.get(id) ?? BUILTIN_NUMFMT[id] ?? `#${id}`);
            const align = firstChild(xf, 'alignment');
            const prot = firstChild(xf, 'protection');
            const aspects: Record<string, string> = {
                '数値の書式': fmt,
                'フォント': fonts[Number(xf.attrs.fontId ?? 0)] ?? '',
                '塗りつぶし': fills[Number(xf.attrs.fillId ?? 0)] ?? '',
                '罫線': borders[Number(xf.attrs.borderId ?? 0)] ?? '',
                '配置': alignmentText(align),
                '保護': protectionText(prot),
            };
            const sig = JSON.stringify(aspects);
            styleSigs.push(sig);
            numFmts.push(fmt);
            styleAspects.set(sig, aspects);
        }
    }
    return { zip, sheets, known, styleSigs, styleAspects, numFmts, dateKinds: numFmts.map(dateKind), date1904, shared, dxfs, wb };
}

function siText(si: XmlElement): string {
    let s = '';
    const stack = [...si.children].reverse();
    while (stack.length) {
        const c = stack.pop()!;
        if (typeof c === 'string') { continue; }
        const ln = localName(c.name);
        if (ln === 'rPh' || ln === 'phoneticPr') { continue; }
        if (ln === 't') { s += textContent(c); continue; }
        for (let k = c.children.length - 1; k >= 0; k--) { if (isElement(c.children[k])) { stack.push(c.children[k]); } }
    }
    return s;
}

/**
 * name の要素を、文書の順に 1 つずつ取り出す（属性の文字列と中身）。閉じタグは開きタグのあとから 1 回だけ探し、
 * 次の探索は閉じタグのあとから始める。閉じていない要素が続いても、全体を何度も読み直さない（線形。レビュー #1）。
 * 閉じタグが見つからなければ、そこで終わる
 */
function* scanElements(text: string, name: string): Generator<[string, string]> {
    // 属性の中に < は書けないので、< をまたがない（開きタグの終わりが無いものが並んでいても、毎回先まで読まない）
    const open = new RegExp(`<(?:\\w+:)?${name}\\b([^<>]*?)(/?)>`, 'g');
    const close = new RegExp(`</(?:\\w+:)?${name}>`, 'g');
    let m: RegExpExecArray | null;
    while ((m = open.exec(text))) {
        if (m[2] === '/') { yield [m[1], '']; continue; }
        close.lastIndex = open.lastIndex;
        const c = close.exec(text);
        if (!c) { return; }
        yield [m[1], text.slice(open.lastIndex, c.index)];
        open.lastIndex = close.lastIndex;
    }
}

const MAX_ROWS = 1_048_576;
const MAX_COLS = 16_384;
/** 最初の name の要素。閉じタグが無ければ undefined。start・end は要素全体の位置 */
function firstElement(text: string, name: string): { attrs: string; inner: string; start: number; end: number } | undefined {
    let re = FIRST_RE.get(name);
    if (!re) {
        re = [new RegExp(`<(?:\\w+:)?${name}\\b([^<>]*?)(/?)>`, 'g'), new RegExp(`</(?:\\w+:)?${name}>`, 'g')];
        FIRST_RE.set(name, re);
    }
    const [open, close] = re;
    open.lastIndex = 0;
    const m = open.exec(text);
    if (!m) { return undefined; }
    if (m[2] === '/') { return { attrs: m[1], inner: '', start: m.index, end: open.lastIndex }; }
    close.lastIndex = open.lastIndex;
    const c = close.exec(text);
    if (!c) { return undefined; }
    return { attrs: m[1], inner: text.slice(open.lastIndex, c.index), start: m.index, end: close.lastIndex };
}
const FIRST_RE = new Map<string, [RegExp, RegExp]>();

function attr(s: string, name: string): string | undefined {
    const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(s);
    return m ? decodeEntities(m[2] ?? m[3] ?? '') : undefined;
}

/** シートの XML を表にする */
function readSheet(book: Book, part: string, ctx: DiffContext, budget: { cells: number }, sheetName?: string): SheetData {
    const xml = book.zip.readText(part) ?? '';
    const cells = new Map<number, CellSnapshot>();
    const styleSig = new Map<number, string>();
    const sharedF = new Map<string, { f: string; r: number; c: number }>();
    let rows = 0;
    let cols = 0;
    let rowNo = 0;
    const sd = firstElement(xml, 'sheetData');
    const data = sd?.inner ?? '';
    const tail = sd ? xml.slice(0, sd.start) + xml.slice(sd.end) : xml;
    const hiddenRows: number[] = [];
    for (const [rowAttrs, body] of scanElements(data, 'row')) {
        const rAttr = attr(rowAttrs, 'r');
        rowNo = rAttr ? parseInt(rAttr, 10) : rowNo + 1;
        if (boolAttr(attr(rowAttrs, 'hidden'))) { hiddenRows.push(rowNo); }
        let colNo = 0;
        for (const [cellAttrs, inner] of scanElements(body, 'c')) {
            const cm = [undefined, cellAttrs, inner] as const;
            const ref = attr(cm[1], 'r');
            const pos = ref ? parseA1(ref) : undefined;
            const r = pos?.r ?? rowNo;
            const c = pos?.c ?? colNo + 1;
            colNo = c;
            // Excel の上限（1,048,576 行・16,384 列）を超える番地は読まない。セルの鍵（行 × 20000 + 列）がぶつかるため（レビュー #2）
            if (!(r >= 1 && r <= MAX_ROWS && c >= 1 && c <= MAX_COLS)) { throw new DiffFormatError(`セルの番地が範囲の外（行 ${r}、列 ${c}）`); }
            if (--budget.cells < 0) { throw new DiffLimitError(`セルが多すぎる（上限 ${ctx.limits.maxCells}）`); }
            const t = attr(cm[1], 't') ?? 'n';
            const s = attr(cm[1], 's');
            const snap: CellSnapshot = { t };
            const fm = firstElement(inner, 'f');
            if (fm) {
                const fAttrs = fm.attrs;
                let f = decodeEntities(fm.inner);
                const ft = attr(fAttrs, 't');
                const si = attr(fAttrs, 'si');
                if (ft === 'shared' && si !== undefined) {
                    if (f) { sharedF.set(si, { f, r, c }); } else {
                        const base = sharedF.get(si);
                        if (base) { f = shiftFormula(base.f, r - base.r, c - base.c); }
                    }
                }
                if (f) { snap.f = f; }
            }
            const vm = firstElement(inner, 'v');
            if (t === 'inlineStr') {
                const im = firstElement(inner, 'is');
                if (im) {
                    let txt = '';
                    // ふりがな（rPh）の中の文字は外す
                    let rest = im.inner;
                    for (let ph = firstElement(rest, 'rPh'); ph; ph = firstElement(rest, 'rPh')) { rest = rest.slice(0, ph.start) + rest.slice(ph.end); }
                    for (const [, x] of scanElements(rest, 't')) { txt += decodeEntities(x); }
                    snap.v = txt;
                }
                snap.t = 's';
            } else if (vm) {
                const raw = decodeEntities(vm.inner);
                if (t === 's') {
                    const idx = parseInt(raw, 10);
                    snap.v = book.shared[idx] ?? '';
                } else if (t === 'b') {
                    snap.v = raw === '1' ? 'TRUE' : 'FALSE';
                } else {
                    snap.v = raw;
                }
            }
            {
                // s が無いセルは既定の書式（cellXfs の 0 番）
                const si = s === undefined ? 0 : Number(s);
                const sig = book.styleSigs[si];
                const fmt = book.numFmts[si];
                if (sig) { styleSig.set(cellKey(r, c), sig); }
                if (fmt && fmt !== 'General') { snap.style = fmt; }
                const dk = book.dateKinds[si];
                if (dk && t === 'n' && snap.v) { const d = serialToText(snap.v, dk, book.date1904); if (d) { snap.d = d; } }
            }
            const empty = (snap.v === undefined || snap.v === '') && !snap.f;
            if (!empty || s !== undefined) {
                cells.set(cellKey(r, c), snap);
                if (!empty) { rows = Math.max(rows, r); cols = Math.max(cols, c); }
            }
        }
    }
    // 書式だけのセルは、値のあるセルの範囲の中だけ数える（範囲の外の書式だけのセルで表を広げない）
    for (const [k, v] of cells) {
        if ((v.v === undefined || v.v === '') && !v.f) {
            const r = Math.floor(k / 20000);
            const c = k % 20000;
            if (r > rows || c > cols) { cells.delete(k); styleSig.delete(k); }
        }
    }
    const merges: string[] = [];
    for (const [a] of scanElements(firstElement(tail, 'mergeCells')?.inner ?? '', 'mergeCell')) {
        const ref = attr(a, 'ref');
        if (ref) { merges.push(ref); }
    }
    const grid: Grid = {
        rows,
        cols,
        cells,
        styleSig,
        styleAspects: (sig) => book.styleAspects.get(sig) ?? {},
        merges,
        sheetName,
    };
    return { grid, tail, hiddenRows };
}

/** 対応づけたシートの組と、読んだ中身 */
interface SheetPair { o?: SheetInfo; n?: SheetInfo; os: SheetData; ns: SheetData; al: GridAlignment }

/**
 * 他のシートを参照する式の準備。行・列の挿入や削除・改名のあったシートへの参照を、新の番地と名前に移した式を、比べる用に持たせる
 * （売上!B5 は、売上に行を挿入すると Excel が 売上!B6 に書き換える。利用者の変更ではない）。
 * 式の指紋が変わるので、その式のあるシートは行・列の対応づけをやり直す。戻り値は、任意の式の「他のシートへの参照」を移す関数
 */
function prepareForeignRefs(pairs: SheetPair[]): (f: string, self?: SheetPair) => string {
    const moved = pairs.filter((p) => p.o && p.n && (p.al.shifted || p.o.name !== p.n.name));
    // 対応づけをやり直すと al が入れ替わるので、最初の対応づけを使い続ける（やり直しても行・列の挿入の数は変わらない）
    const maps = moved.map((p, k) => ({ p, al: p.al, name: p.o!.name, to: p.n!.name, mark: `\uE000${k}\uE000` }));
    // 1 回で全部のシートを移す。シートの名前を入れ替えた（A ↔ B）とき、移した先の名前をもう一度移さないように、
    // いったん仮の名前（使われない文字）にしてから、最後に新しい名前にする（レビュー 2 の #8）
    const mapAll = (f: string, self?: SheetPair): string => {
        let s = f;
        if (self?.o) { s = self.al.mapFormula(dropOwnSheet(s, self.o.name)); }
        if (!s.includes('!')) { return s; }
        for (const m of maps) {
            if (m.p !== self) { s = m.al.mapFormula(s, { sheetName: m.name, renameSheet: m.mark, qualifiedOnly: true }); }
        }
        return s.replace(/\uE000(\d+)\uE000!/g, (_x, k: string) => sheetQualifier(maps[Number(k)]?.to ?? ''));
    };
    if (maps.length === 0) { return mapAll; }
    for (const p of pairs) {
        if (!p.o || !p.n) { continue; }
        let touched = false;
        for (const c of p.os.grid.cells.values()) {
            if (!c.f || !c.f.includes('!')) { continue; }
            // 自分のシートの行・列の移動は table.ts が行うので、ここでは他のシートの分だけ
            const own = dropOwnSheet(c.f, p.o.name);
            const f = foreignOnly(own, p);
            setComparisonFormula(c, f);
            if (f !== own) { touched = true; }
        }
        if (touched) { p.al = alignGrids(p.os.grid, p.ns.grid); }
    }
    return mapAll;

    function foreignOnly(f: string, self: SheetPair): string {
        let s = f;
        for (const m of maps) {
            if (m.p !== self) { s = m.al.mapFormula(s, { sheetName: m.name, renameSheet: m.mark, qualifiedOnly: true }); }
        }
        return s.replace(/\uE000(\d+)\uE000!/g, (_x, k: string) => sheetQualifier(maps[Number(k)]?.to ?? ''));
    }
}

/** 列の幅と、非表示の行・列。行・列の挿入があるときは番号がずれるので比べない（呼ぶ側） */
function layoutItems(s: SheetData): { widths: string; hidden: string } {
    const widths: string[] = [];
    const hidden: string[] = [];
    const cols = firstElement(s.tail, 'cols')?.inner ?? '';
    for (const [a] of scanElements(cols, 'col')) {
        const min = Number(attr(a, 'min'));
        const max = Number(attr(a, 'max'));
        if (!(min >= 1 && max >= min && max <= MAX_COLS)) { continue; }
        const range = min === max ? colName(min) : `${colName(min)}:${colName(max)}`;
        if (boolAttr(attr(a, 'hidden'))) { hidden.push(`${range} 列`); }
        const w = Number(attr(a, 'width'));
        if (boolAttr(attr(a, 'customWidth')) && Number.isFinite(w)) { widths.push(`${range}=${Math.round(w)}`); }
    }
    if (s.hiddenRows.length) { hidden.push(`${rangesOf(s.hiddenRows)} 行`); }
    return { widths: widths.join('、'), hidden: hidden.join('、') };
}

/** 番号の列を 3〜5、8 の形に */
function rangesOf(nums: number[]): string {
    const out: string[] = [];
    for (let i = 0; i < nums.length;) {
        let j = i;
        while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) { j++; }
        out.push(i === j ? String(nums[i]) : `${nums[i]}〜${nums[j]}`);
        i = j + 1;
    }
    return out.join('、');
}

/** セル以外の部分の差分 */
function sheetFeatures(p: SheetPair, oldBook: Book, newBook: Book, foreign: (f: string, self?: SheetPair) => string, warnings: string[]): FeatureChange[] {
    if (!p.o || !p.n) { return []; }
    // 自分のシートの名前は、旧も新も外してから比べる
    const mapOld = (f: string) => plainSheetQuotes(foreign(f, p));
    const mapNew = (f: string) => plainSheetQuotes(dropOwnSheet(f, p.n!.name));
    const items = (book: Book, info: SheetInfo, s: SheetData, map: (f: string) => string) => {
        const list = sheetItems(s.tail, book.zip, info.part, book.dxfs, map, warnings);
        if (!p.al.shifted) {
            const l = layoutItems(s);
            if (l.widths) { list.push({ kind: 'setting', where: '列の幅', text: l.widths, sig: l.widths }); }
            if (l.hidden) { list.push({ kind: 'setting', where: '非表示の行・列', text: l.hidden, sig: l.hidden }); }
        }
        const show = info.state && info.state !== 'visible' ? (info.state === 'veryHidden' ? '非表示（マクロからだけ戻せる）' : '非表示') : '表示';
        list.push({ kind: 'setting', where: 'シートの表示', text: show, sig: show });
        return list;
    };
    return compareItems(items(oldBook, p.o, p.os, mapOld), items(newBook, p.n, p.ns, mapNew));
}

export const xlsxDriver: DiffDriver = {
    id: 'xlsx',
    version: 5,
    label: 'Excel ブック',
    matches: (path, head) => ['xlsx', 'xlsm', 'xltx', 'xltm'].includes(extOf(path)) && (head.length === 0 || looksLikeZip(head)),
    async diff(input: DiffInput, ctx: DiffContext): Promise<TableDiff> {
        const base = baseOf(xlsxDriver, input);
        const oldBook = input.oldBytes ? readBook(input.oldBytes, ctx) : undefined;
        const newBook = input.newBytes ? readBook(input.newBytes, ctx) : undefined;
        const budget = { cells: ctx.limits.maxCells };
        let remaining = ctx.limits.maxChanges;

        // シートの対応づけ：sheetId、無ければ名前
        const oldSheets = oldBook?.sheets ?? [];
        const newSheets = newBook?.sheets ?? [];
        const usedNew = new Set<SheetInfo>();
        const pairs: { o?: SheetInfo; n?: SheetInfo }[] = [];
        for (const o of oldSheets) {
            const n = newSheets.find((x) => !usedNew.has(x) && x.sheetId && x.sheetId === o.sheetId)
                ?? newSheets.find((x) => !usedNew.has(x) && x.name === o.name);
            if (n) { usedNew.add(n); }
            pairs.push({ o, n });
        }
        for (const n of newSheets) { if (!usedNew.has(n)) { pairs.push({ n }); } }
        pairs.sort((x, y) => (x.n?.index ?? (x.o!.index - 0.5)) - (y.n?.index ?? (y.o!.index - 0.5)));

        const sheets: SheetDiff[] = [];
        let truncated = false;
        const warnings: string[] = [];
        const full: SheetPair[] = pairs.map(({ o, n }) => {
            const os = o && oldBook ? readSheet(oldBook, o.part, ctx, budget, o.name) : emptySheet();
            const ns = n && newBook ? readSheet(newBook, n.part, ctx, budget, n.name) : emptySheet();
            return { o, n, os, ns, al: alignGrids(os.grid, ns.grid) };
        });
        const foreign = prepareForeignRefs(full);
        for (const p of full) {
            const { o, n } = p;
            const d = diffGrids(p.os.grid, p.ns.grid, Math.max(0, remaining), n?.name ?? o?.name, o?.name, p.al);
            const allFeatures = oldBook && newBook ? sheetFeatures(p, oldBook, newBook, foreign, warnings) : [];
            const features = allFeatures.slice(0, Math.max(0, remaining - d.cells.length));
            if (features.length < allFeatures.length) { truncated = true; }
            remaining -= d.cells.length + features.length;
            if (d.truncated) { truncated = true; }
            const status: SheetDiff['status'] = !o ? 'added' : !n ? 'deleted'
                : o.name !== n.name ? 'renamed'
                : d.changed || features.length > 0 || o.index !== n.index ? 'modified' : 'unchanged';
            const preview = o && n ? buildSheetPreview(p.os.grid, p.ns.grid, p.al, d.cells) : buildSheetPreview(p.os.grid, p.ns.grid, alignGrids(p.os.grid, p.ns.grid), d.cells);
            const { changed: _changed, ...rest } = d;
            sheets.push({
                name: n?.name ?? o!.name,
                oldName: o && n && o.name !== n.name ? o.name : undefined,
                status,
                oldIndex: o?.index,
                newIndex: n?.index,
                ...rest,
                features: features.length ? features : undefined,
                preview,
                // 追加・削除されたシートは、行の挿入・削除として出さない（シートごとの追加・削除で足りる）
                rowOps: !o || !n ? [] : rest.rowOps,
                colOps: !o || !n ? [] : rest.colOps,
            });
        }

        const otherParts = otherPartChanges(oldBook?.zip, newBook?.zip, (name) =>
            (oldBook?.known.has(name) ?? false) || (newBook?.known.has(name) ?? false) || /^docProps\//.test(name));
        // 名前の定義（ブック全体）
        const names = (b: Book | undefined) => b?.sheets.map((s) => s.name) ?? [];
        const renamed = (name: string) => full.find((p) => p.o?.name === name && p.n)?.n?.name ?? name;
        const features = oldBook && newBook
            ? compareItems(nameItems(oldBook.wb, names(oldBook), (f) => plainSheetQuotes(foreign(f)), renamed), nameItems(newBook.wb, names(newBook), plainSheetQuotes, (s) => s)).slice(0, ctx.limits.maxChanges)
            : [];
        const changedSheets = sheets.filter((s) => s.status !== 'unchanged');
        const summary = summarize(base.status, sheets, features, otherParts.length);
        const status = base.status === 'modified' && changedSheets.length === 0 && features.length === 0 && otherParts.length === 0 ? 'unchanged' : base.status;
        if (truncated) { warnings.push(`変更が多いので、最初の ${ctx.limits.maxChanges} 件だけ表示している`); }
        const hidden = [...oldSheets, ...newSheets].filter((s) => s.state && s.state !== 'visible');
        if (hidden.length) { warnings.push(`非表示のシートがある：${[...new Set(hidden.map((s) => s.name))].join('、')}`); }
        return { ...base, kind: 'table', status, summary, sheets, features: features.length ? features : undefined, otherParts: otherParts.length ? otherParts : undefined, warnings, truncated: truncated || undefined };
    },
};

const FEATURE_NAMES: Record<FeatureChange['kind'], string> = {
    conditionalFormat: '条件付き書式', validation: '入力規則', link: 'リンク', comment: 'コメント', chart: 'グラフ', image: '画像', shape: '図形', name: '名前の定義', setting: 'シートの設定',
};

function featureSummary(features: readonly FeatureChange[]): string[] {
    const kinds = [...new Set(features.map((f) => f.kind))];
    return kinds.map((k) => `${FEATURE_NAMES[k]} ${features.filter((f) => f.kind === k).length} 件`);
}

function summarize(status: TableDiff['status'], sheets: SheetDiff[], bookFeatures: FeatureChange[], others: number): string {
    if (status === 'added') { return `追加（シート ${sheets.length} 枚）`; }
    if (status === 'deleted') { return `削除（シート ${sheets.length} 枚）`; }
    const parts: string[] = [];
    for (const s of sheets) {
        if (s.status === 'added') { parts.push(`${s.name} を追加`); continue; }
        if (s.status === 'deleted') { parts.push(`${s.name} を削除`); continue; }
        const bits: string[] = [];
        if (s.status === 'renamed') { bits.push(`名前を変更（${s.oldName} → ${s.name}）`); }
        if (s.oldIndex !== s.newIndex) { bits.push('並びを変更'); }
        const ins = s.rowOps.filter((o) => o.type === 'insert').reduce((a, o) => a + o.count, 0);
        const del = s.rowOps.filter((o) => o.type === 'delete').reduce((a, o) => a + o.count, 0);
        const cins = s.colOps.filter((o) => o.type === 'insert').reduce((a, o) => a + o.count, 0);
        const cdel = s.colOps.filter((o) => o.type === 'delete').reduce((a, o) => a + o.count, 0);
        if (ins) { bits.push(`${ins} 行挿入`); }
        if (del) { bits.push(`${del} 行削除`); }
        if (cins) { bits.push(`${cins} 列挿入`); }
        if (cdel) { bits.push(`${cdel} 列削除`); }
        const inAxis = (c: { change: string }) => c.change === 'added' || c.change === 'removed';
        const edits = s.cells.filter((c) => !inAxis(c) || (c.oldRef && c.newRef)).length;
        if (edits) { bits.push(`${edits}${s.truncated ? ' 以上の' : ' '}セル`); }
        if (s.mergesAdded?.length || s.mergesRemoved?.length) { bits.push('結合セルを変更'); }
        bits.push(...featureSummary(s.features ?? []));
        if (bits.length) { parts.push(`${s.name}：${bits.join('、')}`); }
    }
    parts.push(...featureSummary(bookFeatures));
    if (others) { parts.push(`その他の部品 ${others} 個`); }
    return parts.length ? parts.join(' / ') : '変更なし（値・式・書式は同じ）';
}

/** テスト用：シート 1 枚を表にして返す */
export function readSheetForTest(buf: Buffer, ctx: DiffContext, index = 0): Grid {
    const book = readBook(buf, ctx);
    return readSheet(book, book.sheets[index].part, ctx, { cells: ctx.limits.maxCells }).grid;
}
