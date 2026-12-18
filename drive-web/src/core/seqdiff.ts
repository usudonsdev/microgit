/**
 * 列どうしの差分（Excel の行・Word の段落・PowerPoint のスライド・文字の差分で共通に使う）。
 */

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
        // 各手順の v は、その手順で使う幅（-d-1 … d+1）だけ持つ（全部を写すと手順の数の 2 乗の大きさになる）
        const trace: { lo: number; v: Int32Array }[] = [];
        let found = false;
        for (let d = 0; d <= max && !found; d++) {
            trace.push({ lo: off - d - 1, v: v.slice(off - d - 1, off + d + 2) });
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
            const t = trace[d];
            const at = (kk: number) => t.v[off + kk - t.lo];
            const k = x - y;
            const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
            const prevX = d === 0 ? 0 : at(prevK);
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

