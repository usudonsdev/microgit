/**
 * Excel（.xlsx・.xlsm）のシートを読み、セルごとの差分を出す（設計 §5.1。段 1）。
 *
 * 読むのは ZIP の中の XML だけ（Excel の計算はしない。値は Excel が最後に保存したときの値）:
 *   xl/sharedStrings.xml   文字の表（セルは番号で指す）。ふりがな（<rPh>）は値に入れない
 *   xl/worksheets/*.xml    セル（<c r="B4" s="3" t="s"><f>…</f><v>…</v></c>）
 *
 * 罠（ここで扱うもの）:
 *   - 文字のセルは文字の表の番号を持つ。表の並びが変わると、値は同じでもシートの XML が変わる。
 *     そのため XML ではなく、番号を文字に直した値で比べる（「部品は変わったがセルの値は同じ」がありうる）
 *   - 文字の表だけが変わり、シートの XML は同じでも、値は変わりうる（同じ番号の中身が変わった）。呼ぶ側は、
 *     文字の表が変わったらすべてのシートを比べる（engine.ts の cellDiff）
 *   - 共有の式（<f t="shared" si="0"/>）は、元の式（ref を持つセル）を位置の差だけずらして書き直す
 *   - r（セルの番地）が無いセルもある（Excel 以外が書いたもの）。行の中の順番から数える
 *   - 名前空間の接頭辞（<x:c>）を付けて書くものもある
 *   - 書式（s）だけが変わったセルは「書式だけ」と出す（書式の中身は styles.xml。段 1 では番号の違いまで）
 *   - **行の挿入・削除**: 番地で比べると、挿入した行より下が全部「変わった」になる。行の中身（式は自分の位置からの
 *     相対に直したもの）のハッシュで行を対応付けてから比べる（diffCells。Myers の差分）。対応した行の番地が違えば
 *     「B51 → B52」のように出す。列の挿入はまだ対応付けない（列ごと「変わった」になる）
 * やらないこと: 日付の表示形式（値は通し番号のまま出す）、条件付き書式・グラフ・コメント・入力規則の差分。
 */

export interface Cell {
    /** 表示する値（文字の表を引いたあと。数値は書いてあるまま） */
    v: string;
    /** 式（先頭の = は付けない）。共有の式は書き直したもの */
    f?: string;
    /** 型（s・inlineStr・str・b・e・n・d） */
    t: string;
    /** 書式の番号 */
    s?: string;
}

export type CellState = 'added' | 'removed' | 'changed' | 'style';

export interface CellChange {
    /** 後の版での番地（消したセルは前の版での番地） */
    ref: string;
    /** 行の挿入・削除で番地が動いたとき、前の版での番地 */
    beforeRef?: string;
    row: number;
    col: number;
    state: CellState;
    before?: Cell;
    after?: Cell;
}

const TAG = '(?:[\\w.-]+:)?';

export function decodeXml(s: string): string {
    return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) => {
        if (e === 'lt') { return '<'; }
        if (e === 'gt') { return '>'; }
        if (e === 'amp') { return '&'; }
        if (e === 'quot') { return '"'; }
        if (e === 'apos') { return "'"; }
        const n = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

function attrs(tag: string): Map<string, string> {
    const m = new Map<string, string>();
    for (const a of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const k = a[1].includes(':') && !a[1].startsWith('xml:') ? a[1].slice(a[1].indexOf(':') + 1) : a[1];
        m.set(k, decodeXml(a[2] ?? a[3] ?? ''));
    }
    return m;
}

/** <si>・<is> の中の文字。リッチテキストの <r><t> をつなぎ、ふりがな（<rPh>）と読みの設定は外す */
export function richText(inner: string): string {
    const body = inner.replace(new RegExp(`<${TAG}rPh\\b[\\s\\S]*?</${TAG}rPh>`, 'g'), '').replace(new RegExp(`<${TAG}phoneticPr\\b[^>]*>`, 'g'), '');
    let out = '';
    for (const m of body.matchAll(new RegExp(`<${TAG}t\\b[^>]*?(?:/>|>([\\s\\S]*?)</${TAG}t>)`, 'g'))) { out += decodeXml(m[1] ?? ''); }
    return out;
}

export function parseSharedStrings(xml: string): string[] {
    const out: string[] = [];
    for (const m of xml.matchAll(new RegExp(`<${TAG}si\\b[^>]*?(?:/>|>([\\s\\S]*?)</${TAG}si>)`, 'g'))) { out.push(richText(m[1] ?? '')); }
    return out;
}

export function colName(i: number): string {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; }
    return s;
}

