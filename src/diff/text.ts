/**
 * テキストとバイナリの差分（ほかのドライバが当てはまらないとき）。
 * テキストは中身の差分を返さず、表示は VS Code の差分エディタに任せる（kind: 'text'）。
 * バイナリは大きさだけ返す。テキストかどうかは、両方の版の先頭 8 KiB に NUL が無く、UTF-8 として読めるかで決める。
 */
import { diffSequences } from './seq';
import { BinaryDiff, DiffDriver, DiffInput, TextDiff, baseOf, TextLine } from './types';

/** バイト列がテキストらしいか（先頭 8 KiB に NUL が無く、UTF-8 として壊れていない） */
export function looksLikeText(b: Buffer | undefined): boolean {
    if (!b) { return true; }
    const head = b.subarray(0, 8192);
    if (head.includes(0)) { return false; }
    // 末尾で多バイト文字が切れていることがあるので、最後の 3 バイトは見ない
    const s = head.subarray(0, Math.max(0, head.length - 3)).toString('utf8');
    return !s.includes('�');
}

/** 行の差分を計算する大きさの上限（両方の版の合計）。超えたら行は出さず、差分エディタに任せる */
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_LINES_OUT = 1500;
const CONTEXT = 3;
/** 1 行の文字の数の上限 */
const MAX_LINE = 2000;

function diffLines(a: Buffer | undefined, b: Buffer | undefined): TextLine[] | undefined {
    if ((a?.length ?? 0) + (b?.length ?? 0) > MAX_LINE_BYTES) { return undefined; }
    const split = (x: Buffer | undefined) => {
        if (!x || x.length === 0) { return []; }
        const l = x.toString('utf8').replace(/^\uFEFF/, '').split(/\r\n|\n/);
        if (l[l.length - 1] === '') { l.pop(); }
        return l;
    };
    const [x, y] = [split(a), split(b)];
    return diffSequences(x, y).map((o): TextLine => (o.op === 'eq' ? { op: 'eq', text: y[o.b], o: o.a + 1, n: o.b + 1 }
        : o.op === 'del' ? { op: 'del', text: x[o.a], o: o.a + 1 } : { op: 'ins', text: y[o.b], n: o.b + 1 }));
}

function lineSummary(lines: TextLine[] | undefined): string {
    if (!lines) { return 'テキストの変更'; }
    const count = (op: TextLine['op']) => lines.filter((l) => l.op === op).length;
    const [ins, del] = [count('ins'), count('del')];
    return ins || del ? [ins ? `${ins} 行追加` : '', del ? `${del} 行削除` : ''].filter(Boolean).join('、') : '文字は同じ（改行コードなどだけの違い）';
}

/** 変わった行と前後 CONTEXT 行だけを残し、間は gap にする */
function withContext(lines: TextLine[]): TextLine[] {
    const keep = new Uint8Array(lines.length);
    lines.forEach((l, i) => { if (l.op !== 'eq') { keep.fill(1, Math.max(0, i - CONTEXT), i + CONTEXT + 1); } });
    const out: TextLine[] = [];
    let skipped = 0;
    const flush = () => { if (skipped) { out.push({ op: 'gap', text: `${skipped} 行` }); skipped = 0; } };
    for (let i = 0; i < lines.length; i++) {
        if (!keep[i]) { skipped++; continue; }
        flush();
        if (out.length >= MAX_LINES_OUT) {
            // 変わった行がまだ残っているので、「変わらない」とは書かない
            out.push({ op: 'cut', text: `${lines.length - i} 行` });
            return clipLines(out);
        }
        out.push({ ...lines[i] });
    }
    flush();
    return clipLines(out);
}

/** 長い行は、消した行と足した行の違いが始まる所の近くを切り出す（頭から切ると、同じ行に見える） */
function clipLines(lines: TextLine[]): TextLine[] {
    const cut = (l: TextLine, from: number) => {
        if (l.text.length > MAX_LINE) { l.text = `${from ? '…' : ''}${l.text.slice(from, from + MAX_LINE)}${from + MAX_LINE < l.text.length ? '…' : ''}`; }
    };
    for (let i = 0; i < lines.length;) {
        if (lines[i].op !== 'del' && lines[i].op !== 'ins') { cut(lines[i++], 0); continue; }
        const dels: TextLine[] = [];
        const inss: TextLine[] = [];
        for (; i < lines.length && (lines[i].op === 'del' || lines[i].op === 'ins'); i++) { (lines[i].op === 'del' ? dels : inss).push(lines[i]); }
        for (let k = 0; k < Math.max(dels.length, inss.length); k++) {
            const [x, y] = [dels[k], inss[k]];
            let p = 0;
            if (x && y) { while (p < x.text.length && p < y.text.length && x.text[p] === y.text[p]) { p++; } }
            const from = p + 100 > MAX_LINE ? p - 100 : 0;
            if (x) { cut(x, from); }
            if (y) { cut(y, from); }
        }
    }
    return lines;
}

export const textDriver: DiffDriver = {
    id: 'text',
    version: 3,
    label: 'テキスト',
    matches: (_p, head) => looksLikeText(head),
    async diff(input: DiffInput): Promise<TextDiff> {
        if (!looksLikeText(input.oldBytes) || !looksLikeText(input.newBytes)) {
            return (await binaryDriver.diff(input, undefined as never)) as never;
        }
        const base = baseOf(textDriver, input);
        const textLines = diffLines(input.oldBytes, input.newBytes);
        const lines = (b?: Buffer) => (b ? b.toString('utf8').split('\n').length : 0);
        const summary = base.status === 'added' ? `追加（${lines(input.newBytes)} 行）`
            : base.status === 'deleted' ? `削除（${lines(input.oldBytes)} 行）`
            : input.oldBytes!.equals(input.newBytes!) ? '変更なし' : lineSummary(textLines);
        return { ...base, kind: 'text', summary, ...(textLines ? { lines: withContext(textLines) } : {}), status: base.status === 'modified' && input.oldBytes!.equals(input.newBytes!) ? 'unchanged' : base.status };
    },
};

export const binaryDriver: DiffDriver = {
    id: 'binary',
    version: 2,
    label: 'バイナリ',
    // 大きさと指紋だけで足りるので、中身を読まない（巨大なファイルでも計算のプロセスのメモリを使わない）
    fileOnly: true,
    matches: () => true,
    async diff(input: DiffInput): Promise<BinaryDiff> {
        const base = baseOf(binaryDriver, input);
        const oldSize = input.oldSize ?? input.oldBytes?.length;
        const newSize = input.newSize ?? input.newBytes?.length;
        const same = !!input.oldBytes && !!input.newBytes && (input.oldSha256 && input.newSha256
            ? input.oldSha256 === input.newSha256
            : input.oldBytes.equals(input.newBytes));
        const fmt = (n?: number) => (n === undefined ? '-' : `${n.toLocaleString('en-US')} バイト`);
        const summary = base.status === 'added' ? `追加（${fmt(newSize)}）`
            : base.status === 'deleted' ? `削除（${fmt(oldSize)}）`
            : same ? '変更なし' : `バイト列の変更（${fmt(oldSize)} → ${fmt(newSize)}）。この形式の中身の差分には対応していない`;
        return { ...base, kind: 'binary', status: same ? 'unchanged' : base.status, summary, oldSize, newSize };
    },
};
