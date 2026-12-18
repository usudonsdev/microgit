import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockDiff, charDiff, type Block } from '../../src/core/textdiff.ts';
import { parseDocument, runText } from '../../src/core/docx.ts';
import { diffSlides, parseSlide, slideTitle, type Slide } from '../../src/core/pptx.ts';
import { MemoryCache, Session } from '../../src/core/engine.ts';
import { deckDemoEdit, makeDocx, planDemoEdit, seedDeckDemo, seedPlanDemo } from '../../src/demo/office.ts';
import { FakeDrive } from '../../src/core/fakeDrive.ts';
import { DOCX_MIME } from '../../src/demo/office.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const doc = (body: string) => `<?xml version="1.0"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`;
const P = (t: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${t}</w:t></w:r></w:p>`;
const ctx = { rels: new Map<string, string>(), partHash: new Map<string, string>() };
const B = (text: string, kind = '段落', label = ''): Block => ({ kind, label, text });

test('charDiff: 日本語は 1 文字ずつ、数はまるごと', () => {
    assert.deepEqual(charDiff('開発 300 万円', '開発 320 万円'), [{ op: '=', text: '開発 ' }, { op: '-', text: '300' }, { op: '+', text: '320' }, { op: '=', text: ' 万円' }]);
    assert.deepEqual(charDiff('売上を見直す', '売上を見直した'), [{ op: '=', text: '売上を見直' }, { op: '-', text: 'す' }, { op: '+', text: 'した' }]);
    assert.deepEqual(charDiff('', 'あ'), [{ op: '+', text: 'あ' }]);
    // 前後をつなぐと元に戻る
    const a = 'Q3 の売上は 1,200.5 万円で、前年より増えた';
    const b = 'Q4 の売上は 1,350 万円で、前年並み';
    const segs = charDiff(a, b);
    assert.equal(segs.filter((s) => s.op !== '+').map((s) => s.text).join(''), a);
    assert.equal(segs.filter((s) => s.op !== '-').map((s) => s.text).join(''), b);
});

test('blockDiff: 同じかたまりは出さず、似たものは「変えた」、似ていないものは消した → 足した の順', () => {
    const before = [B('はじめに', '見出し', '見出し 1'), B('今年は売上が伸びた。'), B('来年の計画は未定。'), B('おわりに', '見出し', '見出し 1')];
    const after = [B('はじめに', '見出し', '見出し 1'), B('今年は売上が大きく伸びた。'), B('新しい店を 2 つ出す。'), B('費用の見積もり'), B('おわりに', '見出し', '見出し 1')];
    const d = blockDiff(before, after);
    assert.deepEqual(d.map((c) => c.state), ['changed', 'removed', 'added', 'added']);
    assert.deepEqual(d[0].inline, [{ op: '=', text: '今年は売上が' }, { op: '+', text: '大きく' }, { op: '=', text: '伸びた。' }]);
    // 前後 1 つずつで置き場所が同じなら、全部書き直しても「変えた」
    const lone = blockDiff([B('a'), B('通勤の 10 分を発見の時間に', '段落', '本文'), B('z')], [B('a'), B('いつもの道を、毎日ちがう道に', '段落', '本文'), B('z')]);
    assert.deepEqual(lone.map((c) => c.state), ['changed']);
    // 画像は、文字が同じでも中身が違えば「変えた」。文字とは組にしない
    const img = blockDiff([{ kind: '画像', label: '', text: 'image1.png', media: 'h1' }], [{ kind: '画像', label: '', text: 'image1.png', media: 'h2' }, B('image1.png')]);
    assert.deepEqual(img.map((c) => c.state), ['changed', 'added']);
    assert.deepEqual(blockDiff(before, before), []);
});

test('docx: タブ・改行・変更履歴・フィールド・見出し・箇条書き・表・画像・コンテンツ コントロール', () => {
    assert.equal(runText('<w:pPr><w:tabs><w:tab w:val="left" w:pos="840"/></w:tabs></w:pPr><w:r><w:t>名前</w:t><w:tab/><w:t>佐藤</w:t><w:br/><w:t>2 行目</w:t></w:r>'), '名前\t佐藤\n2 行目');
    const xml = doc([
        P('企画書', 'Title'),
        P('背景', 'Heading1'),
        P('見出しの日本語名', '見出し 2'),
        // 変更履歴: 挿入は入れ、削除は入れない。フィールドの命令は入れず、結果だけ
        '<w:p><w:r><w:t xml:space="preserve">売上は </w:t></w:r><w:del w:id="1"><w:r><w:delText>100</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>120</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> 万円（</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>）&amp;</w:t></w:r></w:p>',
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>項目 1</w:t></w:r></w:p>',
        '<w:p/>',
        '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>',
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>項目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>金額</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>開発</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>300</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
        '<w:p><w:r><w:drawing><a:blip xmlns:a="x" r:embed="rId9"/></w:drawing></w:r></w:p>',
        '<w:sdt><w:sdtPr/><w:sdtContent>' + P('コントロールの中') + '</w:sdtContent></w:sdt>',
    ].join(''));
    const blocks = parseDocument(xml, { rels: new Map([['rId9', 'word/media/image1.png']]), partHash: new Map([['word/media/image1.png', 'abc']]) });
    assert.deepEqual(blocks.map((b) => [b.kind, b.label, b.text]), [
        ['見出し', '表題', '企画書'],
        ['見出し', '見出し 1', '背景'],
        ['見出し', '見出し 2', '見出しの日本語名'],
        ['段落', '', '売上は 120 万円（3）&'],
        ['箇条書き', '', '項目 1'],
        ['表の行', '', '項目 │ 金額'],
        ['表の行', '', '開発 │ 300'],
        ['画像', '', 'image1.png'],
        ['段落', '', 'コントロールの中'],
    ]);
    assert.equal(blocks[7].media, 'abc');
});

const PNS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const sp = (name: string, ph: string | null, ...paras: string[]) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="${name}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ''}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}<a:p/></p:txBody></p:sp>`;
const sld = (...shapes: string[]) => `<?xml version="1.0"?><p:sld ${PNS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld></p:sld>`;

test('pptx: プレースホルダー・名前の図形・グループ・表・画像・ノート', () => {
    const xml = sld(
        sp('タイトル 1', 'title', '課題'),
        sp('テキスト 3', null, '自由な図形の文字'),
        `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="グループ 4"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp('四角 6', null, 'グループの中')}</p:grpSp>`,
        `<p:pic><p:nvPicPr><p:cNvPr id="7" name="図 6"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/></p:blipFill><p:spPr/></p:pic>`,
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="表 7"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="x"><a:tbl><a:tr h="0"><a:tc><a:txBody><a:p><a:r><a:t>開発</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>300</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
        sp('コンテンツ 2', 'body', '1 行目', '2 行目'));
    const notes = `<p:notes ${PNS}><p:cSld><p:spTree>${sp('スライド イメージ', 'sldImg')}${sp('ノート 2', 'body', '話すこと')}${sp('番号', 'sldNum', '3')}</p:spTree></p:cSld></p:notes>`;
    const blocks = parseSlide(xml, { rels: new Map([['rId2', { target: 'ppt/media/image1.png', type: 'image' }]]), partHash: new Map([['ppt/media/image1.png', 'h']]) }, notes);
    assert.deepEqual(blocks.map((b) => [b.kind, b.label, b.text]), [
        ['段落', 'タイトル', '課題'],
        ['段落', 'テキスト 3', '自由な図形の文字'],
        ['段落', '四角 6', 'グループの中'],
        ['画像', '図 6', 'image1.png'],
        ['表の行', '表 7', '開発 │ 300'],
        ['段落', '本文', '1 行目'],
        ['段落', '本文', '2 行目'],
        ['ノート', 'ノート', '話すこと'],
    ]);
    assert.equal(slideTitle(blocks), '課題');
});

const slide = (no: number, title: string, ...body: string[]): Slide => ({ no, part: `ppt/slides/slide${no}.xml`, title, blocks: [B(title, '段落', 'タイトル'), ...body.map((t) => B(t, '段落', '本文'))] });

test('diffSlides: 動かした・変えた・足した・消した', () => {
    const before = [slide(1, '表紙'), slide(2, '課題', '通勤の道が同じ'), slide(3, '提案', '地図に出す'), slide(4, '費用', '開発 300'), slide(5, '参考')];
    const after = [slide(1, '表紙'), slide(2, '提案', '地図に出す'), slide(3, '課題', '通勤の道が同じ'), slide(4, '費用', '開発 320'), slide(5, '日程', '3 月 試作')];
    const d = diffSlides(before, after);
    const brief = d.map((x) => `${x.state}:${x.before?.no ?? '-'}>${x.after?.no ?? '-'}`);
    assert.ok(brief.includes('moved:2>3') || brief.includes('moved:3>2'), brief.join(' '));
    assert.ok(brief.includes('changed:4>4'), brief.join(' '));
    assert.ok(brief.includes('added:->5') && brief.includes('removed:5>-'), brief.join(' '));
    const cost = d.find((x) => x.state === 'changed')!;
    assert.deepEqual(cost.changes[0].inline, [{ op: '=', text: '開発 ' }, { op: '-', text: '300' }, { op: '+', text: '320' }]);
    assert.deepEqual(diffSlides(before, before), []);
});

test('engine.documentDiff: Word の見本の 4 版と、見本の編集', async () => {
    const d = seedPlanDemo();
    const s = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await s.importRevisions();
    const cs = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time));
    for (const c of cs.slice(1)) { assert.ok(c.added < 10_000, `層 ${c.added}`); }
    assert.equal(await s.documentDiff(cs[0].id), null);
    const d2 = await s.documentDiff(cs[2].id);
    assert.ok(d2 && d2.kind === 'docx');
    assert.deepEqual(d2.changes.map((c) => [c.state, (c.after ?? c.before)!.text]), [
        ['changed', '開発 │ 320'], ['added', 'スケジュール'], ['added', '3 月に試作、6 月に社内で試し、9 月に公開する。'],
    ]);
    await s.createBranch('案', s.repo.branches.main);
    const c = await s.commitFile('案', planDemoEdit(1), '目的');
    const d3 = await s.documentDiff(c.id);
    assert.ok(d3 && d3.kind === 'docx' && d3.changes.length === 1 && d3.changes[0].state === 'changed');
    // 古い版と比べる（間を飛ばしても出る）
    const far = await s.documentDiff(c.id, cs[0].id);
    assert.ok(far && far.kind === 'docx' && far.changes.length > 5);
});

