/**
 * 見本（?demo=1）: メモリの上の Drive に、チームで直してきた Excel の予算表を置く。
 * Google のアカウントにつながずに、画面と層の効き方を見られる。
 *
 * 文字のセルは Excel と同じく文字の表（xl/sharedStrings.xml）の番号で持ち、合計の行は式（SUM）、前年差の列は共有の式にする
 * （セルの差分の見本。番号がずれてシートの XML だけが変わる場面も出る）。
 * 予算表は無圧縮の ZIP で作る（本物の Excel は deflate で圧縮する。圧縮した場合の層の効き方は
 * 実物のファイルで測る。docs/dev-log/binary-versioning/）。2 MB の画像の部品を入れ、
 * 「重い部品は変わらず、シート 1 枚だけ変わる」場面で、層がどれだけ軽いかを見せる。
 */
import { FakeDrive } from '../core/fakeDrive.ts';
import { writeStoredZip } from '../core/zip.ts';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 式のセル。si を付けると共有の式（ref を持つものが元、f の無いものがそれを使う側） */
export interface FormulaCell { f?: string; v: number; si?: number; ref?: string }
export type CellValue = string | number | FormulaCell;

export interface Sheet {
    name: string;
    rows: CellValue[][];
}

function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function colName(i: number): string {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; }
    return s;
}

function sheetXml(rows: CellValue[][], sst: Map<string, number>): string {
    const r = rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => {
        const ref = `${colName(ci)}${ri + 1}`;
        if (typeof v === 'number') { return `<c r="${ref}"><v>${v}</v></c>`; }
        if (typeof v === 'string') {
            if (!sst.has(v)) { sst.set(v, sst.size); }
            return `<c r="${ref}" t="s"><v>${sst.get(v)}</v></c>`;
        }
        const f = v.si !== undefined
            ? (v.f ? `<f t="shared" ref="${v.ref}" si="${v.si}">${esc(v.f)}</f>` : `<f t="shared" si="${v.si}"/>`)
            : `<f>${esc(v.f ?? '')}</f>`;
        return `<c r="${ref}">${f}<v>${v.v}</v></c>`;
    }).join('')}</row>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${r}</sheetData></worksheet>`;
}

function sstXml(sst: Map<string, number>): string {
    const items = [...sst.keys()].map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sst.size}" uniqueCount="${sst.size}">${items}</sst>`;
}

/** 決まった種から作る、見本の画像の代わりのバイト列（中身は意味が無い。大きさだけが要る） */
export function pseudoImage(size: number, seed: number): Uint8Array {
    const b = new Uint8Array(size);
    let s = seed >>> 0;
    for (let i = 0; i < size; i++) {
        s = (s + 0x9e3779b9) >>> 0;
        let z = s;
        z = Math.imul(z ^ (z >>> 15), 0x2c1b3c6d) >>> 0;
        b[i] = (z ^ (z >>> 12)) & 0xff;
    }
    return b;
}

export function makeXlsx(sheets: Sheet[], image: Uint8Array): Uint8Array {
    const enc = new TextEncoder();
    const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
    const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
    const sst = new Map<string, number>();
    const sheetXmls = sheets.map((s) => sheetXml(s.rows, sst));
    return writeStoredZip([
        { name: '[Content_Types].xml', data: enc.encode(ct) },
        { name: '_rels/.rels', data: enc.encode(rootRels) },
        { name: 'xl/workbook.xml', data: enc.encode(wb) },
        { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
        ...sheetXmls.map((x, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc.encode(x) })),
        { name: 'xl/sharedStrings.xml', data: enc.encode(sstXml(sst)) },
        { name: 'xl/media/image1.png', data: image },
    ]);
}

/** 売上の表: 月・売上・見込み・前年差（共有の式 =B2-100）。最後に合計（=SUM）の行 */
function salesRows(june: number, note: string): CellValue[][] {
    const v = [120, 135, june];
    return [
        ['月', '売上（万円）', '見込み', '前年差'],
        ['4月', v[0], '確定', { f: 'B2-100', v: v[0] - 100, si: 0, ref: 'D2:D4' }],
        ['5月', v[1], '確定', { si: 0, v: v[1] - 100 }],
        ['6月', v[2], note, { si: 0, v: v[2] - 100 }],
        ['合計', { f: 'SUM(B2:B4)', v: v[0] + v[1] + v[2] }],
    ];
}

/** 経費の表。travel を付けると、外注費の下に交通費の行を挿入する（行の挿入の見本） */
function costRows(gaichu: number, travel: boolean): CellValue[][] {
    const items: [string, number][] = [['人件費', 80], ['外注費', gaichu], ...(travel ? [['交通費', 6] as [string, number]] : []), ['広告費', 12]];
    const last = items.length + 1;
    return [['項目', '金額（万円）'], ...items, ['合計', { f: `SUM(B2:B${last})`, v: items.reduce((n, [, v]) => n + v, 0) }]];
}

export function budgetSheets(step: number): Sheet[] {
    const sales = salesRows(step >= 1 ? 150 : 140, step >= 1 ? '上方修正' : '見込み');
    const costs = costRows(step >= 2 ? 45 : 30, false);
    const memo: CellValue[][] = [['メモ'], ['6月の売上は展示会の結果しだい'], ...(step >= 3 ? [['外注費の増額は部長の了承済み（12/12）']] : [])];
    return [{ name: '売上', rows: sales }, { name: '経費', rows: costs }, { name: 'メモ', rows: memo }];
}

/** 見本の画面で「見本の編集で上げる」と押したときの中身（n 回目） */
export function demoEdit(n: number): Uint8Array {
    const sheets = budgetSheets(3);
    sheets[0].rows = salesRows(150 + 10 * n, `案 ${n}: 展示会の受注を見込む`);
    // 2 回目からは、経費に交通費の行を挿入する（行の挿入でも下の行を「変わった」にしない見本）
    if (n >= 2) { sheets[1].rows = costRows(45, true); }
    return makeXlsx(sheets, IMAGE);
}

const IMAGE = pseudoImage(2 * 1024 * 1024, 7);

export interface Demo {
    drive: FakeDrive;
    fileId: string;
}

export function seedDemo(): Demo {
    const drive = new FakeDrive('あなた');
    const shared = drive.addFolder('チームの共有ドライブ');
    const folder = drive.addFolder('2026 予算', shared.id);
    let t = Date.parse('2026-12-01T10:00:00+09:00');
    drive.clock = () => new Date(t);
    const f = drive.putAs('佐藤', { name: '2026年度 予算.xlsx', parent: folder.id, mimeType: XLSX_MIME }, makeXlsx(budgetSheets(0), IMAGE));
    t = Date.parse('2026-12-03T15:20:00+09:00');
    drive.putAs('鈴木', f.id, makeXlsx(budgetSheets(1), IMAGE));
    t = Date.parse('2026-12-08T09:45:00+09:00');
    drive.putAs('佐藤', f.id, makeXlsx(budgetSheets(2), IMAGE));
    t = Date.parse('2026-12-12T18:05:00+09:00');
    drive.putAs('鈴木', f.id, makeXlsx(budgetSheets(3), IMAGE));
    drive.clock = null;
    return { drive, fileId: f.id };
}
