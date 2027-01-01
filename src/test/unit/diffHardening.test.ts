/**
 * 差分のレビュー（2026-11-24、docs/structured-diff-implementation.md §7）で見つかった問題の回帰テスト。VS Code は使わない。
 * 観点：細工した入力で時間を使い切らない（閉じていない行、長い数字の並びの式、対応しない閉じタグ）。番地の範囲の外を拒む。
 * 共有の式は他のシートの参照もずらす。シートの名前を変えても式を変更に数えない。実体の名前でプロトタイプを引かない。
 */
import { strict as assert } from 'assert';
import { describe, it } from 'node:test';
import { rewriteRefs, shiftFormula } from '../../diff/table';
import { parseXml, decodeEntities } from '../../diff/xml';
import { csvDriver } from '../../diff/csv';
import { xlsxDriver } from '../../diff/xlsx';
import { makeZip } from './helpers/zipWriter';
import { DEFAULT_LIMITS, DiffContext, DiffFormatError, DiffLimitError, TableDiff } from '../../diff/types';

const ctx: DiffContext = { limits: { ...DEFAULT_LIMITS }, tools: {}, tmpDir: '/tmp' };

function book(sheetXml: string, sheetName = 'S', extraSheets = ''): Buffer {
    return makeZip({
        '_rels/.rels': '<Relationships><Relationship Id="r" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        'xl/workbook.xml': `<workbook xmlns:r="r"><sheets><sheet name="${sheetName}" sheetId="1" r:id="r1"/>${extraSheets}</sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="x/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': sheetXml,
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
    });
}

const timed = async (fn: () => unknown) => { const t = Date.now(); await fn(); return Date.now() - t; };

describe('細工した入力で時間を使い切らない（レビュー #1）', () => {
    it('閉じていない <row> が大量にあっても速い', async () => {
        const xml = '<worksheet><sheetData>' + '<row>'.repeat(200_000) + '</sheetData></worksheet>';
        const ms = await timed(() => xlsxDriver.diff({ path: 'a.xlsx', oldBytes: book(xml), newBytes: book(xml) }, ctx));
        assert.ok(ms < 3000, `${ms} ms`);
    });
    it('長い数字の並び・閉じていない引用の式でも速い', () => {
        const f = '1'.repeat(200_000) + "+'abc" + 'A1+'.repeat(10_000);
        assert.ok(timedSync(() => rewriteRefs(f, (r, c) => ({ r: r + 1, c }))) < 1000);
    });
    it('対応しない閉じタグが大量にあっても速い', () => {
        const xml = '<a>' + '<b>'.repeat(40_000) + '</c>'.repeat(40_000) + '</a>';
        assert.ok(timedSync(() => parseXml(xml)) < 1000);
    });
});

function timedSync(fn: () => unknown): number { const t = Date.now(); fn(); return Date.now() - t; }

describe('番地の範囲（レビュー #2）', () => {
    it('16384 列を超える CSV は上限のエラー', async () => {
        const row = Array.from({ length: 20_001 }, (_, i) => String(i)).join(',');
        await assert.rejects(() => csvDriver.diff({ path: 'a.csv', oldBytes: Buffer.from(row), newBytes: Buffer.from(row + '\n1') }, ctx), DiffLimitError);
    });
    it('xlsx の範囲の外の番地は形式のエラー', async () => {
        const xml = '<worksheet><sheetData><row r="1"><c r="ZZZZ1"><v>1</v></c></row><row r="99999999"><c><v>1</v></c></row></sheetData></worksheet>';
        await assert.rejects(() => xlsxDriver.diff({ path: 'a.xlsx', oldBytes: book(xml), newBytes: book(xml) }, ctx), DiffFormatError);
    });
});

describe('式の参照（レビュー #6・#7）', () => {
    it('共有の式のずらしは、シート名の付いた参照もずらす', () => {
        assert.equal(shiftFormula("Sheet2!A1+A1+'My S'!$B1", 1, 0), "Sheet2!A2+A2+'My S'!$B2");
    });
    it('シートの名前を変えても、自分のシートの名前の付いた式は変更にしない', async () => {
        const sheet = (name: string) => `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><f>${name}!A1*2</f><v>2</v></c></row></sheetData></worksheet>`;
        const d = (await xlsxDriver.diff({ path: 'a.xlsx', oldBytes: book(sheet('Old'), 'Old'), newBytes: book(sheet('New'), 'New') }, ctx)) as TableDiff;
        assert.equal(d.sheets[0].status, 'renamed');
        assert.deepEqual(d.sheets[0].cells, []);
    });
});

