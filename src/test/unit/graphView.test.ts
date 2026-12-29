/**
 * 履歴の図の画面の部品の単体テスト（graphLayout.ts・sheetPreview.ts・blobFile.ts・各ドライバの「見せる形」のデータ）。VS Code は使わない。
 * 観点：ブランチと列の割り当て、線の行き先、絞り込み。表・Word の表・スライドの絵のデータ。数値の書式。
 * 版の書き出しが、プロセスとファイルのどちらが先に終わっても固まらない。
 */
import { strict as assert } from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { describe, it } from 'node:test';
import { writeCommandOutput } from '../../blobFile';
import { DIFF_RENDER_JS } from '../../diffRender';
import { GRAPH_HTML } from '../../graphView';
import { layoutGraph, onlyBranch } from '../../graphLayout';
import { csvDriver } from '../../diff/csv';
import { docxDriver } from '../../diff/docx';
import { pptxDriver } from '../../diff/pptx';
import { textDriver } from '../../diff/text';
import { formatNumber } from '../../diff/xlsxFormat';
import { DEFAULT_LIMITS, DiffContext, DocumentDiff, SlidesDiff, TableDiff, TextDiff } from '../../diff/types';

const ctx: DiffContext = { limits: { ...DEFAULT_LIMITS }, tools: {}, tmpDir: '/tmp' };
const c = (hash: string, parent: string | undefined, ...tags: string[]) => ({ hash, parents: parent ? [parent] : [], tags });

