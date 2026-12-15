import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globToRegExp, makeIgnoreRules } from '../../src/core/ignore.js';

test('既定の除外: Office・LibreOffice・OS・Chrome・Drive の一時ファイル', () => {
    const r = makeIgnoreRules([]);
    for (const p of ['~$報告書.docx', 'a/~$x.xlsx', '~WRL0001.tmp', 'x.tmp', '.~lock.表.ods#', 'desktop.ini', 'sub/Thumbs.db', '.DS_Store',
        '報告書.docx.crswap', '.vereve-restore-1', 'メモ.gdoc', '表.GSHEET', '._報告書.docx']) {
        assert.ok(r.ignored(p, false), p);
    }
    for (const p of ['.microgit-history', 'a/.tmp.drivedownload', '.tmp.driveupload']) { assert.ok(r.ignored(p, true), p); }
    for (const p of ['報告書.docx', 'a/b/写真.jpg', 'tmp.txt', 'lock.txt', 'history/x.txt']) { assert.ok(!r.ignored(p, false), p); }
});

test('利用者の除外: 名前・パス・フォルダだけ・コメント', () => {
    const r = makeIgnoreRules(['# コメント', '*.bak', '下書き/**', '古い資料/', '', '/直下だけ.txt']);
    assert.ok(r.ignored('x.bak', false));
    assert.ok(r.ignored('a/b/x.BAK', false));
    assert.ok(r.ignored('下書き/a/b.docx', false));
    assert.ok(!r.ignored('別/下書き/a.docx', false));
    assert.ok(r.ignored('古い資料', true));
    assert.ok(!r.ignored('古い資料', false));
    assert.ok(r.ignored('直下だけ.txt', false));
    assert.ok(!r.ignored('# コメント', false));
});

test('グロブ: * は / をまたがず、** はまたぐ。記号はそのまま', () => {
    assert.ok(globToRegExp('a*.txt').test('abc.txt'));
    assert.ok(!globToRegExp('a*.txt').test('a/b.txt'));
    assert.ok(globToRegExp('a/**').test('a/b/c'));
    assert.ok(globToRegExp('(1)+[x].txt').test('(1)+[x].txt'));
    assert.ok(globToRegExp('?.txt').test('a.txt'));
});

test('上のフォルダが除外に当たれば、その下のファイルも除外（ignoredPath）', () => {
    const r = makeIgnoreRules(['node_modules/', 'build']);
    assert.equal(r.ignoredPath('node_modules/a/b.js'), true);
    assert.equal(r.ignoredPath('src/build/x.js'), true);
    assert.equal(r.ignoredPath('src/x.js'), false);
    assert.equal(r.ignoredPath('.microgit-history/chunks/aa/x'), true);
    // フォルダだけのパターンは、同じ名前のファイルには当たらない
    assert.equal(r.ignoredPath('node_modules'), false);
});
