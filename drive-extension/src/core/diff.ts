/**
 * 行単位の違い（Myers の O(ND) の方法）。文字のファイルの版を比べて画面に出すため。
 *
 * なぜ上限を付けるか: 違いが非常に大きいと計算量と表示が膨らみ、ページが固まる。非エンジニアが見る画面なので、
 * 上限を超えたら「違いが大きすぎるので、ダウンロードして比べてください」と出す方が親切。
 */
export type DiffOp = { t: '=' | '-' | '+'; line: string };

export interface DiffOptions { maxEdits?: number }

export function diffLines(a: string[], b: string[], opts: DiffOptions = {}): DiffOp[] | null {
    const maxEdits = opts.maxEdits ?? 4000;
    // 先頭と末尾の同じ行を先に除く（よくある「一部だけ直した」を速くする）
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) { start++; }
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const A = a.slice(start, endA);
    const B = b.slice(start, endB);
    const N = A.length;
    const M = B.length;
    const max = Math.min(N + M, maxEdits);
    const off = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = N === 0 && M === 0;
    for (let d = 0; d <= max && !found; d++) {
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
            let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
            let y = x - k;
            while (x < N && y < M && A[x] === B[y]) { x++; y++; }
            v[off + k] = x;
            if (x >= N && y >= M) { found = true; break; }
        }
    }
    if (!found) { return null; }
    // 道をたどり直す
    const ops: DiffOp[] = [];
    let x = N;
    let y = M;
    for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
        const vv = trace[d];
        const k = x - y;
        const prevK = (k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1])) ? k + 1 : k - 1;
        const prevX = d === 0 ? 0 : vv[off + prevK];
        const prevY = prevX - prevK;
        while (x > prevX && y > prevY) { ops.push({ t: '=', line: A[--x] }); y--; }
        if (d === 0) { break; }
        if (x === prevX) { ops.push({ t: '+', line: B[--y] }); } else { ops.push({ t: '-', line: A[--x] }); }
    }
    while (x > 0 && y > 0) { ops.push({ t: '=', line: A[--x] }); y--; }
    ops.reverse();
    return [
        ...a.slice(0, start).map((line) => ({ t: '=' as const, line })),
        ...ops,
        ...a.slice(endA).map((line) => ({ t: '=' as const, line })),
    ];
}

/** 文字列を行に分ける（改行コード CRLF・LF・CR のどれでも） */
export function splitLines(s: string): string[] {
    if (s === '') { return []; }
    const lines = s.split(/\r\n|\n|\r/);
    if (lines[lines.length - 1] === '') { lines.pop(); }
    return lines;
}

/** 変わった行の前後 context 行だけ残し、残りを「… n 行同じ …」にまとめる */
export type Hunk = { t: '=' | '-' | '+'; line: string } | { t: 'skip'; count: number };
export function collapse(ops: DiffOp[], context = 3): Hunk[] {
    const keep = new Uint8Array(ops.length);
    ops.forEach((o, i) => {
        if (o.t === '=') { return; }
        for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) { keep[j] = 1; }
    });
    const out: Hunk[] = [];
    let skip = 0;
    ops.forEach((o, i) => {
        if (keep[i]) {
            if (skip) { out.push({ t: 'skip', count: skip }); skip = 0; }
            out.push(o);
        } else { skip++; }
    });
    if (skip) { out.push({ t: 'skip', count: skip }); }
    return out;
}
