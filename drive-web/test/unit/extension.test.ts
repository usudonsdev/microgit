import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileIdFromUrl, validFileId } from '../../src/core/driveurl.ts';
import { parseAuthResponse, SCOPES } from '../../src/platform/chromeauth.ts';
import { MemoryCache, Session } from '../../src/core/engine.ts';
import { seedDemo } from '../../src/demo/seed.ts';

test('Drive・編集画面の URL からファイルの ID を取る', () => {
    const id = '1AbCdEfGhIjKlMnOpQ_rs-T';
    assert.equal(fileIdFromUrl(`https://drive.google.com/file/d/${id}/view?usp=sharing`), id);
    assert.equal(fileIdFromUrl(`https://drive.google.com/file/u/1/d/${id}/view`), id);
    assert.equal(fileIdFromUrl(`https://drive.google.com/open?id=${id}`), id);
    assert.equal(fileIdFromUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?rtpof=true&sd=true`), id);
    assert.equal(fileIdFromUrl(`https://docs.google.com/presentation/d/${id}/edit`), id);
    assert.equal(fileIdFromUrl(`  https://docs.google.com/document/u/0/d/${id}/edit  `), id);
    // フォルダ・ほかのサイト・http・形の違う ID は取らない
    assert.equal(fileIdFromUrl(`https://drive.google.com/drive/folders/${id}`), null);
    assert.equal(fileIdFromUrl(`https://evil.example/file/d/${id}/view`), null);
    assert.equal(fileIdFromUrl(`https://drive.google.com.evil.example/file/d/${id}/view`), null);
    assert.equal(fileIdFromUrl(`http://drive.google.com/file/d/${id}/view`), null);
    assert.equal(fileIdFromUrl('https://drive.google.com/file/d/short/view'), null);
    assert.equal(fileIdFromUrl('https://drive.google.com/file/d/%3Cscript%3E0000000/view'), null);
    assert.equal(fileIdFromUrl('not a url'), null);
    assert.ok(validFileId(id));
    assert.ok(!validFileId('../../x'));
    assert.ok(!validFileId(undefined));
});

test('サインインの応答: state が合い、drive の許可があるときだけトークンを受け取る', () => {
    const r = 'https://abc.chromiumapp.org/';
    assert.deepEqual(parseAuthResponse(`${r}#access_token=tok&expires_in=3599&state=s1&scope=${encodeURIComponent(SCOPES)}`, 's1'), { token: 'tok', expiresIn: 3599 });
    assert.throws(() => parseAuthResponse(`${r}#access_token=tok&state=other`, 's1'), /合いません/);
    assert.throws(() => parseAuthResponse(`${r}#error=access_denied&state=s1`, 's1'), /許可されませんでした/);
    assert.throws(() => parseAuthResponse(`${r}#state=s1`, 's1'), /トークンがありません/);
    // 利用者が Google の画面で Drive の項目を外した（部分的な許可）
    assert.throws(() => parseAuthResponse(`${r}#access_token=tok&state=s1&scope=email`, 's1'), /許可がありません/);
});

test('図の情報は、ファイルの入っているフォルダの .vereve の中だけから読む（ほかの場所の同じファイルを名乗るものは混ぜない）', async () => {
    const d = seedDemo();
    const a = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await a.importRevisions();
    const [mine] = await d.drive.find({ vereveRepo: d.fileId });
    const fake = JSON.parse(new TextDecoder().decode(await d.drive.download(mine.id)));
    fake.branches['よその枝'] = fake.branches.main;
    const elsewhere = d.drive.addFolder('ほかのフォルダ');
    await d.drive.create({ name: 'vereve-x.json', parent: elsewhere.id, mimeType: 'application/json', appProperties: { vereveRepo: d.fileId, vereveWriter: 'ffffffffffffffff' } }, new TextEncoder().encode(JSON.stringify(fake)));
    const b = await Session.open(d.drive, new MemoryCache(), d.fileId);
    assert.ok(!Object.hasOwn(b.repo.branches, 'よその枝'));
    assert.equal(Object.keys(b.repo.commits).length, 4);
    // 対照: 同じものを .vereve の中に置けば混ざる（上の結果が、置き場所で決まったことの確かめ）
    await d.drive.create({ name: 'vereve-y.json', parent: mine.parents![0], mimeType: 'application/json', appProperties: { vereveRepo: d.fileId, vereveWriter: 'eeeeeeeeeeeeeeee' } }, new TextEncoder().encode(JSON.stringify(fake)));
    const c = await Session.open(d.drive, new MemoryCache(), d.fileId);
    assert.ok(Object.hasOwn(c.repo.branches, 'よその枝'));
});