export function colIndex(letters: string): number {
    let n = 0;
    for (const ch of letters.toUpperCase()) { n = n * 26 + (ch.charCodeAt(0) - 64); }
    return n - 1;
}

/** "B4" → { row: 4, col: 1 } */
export function parseRef(ref: string): { row: number; col: number } | null {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
    return m ? { row: Number(m[2]), col: colIndex(m[1]) } : null;
}

/**
 * 式の中の相対の番地を、行 dr・列 dc だけずらす（共有の式を、元のセルから書き直すため）。
 * 文字列（"…"）とシート名（'…'）の中は触らない。$ の付いた側はずらさない。関数名（LOG10( など）は番地と見なさない。
 */
export function shiftFormula(f: string, dr: number, dc: number): string {
    return mapRefs(f, (abs, c, r) => {
        const nc = abs.col ? c : c + dc;
        const nr = abs.row ? r : r + dr;
        if (nc < 0 || nr < 1) { return '#REF!'; }
        return `${abs.col ? '$' : ''}${colName(nc)}${abs.row ? '$' : ''}${nr}`;
    });
}

/** 式の中の相対の番地を、セル自身の位置からの差（R[-1]C[0]）に直す。行を挿入しても、同じ意味の式は同じ文字になる */
export function relativeFormula(f: string, row: number, col: number): string {
    return mapRefs(f, (abs, c, r) => `R${abs.row ? r : `[${r - row}]`}C${abs.col ? c + 1 : `[${c - col}]`}`);
}

function mapRefs(f: string, fn: (abs: { row: boolean; col: boolean }, col: number, row: number) => string): string {
    let out = '';
    let i = 0;
    while (i < f.length) {
        const ch = f[i];
        if (ch === '"' || ch === "'") {
            let j = i + 1;
            while (j < f.length) {
                if (f[j] === ch) { if (f[j + 1] === ch) { j += 2; continue; } break; }
                j++;
            }
            out += f.slice(i, j + 1);
            i = j + 1;
            continue;
        }
        let j = i;
        while (j < f.length && f[j] !== '"' && f[j] !== "'") { j++; }
        out += f.slice(i, j).replace(/(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(!])/g, (all, d1: string, c: string, d2: string, r: string) => {
            const ci = colIndex(c);
            if (ci > 16383) { return all; }
            return fn({ col: !!d1, row: !!d2 }, ci, Number(r));
        });
        i = j;
    }
    return out;
}

function normalizeNumber(v: string): string {
    if (!/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v)) { return v; }
    const n = Number(v);
    // 保存で出る 2 進の端数（0.30000000000000004）を、Excel の画面と同じ 15 桁に丸めて出す
    return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : v;
}

/** シートの XML から、番地 → セル。空のセル（値も式も無い）は、書式があれば入れる */
export function parseSheet(xml: string, sst: string[]): Map<string, Cell & { row: number; col: number }> {
    const start = xml.search(new RegExp(`<${TAG}sheetData\\b`));
    const endM = new RegExp(`</${TAG}sheetData>`).exec(xml);
    const data = start < 0 ? '' : xml.slice(start, endM ? endM.index : xml.length);
    const out = new Map<string, Cell & { row: number; col: number }>();
    const shared = new Map<string, { f: string; row: number; col: number }>();
    const pendingShared: { ref: string; si: string; row: number; col: number }[] = [];
    const pendingRefs = new Set<string>();
    const re = new RegExp(`<${TAG}(row|c)\\b([^>]*?)(/?)>`, 'g');
    const close = new RegExp(`</${TAG}c>`, 'g');
    let row = 0;
    let col = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(data))) {
        const a = attrs(m[2]);
        if (m[1] === 'row') {
            row = a.has('r') ? Number(a.get('r')) : row + 1;
            col = 0;
            continue;
        }
        let inner = '';
        if (!m[3]) {
            close.lastIndex = re.lastIndex;
            const c = close.exec(data);
            inner = data.slice(re.lastIndex, c ? c.index : data.length);
            re.lastIndex = c ? close.lastIndex : data.length;
        }
        const pos = a.has('r') ? parseRef(a.get('r')!) : { row, col };
        if (!pos) { continue; }
        row = pos.row;
        col = pos.col + 1;
        const ref = `${colName(pos.col)}${pos.row}`;
        const t = a.get('t') ?? 'n';
        const vm = new RegExp(`<${TAG}v\\b[^>]*?(?:/>|>([\\s\\S]*?)</${TAG}v>)`).exec(inner);
        const raw = vm ? decodeXml(vm[1] ?? '') : '';
        let v: string;
        if (t === 's') { v = sst[Number(raw)] ?? (raw === '' ? '' : `（文字の表の ${raw} 番が見つかりません）`); }
        else if (t === 'inlineStr') {
            const is = new RegExp(`<${TAG}is\\b[^>]*>([\\s\\S]*?)</${TAG}is>`).exec(inner);
            v = is ? richText(is[1]) : '';
        } else if (t === 'b') { v = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw; }
        else if (t === 'n') { v = normalizeNumber(raw); }
        else { v = raw; }
        const fm = new RegExp(`<${TAG}f\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${TAG}f>)`).exec(inner);
        let f: string | undefined;
        if (fm) {
            const fa = attrs(fm[1]);
            const text = decodeXml(fm[2] ?? '');
            if (fa.get('t') === 'shared' && fa.has('si')) {
                if (text) { shared.set(fa.get('si')!, { f: text, row: pos.row, col: pos.col }); f = text; }
                else { pendingShared.push({ ref, si: fa.get('si')!, row: pos.row, col: pos.col }); pendingRefs.add(ref); }
            } else if (text) { f = text; }
        }
        const s = a.get('s');
        if (v === '' && f === undefined && !s && !pendingRefs.has(ref)) { continue; }
        out.set(ref, { v, t, row: pos.row, col: pos.col, ...(f !== undefined ? { f } : {}), ...(s && s !== '0' ? { s } : {}) });
    }
    for (const p of pendingShared) {
        const master = shared.get(p.si);
        const c = out.get(p.ref);
        if (master && c) { c.f = shiftFormula(master.f, p.row - master.row, p.col - master.col); }
    }
    return out;
}

