/**
 * 差分の 2 回目のレビュー（2026-12-22、docs/structured-diff-implementation.md §8）で見つかった問題の回帰テスト。VS Code は使わない。
 * 観点：本当の変更を「変更なし」にしない（グラフの軸・Word のリンクと表の色・PowerPoint の太字の語や重なりの順・非表示のシートなど）。
 * 参照の移し方（行の書き換え・シートの名前の入れ替え）。動画の近い 2 か所の変更と、先頭の変更。細工した入力で時間を使い切らない。
 */
import { strict as assert } from 'assert';
import { describe, it } from 'node:test';
import { makeZip } from './helpers/zipWriter';
import { docxDriver } from '../../diff/docx';
import { pptxDriver } from '../../diff/pptx';
import { alignSequences } from '../../diff/video';
import { xlsxDriver } from '../../diff/xlsx';
import { compareItems, FeatureItem } from '../../diff/xlsxFeatures';
import { dateKind, normNumFmt } from '../../diff/xlsxFormat';
import { DEFAULT_LIMITS, DiffContext, DiffDriver, DocumentDiff, SlidesDiff, TableDiff } from '../../diff/types';

const ctx: DiffContext = { limits: { ...DEFAULT_LIMITS }, tools: {}, tmpDir: '/tmp' };
const run = (d: DiffDriver, a: Record<string, string>, b: Record<string, string>) => d.diff({ path: `a.${d.id}`, oldBytes: makeZip(a), newBytes: makeZip(b) }, ctx);
const rels = (list: [string, string, string][], extra = '') => `<Relationships>${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="x/${type}" Target="${target}"${extra}/>`).join('')}</Relationships>`;

/** シート：名前・行（'=' で始まれば式）・セルの後ろの XML・状態 */
interface S { name: string; id?: number; rows: (string | number)[][]; tail?: string; state?: string }
function book(sheets: S[], extra: Record<string, string> = {}): Record<string, string> {
    const f: Record<string, string> = {
        '_rels/.rels': rels([['r', 'officeDocument', 'xl/workbook.xml']]),
        'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${s.id ?? i + 1}" r:id="r${i}"${s.state ? ` state="${s.state}"` : ''}/>`).join('')}</sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': rels(sheets.map((_, i) => [`r${i}`, 'worksheet', `worksheets/s${i}.xml`])),
        ...extra,
    };
    sheets.forEach((s, i) => {
        const rows = s.rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => {
            const ref = `${String.fromCharCode(65 + x)}${y + 1}`;
            return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : v.startsWith('=') ? `<c r="${ref}"><f>${v.slice(1)}</f><v>0</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
        }).join('')}</row>`).join('');
        f[`xl/worksheets/s${i}.xml`] = `<worksheet xmlns:r="r"><sheetData>${rows}</sheetData>${s.tail ?? ''}</worksheet>`;
    });
    return f;
}
const xlsx = async (a: Record<string, string>, b: Record<string, string>) => (await run(xlsxDriver, a, b)) as TableDiff;

