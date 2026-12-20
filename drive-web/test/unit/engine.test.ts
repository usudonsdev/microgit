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
    assert.ok(Object.hasOwn(a.repo.commits, ca.id) && Object.hasOwn(a.repo.commits, cb.id));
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

/** 試験用: Drive の呼び出しの前に割り込む（ほかの人の操作を、ちょうどその隙間に入れる） */
function intercept(drive: FakeDrive, hooks: { create?: (meta: { mimeType: string }) => Promise<void> | void; updateContent?: (id: string) => Promise<void> | void; getFile?: (n: number) => Promise<void> | void }): FakeDrive {
    const w: FakeDrive = Object.create(drive);
    let gets = 0;
    w.create = async (meta, bytes) => { await hooks.create?.(meta); return drive.create(meta, bytes); };
    w.updateContent = async (id, bytes) => { await hooks.updateContent?.(id); return drive.updateContent(id, bytes); };
    w.getFile = async (id) => { gets++; await hooks.getFile?.(gets); return drive.getFile(id); };
    return w;
}

test('読んでから書くまでの間にほかの人が保存しても、その人の版は消えない（書き手ごとのファイル）', async () => {
    const d = seedDemo();
    const a = await Session.open(d.drive, new MemoryCache(), d.fileId, { writer: 'aaaaaaaaaaaaaaaa' });
    await a.importRevisions();
    const head = a.repo.branches[MAIN];
    await a.createBranch('A', head);
    let armed = false;
    let ca = null as { id: string } | null;
    // b が図の情報を読み終えて書く直前に、a が版を足して保存する
    const bd = intercept(d.drive, {
        create: async (meta) => { if (armed && meta.mimeType === 'application/json') { armed = false; ca = await a.commitFile('A', demoEdit(1), 'a'); } },
        updateContent: async () => { if (armed) { armed = false; ca = await a.commitFile('A', demoEdit(1), 'a'); } },
    });
    const b = await Session.open(bd, new MemoryCache(), d.fileId, { writer: 'bbbbbbbbbbbbbbbb' });
    await b.createBranch('B', head);
    armed = true;
    const cb = await b.commitFile('B', demoEdit(2), 'b');
    assert.ok(ca, '割り込みが起きた');
    const c = await Session.open(d.drive, new MemoryCache(), d.fileId, { writer: 'cccccccccccccccc' });
    assert.ok(Object.hasOwn(c.repo.commits, ca!.id), 'a の版が残る');
    assert.ok(Object.hasOwn(c.repo.commits, cb.id), 'b の版が残る');
    assert.equal(c.repo.branches.A, ca!.id);
    assert.equal(c.repo.branches.B, cb.id);
    // 書き手ごとに 1 つずつ
    assert.equal((await d.drive.find({ vereveRepo: d.fileId })).length, 2);
});

test('記録してから差し替える直前に Drive が上書きされたら、上書きせずに止める', async () => {
    const d = seedDemo();
    const a = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await a.importRevisions();
    const first = Object.values(a.repo.commits).sort((x, y) => x.time.localeCompare(y.time))[0];
    const other = demoEdit(7);
    // restore: 1 回目の getFile は記録済みかの確認、2 回目が差し替える直前の確認。その間に誰かが Drive の画面で上書きする
    const bd = intercept(d.drive, { getFile: (n) => { if (n === 3) { d.drive.putAs('田中', d.fileId, other); } } });
    const b = await Session.open(bd, new MemoryCache(), d.fileId);
    await assert.rejects(b.restore(first.id), /いま Drive のファイルが変わりました/);
    // 田中さんの中身が残っている
    assert.deepEqual(await d.drive.download(d.fileId), other);
    // もう一度やると、田中さんの版を記録してから戻す
    await b.reload();
    const c = await b.restore(first.id);
    const recorded = Object.values(b.repo.commits).find((x) => x.author === '田中');
    assert.ok(recorded, '田中さんの版が記録された');
    assert.equal(c.parents[0], recorded!.id);
});

