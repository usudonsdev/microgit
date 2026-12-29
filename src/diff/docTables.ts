/**
 * Word の変わった表を、表の形で見せるデータにする（docx.ts が使う）。
 *
 * 段落の場所（表 1 の 2 行 3 列）は、消した段落は前の版、ほかは新しい版の番号なので、番号をそのまま使うと、
 * 行や表を 1 つ消しただけで、残っている行の文字と消した行の文字が同じセルに混ざる（レビュー 2026-12-29 #1）。
 * 対応のついた段落どうしの多数決で「前の表 ↔ 新しい表」「前の行 ↔ 新しい行」「前の列 ↔ 新しい列」を決め、相手の無い行と列は別に立てる。
 */
import { BlockChange, DocumentTable, InlinePart } from './types';

/** 比べた段落 1 つ。a は前の版、b は新しい版（どちらかだけなら削除・追加） */
export interface TableItem {
    a?: { area: string; loc?: string; text: string };
    b?: { area: string; loc?: string; text: string };
    /** この段落が入った変更（変わらない段落では、並び全体の equal） */
    block: BlockChange;
}

const MAX_TABLES = 20;
const MAX_ROWS = 60;
const MAX_COLS = 12;

interface Place { t: string; r: number; c: number }
const placeOf = (p: TableItem['a']): Place | undefined => {
    const m = /^表 (\d+) の (\d+) 行 (\d+) 列$/.exec(p?.loc ?? '');
    return m ? { t: `${p!.area}\u0000${m[1]}`, r: Number(m[2]), c: Number(m[3]) } : undefined;
};

/** 票の多い組から順に、1 対 1 で対応づける。新 → 旧 */
function pairByVotes<T>(pairs: readonly [T, T][]): Map<T, T> {
    const votes = new Map<T, Map<T, number>>();
    for (const [o, n] of pairs) {
        let m = votes.get(n);
        if (!m) { m = new Map(); votes.set(n, m); }
        m.set(o, (m.get(o) ?? 0) + 1);
    }
    const all = [...votes].flatMap(([n, m]) => [...m].map(([o, v]) => ({ o, n, v }))).sort((x, y) => y.v - x.v);
    const res = new Map<T, T>();
    const used = new Set<T>();
    for (const { o, n } of all) { if (!res.has(n) && !used.has(o)) { res.set(n, o); used.add(o); } }
    return res;
}

/** 行（列）の並び。相手の無い前の行は、その前の行のすぐ後ろに入れる。返すのは、前・新の番号 → 並びの位置 */
function axis(oldNums: ReadonlySet<number>, newNums: ReadonlySet<number>, pairs: readonly [number, number][]): { o: Map<number, number>; n: Map<number, number>; size: number } {
    const newToOld = pairByVotes(pairs);
    const oldToNew = new Map([...newToOld].map(([n, o]) => [o, n]));
    const after = new Map<number, number[]>(); // 新の番号（0 は先頭）→ その後ろに入れる前の番号
    let last = 0;
    for (const o of [...oldNums].sort((x, y) => x - y)) {
        const n = oldToNew.get(o);
        if (n !== undefined) { last = n; continue; }
        const l = after.get(last);
        if (l) { l.push(o); } else { after.set(last, [o]); }
    }
    const res = { o: new Map<number, number>(), n: new Map<number, number>(), size: 0 };
    const putOld = (n: number) => { for (const o of after.get(n) ?? []) { res.o.set(o, res.size++); } };
    putOld(0);
    for (const n of [...newNums].sort((x, y) => x - y)) {
        const o = newToOld.get(n);
        if (o !== undefined) { res.o.set(o, res.size); }
        res.n.set(n, res.size++);
        putOld(n);
    }
    return res;
}

/** 見せる行（列）：先頭と、変わった所の前後。max を超えたら切る */
function choose(size: number, changed: ReadonlySet<number>, max: number): number[] {
    if (size <= max) { return Array.from({ length: size }, (_, i) => i); }
    const keep = new Set<number>([0]);
    for (const i of [...changed].sort((x, y) => x - y)) {
        for (const k of [i, i - 1, i + 1]) { if (k >= 0 && k < size && keep.size < max) { keep.add(k); } }
    }
    return [...keep].sort((x, y) => x - y);
}

function partsOf(it: TableItem): { parts: InlinePart[]; k?: 'insert' | 'delete' | 'modify' | 'format' } {
    const { block } = it;
    switch (block.type) {
        case 'modify': return { parts: [...(block.inline ?? [])], k: 'modify' };
        case 'insert': return { parts: [{ op: 'ins', text: it.b!.text }], k: 'insert' };
        case 'delete': return { parts: [{ op: 'del', text: it.a!.text }], k: 'delete' };
        case 'format': return { parts: [{ op: 'eq', text: it.b!.text }], k: 'format' };
        default: return { parts: [{ op: 'eq', text: it.b!.text }] };
    }
}