test('engine.documentDiff: PowerPoint の見本（動かした・足した・消した・ノート）', async () => {
    const d = seedDeckDemo();
    const s = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await s.importRevisions();
    const cs = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time));
    const one = await s.documentDiff(cs[1].id);
    assert.ok(one && one.kind === 'pptx');
    assert.equal(one.slides.length, 1);
    assert.ok(one.slides[0].changes.some((c) => c.state === 'changed' && c.after!.kind === 'ノート'));
    const two = await s.documentDiff(cs[2].id);
    assert.ok(two && two.kind === 'pptx');
    assert.deepEqual(two.slides.map((x) => x.state).sort(), ['added', 'moved']);
    const three = await s.documentDiff(cs[3].id);
    assert.ok(three && three.kind === 'pptx');
    assert.deepEqual(three.slides.map((x) => x.state), ['changed', 'removed']);
    await s.createBranch('案', s.repo.branches.main);
    const c = await s.commitFile('案', deckDemoEdit(2), 'まとめ');
    const four = await s.documentDiff(c.id);
    assert.ok(four && four.kind === 'pptx' && four.slides[0].after!.title === 'まとめ' && four.slides[0].changes[0].state === 'changed');
});

test('engine.documentDiff: 本文の部品が無い・壊れた XML でも落ちない', async () => {
    const drive = new FakeDrive();
    const folder = drive.addFolder('f');
    const f = drive.putAs('a', { name: 'x.docx', parent: folder.id, mimeType: DOCX_MIME }, makeDocx([{ text: 'はじめ' }]));
    const s = await Session.open(drive, new MemoryCache(), f.id);
    await s.importRevisions();
    // 閉じていないタグ・知らない要素だけの本文
    const broken = makeDocx([{ text: 'はじめ' }]);
    const txt = new TextDecoder().decode(broken).replace('<w:t xml:space="preserve">はじめ</w:t>', '<w:t>途中で<w:foo');
    const c = await s.commitFile('main', new TextEncoder().encode(txt), '壊れた');
    const r = await s.documentDiff(c.id);
    assert.ok(r === null || r.kind === 'docx');
});