test('壊れた図の情報のファイルが 1 つあっても、ほかは読める', async () => {
    const d = seedDemo();
    const a = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await a.importRevisions();
    const folder = (await d.drive.find({ vereveFolder: '1' }))[0];
    await d.drive.create({ name: 'broken.json', parent: folder.id, mimeType: 'application/json', appProperties: { vereveRepo: d.fileId } }, new TextEncoder().encode('{"format":1,'));
    const b = await Session.open(d.drive, new MemoryCache(), d.fileId);
    assert.equal(b.unreadable.length, 1);
    assert.equal(Object.keys(b.repo.commits).length, 4);
    // 壊れたファイルには書かない
    await b.createBranch('x', b.repo.branches[MAIN]);
    assert.equal(new TextDecoder().decode(await d.drive.download(b.unreadable[0].fileId)), '{"format":1,');
});

test('図の情報が層の ID に別のファイルを結び付けていたら、読まずに止める', async () => {
    const d = seedDemo();
    const a = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await a.importRevisions();
    const b = await Session.open(d.drive, new MemoryCache(), d.fileId);
    const ids = Object.keys(b.repo.layers);
    const [x, y] = [b.repo.layers[ids[0]], b.repo.layers[ids[1]]];
    b.repo.layers[ids[0]] = { ...y };
    b.repo.layers[ids[1]] = { ...x };
    const head = b.repo.branches[MAIN];
    await assert.rejects(b.materialize(head));
});

test('取り込みが途中で止まってやり直しても、層を二重に作らない', async () => {
    const d = seedDemo();
    let fail = true;
    const bd = intercept(d.drive, { create: (meta) => { if (fail && meta.mimeType === 'application/json') { throw new Error('通信が切れた'); } } });
    const a = await Session.open(bd, new MemoryCache(), d.fileId);
    await assert.rejects(a.importRevisions(), /通信が切れた/);
    const layersBefore = (await d.drive.find({ vereveTarget: d.fileId })).length;
    fail = false;
    const b = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await b.importRevisions();
    assert.equal((await d.drive.find({ vereveTarget: d.fileId })).length, layersBefore);
    assert.equal(Object.keys(b.repo.layers).length, layersBefore);
});

test('部品の一覧（最後に変えた版）と、層の重なり', async () => {
    const { s } = await opened();
    await s.importRevisions();
    const head = s.repo.branches[MAIN];
    const rows = await s.tree(head);
    const commits = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time));
    // 画像は最初の版から変わっていない
    const img = rows.find((r) => r.label.startsWith('画像'))!;
    assert.equal(img.last.id, commits[0].id);
    assert.ok(rows.some((r) => r.last.id === head));
    const stack = await s.layerStack(head);
    assert.equal(stack[stack.length - 1].by!.id, commits[0].id, 'いちばん下は最初の版の層');
    assert.equal(stack.reduce((n, l) => n + l.bytes, 0) > 2_000_000, true);
});

test('Excel のセルの差分: 変わったセルだけを、シートの名前と番地で出す', async () => {
    const { s } = await opened();
    await s.importRevisions();
    const commits = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time));
    // 2 版目: 6 月の売上 140 → 150、見込み → 上方修正。合計・前年差（共有の式）の値も変わる
    const d = await s.cellDiff(commits[1].id);
    const sales = d.find((x) => x.label === 'シート「売上」')!;
    assert.deepEqual(sales.changes.map((c) => `${c.ref}:${c.before?.v}→${c.after?.v}`), ['B4:140→150', 'C4:見込み→上方修正', 'D4:40→50', 'B5:395→405']);
    assert.equal(sales.changes[2].after!.f, 'B4-100', '共有の式を書き直す');
    // 文字の表の番号がずれただけのシート（経費・メモ）は、XML は変わったが値は同じ
    const costs = d.find((x) => x.label === 'シート「経費」');
    assert.ok(!costs || costs.changes.length === 0);
    // 4 版目: メモに 1 行足した
    const d3 = await s.cellDiff(commits[3].id);
    const memo = d3.find((x) => x.label === 'シート「メモ」')!;
    assert.deepEqual(memo.changes.map((c) => `${c.ref}:${c.state}`), ['A3:added']);
    // 最初の版は比べる相手が無い
    assert.deepEqual(await s.cellDiff(commits[0].id), []);
});
