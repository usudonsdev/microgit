/**
 * 表の差分を、表計算ソフトの画面に近い形（行と列の並んだ表）で見せるためのデータを作る。VS Code に依存しない。
 * 番地の一覧だけでは、ふだん表を見ている人には、どこが変わったかが分からない（運営者の依頼 2026-12-29）。
 *
 * 変わった行の前後 1 行と、見出しにあたる最初の行だけを切り出す。間を飛ばした所には gap を付ける。
 * 消した行・列も、消える前の位置に並べる（前・後・重ねて、を画面で切り替えられるように、1 つの表に両方を入れる）。
 */
import { displayValue } from './xlsxFormat';
import { cellKey, Grid, GridAlignment, parseA1 } from './table';
import { CellChange, CellSnapshot, SheetPreview, SheetPreviewCell } from './types';
import type { PairedOp } from './seq';

const MAX_ROWS = 80;
const MAX_COLS = 24;
/** 1 つのセルに出す文字の数の上限 */
const MAX_TEXT = 300;

/** 並びの 1 つ：旧・新の番号（1 始まり）。片方が無ければ挿入・削除 */
interface Slot { o?: number; n?: number }

function slotsOf(ops: readonly PairedOp[]): Slot[] {
    return ops.map((x) => (x.op === 'ins' ? { n: x.b + 1 } : x.op === 'del' ? { o: x.a + 1 } : { o: x.a + 1, n: x.b + 1 }));
}

/** 見せる番号を選ぶ：変わった所と前後 1 つと先頭。多すぎれば前から上限まで。[選んだ位置, 省いた変更があるか] */
function choose(count: number, changed: ReadonlySet<number>, max: number, showAll: boolean): { picked: number[]; cut: boolean } {
    if (showAll && count <= max) { return { picked: Array.from({ length: count }, (_, i) => i), cut: false }; }
    const want = new Set<number>(count > 0 ? [0] : []);
    let cut = false;
    for (const i of [...changed].sort((a, b) => a - b)) {
        const add = [i, i - 1, i + 1].filter((k) => k >= 0 && k < count && !want.has(k));
        if (want.size + add.length > max) { cut = true; break; }
        for (const k of add) { want.add(k); }
    }
    return { picked: [...want].sort((a, b) => a - b), cut };
}

function clip(s: string): string { return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s; }

/** 画面に出る形が同じ 2 つの値（小数の下の桁・長い文字の後ろのほうだけが違う）を、違いの見える形にする */
function apart(o: string, n: string): [string, string] {
    if (clip(o) !== clip(n)) { return [clip(o), clip(n)]; }
    let p = 0;
    while (p < o.length && p < n.length && o[p] === n[p]) { p++; }
    const from = Math.max(0, p - 40);
    return [`…${clip(o.slice(from))}`, `…${clip(n.slice(from))}`];
}

function textOf(c: CellSnapshot | undefined): string { return c ? clip(displayValue(c)) : ''; }

export function buildSheetPreview(oldG: Grid, newG: Grid, al: GridAlignment, changes: readonly CellChange[]): SheetPreview | undefined {
    const rows = slotsOf(al.rowOps);
    const cols = slotsOf(al.colOps);
    if (rows.length === 0 || cols.length === 0) { return undefined; }
    const index = (slots: readonly Slot[], side: 'o' | 'n') => {
        const m = new Map<number, number>();
        slots.forEach((s, i) => { const v = s[side]; if (v !== undefined) { m.set(v, i); } });
        return m;
    };
    const [rowO, rowN, colO, colN] = [index(rows, 'o'), index(rows, 'n'), index(cols, 'o'), index(cols, 'n')];
    const changedRows = new Set<number>();
    const changedCols = new Set<number>();
    rows.forEach((s, i) => { if (s.o === undefined || s.n === undefined) { changedRows.add(i); } });
    cols.forEach((s, i) => { if (s.o === undefined || s.n === undefined) { changedCols.add(i); } });
    /** 位置（行 × 列の並び）→ 変更 */
    const byPlace = new Map<string, CellChange>();
    for (const c of changes) {
        const p = parseA1(c.newRef ?? c.oldRef ?? '');
        if (!p) { continue; }
        const r = (c.newRef ? rowN : rowO).get(p.r);
        const k = (c.newRef ? colN : colO).get(p.c);
        if (r === undefined || k === undefined) { continue; }
        byPlace.set(`${r},${k}`, c);
        changedRows.add(r);
        changedCols.add(k);
    }
    if (changedRows.size === 0 && changedCols.size === 0) { return undefined; }
    // 列だけが変わった（列の挿入など）ときは、行は先頭から見せる
    if (changedRows.size === 0) { for (let i = 0; i < Math.min(rows.length, 10); i++) { changedRows.add(i); } }
    const r = choose(rows.length, changedRows, MAX_ROWS, rows.length <= 12);
    const c = choose(cols.length, changedCols, MAX_COLS, true);
    const op = (s: Slot): 'ins' | 'del' | undefined => (s.o === undefined ? 'ins' : s.n === undefined ? 'del' : undefined);
    const gap = (picked: readonly number[], i: number) => (i > 0 && picked[i] !== picked[i - 1] + 1 ? { gap: true } : {});
    return {
        cols: c.picked.map((k, i) => ({ ...cols[k], ...(op(cols[k]) ? { op: op(cols[k]) } : {}), ...gap(c.picked, i) })),
        rows: r.picked.map((ri, i) => ({
            ...rows[ri],
            ...(op(rows[ri]) ? { op: op(rows[ri]) } : {}),
            ...gap(r.picked, i),
            cells: c.picked.map((ci): SheetPreviewCell => {
                const [row, col] = [rows[ri], cols[ci]];
                const oc = row.o !== undefined && col.o !== undefined ? oldG.cells.get(cellKey(row.o, col.o)) : undefined;
                const nc = row.n !== undefined && col.n !== undefined ? newG.cells.get(cellKey(row.n, col.n)) : undefined;
                const ch = byPlace.get(`${ri},${ci}`);
                const cell = nc ?? oc;
                const out: SheetPreviewCell = { t: textOf(nc) };
                const old = textOf(oc);
                if (old !== out.t) { out.o = old; }
                if (ch && ch.change !== 'style' && out.o === undefined && oc && nc && oc.v !== nc.v) { [out.o, out.t] = apart(oc.v ?? '', nc.v ?? ''); }
                if (ch) { out.k = ch.change; }
                if (ch?.styleAspects) { out.a = ch.styleAspects; }
                if (nc?.f) { out.f = clip(nc.f); }
                if (oc?.f && oc.f !== nc?.f) { out.of = clip(oc.f); }
                if (cell && (cell.t ?? 'n') === 'n') { out.num = true; }
                return out;
            }),
        })),
        ...(r.cut || c.cut ? { cut: true } : {}),
    };
}
