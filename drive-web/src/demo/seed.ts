/**
 * 見本（?demo=1）: メモリの上の Drive に、チームで直してきた Excel の予算表を置く。
 * Google のアカウントにつながずに、画面と層の効き方を見られる。
 *
 * 予算表は無圧縮の ZIP で作る（本物の Excel は deflate で圧縮する。圧縮した場合の層の効き方は
 * 実物のファイルで測る。docs/dev-log/binary-versioning/）。2 MB の画像の部品を入れ、
 * 「重い部品は変わらず、シート 1 枚だけ変わる」場面で、層がどれだけ軽いかを見せる。
 */
import { FakeDrive } from '../core/fakeDrive.ts';
import { writeStoredZip } from '../core/zip.ts';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface Sheet {
    name: string;
    rows: (string | number)[][];
}

function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function colName(i: number): string {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; }
    return s;
}

function sheetXml(rows: (string | number)[][]): string {
    const r = rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => {
        const ref = `${colName(ci)}${ri + 1}`;
        return typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
    }).join('')}</row>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${r}</sheetData></worksheet>`;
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
    const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
    const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`;
    return writeStoredZip([
        { name: '[Content_Types].xml', data: enc.encode(ct) },
        { name: '_rels/.rels', data: enc.encode(rootRels) },
        { name: 'xl/workbook.xml', data: enc.encode(wb) },
        { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
        ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc.encode(sheetXml(s.rows)) })),
        { name: 'xl/media/image1.png', data: image },
    ]);
}

export function budgetSheets(step: number): Sheet[] {
    const sales: (string | number)[][] = [['月', '売上（万円）', '見込み'], ['4月', 120, '確定'], ['5月', 135, '確定'], ['6月', step >= 1 ? 150 : 140, step >= 1 ? '上方修正' : '見込み']];
    const costs: (string | number)[][] = [['項目', '金額（万円）'], ['人件費', 80], ['外注費', step >= 2 ? 45 : 30], ['広告費', 12]];
    const memo: (string | number)[][] = [['メモ'], ['6月の売上は展示会の結果しだい'], ...(step >= 3 ? [['外注費の増額は部長の了承済み（12/12）']] : [])];
    const sheets: Sheet[] = [{ name: '売上', rows: sales }, { name: '経費', rows: costs }, { name: 'メモ', rows: memo }];
    return sheets;
}

/** 見本の画面で「見本の編集で上げる」と押したときの中身（n 回目） */
export function demoEdit(n: number): Uint8Array {
    const sheets = budgetSheets(3);
    sheets[0].rows[3] = ['6月', 150 + 10 * n, `案 ${n}: 展示会の受注を見込む`];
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
