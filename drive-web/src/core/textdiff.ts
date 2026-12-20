/**
 * 文書の「かたまり」（Word の段落・表の行・画像、PowerPoint の図形の中の段落など）の並びを比べ、
 * かたまりの中は文字の差分を出す（設計 §5.2・§5.3）。
 *
 * やり方:
 *   1. かたまりの鍵（種類・見出しの印・文字・画像の中身のハッシュ）で、Myers の差分を取って対応付ける（同じものは「同じ」）
 *   2. 対応したかたまりの間に残ったものは、文字が似ているもの（2 文字ずつの重なり。日本語は空白で区切れないため）を
 *      順番を崩さずに組にして「変えた」とし、文字の差分を出す。似ていないものは「入れた」「消した」
 *   3. 文字の差分は 1 文字ずつの Myers の差分。長すぎて違いが多いときは、丸ごと入れ替えとして出す
 */
import { matchSequences } from './seqdiff.ts';

export interface Block {
    /** 段落・見出し・表の行・画像・ノートなど（画面に出す種類の名前） */
    kind: string;
    /** 置き場所の名前（PowerPoint の図形の名前、見出しの段など）。無ければ空 */
    label: string;
    text: string;
    /** 画像などの中身のハッシュ（文字が同じでも、画像を差し替えたら違う） */
    media?: string;
}

export interface Seg {
    op: '=' | '-' | '+';
    text: string;
}

export interface BlockChange {
    state: 'added' | 'removed' | 'changed';
    /** 前の版・後の版での位置（0 から） */
    beforeIndex?: number;
    afterIndex?: number;
    before?: Block;
    after?: Block;
    /** 変えたとき、文字の差分 */
    inline?: Seg[];
}

export function blockKey(b: Block): string {
    return JSON.stringify([b.kind, b.label, b.text, b.media ?? '']);
}

function bigrams(s: string): Map<string, number> {
    const m = new Map<string, number>();
    const t = s.replace(/\s+/g, ' ').trim();
    if (t.length < 2) { if (t) { m.set(t, 1); } return m; }
    for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
    return m;
}

/** 2 つの文字の似ている度合い（0〜1。2 文字ずつの重なりの Dice 係数） */
export function similarity(a: string, b: string): number {
    if (a === b) { return 1; }
    const x = bigrams(a);
    const y = bigrams(b);
    let common = 0;
    let total = 0;
    for (const [g, n] of x) { common += Math.min(n, y.get(g) ?? 0); total += n; }
    for (const n of y.values()) { total += n; }
    return total ? (2 * common) / total : 0;
}

/** 1 文字ずつの差分。違いが多すぎるときは丸ごと入れ替え */
/**
 * 比べる単位。日本語は 1 文字ずつ、英字・数字のつながり（300、Q3、1,200.5）は 1 語として扱う
 * （「300」→「320」を「3[0→2]0」と割らず、数をまるごと入れ替えて見せる）。
 */
function tokens(s: string): string[] {
    return s.match(/[A-Za-z0-9]+(?:[.,][0-9]+)*|[\s\S]/gu) ?? [];
}

export function charDiff(a: string, b: string): Seg[] {
    const A = tokens(a);
    const B = tokens(b);
    const m = A.length * B.length > 4e6 ? null : matchSequences(A, B, 1500);
    if (!m) { return [...(a ? [{ op: '-' as const, text: a }] : []), ...(b ? [{ op: '+' as const, text: b }] : [])]; }
    const out: Seg[] = [];
    const push = (op: Seg['op'], text: string) => {
        if (!text) { return; }
        const last = out[out.length - 1];
        if (last && last.op === op) { last.text += text; } else { out.push({ op, text }); }
    };
    let i = 0;
    let j = 0;
    for (const [x, y] of [...m, [A.length, B.length] as [number, number]]) {
        push('-', A.slice(i, x).join(''));
        push('+', B.slice(j, y).join(''));
        if (x < A.length) { push('=', A[x]); }
        i = x + 1;
        j = y + 1;
    }
    return cleanup(out);
}