const blank = (c: Cell | undefined): boolean => !c || (c.v === '' && c.f === undefined);

type SheetCells = Map<string, Cell & { row: number; col: number }>;
type RowCells = Map<number, Cell & { row: number; col: number }>;

function rowsOf(m: SheetCells | null): Map<number, RowCells> {
    const out = new Map<number, RowCells>();
    for (const c of m?.values() ?? []) {
        let r = out.get(c.row);
        if (!r) { r = new Map(); out.set(c.row, r); }
        r.set(c.col, c);
    }
    return out;
}

/** 行の中身の鍵: 列・値・式（自分の位置からの相対）・書式。行がどこへ動いても同じ中身なら同じ鍵 */
function rowKey(r: RowCells): string {
    return JSON.stringify([...r.values()].sort((x, y) => x.col - y.col).map((c) => [c.col, c.v, c.f === undefined ? null : relativeFormula(c.f, c.row, c.col), c.s ?? '']));
}

/**
 * 2 つの列の、同じ要素の対応（Myers の差分の最短の編集）。対応した [a の位置, b の位置] を返す。
 * 違いが maxD を超えたら null（呼ぶ側は行の番号で対応付ける）。
 */
export function matchSequences(a: string[], b: string[], maxD = 4000): [number, number][] | null {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) { pre++; }
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) { suf++; }
    const A = a.slice(pre, a.length - suf);
    const B = b.slice(pre, b.length - suf);
    const out: [number, number][] = [];
    for (let i = 0; i < pre; i++) { out.push([i, i]); }
    const n = A.length;
    const m = B.length;
    if (n && m) {
        const max = Math.min(n + m, maxD);
        const off = max + 1;
        const v = new Int32Array(2 * max + 3);
        const trace: Int32Array[] = [];
        let found = false;
        for (let d = 0; d <= max && !found; d++) {
            trace.push(v.slice());
            for (let k = -d; k <= d; k += 2) {
                let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
                let y = x - k;
                while (x < n && y < m && A[x] === B[y]) { x++; y++; }
                v[off + k] = x;
                if (x >= n && y >= m) { found = true; break; }
            }
        }
        if (!found) { return null; }
        // 後ろから辿って、斜め（同じ要素）の区間を集める
        const mid: [number, number][] = [];
        let x = n;
        let y = m;
        for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
            const vv = trace[d];
            const k = x - y;
            const prevK = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]) ? k + 1 : k - 1;
            const prevX = d === 0 ? 0 : vv[off + prevK];
            const prevY = prevX - prevK;
            while (x > prevX && y > prevY) { x--; y--; mid.push([x, y]); }
            if (d > 0) { x = prevX; y = prevY; }
        }
        mid.reverse();
        for (const [i, j] of mid) { out.push([pre + i, pre + j]); }
    }
    for (let i = 0; i < suf; i++) { out.push([a.length - suf + i, b.length - suf + i]); }
    return out;
}