describe('列全体・行全体の参照（レビュー #7 の残り）', () => {
    const plus = { mapCol: (c: number, abs: boolean) => (abs ? c : c + 1), mapRow: (r: number, abs: boolean) => (abs ? r : r + 1) };
    it('列全体・行全体の参照も書き換える。mapCol・mapRow が無ければそのまま', () => {
        assert.equal(rewriteRefs('SUM(B:B)+B1+SUM(3:5)', (r, c) => ({ r, c: c + 1 }), plus), 'SUM(C:C)+C1+SUM(4:6)');
        assert.equal(rewriteRefs('SUM(B:B)+SUM(3:5)', (r, c) => ({ r, c })), 'SUM(B:B)+SUM(3:5)');
        assert.equal(rewriteRefs('Sheet2!B:B+SUM(B:B)', (r, c) => ({ r, c }), { ...plus, sheetName: 'S' }), 'Sheet2!B:B+SUM(C:C)');
    });
    it('端が消えたら内側へ縮め、全部消えたら #REF!。シートの端は超えない', () => {
        // 旧の D 列を消した（A〜C はそのまま、E 以降は 1 つ左へ）
        const del = (c: number) => (c === 4 ? undefined : c > 4 ? c - 1 : c);
        const shrink = (c: number, isEnd: boolean, other: number) => {
            const v = del(c);
            if (v !== undefined) { return v; }
            for (let k = isEnd ? c - 1 : c + 1; isEnd ? k >= other : k <= other; k += isEnd ? -1 : 1) { const x = del(k); if (x !== undefined) { return x; } }
            return undefined;
        };
        const opt = { mapCol: (c: number, _a: boolean, isEnd: boolean, other: number) => shrink(c, isEnd, other) };
        assert.equal(rewriteRefs('SUM(B:D)+SUM(D:F)+SUM(D:D)', (r, c) => ({ r, c }), opt), 'SUM(B:C)+SUM(D:E)+SUM(#REF!)');
        assert.equal(rewriteRefs('SUM(A:XFD)', (r, c) => ({ r, c }), { mapCol: (c) => c + 1 }), 'SUM(B:XFD)');
    });
    it('セルの範囲（A1:B10）も、端が消えたら内側へ縮め、全部消えたら #REF!。1 つのセルの参照は #REF!', () => {
        // 旧の 4 行目を消した（1〜3 はそのまま、5 以降は 1 つ上へ）
        const delRow = (r: number) => (r === 4 ? undefined : r > 4 ? r - 1 : r);
        const shrinkWith = (del: (v: number) => number | undefined) => (v: number, _a: boolean, isEnd: boolean, other: number) => {
            const x = del(v);
            if (x !== undefined) { return x; }
            for (let k = isEnd ? v - 1 : v + 1; isEnd ? k >= other : k <= other; k += isEnd ? -1 : 1) { const y = del(k); if (y !== undefined) { return y; } }
            return undefined;
        };
        const opt = { mapRow: shrinkWith(delRow), mapCol: (c: number) => c };
        const mapRef = (r: number, c: number) => { const nr = delRow(r); return nr === undefined ? undefined : { r: nr, c }; };
        assert.equal(rewriteRefs('SUM(D2:D4)+SUM(D4:D6)+SUM(D4:D4)+D4+D5', mapRef, opt), 'SUM(D2:D3)+SUM(D4:D5)+SUM(#REF!)+#REF!+D4');
        // 書き方の向きと $ は保つ
        assert.equal(rewriteRefs('SUM($D$6:D4)', mapRef, opt), 'SUM($D$5:D4)');
        // 列も同じ（旧の C 列を消した）
        const delCol = (c: number) => (c === 3 ? undefined : c > 3 ? c - 1 : c);
        const optC = { mapRow: (r: number) => r, mapCol: shrinkWith(delCol) };
        const mapRefC = (r: number, c: number) => { const nc = delCol(c); return nc === undefined ? undefined : { r, c: nc }; };
        assert.equal(rewriteRefs('SUM(A1:C5)+SUM(C1:E1)+Sheet2!A1:C5', mapRefC, { ...optC, sheetName: 'S' }), 'SUM(A1:B5)+SUM(C1:D1)+Sheet2!A1:C5');
        // mapCol・mapRow が無ければ、両端を 1 つずつ（今までどおり）
        assert.equal(rewriteRefs('SUM(D2:D4)', mapRef), 'SUM(D2:#REF!)');
        // 両端にシート名を書いた範囲も縮める（自分のシート S。引用つきの名前も、大文字小文字の違いも同じシート）
        assert.equal(rewriteRefs('SUM(S!D2:S!D4)+SUM(\'S\'!D4:s!D6)', mapRef, { ...opt, sheetName: 'S' }), 'SUM(S!D2:S!D3)+SUM(\'S\'!D4:s!D5)');
        // 別々のシートを指す両端は範囲として扱わず、両端を 1 つずつ（他のシートの端は触らない）
        assert.equal(rewriteRefs('SUM(S!D2:T!D4)', mapRef, { ...opt, sheetName: 'S' }), 'SUM(S!D2:T!D4)');
        // 他のシートの範囲は触らない
        assert.equal(rewriteRefs('SUM(T!D2:T!D4)', mapRef, { ...opt, sheetName: 'S' }), 'SUM(T!D2:T!D4)');
        // シートの名前を変えたら、両端のシート名を新しい名前にする
        assert.equal(rewriteRefs('SUM(Old!D2:Old!D4)', mapRef, { ...opt, sheetName: 'Old', renameSheet: 'New Sheet' }), "SUM('New Sheet'!D2:'New Sheet'!D3)");
    });
    it('両端にシート名を書いた列全体・行全体の参照も縮める', () => {
        const delCol = (c: number) => (c === 4 ? undefined : c > 4 ? c - 1 : c);
        const shrink = (c: number, _a: boolean, isEnd: boolean, other: number) => {
            const v = delCol(c);
            if (v !== undefined) { return v; }
            for (let k = isEnd ? c - 1 : c + 1; isEnd ? k >= other : k <= other; k += isEnd ? -1 : 1) { const x = delCol(k); if (x !== undefined) { return x; } }
            return undefined;
        };
        const opt = { sheetName: 'S', mapCol: shrink, mapRow: (r: number) => r + 1 };
        assert.equal(rewriteRefs('SUM(S!B:S!D)+SUM(S!3:S!5)+SUM(S!B:T!D)', (r, c) => ({ r, c }), opt), 'SUM(S!B:S!C)+SUM(S!4:S!6)+SUM(S!B:T!D)');
    });
    it('範囲の外の名前（ZZZ:ZZZ）は参照として扱わない', () => {
        assert.equal(rewriteRefs('ZZZ:ZZZ', (r, c) => ({ r, c }), plus), 'ZZZ:ZZZ');
    });
    it('共有の式のずらしは、列全体・行全体の参照もずらす（$ の付いた側は動かさない）', () => {
        assert.equal(shiftFormula('SUM(A:A)+SUM($B:$B)+SUM(2:2)', 1, 1), 'SUM(B:B)+SUM($B:$B)+SUM(3:3)');
    });
    it('列を挿入しても、Excel が書き換えた列全体の参照（SUM(B:B) → SUM(C:C)）を式の変更にしない', async () => {
        const before = '<worksheet><sheetData>'
            + '<row r="1"><c r="A1" t="inlineStr"><is><t>名前</t></is></c><c r="B1"><v>1</v></c><c r="C1"><f>SUM(B:B)</f><v>6</v></c></row>'
            + '<row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c><c r="B2"><v>2</v></c></row>'
            + '<row r="3"><c r="A3" t="inlineStr"><is><t>y</t></is></c><c r="B3"><v>3</v></c></row>'
            + '</sheetData></worksheet>';
        const after = '<worksheet><sheetData>'
            + '<row r="1"><c r="A1" t="inlineStr"><is><t>名前</t></is></c><c r="B1" t="inlineStr"><is><t>新しい列</t></is></c><c r="C1"><v>1</v></c><c r="D1"><f>SUM(C:C)</f><v>6</v></c></row>'
            + '<row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c><c r="C2"><v>2</v></c></row>'
            + '<row r="3"><c r="A3" t="inlineStr"><is><t>y</t></is></c><c r="C3"><v>3</v></c></row>'
            + '</sheetData></worksheet>';
        const d = (await xlsxDriver.diff({ path: 'a.xlsx', oldBytes: book(before), newBytes: book(after) }, ctx)) as TableDiff;
        const s = d.sheets[0];
        assert.deepEqual(s.colOps, [{ type: 'insert', at: 2, count: 1 }]);
        assert.deepEqual(s.cells.map((c) => `${c.newRef}:${c.change}`), ['B1:added']);
    });
});

describe('実体と属性（レビュー #8）', () => {
    it('実体の名前でプロトタイプを引かない。__proto__ の属性も普通に持つ', () => {
        assert.equal(decodeEntities('&constructor;&amp;'), '&constructor;&');
        const el = parseXml('<a __proto__="x" b="y"/>');
        assert.equal(el.attrs['__proto__'], 'x');
        assert.equal(el.attrs.b, 'y');
    });
});