describe('Excel：見落とし（#1・#7・#9・#10）', () => {
    const chart = (extra: string, to = '9', cache = '1') => book([{ name: 'S', rows: [[1]], tail: '<drawing r:id="d"/>' }], {
        'xl/worksheets/_rels/s0.xml.rels': rels([['d', 'drawing', '../drawings/d.xml']]),
        'xl/drawings/d.xml': `<xdr:wsDr><xdr:twoCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>5</xdr:col><xdr:row>${to}</xdr:row></xdr:to><xdr:graphicFrame><c:chart r:id="c"/></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>`,
        'xl/drawings/_rels/d.xml.rels': rels([['c', 'chart', '../charts/c.xml']]),
        'xl/charts/c.xml': `<c:chartSpace><c:chart><c:plotArea><c:barChart>${extra}<c:ser><c:val><c:numRef><c:f>S!A1</c:f><c:numCache><c:pt idx="0"><c:v>${cache}</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
    });
    it('グラフの設定（積み上げ・軸）と大きさの変更を出す。数値の写しだけの違いは出さない', async () => {
        const look = await xlsx(chart('<c:grouping val="clustered"/>'), chart('<c:grouping val="stacked"/>'));
        assert.equal(look.sheets[0].features?.[0].note, '見た目の設定が変わった');
        const size = await xlsx(chart(''), chart('', '20'));
        assert.equal(size.sheets[0].features?.[0].note, '位置・大きさが変わった');
        assert.equal((await xlsx(chart(''), chart('', '9', '2'))).status, 'unchanged');
    });
    it('グラフの範囲の中に行を足しても、伸びた・大きさを保った、のどちらも変更にしない', async () => {
        const rows = (n: number) => Array.from({ length: n }, (_, i) => [`行${i}`, i]) as (string | number)[][];
        const at = (r: (string | number)[][], to: number) => ({ ...chart('', String(to)), ...Object.fromEntries(Object.entries(book([{ name: 'S', rows: r, tail: '<drawing r:id="d"/>' }])).filter(([k]) => k.endsWith('s0.xml'))) });
        const more = [...rows(12).slice(0, 4), ['足した', 99], ...rows(12).slice(4)] as (string | number)[][];
        for (const to of [9, 10]) {
            const d = await xlsx(at(rows(12), 9), at(more, to));
            assert.deepEqual(d.sheets[0].rowOps, [{ type: 'insert', at: 5, count: 1 }]);
            assert.equal(d.sheets[0].features, undefined, `to=${to}`);
        }
        assert.equal((await xlsx(at(rows(12), 9), at(more, 15))).sheets[0].features?.length, 1);
    });
    it('シートを非表示にした・拡張の入力規則を変えた', async () => {
        const d = await xlsx(book([{ name: 'S', rows: [[1]] }, { name: 'T', rows: [[1]] }]), book([{ name: 'S', rows: [[1]] }, { name: 'T', rows: [[1]], state: 'hidden' }]));
        assert.deepEqual(d.sheets[1].features, [{ kind: 'setting', status: 'modified', where: 'シートの表示', old: '表示', new: '非表示' }]);
        const x14 = (f: string) => book([{ name: 'S', rows: [[1]], tail: `<extLst><ext uri="u"><x14:dataValidations><x14:dataValidation type="list" xr:uid="${f}"><x14:formula1><xm:f>${f}</xm:f></x14:formula1><xm:sqref>B1:B9</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>` }]);
        const v = await xlsx(x14('T!$A$1'), x14('T!$A$2'));
        assert.deepEqual(v.sheets[0].features, [{ kind: 'validation', status: 'modified', where: 'B1:B9', old: 'リスト T!$A$1', new: 'リスト T!$A$2' }]);
    });
    it('3 つのグラフの最初を消したら、削除 1 件だけ', () => {
        const g = (n: number, s: string): FeatureItem => ({ kind: 'chart', where: `グラフ ${n}`, text: s, sig: `${s}\u0001a\u0001b` });
        const c = compareItems([g(1, 'x'), g(2, 'y'), g(3, 'z')], [g(1, 'y'), g(2, 'z')]);
        assert.deepEqual(c.map((x) => [x.status, x.old]), [['deleted', 'x']]);
    });
    it('0\\.0 と 0.0 は違う書式。General"円" は日付ではない', () => {
        assert.notEqual(normNumFmt('0\\.0'), normNumFmt('0.0'));
        assert.equal(dateKind('General"円"'), undefined);
    });
});

describe('Excel：他のシートへの参照（#4・#8）', () => {
    const rowsA = [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]] as (string | number)[][];
    it('参照先の行の中身を全部書き換えても、参照する側は変更なし', async () => {
        const after = rowsA.map((r) => [...r]);
        after[2] = ['全く違う', 999];
        const c = { name: 'C', rows: [['=A!B3'], ['=SUM(A!B1:B5)']] };
        const d = await xlsx(book([{ name: 'A', rows: rowsA }, c]), book([{ name: 'A', rows: after }, c]));
        assert.equal(d.sheets[1].status, 'unchanged', JSON.stringify(d.sheets[1]));
    });
    it('シートの名前の入れ替え：Excel が書き換えた式は変更なし、書き換わっていない式は変更', async () => {
        const [a, b] = [rowsA, [['z', 9]] as (string | number)[][]];
        const before = book([{ name: 'A', id: 1, rows: [...a, ['=B!A1']] }, { name: 'B', id: 2, rows: b }, { name: 'C', id: 3, rows: [['=A!A1&amp;B!A1'], ['x'], ['y']] }]);
        const swap = (f: string) => book([{ name: 'B', id: 1, rows: [...a, ['=A!A1']] }, { name: 'A', id: 2, rows: b }, { name: 'C', id: 3, rows: [[f], ['x'], ['y']] }]);
        const d = await xlsx(before, swap('=B!A1&amp;A!A1'));
        assert.deepEqual(d.sheets.map((s) => [s.name, s.status, s.cells.length]), [['B', 'renamed', 0], ['A', 'renamed', 0], ['C', 'unchanged', 0]]);
        const bad = await xlsx(before, swap('=A!A1&amp;B!A1'));
        assert.equal(bad.sheets[2].status, 'modified');
    });
});

describe('Word：見落とし（#6）', () => {
    const doc = (body: string, link = 'http://a') => ({
        '_rels/.rels': rels([['r', 'officeDocument', 'word/document.xml']]),
        'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>`,
        'word/_rels/document.xml.rels': rels([['h', 'hyperlink', link]], ' TargetMode="External"'),
    });
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const word = async (a: Record<string, string>, b: Record<string, string>) => ((await run(docxDriver, a, b)) as DocumentDiff);
    const kinds = (d: DocumentDiff) => d.blocks.filter((b) => b.type !== 'equal').map((b) => [b.type, b.location ?? b.newText]);
    it('リンクの先・セルの色・ページの向き', async () => {
        const link = '<w:p><w:hyperlink r:id="h"><w:r><w:t>ここ</w:t></w:r></w:hyperlink></w:p>';
        assert.deepEqual(kinds(await word(doc(link), doc(link, 'http://b'))), [['format', 'ここ']]);
        const cell = (c: string) => `<w:tbl><w:tr><w:tc><w:tcPr><w:shd w:fill="${c}"/></w:tcPr>${p('x')}</w:tc><w:tc>${p('y')}</w:tc></w:tr></w:tbl>`;
        assert.deepEqual(kinds(await word(doc(cell('FF0000')), doc(cell('00FF00')))), [['format', '表 1 の 1 行 1 列']]);
        // 先頭に行を足しても、元のセルは変更にしない。幅が変わっただけのセルも変更にしない
        const row = (t: string, w: number) => `<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${w}"/></w:tcPr>${p(t)}</w:tc></w:tr>`;
        const tbl = (rows: string, style = 'A') => `<w:tbl><w:tblPr><w:tblStyle w:val="${style}"/><w:tblW w:w="${rows.length}"/></w:tblPr>${rows}</w:tbl>`;
        assert.deepEqual(kinds(await word(doc(tbl(row('x', 1) + row('y', 1))), doc(tbl(row('新', 2) + row('x', 2) + row('y', 2))))), [['insert', '表 1 の 1 行 1 列']]);
        const styled = await word(doc(tbl(row('x', 1))), doc(tbl(row('x', 1), 'B')));
        assert.deepEqual([kinds(styled), styled.summary], [[['format', '表 1']], '表の書式の変更 1 個']);
        const d = await word(doc(p('a') + '<w:sectPr><w:pgSz w:w="1" w:h="2"/></w:sectPr>'), doc(p('a') + '<w:sectPr><w:pgSz w:w="2" w:h="1" w:orient="landscape"/></w:sectPr>'));
        assert.equal(d.summary, 'ページの設定を変更');
        assert.deepEqual(d.blocks[0], { type: 'equal', count: 1, oldIndex: 0, newIndex: 0, context: [{ text: 'a' }] });
    });
});

