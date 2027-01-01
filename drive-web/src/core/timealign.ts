/**
 * 時間の列どうしの対応付け（設計 §5.4・§5.5）。音声（0.3.0）と動画（0.4.0）が共有する。
 *
 * 2 つの版を、一定の間隔（hop 秒）のコマの列にしておき、
 *   1. 先頭と末尾の同じところを外す（ほとんどの編集は一部だけなので、表が小さくなる）
 *   2. 残りを Needleman–Wunsch（ずれを許す対応付け）で並べる。大きすぎれば k コマずつまとめてから並べる
 *   3. 対応の列を「足した・消した・変えた」の区間（秒）にまとめる
 * コマの中身（帯域ごとの強さ・小さな絵）と違いの測り方は、呼ぶ側が Measure で渡す。
 * DOM に依存しない（Node で単体試験する）。
 */

/** 対応の 1 歩: '=' は対応（同じ）、'~' は対応（違う）、'-' は前にだけある、'+' は後にだけある */
export type Op = '=' | '~' | '-' | '+';
export interface Step { op: Op; i: number; j: number }

/** コマの列（数と間隔だけを見る。中身は Measure が読む） */
export interface Seq { n: number; hop: number }

export interface Measure<F extends Seq> {
    /** 2 つのコマの違い（0 で同じ） */
    dist(a: F, i: number, b: F, j: number): number;
    /** これ以下なら「同じ」 */
    same: number;
    /** 片方にしか無いとみなす重み（1 コマあたり）。違いがこの 2 倍を超えるなら、置き換えより「消して足した」 */
    gap: number;
    slice(f: F, from: number, to: number): F;
    /** k コマずつ平均して粗くする */
    coarsen(f: F, k: number): F;
}

/** 2 つの列の対応。maxCells は対応付けの表の大きさの上限（超えたら粗くする） */
export function alignSeqs<F extends Seq>(a: F, b: F, m: Measure<F>, maxCells: number): Step[] {
    const steps: Step[] = [];
    let pre = 0;
    while (pre < a.n && pre < b.n && m.dist(a, pre, b, pre) <= m.same) { pre++; }
    let suf = 0;
    while (suf < a.n - pre && suf < b.n - pre && m.dist(a, a.n - 1 - suf, b, b.n - 1 - suf) <= m.same) { suf++; }
    for (let k = 0; k < pre; k++) { steps.push({ op: '=', i: k, j: k }); }
    const n = a.n - pre - suf;
    const w = b.n - pre - suf;
    if (n === 0 || w === 0) {
        for (let i = 0; i < n; i++) { steps.push({ op: '-', i: pre + i, j: pre }); }
        for (let j = 0; j < w; j++) { steps.push({ op: '+', i: pre, j: pre + j }); }
    } else {
        // 真ん中が大きすぎれば、k コマずつまとめて並べ、結果を元の細かさに戻す
        const k = n * w > maxCells ? Math.ceil(Math.sqrt((n * w) / maxCells)) : 1;
        const A = m.coarsen(m.slice(a, pre, a.n - suf), k);
        const B = m.coarsen(m.slice(b, pre, b.n - suf), k);
        for (const s of needleman(A, B, m)) {
            for (let t = 0; t < k; t++) {
                const i = pre + s.i * k + t;
                const j = pre + s.j * k + t;
                if (s.op === '-') { if (i < a.n - suf) { steps.push({ op: '-', i, j: pre + s.j * k }); } }
                else if (s.op === '+') { if (j < b.n - suf) { steps.push({ op: '+', i: pre + s.i * k, j }); } }
                else if (i < a.n - suf && j < b.n - suf) { steps.push({ op: m.dist(a, i, b, j) <= m.same ? '=' : '~', i, j }); }
            }
        }
    }
    for (let k = suf; k > 0; k--) { steps.push({ op: '=', i: a.n - k, j: b.n - k }); }
    return steps;
}

/** Needleman–Wunsch（違いの和が最も小さい対応）。表は 1 バイト × n × m */
function needleman<F extends Seq>(a: F, b: F, ms: Measure<F>): Step[] {
    const n = a.n;
    const m = b.n;
    const GAP = ms.gap;
    const dir = new Uint8Array(n * m); // 0: 斜め 1: 上（前にだけ） 2: 左（後にだけ）
    let prev = new Float64Array(m + 1);
    let cur = new Float64Array(m + 1);
    for (let j = 0; j <= m; j++) { prev[j] = j * GAP; }
    for (let i = 1; i <= n; i++) {
        cur[0] = i * GAP;
        for (let j = 1; j <= m; j++) {
            const d = prev[j - 1] + ms.dist(a, i - 1, b, j - 1);
            const u = prev[j] + GAP;
            const l = cur[j - 1] + GAP;
            let best = d;
            let w = 0;
            if (u < best) { best = u; w = 1; }
            if (l < best) { best = l; w = 2; }
            cur[j] = best;
            dir[(i - 1) * m + (j - 1)] = w;
        }
        [prev, cur] = [cur, prev];
    }
    const out: Step[] = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
        const w = i > 0 && j > 0 ? dir[(i - 1) * m + (j - 1)] : i > 0 ? 1 : 2;
        if (w === 0) { i--; j--; out.push({ op: ms.dist(a, i, b, j) <= ms.same ? '=' : '~', i, j }); }
        else if (w === 1) { i--; out.push({ op: '-', i, j }); }
        else { j--; out.push({ op: '+', i, j }); }
    }
    return out.reverse();
}

