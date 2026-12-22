/**
 * Excel のセル以外の部分と、書式の読み方・他のシートへの参照の単体テスト（xlsxFeatures.ts・xlsxFormat.ts・xlsx.ts）。VS Code は使わない。
 * 観点：日付の表示、既定の書き方の違いを変更にしない、行の挿入で条件付き書式などの範囲がずれても変更にしない、
 * 他のシートの行の挿入・改名で、そのシートを参照する式・名前の定義を変更にしない、項目の対応づけ。
 */
import { strict as assert } from 'assert';
import { describe, it } from 'node:test';
import { makeZip } from './helpers/zipWriter';
import { xlsxDriver } from '../../diff/xlsx';
import { compareItems, FeatureItem } from '../../diff/xlsxFeatures';
import { alignmentText, dateKind, fontText, normNumFmt, serialToText } from '../../diff/xlsxFormat';
import { parseXml } from '../../diff/xml';
import { DEFAULT_LIMITS, DiffContext, TableDiff } from '../../diff/types';

const ctx: DiffContext = { limits: { ...DEFAULT_LIMITS }, tools: {}, tmpDir: '/tmp' };
interface S { name: string; rows: (string | number)[][]; tail?: string }

/** 見本のブック。'=' で始まる文字列は式（結果は 0） */
function book(sheets: S[], names = '', extra: Record<string, string> = {}): Buffer {
    const col = (i: number) => String.fromCharCode(65 + i);
    const files: Record<string, string> = {
        '_rels/.rels': '<Relationships><Relationship Id="r" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('')}</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}</workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((_, i) => `<Relationship Id="r${i + 1}" Type="x/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
        ...extra,
    };
    sheets.forEach((s, i) => {
        const rows = s.rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
            const ref = `${col(ci)}${ri + 1}`;
            if (typeof v === 'number') { return `<c r="${ref}"><v>${v}</v></c>`; }
            return v.startsWith('=') ? `<c r="${ref}"><f>${v.slice(1)}</f><v>0</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
        }).join('')}</row>`).join('');
        files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns:r="r"><sheetData>${rows}</sheetData>${s.tail ?? ''}</worksheet>`;
    });
    return makeZip(files);
}
const diff = async (a: Buffer, b: Buffer) => (await xlsxDriver.diff({ path: 'a.xlsx', oldBytes: a, newBytes: b }, ctx)) as TableDiff;
const data: (string | number)[][] = [['品名', '数'], ['りんご', 3], ['みかん', 5], ['ぶどう', 2]];
const inserted: (string | number)[][] = [['品名', '数'], ['もも', 9], ['りんご', 3], ['みかん', 5], ['ぶどう', 2]];

describe('日付・時刻の表示', () => {
    it('書式から日付かどうかを見分ける', () => {
        const cases: [string, string | undefined][] = [
            ['yyyy/m/d', 'date'], ['yyyy"年"m"月"d"日"', 'date'], ['[$-411]ggge"年"m"月"d"日"', 'date'], ['h:mm', 'time'], ['h:mm AM/PM', 'time'],
            ['yyyy/m/d h:mm', 'datetime'], ['[h]:mm:ss', 'elapsed'], ['General', undefined], ['#,##0.00', undefined], ['[Red]0.0', undefined], ['0"個"', undefined], ['@', undefined], ['0.00E+00', undefined], ['mm:ss.0', 'time'],
        ];
        for (const [f, k] of cases) { assert.equal(dateKind(f), k, f); }
    });
    it('通し番号を日付にする（1900 年方式・1904 年方式・うるう年の扱い）', () => {
        assert.equal(serialToText('46027', 'date', false), '2026-01-05');
        assert.equal(serialToText('46027.5', 'datetime', false), '2026-01-05 12:00:00');
        assert.equal(serialToText('1', 'date', false), '1900-01-01');
        assert.equal(serialToText('59', 'date', false), '1900-02-28');
        assert.equal(serialToText('61', 'date', false), '1900-03-01');
        assert.equal(serialToText('0', 'date', true), '1904-01-01');
        assert.equal(serialToText('0.75', 'time', false), '18:00:00');
        assert.equal(serialToText('1.5', 'elapsed', false), '36:00:00');
        for (const bad of ['', 'abc', '-1', '1e99']) { assert.equal(serialToText(bad, 'date', false), undefined, bad); }
    });
});

describe('書式の書き方の違い', () => {
    it('charset・属性の順・true と 1 の違いは同じ、太字や色の違いは違う', () => {
        const f = (x: string) => fontText(parseXml(x));
        assert.equal(f('<font><b/><sz val="11"/><name val="A"/><charset val="1"/></font>'), f('<font><name val="A"/><b val="true"/><sz val="11.0"/></font>'));
        assert.notEqual(f('<font><b/><name val="A"/></font>'), f('<font><b val="0"/><name val="A"/></font>'));
        assert.equal(alignmentText(parseXml('<alignment horizontal="general" vertical="bottom" wrapText="false" indent="0"/>')), '');
        assert.equal(alignmentText(parseXml('<alignment horizontal="center" wrapText="1"/>')), 'horizontal=center wrapText=1');
        assert.equal(normNumFmt('yyyy\\-mm\\-dd'), 'yyyy-mm-dd');
        assert.equal(normNumFmt('GENERAL'), 'General');
    });
});

describe('行の挿入と、セル以外の部分', () => {
    const tail = (last: number, extra = '') => `<conditionalFormatting sqref="B2:B${last}"><cfRule type="expression"><formula>$B2&gt;1</formula></cfRule></conditionalFormatting>`
        + `<dataValidations><dataValidation type="whole" operator="between" sqref="B2:B${last}"><formula1>0</formula1><formula2>99</formula2></dataValidation></dataValidations>${extra}`;
    it('範囲の中への挿入で Excel が広げた範囲は変更にしない', async () => {
        const d = await diff(book([{ name: 'S', rows: data, tail: tail(4).replace('B2:B4', 'B1:B4').replace('$B2', '$B1') }]),
            book([{ name: 'S', rows: inserted, tail: tail(5).replace('B2:B5', 'B1:B5').replace('$B2', '$B1') }]));
        assert.deepEqual(d.sheets[0].features?.filter((f) => f.kind === 'conditionalFormat') ?? [], []);
        assert.deepEqual(d.sheets[0].rowOps, [{ type: 'insert', at: 2, count: 1 }]);
    });
    it('条件・保護・枠の固定・非表示・列の幅の変更', async () => {
        const a = book([{ name: 'S', rows: data, tail: tail(4) }]);
        const b = book([{ name: 'S', rows: data, tail: tail(4, '<sheetProtection sheet="1"/><sheetViews><sheetView><pane ySplit="1" state="frozen"/></sheetView></sheetViews><cols><col min="2" max="3" width="20.7" customWidth="1" hidden="1"/></cols>').replace('99', '10') }]);
        const d = await diff(a, b);
        const by = Object.fromEntries(d.sheets[0].features!.map((f) => [f.where, f]));
        assert.equal(by['B2:B4'].old, '整数 0 〜 99 の範囲内');
        assert.equal(by['B2:B4'].new, '整数 0 〜 10 の範囲内');
        assert.equal(by['シートの保護'].status, 'added');
        assert.equal(by['ウィンドウ枠の固定'].new, '上 1 行・左 0 列');
        assert.equal(by['列の幅'].new, 'B:C=21');
        assert.equal(by['非表示の行・列'].new, 'B:C 列');
        assert.match(d.summary, /入力規則 1 件、シートの設定 4 件/);
    });
    it('コメントの変更', async () => {
        const rels = { 'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="c" Type="x/comments" Target="../comments1.xml"/></Relationships>' };
        const c = (t: string) => ({ ...rels, 'xl/comments1.xml': `<comments><authors><author>山田</author></authors><commentList><comment ref="B2" authorId="0"><text><r><t>${t}</t></r></text></comment></commentList></comments>` });
        const d = await diff(book([{ name: 'S', rows: data }], '', c('確認')), book([{ name: 'S', rows: data }], '', c('確認済み')));
        assert.deepEqual(d.sheets[0].features, [{ kind: 'comment', status: 'modified', where: 'B2', old: '山田：確認', new: '山田：確認済み' }]);
        assert.equal(d.otherParts, undefined);
    });
});

describe('他のシートへの参照', () => {
    const sum = (f: string) => [['合計', f], ['別', '=別紙!A1'], ['固定', 1]] as (string | number)[][];
    const other = { name: '別紙', rows: [['x']] };
    it('参照先のシートに行を挿入して Excel が書き換えた式・名前の定義は変更にしない', async () => {
        const a = book([{ name: '売上', rows: data }, { name: '集計', rows: sum('=SUM(売上!B2:B4)+売上!B3') }, other], '<definedName name="範囲">売上!$B$2:$B$4</definedName>');
        const b = book([{ name: '売上', rows: inserted }, { name: '集計', rows: sum('=SUM(売上!B3:B5)+売上!B4') }, other], '<definedName name="範囲">売上!$B$3:$B$5</definedName>');
        const d = await diff(a, b);
        assert.equal(d.sheets[1].status, 'unchanged', JSON.stringify(d.sheets[1]));
        assert.equal(d.features, undefined);
    });
    it('参照先のシートの改名も変更にしない。本当に式を変えたら出て、旧の式は元のまま表示する', async () => {
        const a = book([{ name: '売上', rows: data }, { name: '集計', rows: sum('=売上!B3*2') }, other]);
        const same = book([{ name: 'Sales 2026', rows: data }, { name: '集計', rows: sum("='Sales 2026'!B3*2") }, other]);
        assert.equal((await diff(a, same)).sheets[1].status, 'unchanged');
        const changed = book([{ name: 'Sales 2026', rows: data }, { name: '集計', rows: sum("='Sales 2026'!B3*3") }, other]);
        const d = await diff(a, changed);
        assert.deepEqual(d.sheets[1].cells.map((c) => [c.newRef, c.change, c.old?.f]), [['B1', 'formula', '売上!B3*2']]);
    });
    it('要らない引用の有無は変更にしない', async () => {
        const d = await diff(book([other, { name: 'T', rows: [["='別紙'!A1"]] }]), book([other, { name: 'T', rows: [['=別紙!A1']] }]));
        assert.equal(d.status, 'unchanged');
    });
});

describe('項目の対応づけ（compareItems）', () => {
    const i = (where: string, text: string): FeatureItem => ({ kind: 'conditionalFormat', where, text, sig: text });
    it('同じ場所は変更、同じ中身は場所の変更、残りは追加・削除', () => {
        assert.deepEqual(compareItems([i('A1', 'x'), i('B1', 'y'), i('C1', 'z'), i('D1', 'w')], [i('A1', 'x'), i('B1', 'y2'), i('C9', 'z'), i('E1', 'v')]).map((c) => [c.status, c.oldWhere, c.where]),
            [['modified', undefined, 'B1'], ['modified', 'C1', 'C9'], ['added', undefined, 'E1'], ['deleted', undefined, 'D1']]);
    });
});