describe('PowerPoint：見落とし（#5・#11）', () => {
    const sp = (id: number, body: string, x = 0) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="900000" cy="900000"/></a:xfrm></p:spPr>${body}</p:sp>`;
    const text = (runs: [string, string][], bodyPr = '<a:bodyPr/>') => `<p:txBody>${bodyPr}<a:p>${runs.map(([t, a]) => `<a:r><a:rPr${a}/><a:t>${t}</a:t></a:r>`).join('')}</a:p></p:txBody>`;
    const deck = (...slides: string[]) => {
        const f: Record<string, string> = {
            '_rels/.rels': rels([['r', 'officeDocument', 'ppt/presentation.xml']]),
            'ppt/presentation.xml': `<p:presentation><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="r${i}"/>`).join('')}</p:sldIdLst></p:presentation>`,
            'ppt/_rels/presentation.xml.rels': rels(slides.map((_, i) => [`r${i}`, 'slide', `slides/slide${i}.xml`])),
        };
        slides.forEach((s, i) => {
            f[`ppt/slides/slide${i}.xml`] = `<p:sld><p:cSld><p:spTree>${s}</p:spTree></p:cSld></p:sld>`;
            f[`ppt/slides/_rels/slide${i}.xml.rels`] = rels([['L', 'slide', 'slide1.xml']]);
        });
        return f;
    };
    const ppt = async (a: Record<string, string>, b: Record<string, string>) => ((await run(pptxDriver, a, b)) as SlidesDiff).slides;
    const B = ' b="1"';
    it('太字にする語・縦の揃え・グループの移動・重なりの順', async () => {
        const bold = await ppt(deck(sp(1, text([['aa ', ''], ['bb', B], [' cc dd', '']]))), deck(sp(1, text([['aa bb ', ''], ['cc', B], [' dd', '']]))));
        assert.deepEqual(bold[0].shapes[0].formatAspects, ['文字の書式']);
        const anchor = await ppt(deck(sp(1, text([['a', '']], '<a:bodyPr anchor="t"/>'))), deck(sp(1, text([['a', '']], '<a:bodyPr anchor="b"/>'))));
        assert.deepEqual(anchor[0].shapes[0].formatAspects, ['文字の配置']);
        const group = (x: number) => `<p:grpSp><p:grpSpPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="900000" cy="900000"/><a:chOff x="0" y="0"/><a:chExt cx="900000" cy="900000"/></a:xfrm></p:grpSpPr>${sp(1, '')}</p:grpSp>`;
        assert.equal((await ppt(deck(group(0)), deck(group(500_000))))[0].shapes[0].moved, true);
        assert.deepEqual((await ppt(deck(sp(1, '') + sp(2, '')), deck(sp(2, '') + sp(1, ''))))[0].aspects, ['図形の重なりの順']);
    });
    it('リンク先のスライドを編集しても、リンク元は変更にしない', async () => {
        const from = sp(1, '<p:txBody><a:p><a:r><a:rPr><a:hlinkClick r:id="L"/></a:rPr><a:t>次へ</a:t></a:r></a:p></p:txBody>');
        const s = await ppt(deck(from, sp(1, text([['もとの文', '']]))), deck(from, sp(1, text([['もとの文章', '']]))));
        assert.deepEqual(s.map((x) => x.status), ['unchanged', 'modified']);
    });
});