/**
 * 変更のある表を作り、表の中に出した変更には block.table（表の番号）を付ける。付いていない変更は、段落として見せる
 * （大きすぎて切った所の変更も、見えなくならない）。変わらない並びには、表の外にあって見せていない段落の数（hidden）を付ける
 */
export function buildTables(items: readonly TableItem[]): DocumentTable[] {
    const at = items.map((it) => ({ it, a: placeOf(it.a), b: placeOf(it.b) }));
    const newToOld = pairByVotes(at.flatMap((x): [string, string][] => (x.a && x.b ? [[x.a.t, x.b.t]] : [])));
    const oldToNew = new Map([...newToOld].map(([n, o]) => [o, n]));
    /** 新しい表の名前。相手の無い前の表は、別の名前で立てる */
    const keyOf = (x: (typeof at)[0]) => (x.b ? x.b.t : x.a && x.it.block.type === 'delete' ? oldToNew.get(x.a.t) ?? `前\u0000${x.a.t}` : undefined);
    const groups = new Map<string, typeof at>();
    for (const x of at) {
        const k = keyOf(x);
        if (k === undefined) { continue; }
        const g = groups.get(k);
        if (g) { g.push(x); } else { groups.set(k, [x]); }
    }
    const out: DocumentTable[] = [];
    const inView = new Map<TableItem, number>();
    for (const [key, g] of groups) {
        if (out.length >= MAX_TABLES) { break; }
        if (!g.some((x) => x.it.block.type !== 'equal')) { continue; }
        const oldKey = newToOld.get(key);
        const pairs = g.filter((x) => x.a && x.b && x.a.t === oldKey);
        const line = (f: 'r' | 'c') => axis(
            new Set([...pairs.map((x) => x.a![f]), ...g.filter((x) => !x.b).map((x) => x.a![f])]),
            new Set(g.filter((x) => x.b).map((x) => x.b![f])),
            pairs.map((x): [number, number] => [x.a![f], x.b![f]]),
        );
        const [rows, cols] = [line('r'), line('c')];
        const placed = g.map((x) => ({ it: x.it, r: x.b ? rows.n.get(x.b.r)! : rows.o.get(x.a!.r)!, c: x.b ? cols.n.get(x.b.c)! : cols.o.get(x.a!.c)! }));
        const changed = placed.filter((p) => p.it.block.type !== 'equal');
        const pickR = choose(rows.size, new Set(changed.map((p) => p.r)), MAX_ROWS);
        const pickC = choose(cols.size, new Set(changed.map((p) => p.c)), MAX_COLS);
        const [atR, atC] = [new Map(pickR.map((r, i) => [r, i])), new Map(pickC.map((c, i) => [c, i]))];
        const view: DocumentTable = {
            rows: pickR.map((r, i) => ({ ...(i > 0 && r !== pickR[i - 1] + 1 ? { gap: true } : {}), cells: pickC.map(() => ({ parts: [] })) })),
            ...(pickR.length < rows.size || pickC.length < cols.size ? { cut: true } : {}),
        };
        const no = out.length;
        for (const p of placed) {
            const [i, j] = [atR.get(p.r), atC.get(p.c)];
            if (i === undefined || j === undefined) {
                // 省いた所：変わらない段落は出さなくてよい。変更は、段落として見せる
                if (p.it.block.type === 'equal') { inView.set(p.it, no); }
                continue;
            }
            const cell = view.rows[i].cells[j];
            const { parts, k } = partsOf(p.it);
            const first = cell.parts.length === 0;
            if (!first) { cell.parts.push({ op: 'eq', text: '\n' }); }
            for (const x of parts) { cell.parts.push(x); }
            // 段落が 2 つ以上あるセルは、全部が同じ変更のときだけ「追加・削除」。混ざれば「変更」
            cell.k = first ? k : cell.k === k ? k : 'modify';
            inView.set(p.it, no);
        }
        out.push(view);
    }
    for (const it of items) { if (it.block.type !== 'equal' && inView.has(it)) { it.block.table = inView.get(it); } }
    // 変わらない並びの、最初と最後の段落と、見せていない数
    const runs = new Map<BlockChange, TableItem[]>();
    for (const it of items) {
        if (it.block.type !== 'equal') { continue; }
        const l = runs.get(it.block);
        if (l) { l.push(it); } else { runs.set(it.block, [it]); }
    }
    for (const [block, list] of runs) {
        const ends = list.length > 1 ? [list[0], list[list.length - 1]] : [list[0]];
        block.context!.forEach((c, i) => { if (inView.has(ends[i])) { c.table = inView.get(ends[i]); } });
        const hidden = list.filter((it) => !inView.has(it)).length - ends.filter((it) => !inView.has(it)).length;
        if (hidden > 0) { block.hidden = hidden; }
    }
    return out;
}
