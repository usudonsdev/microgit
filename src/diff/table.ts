/**
 * 表（シート）どうしの差分。xlsx と csv が共通で使う。VS Code に依存しない。
 *
 * 手順（docs/structured-diff.md §3.1.1）：
 * 1. 行の対応づけ：行ごとの指紋（その行のセルの中身）の列を LCS で比べる。削除と追加が隣り合えば「同じ行の変更」として組にする
 * 2. 列の対応づけ：対応した行だけを使って、列ごとの指紋を LCS で比べる
 * 3. 列の挿入・削除があったら、対応した列だけで行の指紋を作り直して 1 と 2 をやり直す（列を挿入すると全行の指紋が変わるため）
 * 4. 対応した行と列の交わりでセルを比べる。式は、旧版の式の参照を新版の番地へ移してから比べる
 *    （行を挿入すると Excel は =A4 を =A5 に書き換える。それは利用者の変更ではないので、変更に数えない）
 * 引き受けること：同じ保存で行と列の両方を大量に挿入すると、対応づけが崩れて「全部変わった」に近くなることがある。
 * 保存ごとの記録なので、1 回の変更は小さいのがふつう、という前提に立つ。
 */
import { diffSequences, pairRuns, PairedOp } from './seq';
import { AxisOp, CellChange, CellSnapshot, SheetDiff } from './types';

/** シートの中身。cells のキーは cellKey(行, 列)（どちらも 1 始まり） */
export interface Grid {
    rows: number;
    cols: number;
    cells: Map<number, CellSnapshot>;
    /** 書式の比較用の指紋（cellKey → 指紋）。無ければ書式は比べない */
    styleSig?: Map<number, string>;
    /** 書式の指紋を、比べる観点ごとに分けたもの（指紋 → 観点ごとの値） */
    styleAspects?: (sig: string) => Record<string, string>;
    merges?: string[];
    /** シートの名前（式の中の、自分のシートの名前の付いた参照を見分けるため） */
    sheetName?: string;
}

const COL_FACTOR = 20000; // 列の最大は 16384

export function cellKey(r: number, c: number): number { return r * COL_FACTOR + c; }
export function keyRow(k: number): number { return Math.floor(k / COL_FACTOR); }
export function keyCol(k: number): number { return k % COL_FACTOR; }

/** 列の番号（1 始まり）→ 英字（A、B、…、AA） */
export function colName(c: number): string {
    let s = '';
    while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); }
    return s;
}

export function colIndex(letters: string): number {
    let n = 0;
    for (const ch of letters.toUpperCase()) { n = n * 26 + (ch.charCodeAt(0) - 64); }
    return n;
}

export function a1(r: number, c: number): string { return `${colName(c)}${r}`; }

/** 番地（A1、$B$3）を行と列に。読めなければ undefined */
export function parseA1(ref: string): { r: number; c: number } | undefined {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
    if (!m) { return undefined; }
    return { r: parseInt(m[2], 10), c: colIndex(m[1]) };
}

/** rewriteRefs の指定 */
export interface RewriteOptions {
    /** シート名の付かない参照は触らない（他のシートの式の中の、このシートへの参照だけを書き換えるとき） */
    qualifiedOnly?: boolean;
    /** 自分のシートの名前。この名前の付いた参照も書き換える */
    sheetName?: string;
    /** シート名の付いた参照も全部書き換える（共有の式のずらし。Excel は他のシートの参照もずらす。レビュー #6） */
    allSheets?: boolean;
    /** 自分のシートの名前の付いた参照の、シート名をこの名前に書き換える（シートの名前を変えたとき。レビュー #7） */
    renameSheet?: string;
    /** 自分のシートの名前を外す（対応づけの指紋で、シートの名前を変えても同じ指紋にするため） */
    dropOwnSheet?: boolean;
    /**
     * 列全体の参照（B:D）の列を書き換える。isEnd は範囲の終わりの側か、other は反対側の端（旧の番号）。
     * undefined を返したら #REF!。無ければ列全体の参照はそのまま残す
     */
    mapCol?: (c: number, abs: boolean, isEnd: boolean, other: number) => number | undefined;
    /** 行全体の参照（3:5）の行を書き換える。mapCol と同じ */
    mapRow?: (r: number, abs: boolean, isEnd: boolean, other: number) => number | undefined;
}