describe('動画：近い変更・先頭の変更（#2・#3）', () => {
    const a = Array.from({ length: 1200 }, (_, k) => 50 + 40 * Math.sin(k / 37) + 30 * Math.sin(k / 211));
    const other = (n: number) => Array<number>(n).fill(500);
    const align = (x: number[], y: number[]) => alignSequences(x.length, y.length, (i, j) => Math.abs(x[i] - y[j]) <= 1, 900, 15).filter((s) => s.type !== 'equal').map((s) => [s.type, s.a0, s.a1, s.b0, s.b1]);
    it('近い 2 か所の挿入を、それぞれ出す', () => {
        assert.deepEqual(align(a, [...a.slice(0, 300), ...other(60), ...a.slice(300, 540), ...other(90), ...a.slice(540)]),
            [['inserted', 300, 300, 300, 360], ['inserted', 540, 540, 600, 690]]);
    });
    it('100 コマごとの挿入を、まとめて差し替えにしない', () => {
        const b: number[] = [];
        for (let k = 0; k < a.length; k += 100) { b.push(...a.slice(k, k + 100), ...other(25)); }
        assert.ok(align(a, b).every(([t]) => t === 'inserted'));
    });
    it('動きのゆるい場面でも、切り取った長さがずれない', () => {
        // 隣のコマとの差が、多くの場所で閾値より小さい：数コマずれた位置でも「同じ」に見える
        const slow = Array.from({ length: 1200 }, (_, k) => 60 * Math.sin(k / 100) + 20 * Math.sin(k / 30));
        assert.deepEqual(align(slow, slow.slice(90)), [['deleted', 0, 90, 0, 0]]);
        const mid = align(slow, [...slow.slice(0, 500), ...slow.slice(560)]);
        assert.equal(mid.length, 1, JSON.stringify(mid));
        assert.equal((mid[0][2] as number) - (mid[0][1] as number), 60);
    });
    it('先頭への追加・先頭の切り取り・末尾の差し替え', () => {
        assert.deepEqual(align(a, [...other(90), ...a]), [['inserted', 0, 0, 0, 90]]);
        assert.deepEqual(align(a, a.slice(90)), [['deleted', 0, 90, 0, 0]]);
        assert.deepEqual(align(a, [...a.slice(0, 1150), ...other(50)]), [['modified', 1150, 1200, 1150, 1200]]);
    });
});

describe('細工した入力で時間を使い切らない（#12）', () => {
    it('閉じていないタグの並び', async () => {
        for (const bad of [`<x a="${'<mergeCell '.repeat(60_000)}"/>`, '<cols>'.repeat(60_000)]) {
            const t = Date.now();
            const f = book([{ name: 'S', rows: [[1]], tail: bad }]);
            await xlsx(f, f).catch(() => undefined);
            assert.ok(Date.now() - t < 3000, `${bad.slice(0, 12)} ${Date.now() - t} ms`);
        }
        const cell = book([{ name: 'S', rows: [[1]] }]);
        cell['xl/worksheets/s0.xml'] = `<worksheet><sheetData><row r="1"><c r="A1">${'<f>'.repeat(60_000)}</c></row></sheetData></worksheet>`;
        const t = Date.now();
        await xlsx(cell, cell);
        assert.ok(Date.now() - t < 3000);
    });
});