/**
 * 細切れの差分を読みやすくする: 「消す・同じ 1 文字・入れる」のように、間の同じ部分がごく短いときは、まとめて入れ替えにする
 * （「売上を見直す」→「経費を見直した」で、偶然一致した 1 文字のせいで細かく割れるのを防ぐ）。
 */
function cleanup(segs: Seg[]): Seg[] {
    let changed = true;
    let s = segs;
    while (changed) {
        changed = false;
        const out: Seg[] = [];
        for (let k = 0; k < s.length; k++) {
            const cur = s[k];
            if (cur.op === '=' && tokens(cur.text).length <= 1 && k > 0 && k < s.length - 1 && s[k - 1].op !== '=' && s[k + 1].op !== '=') {
                // 前後の変更に吸わせる（消して同じ文字を入れたことにし、下でまとめる）
                out.push({ op: '-', text: cur.text }, { op: '+', text: cur.text });
                changed = true;
                continue;
            }
            out.push(cur);
        }
        // 隣り合う変更の並びを「消す → 入れる」にまとめる
        const merged: Seg[] = [];
        let del = '';
        let ins = '';
        const flush = () => { if (del) { merged.push({ op: '-', text: del }); } if (ins) { merged.push({ op: '+', text: ins }); } del = ''; ins = ''; };
        for (const x of out) {
            if (x.op === '-') { del += x.text; } else if (x.op === '+') { ins += x.text; } else { flush(); merged.push(x); }
        }
        flush();
        s = merged;
    }
    return s;
}

/** かたまりの並びの差分。変わらないかたまりは返さない */
export function blockDiff(before: Block[], after: Block[], threshold = 0.4): BlockChange[] {
    const ka = before.map(blockKey);
    const kb = after.map(blockKey);
    const matched = matchSequences(ka, kb) ?? [];
    const out: BlockChange[] = [];
    let pa = 0;
    let pb = 0;
    for (const [i, j] of [...matched, [before.length, after.length] as [number, number]]) {
        // 間に残ったもの: 順番を崩さずに、似ているものを組にする。
        // 前後とも 1 つずつで、種類と置き場所（見出しの印・プレースホルダー）が同じなら、言い回しを全部変えても「変えた」にする
        // （「まとめ」の本文を書き直したのを、消した＋足したと出さない）
        const lone = i - pa === 1 && j - pb === 1 && before[pa].kind === after[pb].kind && before[pa].label === after[pb].label && before[pa].kind !== '画像';
        let ia = pa;
        // 組にならなかった「足した」は、その前の「消した」を出してから出す（統合 diff と同じく、消した → 足したの順に読める）
        let adds: BlockChange[] = [];
        const flushRemoved = (to: number) => { for (let x = ia; x < to; x++) { out.push({ state: 'removed', beforeIndex: x, before: before[x] }); } };
        for (let jb = pb; jb < j; jb++) {
            let best = -1;
            let bestScore = lone ? -1 : threshold;
            for (let x = ia; x < i; x++) {
                // 画像と文字は組にしない（見出し ⇔ 段落のように、文字どうしは種類が変わっても組にする）
                if ((before[x].kind === '画像') !== (after[jb].kind === '画像')) { continue; }
                const sc = before[x].media && before[x].media !== after[jb].media && before[x].text === after[jb].text ? 0.99 : similarity(before[x].text, after[jb].text);
                if (sc > bestScore) { bestScore = sc; best = x; }
            }
            if (best >= 0) {
                flushRemoved(best);
                out.push(...adds);
                adds = [];
                out.push({ state: 'changed', beforeIndex: best, afterIndex: jb, before: before[best], after: after[jb], inline: charDiff(before[best].text, after[jb].text) });
                ia = best + 1;
            } else {
                adds.push({ state: 'added', afterIndex: jb, after: after[jb] });
            }
        }
        flushRemoved(i);
        out.push(...adds);
        pa = i + 1;
        pb = j + 1;
    }
    return out;
}
