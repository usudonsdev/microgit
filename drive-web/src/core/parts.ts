/**
 * ZIP の部品の名前（xl/worksheets/sheet2.xml など）を、利用者から見た名前（シート「経費」など）に読み替える。
 * Excel・Word・PowerPoint（Office Open XML）の決まった置き場所だけを見る。読めなければ元の名前のまま。
 *
 * ここは「どの部品が変わったか」を利用者の言葉で出すまで。セルの値の差分は xlsx.ts（段 1）、Word の段落・PowerPoint のスライドの文字は docx.ts・pptx.ts（段 2）。
 */
import { inflateSegment } from './zip.ts';
import { WHOLE_NAME, type Manifest, type SegmentRef } from './layers.ts';
import { DIRECTORY_NAME, PREFIX_NAME } from './zip.ts';
import { utf8d } from './hash.ts';

type Reader = (s: SegmentRef) => Promise<Uint8Array>;

function attrs(tag: string): Map<string, string> {
    const m = new Map<string, string>();
    for (const a of tag.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) { m.set(a[1], decodeXml(a[2])); }
    return m;
}

function decodeXml(s: string): string {
    return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) => {
        if (e === 'lt') { return '<'; }
        if (e === 'gt') { return '>'; }
        if (e === 'amp') { return '&'; }
        if (e === 'quot') { return '"'; }
        if (e === 'apos') { return "'"; }
        const n = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

export async function readXml(m: Manifest, name: string, read: Reader): Promise<string | null> {
    const s = m.segments.find((x) => x.name === name);
    if (!s || s.method === undefined || s.dataStart === undefined || s.compressedSize === undefined) { return null; }
    try {
        const seg = await read(s);
        return utf8d.decode(await inflateSegment(seg, { method: s.method, dataStart: s.dataStart, compressedSize: s.compressedSize }));
    } catch {
        return null;
    }
}

/** rels の Target（相対・絶対）を ZIP の中のパスにする */
function resolveTarget(baseDir: string, target: string): string {
    const path = target.startsWith('/') ? target.slice(1) : `${baseDir}/${target}`;
    const out: string[] = [];
    for (const p of path.split('/')) {
        if (p === '..') { out.pop(); } else if (p && p !== '.') { out.push(p); }
    }
    return out.join('/');
}

/** 部品のつながり（.rels）: ID → { 行き先の部品, 種類（Type の最後の語） }。外への URL は入れない */
export async function relations(m: Manifest, relsName: string, baseDir: string, read: Reader): Promise<Map<string, { target: string; type: string }>> {
    const xml = await readXml(m, relsName, read);
    const out = new Map<string, { target: string; type: string }>();
    if (!xml) { return out; }
    for (const t of xml.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
        const a = attrs(t[0]);
        const id = a.get('Id');
        const target = a.get('Target');
        if (id && target && a.get('TargetMode') !== 'External') { out.set(id, { target: resolveTarget(baseDir, target), type: (a.get('Type') ?? '').split('/').pop() ?? '' }); }
    }
    return out;
}

/** 部品の .rels の置き場所（ppt/slides/slide1.xml → ppt/slides/_rels/slide1.xml.rels）と、相対の行き先の基準 */
export function relsOf(part: string): { rels: string; base: string } {
    const i = part.lastIndexOf('/');
    const dir = i < 0 ? '' : part.slice(0, i);
    return { rels: `${dir ? `${dir}/` : ''}_rels/${part.slice(i + 1)}.rels`, base: dir };
}

async function rels(m: Manifest, relsName: string, baseDir: string, read: Reader): Promise<Map<string, string>> {
    const r = await relations(m, relsName, baseDir, read);
    return new Map([...r].map(([k, v]) => [k, v.target]));
}

/** PowerPoint のスライドの部品を、見せる順に */
export async function slideOrder(m: Manifest, read: Reader): Promise<string[]> {
    const pres = await readXml(m, 'ppt/presentation.xml', read);
    if (!pres) { return []; }
    const r = await rels(m, 'ppt/_rels/presentation.xml.rels', 'ppt', read);
    const out: string[] = [];
    for (const t of pres.matchAll(/<(?:\w+:)?sldId\b[^>]*>/g)) {
        const a = attrs(t[0]);
        const rid = a.get('r:id') ?? [...a.entries()].find(([k]) => k.endsWith(':id'))?.[1];
        const part = rid ? r.get(rid) : undefined;
        if (part) { out.push(part); }
    }
    return out;
}

async function officeLabels(m: Manifest, read: Reader, out: Map<string, string>): Promise<void> {
    // Excel: シートの名前
    const wb = await readXml(m, 'xl/workbook.xml', read);
    if (wb) {
        const r = await rels(m, 'xl/_rels/workbook.xml.rels', 'xl', read);
        for (const t of wb.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
            const a = attrs(t[0]);
            const name = a.get('name');
            const rid = a.get('r:id') ?? [...a.entries()].find(([k]) => k.endsWith(':id'))?.[1];
            const part = rid ? r.get(rid) : undefined;
            if (name && part && !out.has(part)) { out.set(part, `シート「${name}」`); }
        }
    }
    // PowerPoint: スライドの順番
    const pres = await readXml(m, 'ppt/presentation.xml', read);
    if (pres) {
        const r = await rels(m, 'ppt/_rels/presentation.xml.rels', 'ppt', read);
        let n = 0;
        for (const t of pres.matchAll(/<(?:\w+:)?sldId\b[^>]*>/g)) {
            n++;
            const a = attrs(t[0]);
            const rid = a.get('r:id') ?? [...a.entries()].find(([k]) => k.endsWith(':id'))?.[1];
            const part = rid ? r.get(rid) : undefined;
            if (part && !out.has(part)) { out.set(part, `スライド ${n}`); }
        }
    }
}

/** 決まった置き場所からの読み替え（中身を読まなくて済むもの） */
export function staticLabel(name: string): string {
    if (name === WHOLE_NAME) { return 'ファイル全体'; }
    if (name === PREFIX_NAME) { return 'ZIP の前置き'; }
    if (name === DIRECTORY_NAME) { return 'ZIP の目次（部品の一覧）'; }
    if (name === '[Content_Types].xml') { return '部品の種類の一覧'; }
    if (name.endsWith('.rels')) { return `部品のつながり（${name}）`; }
    if (name.startsWith('docProps/')) { return '文書の情報（作成者・更新日時など）'; }
    if (name === 'word/document.xml') { return '本文'; }
    if (name === 'word/styles.xml' || name === 'xl/styles.xml' || /^ppt\/theme\//.test(name)) { return '書式・テーマ'; }
    if (name === 'xl/sharedStrings.xml') { return 'セルの文字（シートで共有する文字の表）'; }
    if (name === 'xl/workbook.xml') { return 'ブック（シートの並び・名前）'; }
    if (name === 'ppt/presentation.xml') { return 'プレゼンテーション（スライドの並び）'; }
    if (/^(word|xl|ppt)\/media\//.test(name)) { return `画像・動画（${name.split('/').pop()}）`; }
    if (/^(word|xl|ppt)\/(charts|drawings)\//.test(name)) { return `グラフ・図形（${name.split('/').pop()}）`; }
    if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) { return `スライド（${name.split('/').pop()}）`; }
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) { return `シート（${name.split('/').pop()}）`; }
    if (/^(ppt\/(slideLayouts|slideMasters)|word\/(header|footer))/.test(name)) { return `ひな形・ヘッダー（${name.split('/').pop()}）`; }
    return name;
}

export async function labelParts(after: Manifest, before: Manifest | null, read: Reader): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (after.kind === 'zip') { await officeLabels(after, read, out); }
    // 消えた部品（前の版にだけある）の名前は、前の版から読む
    if (before?.kind === 'zip') { await officeLabels(before, read, out); }
    for (const m of [after, before]) {
        for (const s of m?.segments ?? []) { if (!out.has(s.name)) { out.set(s.name, staticLabel(s.name)); } }
    }
    return out;
}