/** 参照の候補（シート名の付いたもの・付かないもの）。y：その位置からだけ試す */
const RE_REF = /(?:('(?:[^']|'')+'|[A-Za-z0-9_.\u0080-\uffff]+)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.!\u0080-\uffff])/y;
/** セルの範囲の後ろの端（A1:B10 の :B10。両端にシート名を書いた Sheet1!A1:Sheet1!B10 の :Sheet1!B10 も） */
const RE_RANGE_END = /:(?:('(?:[^']|'')+'|[A-Za-z0-9_.\u0080-\uffff]+)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.!\u0080-\uffff])/y;
/** 列全体の参照（B:D、$A:$A、Sheet2!C:C、Sheet2!C:Sheet2!D） */
const RE_COLS = /(?:('(?:[^']|'')+'|[A-Za-z0-9_.\u0080-\uffff]+)!)?(\$?)([A-Za-z]{1,3}):(?:('(?:[^']|'')+'|[A-Za-z0-9_.\u0080-\uffff]+)!)?(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(.!:\u0080-\uffff])/y;
/** 行全体の参照（3:5、$1:$1、Sheet2!2:2、Sheet2!2:Sheet2!5） */
const RE_ROWS = /(?:('(?:[^']|'')+'|[A-Za-z0-9_.\u0080-\uffff]+)!)?(\$?)(\d{1,7}):(?:('(?:[^']|'')+'|[A-Za-z0-9_.\u0080-\uffff]+)!)?(\$?)(\d{1,7})(?![A-Za-z0-9_(.!:\u0080-\uffff])/y;
/** Excel の上限 */
const MAX_SHEET_COLS = 16_384;
const MAX_SHEET_ROWS = 1_048_576;
/** 識別子・数値・名前の並び（参照でなければ、まとめて読み飛ばす） */
const RE_WORD = /[A-Za-z0-9_.$\u0080-\uffff]+/y;

export function sheetQualifier(name: string): string {
    return /^[A-Za-z_\u0080-\uffff][A-Za-z0-9_.\u0080-\uffff]*$/.test(name) ? `${name}!` : `'${name.replace(/'/g, "''")}'!`;
}

/**
 * 式の中のセル参照（シート名の付かないもの、または options.sheetName の付いたもの）を、mapRef で書き換える。
 * 文字列の中（"..."）は触らない。関数名（LOG10( など）・名前の定義は参照として扱わない。
 * mapRef が undefined を返したら #REF! にする。
 * 線形の時間で読む：参照を試すのは語の並びの先頭だけで、だめなら並びごと読み飛ばす（細工した式で時間を使い切らないため。レビュー #1）。
 * 列全体・行全体の参照（B:D、3:5）とセルの範囲（A1:B10）は、options.mapCol・mapRow があれば端ごとに書き換え、
 * 端が消えたら内側へ縮める（Excel と同じ。レビュー #7）。無ければセルの範囲は両端を mapRef で 1 つずつ書き換える
 */
export function rewriteRefs(
    formula: string,
    mapRef: (r: number, c: number, absR: boolean, absC: boolean) => { r: number; c: number } | undefined,
    options: RewriteOptions | string = {},
): string {
    const opt: RewriteOptions = typeof options === 'string' ? { sheetName: options } : options;
    let out = '';
    let i = 0;
    const n = formula.length;
    while (i < n) {
        const ch = formula[i];
        if (ch === '"') {
            const end = findStringEnd(formula, i);
            out += formula.slice(i, end);
            i = end;
            continue;
        }
        const isQuote = ch === "'";
        if (isQuote || /[A-Za-z0-9_.$\u0080-\uffff]/.test(ch)) {
            /** シート名（引用を外したもの）。付いていなければ undefined */
            const sheetOf = (qual: string | undefined): string | undefined =>
                qual ? (qual.startsWith("'") ? qual.slice(1, -1).replace(/''/g, "'") : qual) : undefined;
            /** 範囲の後ろの端のシート名が、前の端と同じシートを指すか（後ろに付いていなければ同じ）。違えば範囲として扱わない */
            const sameSheet = (q1: string | undefined, q2: string | undefined): boolean =>
                q2 === undefined || (q1 !== undefined && sheetOf(q1)!.toLowerCase() === sheetOf(q2)!.toLowerCase());
            /** シート名の付き方から、書き換える対象か・前に付けるシート名を決める */
            const qualifierOf = (qual: string | undefined): { own: boolean; q: string } => {
                const qualName = qual ? (qual.startsWith("'") ? qual.slice(1, -1).replace(/''/g, "'") : qual) : undefined;
                const own = (!qual && !opt.qualifiedOnly) || (!!qual && !!opt.allSheets) || (opt.sheetName !== undefined && qualName === opt.sheetName);
                const q = qual && opt.dropOwnSheet && qualName === opt.sheetName ? '' : qual ? (opt.renameSheet !== undefined && qualName === opt.sheetName ? sheetQualifier(opt.renameSheet) : `${qual}!`) : '';
                return { own, q };
            };
            RE_REF.lastIndex = i;
            const m = RE_REF.exec(formula);
            if (m) {
                const { own, q } = qualifierOf(m[1]);
                // セルの範囲（A1:B10）。mapCol・mapRow があれば、両端を列・行ごとに移し、端が消えたら内側へ縮める
                // （Excel は範囲の端の行・列を消すと範囲を縮める。全部消えたときだけ #REF!）
                RE_RANGE_END.lastIndex = RE_REF.lastIndex;
                const e0 = opt.mapCol && opt.mapRow ? RE_RANGE_END.exec(formula) : null;
                // 両端にシート名を書いた範囲（Sheet1!A1:Sheet1!B10）は、同じシートのときだけ範囲として扱う
                const e = e0 && sameSheet(m[1], e0[1]) ? e0 : null;
                if (e) {
                    // 後ろの端のシート名（付いていれば、前の端と同じ規則で名前を変える・外す）
                    const q2 = e[1] ? qualifierOf(e[1]).q : '';
                    if (own) {
                        const r1 = parseInt(m[5], 10);
                        const c1 = colIndex(m[3]);
                        const r2 = parseInt(e[5], 10);
                        const c2 = colIndex(e[3]);
                        const lo = (a: number, b: number) => Math.min(a, b);
                        const hi = (a: number, b: number) => Math.max(a, b);
                        // 端を左上・右下にそろえてから移す（B10:A1 のような書き方でも縮める向きを取り違えない）
                        const nr1 = opt.mapRow!(lo(r1, r2), (r1 <= r2 ? m[4] : e[4]) === '$', false, hi(r1, r2));
                        const nr2raw = opt.mapRow!(hi(r1, r2), (r1 <= r2 ? e[4] : m[4]) === '$', true, lo(r1, r2));
                        const nc1 = opt.mapCol!(lo(c1, c2), (c1 <= c2 ? m[2] : e[2]) === '$', false, hi(c1, c2));
                        const nc2raw = opt.mapCol!(hi(c1, c2), (c1 <= c2 ? e[2] : m[2]) === '$', true, lo(c1, c2));
                        const nr2 = nr2raw === undefined ? undefined : Math.min(MAX_SHEET_ROWS, nr2raw);
                        const nc2 = nc2raw === undefined ? undefined : Math.min(MAX_SHEET_COLS, nc2raw);
                        const ok = nr1 !== undefined && nr2 !== undefined && nc1 !== undefined && nc2 !== undefined && nr1 <= nr2 && nc1 <= nc2;
                        if (!ok) {
                            out += q + '#REF!';
                        } else {
                            // 書き方の向き（A1:B10 か B10:A1 か）は保つ
                            const first = { r: r1 <= r2 ? nr1 : nr2, c: c1 <= c2 ? nc1 : nc2 };
                            const second = { r: r1 <= r2 ? nr2 : nr1, c: c1 <= c2 ? nc2 : nc1 };
                            out += q + `${m[2]}${colName(first.c)}${m[4]}${first.r}:${q2}${e[2]}${colName(second.c)}${e[4]}${second.r}`;
                        }
                    } else {
                        out += m[0] + e[0];
                    }
                    i = RE_RANGE_END.lastIndex;
                    continue;
                }
                if (own) {
                    const mapped = mapRef(parseInt(m[5], 10), colIndex(m[3]), m[4] === '$', m[2] === '$');
                    out += q + (mapped ? `${m[2]}${colName(mapped.c)}${m[4]}${mapped.r}` : '#REF!');
                } else {
                    out += m[0];
                }
                i = RE_REF.lastIndex;
                continue;
            }
            // 列全体・行全体の参照。範囲の両端を書き換え、端が消えたら内側へ縮める（mapCol・mapRow が決める）
            const axes: [RegExp, RewriteOptions['mapCol'], (s: string) => number, (v: number) => string, number][] = [
                [RE_COLS, opt.mapCol, colIndex, colName, MAX_SHEET_COLS],
                [RE_ROWS, opt.mapRow, (s) => parseInt(s, 10), String, MAX_SHEET_ROWS],
            ];
            let matched = false;
            for (const [re, map, parse, show, max] of axes) {
                re.lastIndex = i;
                const am = re.exec(formula);
                if (!am) { continue; }
                // 添字：1 前の端のシート名、2・3 前の端の $ と番号、4 後ろの端のシート名、5・6 後ろの端の $ と番号
                const a = parse(am[3]);
                const b = parse(am[6]);
                if (!(a >= 1 && b >= 1 && a <= max && b <= max)) { continue; } // 範囲の外（ZZZ:ZZZ など）は参照ではない
                if (!sameSheet(am[1], am[4])) { continue; } // 別々のシートを指す両端は範囲ではない
                const { own, q } = qualifierOf(am[1]);
                const q2 = am[4] ? qualifierOf(am[4]).q : '';
                if (own && map) {
                    const na = map(a, am[2] === '$', false, b);
                    const nbRaw = map(b, am[5] === '$', true, a);
                    // 終わりはシートの端を超えない（A:XFD は、使っている範囲が広がっても A:XFD のまま）
                    const nb = nbRaw === undefined ? undefined : Math.min(max, nbRaw);
                    out += q + (na !== undefined && nb !== undefined && na <= nb && na <= max ? `${am[2]}${show(na)}:${q2}${am[5]}${show(nb)}` : '#REF!');
                } else {
                    out += am[0];
                }
                i = re.lastIndex;
                matched = true;
                break;
            }
            if (matched) { continue; }
            if (isQuote) {
                // 閉じていない・参照の付かない引用は、そのまま残りを写す（閉じ引用符を探すのは 1 回だけ）
                let j = i + 1;
                while (j < n) { if (formula[j] === "'") { if (formula[j + 1] === "'") { j += 2; continue; } break; } j++; }
                const end = Math.min(n, j + 1);
                out += formula.slice(i, end);
                i = end;
                continue;
            }
            RE_WORD.lastIndex = i;
            const w = RE_WORD.exec(formula);
            const end = w ? RE_WORD.lastIndex : i + 1;
            out += formula.slice(i, end);
            i = end;
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

function findStringEnd(s: string, start: number): number {
    let j = start + 1;
    while (j < s.length) {
        if (s[j] === '"') {
            if (s[j + 1] === '"') { j += 2; continue; }
            return j + 1;
        }
        j++;
    }
    return s.length;
}

/** 共有の式（t="shared"）を、基準のセルから (dr, dc) ずらしたセルの式にする。$ の付いた部分は動かさない */
export function shiftFormula(formula: string, dr: number, dc: number): string {
    return rewriteRefs(formula, (r, c, absR, absC) => {
        const nr = absR ? r : r + dr;
        const nc = absC ? c : c + dc;
        if (nr < 1 || nc < 1) { return undefined; }
        return { r: nr, c: nc };
    }, {
        allSheets: true,
        mapCol: (c, abs) => (abs ? c : c + dc >= 1 ? c + dc : undefined),
        mapRow: (r, abs) => (abs ? r : r + dr >= 1 ? r + dr : undefined),
    });
}

/** 対応づけた結果：旧の番号 → 新の番号（削除は undefined） */
interface AxisMap {
    ops: PairedOp[];
    oldToNew: Map<number, number>;
    newToOld: Map<number, number>;
}

/**
 * 式の参照を移すための対応。行の対応づけに加えて、隣り合う「消えた並び」と「足された並び」の数が同じなら、同じ位置とみなす。
 * 1 行の中身を全部書き換えると、比べる上では「1 行削除 + 1 行追加」だが、参照は動かない（レビュー 2 の #4）。
 * 本当に行を消して足したなら、Excel の新しい式は #REF! になるので、式の変更として出る
 */
function buildRefMap(ops: PairedOp[]): AxisMap {
    const m = buildAxisMap(ops);
    for (let i = 0; i < ops.length;) {
        const del: number[] = [];
        const ins: number[] = [];
        for (; i < ops.length; i++) {
            const o = ops[i];
            if (o.op === 'del') { del.push(o.a + 1); } else if (o.op === 'ins') { ins.push(o.b + 1); } else { break; }
        }
        if (del.length === ins.length) { del.forEach((a, k) => { m.oldToNew.set(a, ins[k]); m.newToOld.set(ins[k], a); }); }
        i++;
    }
    return m;
}

function buildAxisMap(ops: PairedOp[]): AxisMap {
    const oldToNew = new Map<number, number>();
    const newToOld = new Map<number, number>();
    for (const o of ops) {
        if (o.op === 'eq' || o.op === 'mod') { oldToNew.set(o.a + 1, o.b + 1); newToOld.set(o.b + 1, o.a + 1); }
    }
    return { ops, oldToNew, newToOld };
}

/** 対応づけの範囲の外（使われている範囲より後ろ）の番号は、最後の差でずらす */
function mapIndex(m: AxisMap, oldLen: number, newLen: number, i: number): number | undefined {
    if (i > oldLen) { return i + (newLen - oldLen); }
    return m.oldToNew.get(i);
}

/** 列全体・行全体の参照の端を、旧の番号から新の番号へ */
interface AxisMapper {
    col(c: number, isEnd: boolean, other: number): number | undefined;
    row(r: number, isEnd: boolean, other: number): number | undefined;
}

/**
 * 列全体・行全体の参照の端を新の番号へ。端が消えていれば、Excel と同じく範囲の内側へ縮める
 * （始まりは後ろの、終わりは前の、残っている番号）。範囲の中が全部消えていれば undefined（#REF!）
 */
function mapEndpoint(m: AxisMap, oldLen: number, newLen: number, i: number, isEnd: boolean, other: number): number | undefined {
    const v = mapIndex(m, oldLen, newLen, i);
    if (v !== undefined) { return v; }
    if (isEnd) {
        for (let k = i - 1; k >= Math.max(1, other); k--) { const x = mapIndex(m, oldLen, newLen, k); if (x !== undefined) { return x; } }
    } else {
        for (let k = i + 1; k <= Math.min(oldLen, other); k++) { const x = mapIndex(m, oldLen, newLen, k); if (x !== undefined) { return x; } }
    }
    return undefined;
}

function cellText(c: CellSnapshot | undefined): string {
    if (!c) { return ''; }
    return `${c.t ?? ''}\u0001${c.v ?? ''}\u0001${c.f ?? ''}`;
}

/** 行の指紋。cols が与えられれば、その列だけを、その順で使う（列の対応づけのあと） */
function rowKeys(g: Grid, cols?: number[]): string[] {
    const byRow: Map<number, [number, string][]> = new Map();
    for (const [k, v] of g.cells) {
        const r = keyRow(k);
        let list = byRow.get(r);
        if (!list) { list = []; byRow.set(r, list); }
        list.push([keyCol(k), relCellText(v, r, keyCol(k), g.sheetName)]);
    }
    const out: string[] = [];
    const colPos = cols ? new Map(cols.map((c, i) => [c, i])) : undefined;
    for (let r = 1; r <= g.rows; r++) {
        const list = byRow.get(r);
        if (!list) { out.push(''); continue; }
        const parts: string[] = [];
        for (const [c, t] of list.sort((x, y) => x[0] - y[0])) {
            if (colPos) {
                const p = colPos.get(c);
                if (p === undefined) { continue; }
                parts.push(`${p}\u0002${t}`);
            } else {
                parts.push(`${c}\u0002${t}`);
            }
        }
        out.push(parts.join('\u0003'));
    }
    return out;
}

/** 列の指紋。rows は使う行（旧版なら旧の番号、新版なら新の番号）を、対応の順に並べたもの */
function colKeys(g: Grid, rows: number[]): string[] {
    const pos = new Map(rows.map((r, i) => [r, i]));
    const byCol: Map<number, [number, string][]> = new Map();
    for (const [k, v] of g.cells) {
        const p = pos.get(keyRow(k));
        if (p === undefined) { continue; }
        const c = keyCol(k);
        let list = byCol.get(c);
        if (!list) { list = []; byCol.set(c, list); }
        list.push([p, relCellText(v, keyRow(k), c, g.sheetName)]);
    }
    const out: string[] = [];
    for (let c = 1; c <= g.cols; c++) {
        const list = byCol.get(c);
        out.push(list ? list.sort((x, y) => x[0] - y[0]).map(([p, t]) => `${p}\u0002${t}`).join('\u0003') : '');
    }
    return out;
}

/**
 * 指紋に使うセルの文字列。式は相対の形（R[-1]C[0] のような、そのセルからの差）にして、行・列がずれても同じ指紋にする
 */
const relCache = new WeakMap<CellSnapshot, string>();
/**
 * 比べるときに使う式（他のシートへの参照を、そのシートの挿入・削除・改名に合わせて移したもの）。表示は元の式のまま。
 * 自分のシートの名前は外してある。残っているシート名は全部ほかのシートの新しい名前なので、自分の参照として書き換えない
 */
const comparisonFormula = new WeakMap<CellSnapshot, string>();

export function setComparisonFormula(c: CellSnapshot, f: string): void {
    comparisonFormula.set(c, f);
    relCache.delete(c);
}

/** 自分のシートの名前の付いた参照から、名前を外す（売上!A1 → A1） */
export function dropOwnSheet(f: string, sheetName: string | undefined): string {
    if (!sheetName || !f.includes('!')) { return f; }
    return rewriteRefs(f, (r, c) => ({ r, c }), { sheetName, qualifiedOnly: true, dropOwnSheet: true, mapCol: (c) => c, mapRow: (r) => r });
}

function formulaOf(c: CellSnapshot): string | undefined { return comparisonFormula.get(c) ?? c.f; }

function relCellText(c: CellSnapshot, r: number, col: number, sheetName?: string): string {
    if (!c.f) { return cellText(c); }
    // セルは位置ごとに別のオブジェクトなので、セルで覚えてよい（同じセルを何度も書き換えない。レビュー #1）
    const hit = relCache.get(c);
    if (hit !== undefined) { return hit; }
    const v = relCellTextUncached(c, r, col, sheetName);
    relCache.set(c, v);
    return v;
}

function relCellTextUncached(c: CellSnapshot, r: number, col: number, sheetName?: string): string {
    const rel = rewriteRefs(formulaOf(c) ?? '', (rr, cc, absR, absC) => ({ r: absR ? rr : rr - r + 1_000_000, c: absC ? cc : cc - col + 10_000 }),
        { sheetName: comparisonFormula.has(c) ? undefined : sheetName, dropOwnSheet: true, mapCol: (cc, abs) => (abs ? cc : cc - col + 10_000), mapRow: (rr, abs) => (abs ? rr : rr - r + 1_000_000) });
    return `${c.t ?? ''}\u0001\u0001${plainSheetQuotes(rel)}`;
}

function axisOpsOf(ops: PairedOp[]): AxisOp[] {
    const out: AxisOp[] = [];
    for (const o of ops) {
        if (o.op === 'ins') {
            const at = o.b + 1;
            const last = out[out.length - 1];
            if (last && last.type === 'insert' && last.at + last.count === at) { last.count++; } else { out.push({ type: 'insert', at, count: 1 }); }
        } else if (o.op === 'del') {
            const at = o.a + 1;
            const last = out[out.length - 1];
            if (last && last.type === 'delete' && last.at + last.count === at) { last.count++; } else { out.push({ type: 'delete', at, count: 1 }); }
        }
    }
    return out;
}

/** 似ている行・列だけを組にする（全部違う行どうしを「変更」にしない）。指紋を区切りで分け、共通の部分の割合で見る */
function similarKeys(a: string[], b: string[]): (i: number, j: number) => boolean {
    return (i, j) => {
        const x = a[i];
        const y = b[j];
        if (x === y) { return true; }
        if (!x || !y) { return true; } // 空の行と中身のある行：位置が同じなら同じ行の変更とみなす
        const sx = new Set(x.split('\u0003'));
        const ys = y.split('\u0003');
        let common = 0;
        for (const p of ys) { if (sx.has(p)) { common++; } }
        return common * 2 >= Math.min(sx.size, ys.length); // 半分以上同じ
    };
}

/**
 * 似ていなくても、隣り合う「消えた並び」と「足された並び」がどちらも 1 つだけなら、同じ行（列）の書き換えとみなす。
 * 1 つのセルだけの行の書き換えを「1 行削除、1 行挿入」と言われても、表を見ている人には分からないため
 */
function pairRewritten(ops: PairedOp[]): PairedOp[] {
    const out: PairedOp[] = [];
    for (let i = 0; i < ops.length;) {
        const run: PairedOp[] = [];
        while (i < ops.length && (ops[i].op === 'del' || ops[i].op === 'ins')) { run.push(ops[i++]); }
        const [x, y] = run[0]?.op === 'del' ? run : [run[1], run[0]];
        if (run.length === 2 && x.op === 'del' && y.op === 'ins') { out.push({ op: 'mod', a: x.a, b: y.b }); } else { for (const o of run) { out.push(o); } }
        if (i < ops.length) { out.push(ops[i++]); }
    }
    return out;
}

function alignAxis(a: string[], b: string[]): PairedOp[] {
    const ops = diffSequences(a, b, 3000);
    return pairRewritten(pairRuns(ops, similarKeys(a, b)));
}

/** 2 つの表の行・列の対応づけ。mapFormula は、旧の式・範囲の中の参照を新の番地へ移す */
export interface GridAlignment {
    rowOps: PairedOp[];
    colOps: PairedOp[];
    rowMap: AxisMap;
    colMap: AxisMap;
    mapAxis: AxisMapper;
    mapOldRef(r: number, c: number): { r: number; c: number } | undefined;
    mapFormula(f: string, options?: Pick<RewriteOptions, 'sheetName' | 'renameSheet' | 'qualifiedOnly'>): string;
    /** 行か列の挿入・削除がある */
    shifted: boolean;
}

export function alignGrids(oldG: Grid, newG: Grid): GridAlignment {
    // 行を先に対応づける順と、列を先にする順の両方を試し、同じと分かったセルが多いほうを使う
    // （列を挿入すると全行の指紋が変わり、行を挿入すると全列の指紋が変わるため、どちらが先がよいかは変更しだい）
    const a = alignRowsFirst(oldG, newG);
    const b = alignColsFirst(oldG, newG);
    const best = matchScore(oldG, newG, b.rowOps, b.colOps) > matchScore(oldG, newG, a.rowOps, a.colOps) ? b : a;
    const { rowOps, colOps } = best;
    const rowMap = buildAxisMap(rowOps);
    const colMap = buildAxisMap(colOps);

    const rowRef = buildRefMap(rowOps);
    const colRef = buildRefMap(colOps);
    const mapAxis: AxisMapper = {
        col: (c, isEnd, other) => mapEndpoint(colRef, oldG.cols, newG.cols, c, isEnd, other),
        row: (r, isEnd, other) => mapEndpoint(rowRef, oldG.rows, newG.rows, r, isEnd, other),
    };
    const mapOldRef = (r: number, c: number) => {
        const nr = mapIndex(rowRef, oldG.rows, newG.rows, r);
        const nc = mapIndex(colRef, oldG.cols, newG.cols, c);
        return nr === undefined || nc === undefined ? undefined : { r: nr, c: nc };
    };
    const mapFormula: GridAlignment['mapFormula'] = (f, options = {}) => rewriteRefs(f, mapOldRef, {
        ...options,
        mapCol: (c, _abs, isEnd, other) => mapAxis.col(c, isEnd, other),
        mapRow: (r, _abs, isEnd, other) => mapAxis.row(r, isEnd, other),
    });
    const shifted = [...rowOps, ...colOps].some((o) => o.op === 'ins' || o.op === 'del');
    return { rowOps, colOps, rowMap, colMap, mapAxis, mapOldRef, mapFormula, shifted };
}

/** 2 つの表の差分。limit を超えたセルの変更は打ち切る。alignment は alignGrids の結果（あれば計算し直さない） */
export function diffGrids(oldG: Grid, newG: Grid, maxChanges: number, sheetName?: string, oldSheetName?: string, alignment: GridAlignment = alignGrids(oldG, newG)): Omit<SheetDiff, 'name' | 'status'> & { changed: boolean } {
    const { rowOps, colOps, rowMap, colMap, mapAxis, mapOldRef } = alignment;
    const changes: CellChange[] = [];
    let total = 0;
    const push = (c: CellChange) => { total++; if (changes.length < maxChanges) { changes.push(c); } };
    const seenNew = new Set<number>();
    for (const [k, oc] of oldG.cells) {
        const r = keyRow(k);
        const c = keyCol(k);
        const nr = rowMap.oldToNew.get(r);
        const nc = colMap.oldToNew.get(c);
        if (nr === undefined || nc === undefined) {
            // 行か列ごと削除された。行・列の削除として表示するが、何が消えたかも残す
            if (!isEmptyCell(oc)) { push({ oldRef: a1(r, c), change: 'removed', old: oc }); }
            continue;
        }
        const nk = cellKey(nr, nc);
        seenNew.add(nk);
        const ncell = newG.cells.get(nk);
        const ch = compareCells(oc, ncell, oldG, newG, k, nk, mapOldRef, sheetName, oldSheetName, mapAxis);
        if (ch) { push({ oldRef: a1(r, c), newRef: a1(nr, nc), ...ch }); }
    }
    for (const [k, nc] of newG.cells) {
        if (seenNew.has(k) || isEmptyCell(nc)) { continue; }
        const r = keyRow(k);
        const c = keyCol(k);
        const or = rowMap.newToOld.get(r);
        const oc = colMap.newToOld.get(c);
        push({ oldRef: or !== undefined && oc !== undefined ? a1(or, oc) : undefined, newRef: a1(r, c), change: 'added', new: nc });
    }
    changes.sort((x, y) => refOrder(x) - refOrder(y));

    // 結合セル：旧の範囲を新の番地へ移してから比べる
    const mapRange = (ref: string) => alignment.mapFormula(ref);
    const oldMerges = new Set((oldG.merges ?? []).map(mapRange));
    const newMerges = new Set(newG.merges ?? []);
    const mergesAdded = [...newMerges].filter((m) => !oldMerges.has(m));
    const mergesRemoved = (oldG.merges ?? []).filter((m) => !newMerges.has(mapRange(m)));

    const rOps = axisOpsOf(rowOps);
    const cOps = axisOpsOf(colOps);
    const changed = total > 0 || rOps.length > 0 || cOps.length > 0 || mergesAdded.length > 0 || mergesRemoved.length > 0;
    return {
        rowOps: rOps,
        colOps: cOps,
        cells: changes,
        mergesAdded: mergesAdded.length ? mergesAdded : undefined,
        mergesRemoved: mergesRemoved.length ? mergesRemoved : undefined,
        newRows: newG.rows,
        newCols: newG.cols,
        truncated: total > changes.length ? true : undefined,
        changed,
    };
}

function pairedOf(ops: PairedOp[]): { a: number[]; b: number[] } {
    const eq = ops.filter((o) => o.op === 'eq') as { a: number; b: number }[];
    const use = eq.length >= 1 ? eq : (ops.filter((o) => o.op === 'mod') as { a: number; b: number }[]);
    return { a: use.map((o) => o.a + 1), b: use.map((o) => o.b + 1) };
}

function matchedOf(ops: PairedOp[]): { a: number[]; b: number[] } {
    const m = ops.filter((o) => o.op === 'eq' || o.op === 'mod') as { a: number; b: number }[];
    return { a: m.map((o) => o.a + 1), b: m.map((o) => o.b + 1) };
}

function identity(n: number): number[] { return Array.from({ length: n }, (_, i) => i + 1); }

/** 行 → 列 →（列の挿入・削除があれば）行 → 列 */
function alignRowsFirst(oldG: Grid, newG: Grid): { rowOps: PairedOp[]; colOps: PairedOp[] } {
    let rowOps = alignAxis(rowKeys(oldG), rowKeys(newG));
    let pr = pairedOf(rowOps);
    let colOps = alignAxis(colKeys(oldG, pr.a), colKeys(newG, pr.b));
    if (colOps.some((o) => o.op === 'ins' || o.op === 'del')) {
        const pc = matchedOf(colOps);
        rowOps = alignAxis(rowKeys(oldG, pc.a), rowKeys(newG, pc.b));
        pr = pairedOf(rowOps);
        colOps = alignAxis(colKeys(oldG, pr.a), colKeys(newG, pr.b));
    }
    return { rowOps, colOps };
}

/** 列（行はそのままの番号で）→ 行 → 列 */
function alignColsFirst(oldG: Grid, newG: Grid): { rowOps: PairedOp[]; colOps: PairedOp[] } {
    let colOps = alignAxis(colKeys(oldG, identity(oldG.rows)), colKeys(newG, identity(newG.rows)));
    const pc = pairedOf(colOps);
    const rowOps = alignAxis(rowKeys(oldG, pc.a), rowKeys(newG, pc.b));
    const pr = pairedOf(rowOps);
    colOps = alignAxis(colKeys(oldG, pr.a), colKeys(newG, pr.b));
    return { rowOps, colOps };
}

/** 対応づけの良さ：対応した行と列の交わりで、中身が同じセルの数 */
function matchScore(oldG: Grid, newG: Grid, rowOps: PairedOp[], colOps: PairedOp[]): number {
    const rm = buildAxisMap(rowOps);
    const cm = buildAxisMap(colOps);
    let n = 0;
    for (const [k, oc] of oldG.cells) {
        const nr = rm.oldToNew.get(keyRow(k));
        const nc = cm.oldToNew.get(keyCol(k));
        if (nr === undefined || nc === undefined) { continue; }
        const ncell = newG.cells.get(cellKey(nr, nc));
        if (ncell && ncell.v === oc.v && relCellText(ncell, nr, nc, newG.sheetName) === relCellText(oc, keyRow(k), keyCol(k), oldG.sheetName)) { n++; }
    }
    return n;
}

function refOrder(c: CellChange): number {
    const p = parseA1(c.newRef ?? c.oldRef ?? 'A1');
    return p ? cellKey(p.r, p.c) : 0;
}

function isEmptyCell(c: CellSnapshot | undefined): boolean {
    return !c || ((c.v === undefined || c.v === '') && !c.f);
}

function compareCells(
    oc: CellSnapshot,
    nc: CellSnapshot | undefined,
    oldG: Grid,
    newG: Grid,
    ok: number,
    nk: number,
    mapOldRef: (r: number, c: number) => { r: number; c: number } | undefined,
    sheetName: string | undefined,
    oldSheetName: string | undefined,
    mapAxis: AxisMapper,
): Pick<CellChange, 'change' | 'old' | 'new' | 'styleAspects'> | undefined {
    const oEmpty = isEmptyCell(oc);
    const nEmpty = isEmptyCell(nc);
    if (oEmpty && nEmpty) { return styleChange(oc, nc, oldG, newG, ok, nk); }
    if (oEmpty) { return { change: 'added', old: oc, new: nc }; }
    if (nEmpty) { return { change: 'removed', old: oc, new: nc }; }
    const n = nc!;
    if (oc.f || n.f) {
        if (!oc.f || !n.f) { return { change: 'formula', old: oc, new: n }; }
        // 旧の式は旧のシート名で書かれている。名前を変えたなら、自分のシートの参照の名前も新しい名前にしてから比べる
        const moved = rewriteRefs(formulaOf(oc)!, mapOldRef, {
            sheetName: comparisonFormula.has(oc) ? undefined : oldSheetName ?? sheetName,
            dropOwnSheet: true,
            // 列全体・行全体の参照（SUM(B:B)）も、列・行の挿入と削除に合わせて移す（レビュー #7）
            mapCol: (c, _abs, isEnd, other) => mapAxis.col(c, isEnd, other),
            mapRow: (r, _abs, isEnd, other) => mapAxis.row(r, isEnd, other),
        });
        if (normFormula(moved) !== normFormula(dropOwnSheet(n.f, sheetName))) { return { change: 'formula', old: oc, new: n }; }
        if ((oc.v ?? '') !== (n.v ?? '') || (oc.t ?? '') !== (n.t ?? '')) { return { change: 'computed', old: oc, new: n }; }
        return styleChange(oc, n, oldG, newG, ok, nk);
    }
    if ((oc.v ?? '') !== (n.v ?? '') || (oc.t ?? 'n') !== (n.t ?? 'n')) { return { change: 'value', old: oc, new: n }; }
    return styleChange(oc, n, oldG, newG, ok, nk);
}

/** 要らない引用を外す（'売上'!A1 → 売上!A1）。付けるかどうかはアプリしだいで、意味は同じ */
export function plainSheetQuotes(f: string): string {
    return f.replace(/'([A-Za-z_\u0080-\uffff][A-Za-z0-9_.\u0080-\uffff]*)'!/g, '$1!');
}

function normFormula(f: string): string {
    return plainSheetQuotes(f).replace(/\s+/g, '').toUpperCase();
}

function styleChange(
    oc: CellSnapshot | undefined,
    nc: CellSnapshot | undefined,
    oldG: Grid,
    newG: Grid,
    ok: number,
    nk: number,
): Pick<CellChange, 'change' | 'old' | 'new' | 'styleAspects'> | undefined {
    if (!oldG.styleSig || !newG.styleSig) { return undefined; }
    const a = oldG.styleSig.get(ok) ?? '';
    const b = newG.styleSig.get(nk) ?? '';
    if (a === b) { return undefined; }
    const aa = a && oldG.styleAspects ? oldG.styleAspects(a) : {};
    const bb = b && newG.styleAspects ? newG.styleAspects(b) : {};
    const names = new Set([...Object.keys(aa), ...Object.keys(bb)]);
    const aspects = [...names].filter((n) => (aa[n] ?? '') !== (bb[n] ?? ''));
    if (aspects.length === 0) { return undefined; }
    return { change: 'style', old: oc, new: nc, styleAspects: aspects };
}