function cellChange(a: (Cell & { row: number; col: number }) | undefined, b: (Cell & { row: number; col: number }) | undefined): CellState | null {
    if (blank(a) && !blank(b)) { return 'added'; }
    if (!blank(a) && blank(b)) { return 'removed'; }
    if (!blank(a) && !blank(b)) {
        // 式は自分の位置からの相対で比べる（行が動いて番地の数字だけが変わった式は、同じ式）
        const fa = a!.f === undefined ? undefined : relativeFormula(a!.f, a!.row, a!.col);
        const fb = b!.f === undefined ? undefined : relativeFormula(b!.f, b!.row, b!.col);
        if (a!.v !== b!.v || fa !== fb) { return 'changed'; }
    }
    if ((a?.s ?? '') !== (b?.s ?? '')) { return 'style'; }
    return null;
}

const strip = (c: Cell | undefined): Cell | undefined => (c ? { v: c.v, t: c.t, ...(c.f !== undefined ? { f: c.f } : {}), ...(c.s ? { s: c.s } : {}) } : undefined);

/**
 * 2 つのシートのセルを比べる。行を中身で対応付けてから比べ、後の版の番地の順（行 → 列）に並べる
 * （消した行のセルは、前の版の番地で、その位置に混ぜる）。
 */
export function diffCells(before: SheetCells | null, after: SheetCells | null): CellChange[] {
    return diffSheet(before, after).changes;
}

export interface SheetCellDiff {
    changes: CellChange[];
    /** 挿入した行（後の版の行番号）・消した行（前の版の行番号）。中身で対応付けられなかった行 */
    insertedRows: number[];
    deletedRows: number[];
}

export function diffSheet(before: SheetCells | null, after: SheetCells | null): SheetCellDiff {
    const ra = rowsOf(before);
    const rb = rowsOf(after);
    const na = [...ra.keys()].sort((x, y) => x - y);
    const nb = [...rb.keys()].sort((x, y) => x - y);
    const pairs = new Map<number, number>(); // 後の行 → 前の行
    const matched = matchSequences(na.map((r) => rowKey(ra.get(r)!)), nb.map((r) => rowKey(rb.get(r)!)));
    if (matched) {
        // 対応した行（中身が同じ）の間にある行は、前後の区間ごとに順に組にする（1 行を直した場合はここで組になる）
        let pa = 0;
        let pb = 0;
        for (const [i, j] of [...matched, [na.length, nb.length] as [number, number]]) {
            const k = Math.min(i - pa, j - pb);
            for (let t = 0; t < k; t++) { pairs.set(nb[pb + t], na[pa + t]); }
            if (i < na.length) { pairs.set(nb[j], na[i]); }
            pa = i + 1;
            pb = j + 1;
        }
    } else {
        for (const r of nb) { if (ra.has(r)) { pairs.set(r, r); } }
    }
    const usedA = new Set(pairs.values());
    const out: (CellChange & { sortRow: number; sortSub: number })[] = [];
    for (const r of nb) {
        const after = rb.get(r)!;
        const fromRow = pairs.get(r);
        const before = fromRow !== undefined ? ra.get(fromRow)! : new Map() as RowCells;
        const cols = new Set([...before.keys(), ...after.keys()]);
        for (const col of [...cols].sort((x, y) => x - y)) {
            const a = before.get(col);
            const b = after.get(col);
            const state = cellChange(a, b);
            if (!state) { continue; }
            const ref = `${colName(col)}${r}`;
            const bref = fromRow !== undefined ? `${colName(col)}${fromRow}` : undefined;
            out.push({ ref, ...(bref && bref !== ref ? { beforeRef: bref } : {}), row: r, col, state, before: strip(a), after: strip(b), sortRow: r, sortSub: 1 });
        }
    }
    // 消した行（対応する後の行が無い）: 直前の対応した行の後ろに並べる
    for (const r of na) {
        if (usedA.has(r)) { continue; }
        let anchor = 0;
        for (const [nbRow, naRow] of pairs) { if (naRow < r && nbRow > anchor) { anchor = nbRow; } }
        for (const [col, a] of [...ra.get(r)!].sort((x, y) => x[0] - y[0])) {
            if (blank(a) && !a.s) { continue; }
            out.push({ ref: `${colName(col)}${r}`, row: r, col, state: 'removed', before: strip(a), sortRow: anchor, sortSub: 2 + r / 1e7 });
        }
    }
    out.sort((x, y) => x.sortRow - y.sortRow || x.sortSub - y.sortSub || x.col - y.col);
    return {
        changes: out.map(({ sortRow: _r, sortSub: _s, ...c }) => c),
        // 両方に行があるのに対応付けられなかった行だけを数える（新しいシート・消したシートは数えない）
        insertedRows: before ? nb.filter((r) => !pairs.has(r)) : [],
        deletedRows: after ? na.filter((r) => !usedA.has(r)) : [],
    };
}
