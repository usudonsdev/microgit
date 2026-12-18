import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryCache, Session } from '../../src/core/engine.ts';
import { MAIN } from '../../src/core/repo.ts';
import { sha256Hex } from '../../src/core/hash.ts';
import { budgetSheets, demoEdit, makeXlsx, pseudoImage, seedDemo, XLSX_MIME } from '../../src/demo/seed.ts';
import { FakeDrive } from '../../src/core/fakeDrive.ts';

async function opened() {
    const d = seedDemo();
    const s = await Session.open(d.drive, new MemoryCache(), d.fileId);
    return { ...d, s };
}

test('Drive に残っていた版を取り込み、層は最初の 1 つ以外が小さい', async () => {
    const { s, drive, fileId } = await opened();
    const r = await s.importRevisions();
    assert.equal(r.imported, 4);
    const commits = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time));
    assert.deepEqual(commits.map((c) => c.author), ['佐藤', '鈴木', '佐藤', '鈴木']);
    assert.ok(commits[0].added > 2_000_000);
    for (const c of commits.slice(1)) { assert.ok(c.added < 10_000, `層 ${c.added}`); }
    assert.equal((await s.status()).recorded, true);
    // 取り出した中身は Drive の版と同じ
    const revs = await drive.listRevisions(fileId);
    assert.deepEqual(await s.materialize(commits[1].id), await drive.downloadRevision(fileId, revs[1].id));
    const st = s.storage();
    assert.ok(st.layers < st.whole / 3, `層 ${st.layers} / 丸ごと ${st.whole}`);
    // .vereve フォルダは 1 つ、repo.json は 1 つ
    assert.equal((await drive.find({ vereveFolder: '1' })).length, 1);
    assert.equal((await drive.find({ vereveRepo: fileId })).length, 1);
});

test('差分は利用者の名前（シート「経費」）で出る', async () => {
    const { s } = await opened();
    await s.importRevisions();
    const ordered = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time));
    const d = await s.diff(ordered[2].id);
    const changed = d.rows.filter((r) => r.state === 'changed').map((r) => r.label);
    assert.ok(changed.includes('シート「経費」'), changed.join(','));
    assert.ok(!changed.includes('シート「売上」'));
});

test('Drive の画面で上書きされた変更は、記録してから戻す（黙って消さない）', async () => {
    const { s, drive, fileId } = await opened();
    await s.importRevisions();
    const first = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time))[0];
    const outside = makeXlsx(budgetSheets(0).concat([{ name: '追加', rows: [['外で足した']] }]), pseudoImage(10, 1));
    drive.putAs('高橋', fileId, outside);
    assert.equal((await s.status()).recorded, false);
    const r = await s.restore(first.id);
    assert.equal(r.kind, 'restore');
    // 外の変更が記録されている
    const rec = s.commit(r.parents[0]);
    assert.equal(rec.kind, 'record');
    assert.equal(rec.author, '高橋');
    assert.deepEqual(await s.materialize(rec.id), outside);
    // Drive の中身は最初の版
    assert.equal(await sha256Hex(await drive.download(fileId)), first.sha256);
    assert.equal((await s.status()).recorded, true);
    // 戻した版は層を書かない
    assert.equal(r.added, 0);
});

test('ブランチに上げ、本線に採用する。本線は Drive の中身と一致する', async () => {
    const { s, drive, fileId } = await opened();
    await s.importRevisions();
    const head = s.repo.branches[MAIN];
    await s.createBranch('案A', head);
    const b = await s.commitFile('案A', demoEdit(1), '6 月を強気に');
    assert.equal(b.branch, '案A');
    // ブランチに上げても Drive の中身は変わらない（Q1: Drive の画面はいつも本線の最新）
    assert.equal(await sha256Hex(await drive.download(fileId)), s.commit(head).sha256);
    const a = await s.adopt('案A');
    assert.deepEqual(a.parents, [head, b.id]);
    assert.equal(await sha256Hex(await drive.download(fileId)), b.sha256);
    assert.equal(s.repo.branches[MAIN], a.id);
    await assert.rejects(s.createBranch('案A', head));
    await assert.rejects(s.createBranch('a:b', head));
});

test('2 人が同時に書いても、どちらのコミットも残る', async () => {
    const d = seedDemo();
    const a = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await a.importRevisions();
    const b = await Session.open(d.drive, new MemoryCache(), d.fileId);
    const head = a.repo.branches[MAIN];
    await a.createBranch('A', head);
    await b.createBranch('B', head);
    const ca = await a.commitFile('A', demoEdit(1), 'a');
    const cb = await b.commitFile('B', demoEdit(2), 'b');
    await a.reload();
    assert.ok(ca.id in a.repo.commits && cb.id in a.repo.commits);
    assert.equal(a.repo.branches.A, ca.id);
    assert.equal(a.repo.branches.B, cb.id);
    // b の手元の層の情報で a の版が読める
    await b.reload();
    assert.equal(await sha256Hex(await b.materialize(ca.id)), ca.sha256);
});

test('大きな層は頭と必要な部品だけを Range で読む', async () => {
    const drive = new FakeDrive();
    const folder = drive.addFolder('f');
    const big = pseudoImage(12 * 1024 * 1024, 3);
    const f = drive.putAs('x', { name: 'movie.mp4', parent: folder.id, mimeType: 'video/mp4' }, big);
    const s = await Session.open(drive, new MemoryCache(), f.id);
    await s.importRevisions();
    const s2 = await Session.open(drive, new MemoryCache(), f.id);
    drive.calls.length = 0;
    assert.equal(await sha256Hex(await s2.materialize(s2.repo.branches[MAIN])), await sha256Hex(big));
    const reads = drive.calls.filter((c) => c.method === 'download');
    assert.ok(reads.every((c) => c.range), '層を丸ごと読んでいない');
});

test('Google の形式は開かない', async () => {
    const drive = new FakeDrive();
    const folder = drive.addFolder('f');
    const f = drive.putAs('x', { name: 'doc', parent: folder.id, mimeType: 'application/vnd.google-apps.document' }, new Uint8Array(1));
    await assert.rejects(Session.open(drive, new MemoryCache(), f.id), /Google の形式/);
});

test('同じ中身を本線に上げようとすると断る', async () => {
    const { s } = await opened();
    await s.importRevisions();
    await assert.rejects(s.commitFile(MAIN, await s.materialize(s.repo.branches[MAIN]), 'x'), /同じ/);
    void XLSX_MIME;
});
