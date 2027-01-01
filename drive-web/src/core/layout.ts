/**
 * Git Graph のような図の配置（行と列）。画面に依存しない計算だけ（試験できるように）。
 *
 * やり方（よくある「レーン」の割り当て）:
 *   新しい順に 1 行ずつ置く。lanes[i] は「列 i の線が次に待っているコミット」。
 *   コミットは、自分を待っている列のうち最も左に置く（無ければ空いた列、それも無ければ右に足す）。
 *   自分を待っていた他の列は、ここで合流して終わる。
 *   最初の親は自分の列で待たせ、2 つ目以降の親（採用＝マージ）は、既に待っている列があればそこへ、無ければ新しい列へ。
 */
import type { Commit } from './repo.ts';

export interface LaidNode {
    id: string;
    row: number;
    col: number;
}

export interface LaidEdge {
    from: string;
    to: string;
    /** 子の行・列 */
    fromRow: number;
    fromCol: number;
    /** 線が通る列（子の次の行から、親の 1 つ前の行まで） */
    lane: number;
    toRow: number;
    toCol: number;
}

export interface Layout {
    nodes: LaidNode[];
    edges: LaidEdge[];
    width: number;
}

export function layoutGraph(ordered: Commit[]): Layout {
    const lanes: (string | null)[] = [];
    const nodes: LaidNode[] = [];
    const pos = new Map<string, LaidNode>();
    // まだ親の行が来ていない線: [子, 親, 子の行, 子の列, 通る列]
    const pending: { from: string; to: string; fromRow: number; fromCol: number; lane: number }[] = [];
    const present = new Set(ordered.map((c) => c.id));
    ordered.forEach((c, row) => {
        let col = lanes.indexOf(c.id);
        if (col < 0) {
            col = lanes.indexOf(null);
            if (col < 0) { col = lanes.length; lanes.push(null); }
        }
        // 自分を待っていた他の列は、ここで終わる
        for (let i = 0; i < lanes.length; i++) { if (i !== col && lanes[i] === c.id) { lanes[i] = null; } }
        const n = { id: c.id, row, col };
        nodes.push(n);
        pos.set(c.id, n);
        const parents = c.parents.filter((p) => present.has(p));
        lanes[col] = parents.length ? parents[0] : null;
        if (parents.length) { pending.push({ from: c.id, to: parents[0], fromRow: row, fromCol: col, lane: col }); }
        for (const p of parents.slice(1)) {
            let lane = lanes.indexOf(p);
            if (lane < 0) {
                lane = lanes.indexOf(null);
                if (lane < 0) { lane = lanes.length; lanes.push(null); }
                lanes[lane] = p;
            }
            pending.push({ from: c.id, to: p, fromRow: row, fromCol: col, lane });
        }
        while (lanes.length && lanes[lanes.length - 1] === null) { lanes.pop(); }
    });
    const edges: LaidEdge[] = pending.map((e) => {
        const t = pos.get(e.to)!;
        return { ...e, toRow: t.row, toCol: t.col };
    });
    let width = 1;
    for (const n of nodes) { width = Math.max(width, n.col + 1); }
    for (const e of edges) { width = Math.max(width, e.lane + 1); }
    return { nodes, edges, width };
}
