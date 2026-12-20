/**
 * 見本と試験のための、小さな Word（.docx）・PowerPoint（.pptx）を作る。
 * Word は最小の形でも開ける。PowerPoint はスライドの元（マスター・レイアウト・テーマ）を最小限に入れてある。
 * 本物の Office が書くファイルとの違い（圧縮・部品の並び・余計な属性）は、実物で測る（設計 §9 の U-5）。
 */
import { FakeDrive } from '../core/fakeDrive.ts';
import { writeStoredZip } from '../core/zip.ts';
import { pseudoImage, type Demo } from './seed.ts';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const enc = new TextEncoder();
const x = (s: string) => enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';

export type DocItem =
    | { style?: 'Title' | 'Heading1' | 'Heading2' | 'List'; text: string }
    | { table: string[][] }
    | { image: string };

/** images: 画像の名前 → 中身 */
export function makeDocx(items: DocItem[], images: Record<string, Uint8Array> = {}): Uint8Array {
    const names = Object.keys(images);
    const rid = (n: string) => `rIdImg${names.indexOf(n) + 1}`;
    const run = (t: string) => t.split('\t').map((p, i) => `${i ? '<w:tab/>' : ''}<w:t xml:space="preserve">${esc(p)}</w:t>`).join('');
    const body = items.map((it) => {
        if ('table' in it) {
            return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr>${it.table.map((row) => `<w:tr>${row.map((c) => `<w:tc><w:p><w:r>${run(c)}</w:r></w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
        }
        if ('image' in it) {
            return `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="${esc(it.image)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rid(it.image)}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
        }
        const ppr = it.style === 'List' ? '<w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' : it.style ? `<w:pPr><w:pStyle w:val="${it.style}"/></w:pPr>` : '';
        return `<w:p>${ppr}<w:r>${run(it.text)}</w:r></w:p>`;
    }).join('');
    const doc = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr/></w:body></w:document>`;
    const rels = `<Relationships xmlns="${PKG}">${names.map((n) => `<Relationship Id="${rid(n)}" Type="${R}/image" Target="media/${esc(n)}"/>`).join('')}</Relationships>`;
    const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
    return writeStoredZip([
        { name: '[Content_Types].xml', data: x(ct) },
        { name: '_rels/.rels', data: x(`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`) },
        { name: 'word/document.xml', data: x(doc) },
        { name: 'word/_rels/document.xml.rels', data: x(rels) },
        ...names.map((n) => ({ name: `word/media/${n}`, data: images[n] })),
    ]);
}

export interface SlideSpec {
    title: string;
    body?: string[];
    notes?: string;
    image?: string;
    table?: string[][];
}

export function makePptx(slides: SlideSpec[], images: Record<string, Uint8Array> = {}): Uint8Array {
    const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const ns = `xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"`;
    const paras = (lines: string[]) => lines.map((l) => `<a:p><a:r><a:t>${esc(l)}</a:t></a:r></a:p>`).join('');
    const sp = (id: number, name: string, ph: string, lines: string[]) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr/><p:nvPr><p:ph type="${ph}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras(lines)}</p:txBody></p:sp>`;
    const files: { name: string; data: Uint8Array }[] = [];
    slides.forEach((s, i) => {
        const n = i + 1;
        const shapes = [sp(2, 'タイトル 1', 'title', [s.title]), s.body ? sp(3, 'コンテンツ 2', 'body', s.body) : ''];
        if (s.image) { shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="4" name="図 3"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr/></p:pic>`); }
        if (s.table) {
            shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="表 4"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${s.table.map((r) => `<a:tr h="0">${r.map((c) => `<a:tc><a:txBody><a:bodyPr/>${paras([c])}</a:txBody></a:tc>`).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
        }
        files.push({ name: `ppt/slides/slide${n}.xml`, data: x(`<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld></p:sld>`) });
        const rels = [`<Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`];
        if (s.image) { rels.push(`<Relationship Id="rIdImg" Type="${R}/image" Target="../media/${esc(s.image)}"/>`); }
        if (s.notes !== undefined) {
            rels.push(`<Relationship Id="rIdN" Type="${R}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`);
            files.push({ name: `ppt/notesSlides/notesSlide${n}.xml`, data: x(`<p:notes ${ns}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp(2, 'ノート 1', 'body', [s.notes])}</p:spTree></p:cSld></p:notes>`) });
        }
        files.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: x(`<Relationships xmlns="${PKG}">${rels.join('')}</Relationships>`) });
    });
    const pres = `<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdM"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rIdS${i + 1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
    const presRels = `<Relationships xmlns="${PKG}"><Relationship Id="rIdM" Type="${R}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rIdT" Type="${R}/theme" Target="theme/theme1.xml"/>${slides.map((_, i) => `<Relationship Id="rIdS${i + 1}" Type="${R}/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`;
    const master = `<p:sldMaster ${ns}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
    const layout = `<p:sldLayout ${ns}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`;
    const theme = `<a:theme xmlns:a="${A}" name="見本"><a:themeElements><a:clrScheme name="見本"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="333333"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="1F75CB"/></a:accent1><a:accent2><a:srgbClr val="C95D0A"/></a:accent2><a:accent3><a:srgbClr val="108548"/></a:accent3><a:accent4><a:srgbClr val="7B58CF"/></a:accent4><a:accent5><a:srgbClr val="AB6100"/></a:accent5><a:accent6><a:srgbClr val="0E7C86"/></a:accent6><a:hlink><a:srgbClr val="1F75CB"/></a:hlink><a:folHlink><a:srgbClr val="7B58CF"/></a:folHlink></a:clrScheme><a:fontScheme name="見本"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="見本"><a:fillStyleLst><a:noFill/><a:noFill/><a:noFill/></a:fillStyleLst><a:lnStyleLst><a:ln/><a:ln/><a:ln/></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:noFill/><a:noFill/><a:noFill/></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
    const ct = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((s, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>${s.notes !== undefined ? `<Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>` : ''}`).join('')}</Types>`;
    return writeStoredZip([
        { name: '[Content_Types].xml', data: x(ct) },
        { name: '_rels/.rels', data: x(`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`) },
        { name: 'ppt/presentation.xml', data: x(pres) },
        { name: 'ppt/_rels/presentation.xml.rels', data: x(presRels) },
        { name: 'ppt/slideMasters/slideMaster1.xml', data: x(master) },
        { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: x(`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R}/theme" Target="../theme/theme1.xml"/></Relationships>`) },
        { name: 'ppt/slideLayouts/slideLayout1.xml', data: x(layout) },
        { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: x(`<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`) },
        { name: 'ppt/theme/theme1.xml', data: x(theme) },
        ...files,
        ...Object.entries(images).map(([n, b]) => ({ name: `ppt/media/${n}`, data: b })),
    ]);
}

// ---- 見本（?demo=docx / ?demo=pptx）----


const PHOTO = pseudoImage(2 * 1024 * 1024, 11);

/** 企画書の段階 step（0〜3）の中身。purpose を渡すと「目的」の段落を差し替える（見本の編集） */
export function planItems(step: number, purpose?: string): DocItem[] {
    const items: DocItem[] = [
        { style: 'Title', text: step >= 3 ? '散歩アプリ「よりみち」企画書（第 2 版）' : '散歩アプリ「よりみち」企画書' },
        { style: 'Heading1', text: '背景' },
        { text: step >= 1 ? '駅から職場までの道を、毎日同じように歩いている人が多い。少し遠回りするだけで、知らない店や公園に出会える。' : '駅から職場までの道を、毎日同じように歩いている人が多い。' },
        { style: 'Heading1', text: '目的' },
        { text: purpose ?? '通勤の 10 分を、小さな発見の時間に変える。' },
        { style: 'List', text: '寄り道の候補を地図に出す' },
        { style: 'List', text: '歩いた道を記録する' },
        ...(step >= 1 ? [{ style: 'List' as const, text: '友だちと道を交換する' }] : []),
        { image: 'photo.png' },
        { style: 'Heading1', text: '予算' },
        { table: [['項目', '金額（万円）'], ['開発', step >= 2 ? '320' : '300'], ['地図の利用料', '40'], ['広告', '60']] },
    ];
    if (step >= 2) {
        items.push({ style: 'Heading1', text: 'スケジュール' }, { text: '3 月に試作、6 月に社内で試し、9 月に公開する。' });
    }
    if (step < 3) {
        items.push({ text: '補足: 競合の調査は別紙にまとめる。' });
    }
    return items;
}

export function makePlan(step: number, purpose?: string): Uint8Array {
    return makeDocx(planItems(step, purpose), { 'photo.png': PHOTO });
}

/** 提案資料の段階 step（0〜3）のスライド */
export function deckSlides(step: number, closing?: string): SlideSpec[] {
    const cover: SlideSpec = { title: '散歩アプリ「よりみち」のご提案', body: ['2026 年 12 月', '企画部'] };
    const issue: SlideSpec = { title: '課題', body: step >= 1 ? ['通勤の道が毎日同じ', '近所の店を知らない', '歩く理由が無い'] : ['通勤の道が毎日同じ', '近所の店を知らない'], notes: step >= 1 ? 'アンケートの数字は次の会議で出す' : 'アンケートの数字を入れる' };
    const plan: SlideSpec = { title: '提案', body: ['寄り道の候補を地図に出す', '歩いた道を記録する'], image: 'photo.png' };
    const cost: SlideSpec = { title: '費用', table: [['項目', '金額（万円）'], ['開発', step >= 3 ? '320' : '300'], ['地図の利用料', '40']] };
    const schedule: SlideSpec = { title: 'スケジュール', body: ['3 月 試作', '6 月 社内で試す', '9 月 公開'] };
    const end: SlideSpec = { title: 'まとめ', body: [closing ?? '通勤の 10 分を、小さな発見の時間に'], notes: '質問を受ける' };
    const qa: SlideSpec = { title: '参考資料', body: ['競合の調査は別紙'] };
    if (step === 0) { return [cover, issue, plan, cost, end, qa]; }
    if (step === 1) { return [cover, issue, plan, cost, end, qa]; }
    // 2: 提案を課題の前へ動かし、スケジュールを足す。3: 参考資料を消し、費用を直す
    const s = [cover, plan, issue, cost, schedule, end];
    return step >= 3 ? s : [...s, qa];
}

export function makeDeck(step: number, closing?: string): Uint8Array {
    return makePptx(deckSlides(step, closing), { 'photo.png': PHOTO });
}

export function planDemoEdit(n: number): Uint8Array {
    return makePlan(3, `案 ${n}: 通勤と昼休みの時間を、小さな発見の時間に変える。`);
}

export function deckDemoEdit(n: number): Uint8Array {
    return makeDeck(3, `案 ${n}: いつもの道を、毎日ちがう道に`);
}

function seedSteps(name: string, mimeType: string, make: (step: number) => Uint8Array): Demo {
    const drive = new FakeDrive('あなた');
    const shared = drive.addFolder('チームの共有ドライブ');
    const folder = drive.addFolder('よりみち', shared.id);
    const times = ['2026-12-01T10:00:00+09:00', '2026-12-03T15:20:00+09:00', '2026-12-08T09:45:00+09:00', '2026-12-12T18:05:00+09:00'];
    const who = ['佐藤', '鈴木', '佐藤', '鈴木'];
    let t = Date.parse(times[0]);
    drive.clock = () => new Date(t);
    const f = drive.putAs(who[0], { name, parent: folder.id, mimeType }, make(0));
    for (let i = 1; i < 4; i++) {
        t = Date.parse(times[i]);
        drive.putAs(who[i], f.id, make(i));
    }
    drive.clock = null;
    return { drive, fileId: f.id };
}

export function seedPlanDemo(): Demo {
    return seedSteps('よりみち 企画書.docx', DOCX_MIME, (i) => makePlan(i));
}

export function seedDeckDemo(): Demo {
    return seedSteps('よりみち 提案資料.pptx', PPTX_MIME, (i) => makeDeck(i));
}