export type RegionState = 'changed' | 'added' | 'removed';

export interface TimeRegion {
    state: RegionState;
    /** 前の版・後の版の中の時刻（秒）。足した区間の before と、消した区間の after は長さ 0（その位置） */
    before: [number, number];
    after: [number, number];
    /** 区間の中の対応（揺れを「同じ」に戻したあとの op）。音量だけの変化などを呼ぶ側が調べるため */
    steps: Step[];
}

/**
 * 対応の列を区間にまとめる。
 * 前の版・後の版のどちらでも minChange 秒より短い塊は揺れとみなして「同じ」に戻し、join 秒より短い「同じ」をはさむ塊はつなぐ。
 */
export function timeRegions(steps: Step[], hop: number, minChange: number, join: number): TimeRegion[] {
    const ops = steps.map((s) => s.op);
    const minC = Math.max(1, Math.round(minChange / hop));
    for (let k = 0; k < ops.length;) {
        if (ops[k] === '=') { k++; continue; }
        let e = k;
        while (e < ops.length && ops[e] !== '=') { e++; }
        // 前後のどちらの長さも短い塊は揺れとみなす（「違う」だけの塊も、片側だけの「足した」「消した」も、混ざったものも）。
        // コマを取る位置が版ごとにずれると、カットの前後の 1 コマが「違う」「消した＋足した」になり、さらに動かない場面の中で
        // 1 コマずらして（足して、消して）つじつまを合わせた（3 分の動画に 5 秒を挟むと、コマの間隔 0.31 秒で割り切れず、
        // カットのたびに出た。dev-log 2026-12-19-video）。minChange より短い編集は出さない、という決まりに一本化する
        const part = ops.slice(k, e);
        const nb = part.filter((o) => o !== '+').length;
        const na = part.filter((o) => o !== '-').length;
        if (nb < minC && na < minC) {
            for (let t = k; t < e; t++) { ops[t] = '='; }
        }
        k = e;
    }
    const runs: [number, number][] = [];
    const joinN = Math.round(join / hop);
    for (let k = 0; k < ops.length;) {
        if (ops[k] === '=') { k++; continue; }
        let e = k;
        while (e < ops.length && ops[e] !== '=') { e++; }
        const last = runs[runs.length - 1];
        if (last && k - last[1] <= joinN) { last[1] = e; } else { runs.push([k, e]); }
        k = e;
    }
    const out: TimeRegion[] = [];
    for (const [k, e] of runs) {
        const part = steps.slice(k, e).map((s, t) => ({ ...s, op: ops[k + t] }));
        const has = (o: Op) => part.some((s) => s.op === o);
        const is = part.filter((s) => s.op !== '+').map((s) => s.i);
        const js = part.filter((s) => s.op !== '-').map((s) => s.j);
        const at = steps[k];
        const before: [number, number] = is.length ? [Math.min(...is) * hop, (Math.max(...is) + 1) * hop] : [at.i * hop, at.i * hop];
        const after: [number, number] = js.length ? [Math.min(...js) * hop, (Math.max(...js) + 1) * hop] : [at.j * hop, at.j * hop];
        let state: RegionState = !has('+') && !has('~') ? 'removed' : !has('-') && !has('~') ? 'added' : 'changed';
        // 境目の 1〜2 コマの揺れで「変えた」になったものを、足した・消したに戻す
        // （3 分の曲の 80 秒に 5 秒を挟むと、前の版の 0.05 秒が巻き込まれて「変えた」になった。dev-log 2026-12-19-audio）
        const lb = before[1] - before[0];
        const la = after[1] - after[0];
        if (state === 'changed' && lb < minChange && la >= 4 * Math.max(lb, hop)) { state = 'added'; before[1] = before[0]; }
        else if (state === 'changed' && la < minChange && lb >= 4 * Math.max(la, hop)) { state = 'removed'; after[1] = after[0]; }
        out.push({ state, before, after, steps: part });
    }
    return out;
}
