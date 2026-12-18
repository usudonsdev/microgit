import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colIndex, colName, diffCells, diffSheet, matchSequences, parseSharedStrings, parseSheet, relativeFormula, shiftFormula } from '../../src/core/xlsx.ts';

const ws = (rows: string) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C3"/><cols><col min="1" max="1" width="9"/></cols><sheetData>${rows}</sheetData><mergeCells count="0"/></worksheet>`;

test('文字の表: リッチテキストをつなぎ、ふりがなを外し、実体参照を戻す', () => {
    const sst = parseSharedStrings(`<sst><si><t>売上</t><rPh sb="0" eb="2"><t>ウリアゲ</t></rPh><phoneticPr fontId="1"/></si><si><r><rPr><b/></rPr><t>太字</t></r><r><t xml:space="preserve"> と普通</t></r></si><si><t>A &amp; B &lt;C&gt; &#x1F600;</t></si><si/></sst>`);
    assert.deepEqual(sst, ['売上', '太字 と普通', 'A & B <C> 😀', '']);
});

test('セル: 型ごとの値・式・書式・番地の無いセル・名前空間の接頭辞', () => {
    const sst = ['見出し', '別の文字'];
    const cells = parseSheet(ws(`
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>直接</t></is></c><c r="C1" t="b"><v>1</v></c></row>
        <row r="2"><c r="A2"><v>0.30000000000000004</v></c><c r="B2" t="e"><v>#DIV/0!</v></c><c r="C2" t="str"><f>A1&amp;"x"</f><v>見出しx</v></c></row>
        <row r="3"><c t="s"><v>1</v></c><c s="4"/><c><v>7</v></c></row>`), sst);
    assert.equal(cells.get('A1')!.v, '見出し');
    assert.equal(cells.get('B1')!.v, '直接');
    assert.equal(cells.get('C1')!.v, 'TRUE');
    assert.equal(cells.get('A2')!.v, '0.3');
    assert.equal(cells.get('B2')!.v, '#DIV/0!');
    assert.equal(cells.get('C2')!.f, 'A1&"x"');
    // r の無いセルは、行の中の順番で数える
    assert.equal(cells.get('A3')!.v, '別の文字');
    assert.equal(cells.get('B3')!.s, '4');
    assert.equal(cells.get('C3')!.v, '7');
    const prefixed = parseSheet(`<x:worksheet xmlns:x="urn"><x:sheetData><x:row r="5"><x:c r="D5" t="s"><x:v>1</x:v></x:c></x:row></x:sheetData></x:worksheet>`, sst);
    assert.equal(prefixed.get('D5')!.v, '別の文字');
});

test('共有の式: 元のセルから位置の差だけずらす（$ の側・文字列・シート名・関数名はずらさない）', () => {
    const cells = parseSheet(ws(`
        <row r="2"><c r="D2"><f t="shared" ref="D2:E4" si="0">B2*$C$1+SUM('Q1 B2'!B2:B3)+LOG10(B$2)&amp;"B2"</f><v>1</v></c></row>
        <row r="3"><c r="D3"><f t="shared" si="0"/><v>2</v></c></row>
        <row r="4"><c r="E4"><f t="shared" si="0"/><v>3</v></c></row>`), []);
    assert.equal(cells.get('D3')!.f, `B3*$C$1+SUM('Q1 B2'!B3:B4)+LOG10(B$2)&"B2"`);
    assert.equal(cells.get('E4')!.f, `C4*$C$1+SUM('Q1 B2'!C4:C5)+LOG10(C$2)&"B2"`);
    assert.equal(shiftFormula('A1', -1, 0), '#REF!');
    assert.equal(shiftFormula('AB1!A1', 1, 0), 'AB1!A2');
});