describe('履歴の図の配置', () => {
    // mb-1: a1-a2-a3-a4 / a3 から mb-2: b1-b2 / a4 から mb-3: c1（新しい順）
    const list = [c('a1', 'a2', 'mb-1'), c('b1', 'b2', 'mb-2'), c('b2', 'a3'), c('a2', 'a3'), c('a3', 'a4'), c('c1', 'a4', 'mb-3'), c('a4', undefined)];
    it('ブランチごとに 1 列。行の重ならないブランチは列を使い回す', () => {
        const g = layoutGraph(list);
        assert.deepEqual(g.rows.map((r) => `${r.branch}:${r.col}`), ['mb-1:0', 'mb-2:1', 'mb-2:1', 'mb-1:0', 'mb-1:0', 'mb-3:1', 'mb-1:0']);
        assert.deepEqual(g.branches.map((b) => [b.name, b.count, b.from, b.fromHash]), [['mb-1', 4, undefined, undefined], ['mb-2', 2, 'mb-1', 'a3'], ['mb-3', 1, 'mb-1', 'a4']]);
        assert.deepEqual(g.edges[2], { row1: 2, col1: 1, row2: 4, col2: 0, lane: 1 });
        assert.equal(g.cols, 2);
    });
    it('一覧に無い親への線・タグの無い先端・同じ所を指すタグ・空', () => {
        const g = layoutGraph([c('x', 'gone', 'mb-1', 'mb-2'), c('y', 'x0')]);
        assert.deepEqual(g.edges.map((e) => e.row2), [undefined, undefined]);
        assert.deepEqual(g.branches.map((b) => b.name), ['mb-1', '']);
        assert.deepEqual(layoutGraph([]), { rows: [], edges: [], cols: 1, branches: [] });
    });
    it('1 つのブランチに絞ると、枝分かれする前の保存も残る', () => {
        assert.deepEqual(onlyBranch(list, 'mb-2').map((x) => x.hash), ['b1', 'b2', 'a3', 'a4']);
        assert.equal(onlyBranch(list, 'mb-9').length, list.length);
    });
    it('保存が 5000 件あっても速い', () => {
        const many = Array.from({ length: 5000 }, (_, i) => c(`h${i}`, i < 4999 ? `h${i + 1}` : undefined, ...(i === 0 ? ['mb-1'] : [])));
        const t = Date.now();
        layoutGraph(many);
        assert.ok(Date.now() - t < 500);
    });
    it('画面のスクリプトは構文の誤りが無く、HTML を文字から作らない', () => {
        const script = GRAPH_HTML.slice(GRAPH_HTML.indexOf('<script>') + 8, GRAPH_HTML.indexOf('</script>'));
        assert.doesNotThrow(() => new vm.Script(script));
        assert.doesNotMatch(GRAPH_HTML + DIFF_RENDER_JS, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
    });
});

describe('使う人の見え方に寄せたデータ', () => {
    it('数値を書式どおりに出す。分からない書式は元のまま', () => {
        const f = (v: string, s?: string) => formatNumber(v, s);
        assert.deepEqual([f('1234.5', '#,##0'), f('0.125', '0.0%'), f('1200', '"¥"#,##0'), f('-5', '0;(0)'), f('3', '0"個"'), f('7', '000'), f('0.1', '[$¥-411]#,##0.00'), f('0.30000000000000004')],
            ['1,235', '12.5%', '¥1,200', '(5)', '3個', '007', '¥0.10', '0.3']);
        assert.deepEqual([f('12', '# ?/?'), f('abc', '0'), f('1', '0.00E+00')], [undefined, undefined, undefined]);
    });
    it('桁の多い数を丸めず、割り算の書式・0 の書式・四捨五入を Excel に合わせる', () => {
        const f = (v: string, s?: string) => formatNumber(v, s);
        assert.deepEqual([f('4901234567894'), f('0.1234567890123'), f('0.285', '0%'), f('1.005', '0.00'), f('0', '0;-0;"-"'), f('0', '#,##0_ ;-#,##0;-')],
            ['4901234567894', '0.1234567890123', '29%', '1.01', '-', '-']);
        assert.deepEqual([f('1234567', '0.0,"K"'), f('5', '[>=1000]#,##0;0')], [undefined, undefined]);
    });
    it('表：画面に出る形が同じでも、変わった値は違いが見える', async () => {
        const long = 'あ'.repeat(3000);
        const d = (await csvDriver.diff({ path: 'a.csv', oldBytes: Buffer.from(`x,${long}1\n`), newBytes: Buffer.from(`x,${long}2\n`) }, ctx)) as TableDiff;
        const cell = d.sheets[0].preview!.rows[0].cells[1];
        assert.ok(cell.o!.endsWith('1') && cell.t.endsWith('2') && cell.t.startsWith('…'));
    });
    it('テキスト：多すぎる変更を「変わらない」と言わず、長い行は違う所を見せ、15 万行でも落ちない', async () => {
        const run = async (a: string | undefined, b: string) => (await textDriver.diff({ path: 'a.txt', ...(a === undefined ? {} : { oldBytes: Buffer.from(a) }), newBytes: Buffer.from(b) }, ctx)) as TextDiff;
        const big = await run(undefined, 'x\n'.repeat(3000));
        assert.deepEqual(big.lines![1500], { op: 'cut', text: '1500 行' });
        const long = await run(`${'a'.repeat(2500)}1${'b'.repeat(3000)}`, `${'a'.repeat(2500)}2${'b'.repeat(3000)}`);
        assert.notEqual(long.lines![0].text, long.lines![1].text);
        assert.ok(long.lines![0].text.startsWith('…') && long.lines![0].text.length < 2010);
        assert.equal((await run('', 'y\n'.repeat(150_000))).lines!.at(-1)!.op, 'cut');
    });
    it('表：変わった行の前後と見出しだけを切り出し、消した行も元の位置に置く', async () => {
        const rows = Array.from({ length: 40 }, (_, i) => `品${i},${i}`);
        const after = [...rows];
        after[20] = '品20,999';
        after.splice(30, 1);
        const d = (await csvDriver.diff({ path: 'a.csv', oldBytes: Buffer.from(['名前,数', ...rows].join('\n')), newBytes: Buffer.from(['名前,数', ...after].join('\n')) }, ctx)) as TableDiff;
        const p = d.sheets[0].preview!;
        assert.deepEqual(p.rows.map((r) => [r.o, r.n, r.op, r.gap]), [
            [1, 1, undefined, undefined], [21, 21, undefined, true], [22, 22, undefined, undefined], [23, 23, undefined, undefined],
            [31, 31, undefined, true], [32, undefined, 'del', undefined], [33, 32, undefined, undefined]]);
        assert.deepEqual(p.rows[2].cells[1], { t: '999', o: '20', k: 'value' });
        assert.deepEqual(p.rows[5].cells[0], { t: '', o: '品30', k: 'removed' });
    });
    it('1 つのセルだけの行の書き換えは「変更」で、行の削除と挿入にしない', async () => {
        const d = (await csvDriver.diff({ path: 'a.csv', oldBytes: Buffer.from('旧\n'), newBytes: Buffer.from('新\n') }, ctx)) as TableDiff;
        assert.deepEqual([d.summary, d.sheets[0].cells[0].change], ['1 セル変更', 'value']);
    });
    it('テキスト：変わった行と前後だけ', async () => {
        const t = (n: number, x: string) => Buffer.from(Array.from({ length: n }, (_, i) => (i === 10 ? x : `l${i}`)).join('\n'));
        const d = (await textDriver.diff({ path: 'a.txt', oldBytes: t(30, 'a'), newBytes: t(30, 'b') }, ctx)) as TextDiff;
        assert.deepEqual(d.lines!.map((l) => `${l.op}:${l.text}`), ['gap:7 行', 'eq:l7', 'eq:l8', 'eq:l9', 'del:a', 'ins:b', 'eq:l11', 'eq:l12', 'eq:l13', 'gap:16 行']);
        assert.equal(d.summary, '1 行追加、1 行削除');
    });
    const DIR = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'libreoffice');
    const file = (n: string) => fs.readFileSync(path.join(DIR, n));
    it('Word：変わった表を、変わらないセルも含めて表の形で渡す', async () => {
        const d = (await docxDriver.diff({ path: 'a.docx', oldBytes: file('base.docx'), newBytes: file('edit.docx') }, ctx)) as DocumentDiff;
        assert.equal(d.tables?.length, 1);
        assert.deepEqual(d.tables![0].rows.map((r) => r.cells.map((x) => `${x.k ?? ''}:${x.parts.map((p) => p.text).join('|')}`)), [[':セル00', ':セル01'], [':セル10', 'modify:セル11|変更']]);
    });
    it('PowerPoint：変わったスライドに、図形を実際の位置に置いた絵を付ける', async () => {
        const d = (await pptxDriver.diff({ path: 'a.pptx', oldBytes: file('base.pptx'), newBytes: file('edit.pptx') }, ctx)) as SlidesDiff;
        const s = d.slides[1];
        const box = s.after!.boxes.find((b) => b.change === 'modified')!;
        assert.equal(box.fill?.toLowerCase(), '#0000ff');
        assert.equal(s.before!.boxes.find((b) => b.change === 'modified')!.fill?.toLowerCase(), '#ff0000');
        assert.ok([box.x, box.y, box.w, box.h].every((v) => v > 0 && v < 1));
        assert.ok(d.slides[3].after && !d.slides[3].before);
    });
});

describe('版をファイルへ書き出す', () => {
    it('小さい出力を何度書き出しても固まらない。失敗は undefined', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-out-'));
        try {
            const node = (code: string, i: number | string) => writeCommandOutput(process.execPath, ['-e', code], dir, path.join(dir, `o${i}`));
            // 出力を閉じてから、しばらくしてプロセスが終わる：ファイルのほうが必ず先に閉じる
            const slow = await node('const fs=require("fs");fs.writeSync(1,"abc");fs.closeSync(1);setTimeout(()=>{},300)', 'slow');
            assert.deepEqual(slow, { size: 3, sha256: createHash('sha256').update('abc').digest('hex') });
            const all = await Promise.all(Array.from({ length: 20 }, (_, i) => node(`process.stdout.write("${i}")`, i)));
            assert.ok(all.every((r) => r && r.size > 0));
            assert.equal(await node('process.exit(3)', 'fail'), undefined);
            assert.equal(await writeCommandOutput('無いコマンド', [], dir, path.join(dir, 'x')), undefined);
            assert.equal(await writeCommandOutput(process.execPath, ['-e', 'process.stdout.write("x")'], dir, path.join(dir, '無い', 'x')), undefined);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
});
