/**
 * 実際のアプリ（LibreOffice 24.2）が保存したファイルでの差分の単体テスト（見本は src/test/fixtures/libreoffice/）。VS Code は使わない。
 * 観点：保存し直しただけのファイルを「変更」にしない（書き方の揺れ・丸めの揺れ）。実際の変更は、セル以外の部分や図形の書式も含めて見つける。
 */
import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it } from 'node:test';
import { docxDriver } from '../../diff/docx';
import { pptxDriver } from '../../diff/pptx';
import { xlsxDriver } from '../../diff/xlsx';
import { DEFAULT_LIMITS, DiffContext, DiffDriver, DocumentDiff, SlidesDiff, TableDiff } from '../../diff/types';

const DIR = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'libreoffice');
const ctx: DiffContext = { limits: { ...DEFAULT_LIMITS }, tools: {}, tmpDir: '/tmp' };
const run = (d: DiffDriver, a: string, b: string) => {
    const ext = d.id;
    return d.diff({ path: `a.${ext}`, oldBytes: fs.readFileSync(path.join(DIR, `${a}.${ext}`)), newBytes: fs.readFileSync(path.join(DIR, `${b}.${ext}`)) }, ctx);
};

describe('LibreOffice の実際の保存', () => {
    it('保存し直しただけの xlsx は変更なし', async () => {
        const d = (await run(xlsxDriver, 'base', 'resaved')) as TableDiff;
        assert.equal(d.status, 'unchanged', d.summary);
    });
    it('保存し直しただけの docx・pptx は、段落・スライドに変更なし（テーマなどの部品の変更だけ）', async () => {
        const w = (await run(docxDriver, 'base', 'resaved')) as DocumentDiff;
        assert.ok(w.blocks.every((b) => b.type === 'equal'), JSON.stringify(w.blocks));
        const p = (await run(pptxDriver, 'base', 'resaved')) as SlidesDiff;
        assert.deepEqual(p.slides.map((s) => s.status), ['unchanged', 'unchanged', 'unchanged']);
    });
    it('xlsx：セル・書式・日付・条件付き書式・入力規則・グラフ・名前の定義', async () => {
        const d = (await run(xlsxDriver, 'base', 'edit')) as TableDiff;
        const s = d.sheets.find((x) => x.name === '売上')!;
        assert.deepEqual(s.cells.map((c) => `${c.newRef}:${c.change}`), ['B1:style', 'B3:value', 'D3:computed', 'E5:value', 'D6:computed']);
        assert.deepEqual(s.cells[0].styleAspects, ['塗りつぶし']);
        assert.equal(s.cells[3].old?.d, '2026-01-05');
        assert.equal(s.cells[3].new?.d, '2026-01-25');
        const f = Object.fromEntries(s.features!.map((x) => [x.kind, x]));
        assert.equal(f.conditionalFormat.old, 'セルの値 > 500 → 文字 #FF0000');
        assert.equal(f.conditionalFormat.new, 'セルの値 > 700 → 文字 #FF0000');
        assert.equal(f.validation.new, 'リスト "a,b,c"');
        assert.match(f.chart.new!, /棒グラフ「売上グラフ」/);
        assert.deepEqual(d.features, [{ kind: 'name', status: 'modified', where: '税率', old: '0.1', new: '0.08' }]);
        assert.equal(d.otherParts, undefined);
    });
    it('docx：表のセルを丸ごと書き換えても「変更」で、場所が付く', async () => {
        const d = (await run(docxDriver, 'base', 'edit')) as DocumentDiff;
        const cell = d.blocks.find((b) => b.blockKind === 'table-cell')!;
        assert.equal(cell.type, 'modify');
        assert.equal(cell.location, '表 1 の 2 行 2 列');
        assert.equal(cell.newText, '変更');
    });
    it('pptx：図形の色の変更と、並べ替え・追加', async () => {
        const d = (await run(pptxDriver, 'base', 'edit')) as SlidesDiff;
        assert.deepEqual(d.slides.map((s) => s.status), ['modified', 'modified', 'moved', 'added']);
        assert.deepEqual(d.slides[1].shapes[0].formatAspects, ['塗りつぶし']);
    });
});