test('差分: 値・式・書式の違いを分け、番地の順に並べる。文字の表の番号のずれは差分にしない', () => {
    const before = parseSheet(ws(`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>1</v></c><c r="C1" s="2"><v>5</v></c></row><row r="2"><c r="A2"><f>SUM(B1)</f><v>1</v></c><c r="B2" t="s"><v>1</v></c></row>`), ['同じ文字', '消える']);
    // 文字の表の並びが変わった（番号は違うが文字は同じ）
    const after = parseSheet(ws(`<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1" s="3"><v>5</v></c><c r="AA1"><v>9</v></c></row><row r="2"><c r="A2"><f>SUM(B1)*2</f><v>4</v></c></row>`), ['新しい', '同じ文字']);
    const d = diffCells(before, after);
    assert.deepEqual(d.map((x) => `${x.ref}:${x.state}`), ['B1:changed', 'C1:style', 'AA1:added', 'A2:changed', 'B2:removed']);
    assert.equal(d[3].before!.f, 'SUM(B1)');
    assert.equal(d[3].after!.f, 'SUM(B1)*2');
    assert.equal(colIndex('AA'), 26);
    assert.equal(colName(16383), 'XFD');
});

/** 行の配列からシートの XML を作る（[値, 式?] の組。式は自分の行の番号を {r} で書く） */
function sheet(rows: (number | string | [number, string])[][]): string {
    return ws(rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => {
        const ref = `${colName(ci)}${ri + 1}`;
        if (Array.isArray(v)) { return `<c r="${ref}"><f>${v[1].replaceAll('{r}', String(ri + 1))}</f><v>${v[0]}</v></c>`; }
        return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
    }).join('')}</row>`).join(''));
}

test('行の対応付け: 行を挿入しても、下の行を「変わった」にしない（式の番地のずれも同じ式と見なす）', () => {
    const before = parseSheet(sheet([['品目', '数', '倍'], ['りんご', 3, [6, 'B{r}*2']], ['みかん', 5, [10, 'B{r}*2']], ['ぶどう', 7, [14, 'B{r}*2']], ['合計', [15, 'SUM(B2:B4)']]]), []);
    // 2 行目の後ろに「なし」を挿入し、ぶどうの数を 8 に直した
    const after = parseSheet(sheet([['品目', '数', '倍'], ['りんご', 3, [6, 'B{r}*2']], ['なし', 4, [8, 'B{r}*2']], ['みかん', 5, [10, 'B{r}*2']], ['ぶどう', 8, [16, 'B{r}*2']], ['合計', [20, 'SUM(B2:B5)']]]), []);
    const d = diffSheet(before, after);
    assert.deepEqual(d.insertedRows, [3]);
    assert.deepEqual(d.deletedRows, []);
    assert.deepEqual(d.changes.map((c) => `${c.beforeRef ?? ''}>${c.ref}:${c.state}`), [
        '>A3:added', '>B3:added', '>C3:added',
        'B4>B5:changed', 'C4>C5:changed',
        'B5>B6:changed',
    ]);
    // 番地で比べると、3 行目より下が全部変わったことになる（対応付けの効き目）
    const naive = [...after.keys()].filter((k) => before.get(k)?.v !== after.get(k)!.v).length;
    assert.ok(naive >= 9, `番地で比べると ${naive} 個`);
});

test('行の対応付け: 行を消したときは、消した行を前の版の番地で出す', () => {
    const before = parseSheet(sheet([['a', 1], ['b', 2], ['c', 3], ['d', 4]]), []);
    const after = parseSheet(sheet([['a', 1], ['c', 3], ['d', 4]]), []);
    const d = diffSheet(before, after);
    assert.deepEqual(d.deletedRows, [2]);
    assert.deepEqual(d.changes.map((c) => `${c.ref}:${c.state}`), ['A2:removed', 'B2:removed']);
});

test('Myers の差分: 対応の数が最大になる。違いが多すぎれば null', () => {
    const m = matchSequences('abcabba'.split(''), 'cbabac'.split(''))!;
    assert.equal(m.length, 4);
    for (const [i, j] of m) { assert.equal('abcabba'[i], 'cbabac'[j]); }
    assert.equal(matchSequences(['x', 'y'], ['p', 'q', 'r'], 2), null);
    assert.deepEqual(matchSequences([], ['a']), []);
    assert.equal(relativeFormula('B5*$C$1', 5, 3), 'R[0]C[-2]*R1C3');
});
