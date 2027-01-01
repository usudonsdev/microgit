/**
 * 履歴の図（ブランチと点）の配置の計算。VS Code にも画面にも依存しない（単体テストから呼ぶ）。
 *
 * マイクロ履歴は枝分かれするだけで合流しない（docs/design-policy.md §4.1）。mb-<数字> のタグが各ブランチの先端にだけ付く。
 * - どのブランチの保存か：番号の小さいブランチから順に、先端から最初の親をたどり、まだ誰のものでもない保存を自分のものにする。
 *   ほかのブランチの保存に着いたら、そこが枝分かれした所
 * - 列：ブランチごとに 1 列。mb-1 は左端。行の重ならないブランチは同じ列を使い回す（列が増えすぎないように）
 */
export interface GraphInput { hash: string; parents: readonly string[]; tags: readonly string[] }

export interface GraphRow { hash: string; col: number; branch: string; /** ブランチの番号（色分けに使う） */ lane: number }

/** 子（row1・col1）から親（row2・col2）への線。親が一覧に無ければ row2 は undefined（区間で絞り込んだとき） */
export interface GraphEdge { row1: number; col1: number; row2?: number; col2: number; lane: number }

export interface GraphBranch {
    /** mb-<数字>。タグの無い先端は空文字 */
    name: string;
    count: number;
    tip: string;
    /** 枝分かれした元のブランチと保存 */
    from?: string;
    fromHash?: string;
}

export interface GraphLayout { rows: GraphRow[]; edges: GraphEdge[]; cols: number; branches: GraphBranch[] }

const BRANCH_TAG = /^mb-(\d+)$/;

/** commits は新しい順（親は必ず子より後） */
export function layoutGraph(commits: readonly GraphInput[]): GraphLayout {
    const rowOf = new Map(commits.map((c, i) => [c.hash, i]));
    const owner = new Map<string, number>();
    const branches: GraphBranch[] = [];
    const spans: { first: number; last: number }[] = [];

    const claim = (name: string, tip: number) => {
        const id = branches.length;
        const b: GraphBranch = { name, count: 0, tip: commits[tip].hash };
        let last = tip;
        for (let r: number | undefined = tip; r !== undefined;) {
            const c: GraphInput = commits[r];
            const taken = owner.get(c.hash);
            if (taken !== undefined) {
                b.from = branches[taken].name;
                b.fromHash = c.hash;
                last = r;
                break;
            }
            owner.set(c.hash, id);
            b.count++;
            last = r;
            const next: number | undefined = c.parents.length ? rowOf.get(c.parents[0]) : undefined;
            r = next !== undefined && next > r ? next : undefined;
        }
        // 先端がほかのブランチの途中にある（保存がまだ無い）ブランチには列を作らない
        if (b.count === 0) { return; }
        branches.push(b);
        spans.push({ first: tip, last });
    };
    const tips: { n: number; name: string; row: number }[] = [];
    commits.forEach((c, row) => {
        for (const t of c.tags) { const m = BRANCH_TAG.exec(t); if (m) { tips.push({ n: Number(m[1]), name: t, row }); } }
    });
    for (const t of tips.sort((a, b) => a.n - b.n)) { claim(t.name, t.row); }
    commits.forEach((c, row) => { if (!owner.has(c.hash)) { claim('', row); } });

    const colOf: number[] = [];
    const used: { first: number; last: number }[][] = [];
    spans.forEach((s, id) => {
        let col = 0;
        while (used[col]?.some((u) => s.first <= u.last && u.first <= s.last)) { col++; }
        (used[col] ??= []).push(s);
        colOf[id] = col;
    });

    const col = (hash: string) => colOf[owner.get(hash)!];
    const edges: GraphEdge[] = [];
    commits.forEach((c, row) => {
        for (const p of c.parents) {
            const r = rowOf.get(p);
            edges.push(r === undefined ? { row1: row, col1: col(c.hash), col2: col(c.hash), lane: owner.get(c.hash)! } : { row1: row, col1: col(c.hash), row2: r, col2: col(p), lane: owner.get(c.hash)! });
        }
    });
    return {
        rows: commits.map((c) => ({ hash: c.hash, col: col(c.hash), branch: branches[owner.get(c.hash)!].name, lane: owner.get(c.hash)! })),
        edges,
        cols: Math.max(1, used.length),
        branches,
    };
}

/** ブランチ name の先端からたどれる保存だけにする（枝分かれする前も含む）。無いブランチなら全部 */
export function onlyBranch<T extends GraphInput>(commits: readonly T[], name: string): T[] {
    const tip = commits.find((c) => c.tags.includes(name));
    if (!tip) { return [...commits]; }
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const keep = new Set<string>();
    const stack = [tip.hash];
    while (stack.length) {
        const h = stack.pop()!;
        const c = byHash.get(h);
        if (!c || keep.has(h)) { continue; }
        keep.add(h);
        stack.push(...c.parents);
    }
    return commits.filter((c) => keep.has(c.hash));
}
