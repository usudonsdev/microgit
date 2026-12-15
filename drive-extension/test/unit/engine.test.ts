/**
 * 記録 → 共有 → 取り込み → 復元の中心の試験。Drive の同期は MemVfs.copyTo（共有フォルダ同士を写す）で真似る。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineError } from '../../src/core/engine.js';
import { sha256 } from '../../src/core/hash.js';
import { MemVfs } from '../../src/core/memvfs.js';
import { HISTORY_DIR } from '../../src/core/model.js';
import { blobText, makeDevice, pseudoRandom, text, type Device } from './helpers.js';

const isHistory = (p: string) => p.startsWith(`${HISTORY_DIR}/`);
const isRecord = (p: string) => /\/log\/[0-9a-f]{32}\/\d{8}-[0-9a-f]{64}\.json$/.test(p);

async function twoDevices(): Promise<{ a: Device; b: Device }> {
    const a = await makeDevice('Aさん');
    await a.engine.createTeam('営業チーム');
    const b = await makeDevice('Bさん');
    // Drive が team.json を B へ運んだ
    await a.folder.copyTo(b.folder);
    await b.engine.joinTeam();
    return { a, b };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
    try { await p; return 'ok'; } catch (e) { return e instanceof EngineError ? e.code : `other:${(e as Error).message}`; }
}

test('保存ごとに記録し、変わっていなければ記録しない。消したファイルも記録する', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('報告書.txt', 'v1');
    await a.folder.writeText('sub/表.csv', '1,2');
    const r1 = await a.engine.scan();
    assert.ok(r1.record);
    assert.equal(r1.changes.length, 2);
    assert.equal((await a.engine.scan()).record, null, '変わっていなければ記録しない');

    await a.folder.writeText('報告書.txt', 'v2');
    const r2 = await a.engine.scan();
    assert.deepEqual(r2.changes.map((c) => c.path), ['報告書.txt']);

    // 中身が同じで更新時刻だけ変わった
    await a.folder.writeText('報告書.txt', 'v2');
    assert.equal((await a.engine.scan()).record, null);

    await a.folder.remove('sub/表.csv');
    const r3 = await a.engine.scan();
    assert.deepEqual(r3.changes, [{ op: 'delete', path: 'sub/表.csv' }]);

    const vs = await a.engine.versions('報告書.txt');
    assert.equal(vs.length, 2);
    assert.equal(await blobText(await a.engine.readVersion(vs[1].file!)), 'v1');
    assert.equal(await blobText(await a.engine.readVersion(vs[0].file!)), 'v2');
    assert.equal(await a.engine.unpublishedCount(), 3);
    // 記録は共有フォルダに何も書かない（不変条件 I1）
    assert.deepEqual(a.folder.allFiles().filter(isHistory), []);
});

test('除外: 一時ファイル・履歴フォルダ・大きすぎるファイル・利用者の除外', async () => {
    const a = await makeDevice('Aさん', new MemVfs(), { excludes: ['*.bak'], maxFileMB: 1 });
    await a.folder.writeText('~$報告書.docx', 'lock');
    await a.folder.writeText('報告書.docx.crswap', 'tmp');
    await a.folder.writeText('.microgit-history/chunks/aa/x', 'x');
    await a.folder.writeText('古い.bak', 'x');
    await a.folder.write('大きい.bin', new Uint8Array(1024 * 1024 + 1));
    await a.folder.writeText('本物.txt', 'x');
    const r = await a.engine.scan();
    assert.deepEqual(r.changes.map((c) => c.path), ['本物.txt']);
    assert.deepEqual(r.tooLarge, ['大きい.bin']);
    // 除外に足したファイルは「消した」と記録せず、追跡をやめるだけ
    a.settings.excludes.push('本物.txt');
    assert.equal((await a.engine.scan()).record, null);
});

test('フォルダが空に見えるときは「全部消した」と記録しない（Drive が止まっている可能性）', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('a.txt', '1');
    await a.folder.writeText('b.txt', '2');
    await a.engine.scan();
    await a.folder.remove('a.txt');
    await a.folder.remove('b.txt');
    const r = await a.engine.scan();
    assert.equal(r.record, null);
    assert.ok(r.warning);
});

test('読んでいる途中で書き換わったファイルは、次の確認に回す', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('a.txt', '1');
    let once = true;
    a.folder.onRead = (p) => { if (p === 'a.txt' && once) { once = false; void a.folder.writeText('a.txt', '2'); } };
    const r = await a.engine.scan();
    assert.deepEqual(r.deferred, ['a.txt']);
    assert.equal(r.record, null);
    a.folder.onRead = null;
    const r2 = await a.engine.scan();
    assert.deepEqual(r2.changes.map((c) => c.path), ['a.txt']);
});

test('共有に出す → 取り込む: 他の人の履歴が別の系列として見え、本文を Drive が運んでも自分の保存にしない', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('報告書.txt', 'A の v1');
    await a.engine.scan();
    await a.folder.writeText('報告書.txt', 'A の v2');
    await a.engine.scan();
    const pub = await a.engine.publish();
    assert.equal(pub.published, 2);
    assert.ok(pub.chunksWritten >= 2);
    assert.equal(await a.engine.unpublishedCount(), 0);
    // 一時名が残っていない
    assert.deepEqual(a.folder.allFiles().filter((p) => p.includes('.tmp-')), []);
    // もう一度押しても何も書かない
    assert.equal((await a.engine.publish()).published, 0);

    assert.equal(await b.engine.peekIncoming(), 0);
    await a.folder.copyTo(b.folder); // Drive が履歴と本文を運んだ
    assert.equal(await b.engine.peekIncoming(), 2);
    const f = await b.engine.fetch();
    assert.equal(f.imported, 2);
    assert.deepEqual(f.pending, []);
    assert.equal(await b.engine.peekIncoming(), 0);

    // B のフォルダには Drive が運んだ「A の v2」がある。B の確認はこれを B の保存にしない（設計 §4）
    const s = await b.engine.scan();
    assert.equal(s.record, null);
    assert.deepEqual(s.adopted, ['報告書.txt']);
    assert.equal(await b.engine.unpublishedCount(), 0);

    const vs = await b.engine.versions('報告書.txt');
    assert.equal(vs.length, 2);
    assert.ok(vs.every((v) => !v.own && v.author === 'Aさん'));
    assert.equal(await blobText(await b.engine.readVersion(vs[1].file!)), 'A の v1');
    const lin = await b.engine.lineages();
    assert.deepEqual(lin.map((l) => [l.author, l.own]), [['Aさん', false]]);
});

test('取り込みの後で Drive が本文を運んだ場合も、先に本文が届いた場合も扱える', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', 'A');
    await a.engine.scan();
    await a.engine.publish();
    // 本文が先に届く（履歴はまだ）→ B は自分の保存として記録してしまう（見分けられない。画面で「同じ内容」と示す）
    await a.folder.copyTo(b.folder, (p) => !isHistory(p));
    const s1 = await b.engine.scan();
    assert.ok(s1.record);
    await a.folder.copyTo(b.folder);
    await b.engine.fetch();
    const vs = await b.engine.versions('x.txt');
    assert.equal(vs.length, 2);
    assert.equal(vs[0].file, vs[1].file, '同じ中身の版が 2 つの系列にある');
});

test('記録がチャンクより先に届いたら「保留」にし、揃ったら取り込む', async () => {
    const { a, b } = await twoDevices();
    await a.folder.write('大きい.bin', pseudoRandom(20_000, 5));
    await a.engine.scan();
    await a.folder.writeText('メモ.txt', 'x');
    await a.engine.scan();
    await a.engine.publish();
    // 記録だけ届いた
    await a.folder.copyTo(b.folder, (p) => isRecord(p) || p.endsWith('team.json'));
    const f1 = await b.engine.fetch();
    assert.equal(f1.imported, 0);
    assert.equal(f1.pending.length, 2);
    assert.match(f1.pending[0].reason, /まだ届いていない/);
    assert.equal(f1.pending[1].reason, '前の記録が保留中');
    assert.equal((await b.engine.versions('大きい.bin')).length, 0, '保留の記録は見せない');
    // チャンクの一部だけ届いた
    const chunks = a.folder.allFiles(`${HISTORY_DIR}/chunks`);
    await a.folder.copyTo(b.folder, (p) => chunks.slice(0, Math.floor(chunks.length / 2)).includes(p));
    const f2 = await b.engine.fetch();
    assert.equal(f2.imported, 0);
    // 全部届いた
    await a.folder.copyTo(b.folder);
    const f3 = await b.engine.fetch();
    assert.equal(f3.imported, 2);
    assert.deepEqual(f3.pending, []);
    const v = (await b.engine.versions('大きい.bin'))[0];
    assert.deepEqual(new Uint8Array(await (await b.engine.readVersion(v.file!)).arrayBuffer()), pseudoRandom(20_000, 5));
});

test('壊れたチャンク（ハッシュが合わない）は使わず保留。Drive の競合コピーに正しい中身があればそれを使う', async () => {
    const { a, b } = await twoDevices();
    await a.folder.write('data.bin', pseudoRandom(5000, 9));
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.copyTo(b.folder);
    const chunk = b.folder.allFiles(`${HISTORY_DIR}/chunks`).find((p) => !p.includes('.tmp'))!;
    const good = await b.folder.read(chunk);
    await b.folder.write(chunk, text('壊れた'));
    const f1 = await b.engine.fetch();
    assert.equal(f1.imported, 0);
    assert.equal(f1.pending.length, 1);
    assert.ok(f1.warnings.some((w) => w.includes('壊れたチャンク')));
    // Drive が「<hash> (1)」という競合コピーで正しい中身を置いた
    await b.folder.write(`${chunk} (1)`, good);
    const f2 = await b.engine.fetch();
    assert.equal(f2.imported, 1);
});

test('記録のファイルが書きかけ・壊れている・競合コピーがある', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.copyTo(b.folder);
    const rec = b.folder.allFiles().find(isRecord)!;
    const bytes = await b.folder.read(rec);
    // 同じ中身の競合コピーは黙って無視、違う中身なら警告
    await b.folder.write(rec.replace('.json', ' (1).json'), bytes);
    await b.folder.write(rec.replace('.json', ' (2).json'), text('{}'));
    // 一時名は見ない
    await b.folder.write(rec.replace(/[^/]+$/, '.tmp-abc.part'), text('{'));
    // 書きかけ（名前のハッシュと合わない）
    await b.folder.write(rec, bytes.slice(0, 10));
    const f1 = await b.engine.fetch();
    assert.equal(f1.imported, 0);
    assert.equal(f1.discarded.length, 1);
    assert.equal(f1.warnings.filter((w) => w.includes('中身の違う重複')).length, 1);
    await b.folder.write(rec, bytes);
    const f2 = await b.engine.fetch();
    assert.equal(f2.imported, 1);
});

test('他の端末の log に置かれた、端末 ID の合わない記録や危ないパスの記録は取り込まない', async () => {
    const { a, b } = await twoDevices();
    const dev = (await a.engine.device()).id;
    const evil = { format: 1, type: 'vereve.snapshot', device: dev, author: 'x', seq: 1, parent: null, time: '2026-12-15T00:00:00Z', reason: 'save', changes: [{ op: 'delete', path: '../outside' }] };
    const bytes = text(JSON.stringify(evil));
    const h = await sha256(bytes);
    await b.folder.write(`${HISTORY_DIR}/log/${dev}/00000001-${h}.json`, bytes);
    const f = await b.engine.fetch();
    assert.equal(f.imported, 0);
    assert.equal(f.discarded.length, 1);
});

test('チームの目印が違う・形式が新しい・目印が無いときは、書き込みと取り込みを断る', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    // 別のチームのフォルダを選んだ
    const other = await makeDevice('Cさん');
    await other.engine.createTeam('別チーム');
    const team = await other.folder.read(`${HISTORY_DIR}/team.json`);
    await a.folder.write(`${HISTORY_DIR}/team.json`, team);
    assert.equal(await codeOf(a.engine.publish()), 'team-mismatch');
    assert.equal(await codeOf(a.engine.fetch()), 'team-mismatch');
    assert.equal((await a.engine.teamStatus()).state, 'mismatch');
    assert.ok(!a.folder.allFiles().some(isRecord), '何も書いていない');
    // 新しい形式
    const t = JSON.parse(new TextDecoder().decode(await b.folder.read(`${HISTORY_DIR}/team.json`)));
    t.format = 99;
    await b.folder.writeText(`${HISTORY_DIR}/team.json`, JSON.stringify(t));
    assert.equal(await codeOf(b.engine.publish()), 'format-unsupported');
    assert.equal((await b.engine.teamStatus()).state, 'unsupported');
    // 目印が消えた（履歴フォルダごと）
    await b.folder.remove(HISTORY_DIR, true);
    assert.equal(await codeOf(b.engine.publish()), 'folder-missing');
    // 既に目印があるのに作ろうとした
    assert.equal(await codeOf(other.engine.createTeam('もう一つ')), 'team-exists');
});

test('別のチームに入り直すと、新しいチームでは全部が未共有になる（記録は消えない）', async () => {
    const a = await makeDevice('Aさん');
    await a.engine.createTeam('T1');
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    assert.equal(await a.engine.unpublishedCount(), 0);
    const c = await makeDevice('Cさん');
    await c.engine.createTeam('T2');
    await a.folder.write(`${HISTORY_DIR}/team.json`, await c.folder.read(`${HISTORY_DIR}/team.json`));
    await a.engine.joinTeam();
    assert.equal(await a.engine.unpublishedCount(), 1);
});

test('2 台が同時に共有に出しても、互いの記録を壊さない（同じチャンクは同じ名前）', async () => {
    const { a, b } = await twoDevices();
    // 同じ文書を、2 人が別々に同じ中身と違う中身で保存
    await a.folder.writeText('共通.txt', '同じ');
    await b.folder.writeText('共通.txt', '同じ');
    await a.folder.writeText('a.txt', 'A だけ');
    await b.folder.writeText('b.txt', 'B だけ');
    await a.engine.scan();
    await b.engine.scan();
    // 交互に進める: 両方が自分のフォルダ（同期前）に書き、その後 Drive が両方向に運ぶ
    await Promise.all([a.engine.publish(), b.engine.publish()]);
    await a.folder.copyTo(b.folder, isHistory);
    await b.folder.copyTo(a.folder, isHistory);
    const fa = await a.engine.fetch();
    const fb = await b.engine.fetch();
    assert.equal(fa.imported, 1);
    assert.equal(fb.imported, 1);
    // 分岐は統合しない: 共通.txt は 2 つの系列に 1 つずつ
    const vs = await a.engine.versions('共通.txt');
    assert.deepEqual(vs.map((v) => v.author).sort(), ['Aさん', 'Bさん']);
    assert.equal(vs[0].file, vs[1].file);
    // 各端末は自分の log 以外を書いていない（不変条件 I2）
    const logsA = new Set(a.folder.allFiles(`${HISTORY_DIR}/log`).map((p) => p.split('/')[2]));
    assert.equal(logsA.size, 2);
});

test('端末 ID が重なっている（プロフィールの複製）と、共有に出すのを断る。ID を作り直すと出せる', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    // B が A と同じ端末 ID を持ってしまった
    b.meta.kv.set('device', { ...(await a.engine.device()), name: 'Bさん' });
    await a.folder.copyTo(b.folder, isHistory);
    await b.folder.writeText('y.txt', '2');
    await b.engine.scan();
    assert.equal(await codeOf(b.engine.publish()), 'device-conflict');
    await b.engine.resetDeviceId();
    await b.folder.writeText('y.txt', '3');
    await b.engine.scan();
    assert.equal(await codeOf(b.engine.publish()), 'ok');
});

test('共有に出す途中で失敗しても、記録はチャンクより先に見えない。やり直すと続きから出せる', async () => {
    const { a } = await twoDevices();
    await a.folder.write('a.bin', pseudoRandom(8000, 1));
    await a.engine.scan();
    let n = 0;
    a.folder.beforeWrite = (p) => { if (p.includes('/chunks/') && ++n === 3) { throw new Error('容量が足りない'); } };
    await assert.rejects(a.engine.publish());
    assert.ok(!a.folder.allFiles().some(isRecord), 'チャンクが揃うまで記録を書かない（I4）');
    assert.equal(await a.engine.unpublishedCount(), 1);
    a.folder.beforeWrite = null;
    assert.equal((await a.engine.publish()).published, 1);
});

test('大きいファイル: チャンクの境目をまたぐ編集で、書く量が少ない', async () => {
    const { a } = await twoDevices();
    const big = pseudoRandom(200_000, 4);
    await a.folder.write('big.bin', big);
    await a.engine.scan();
    const p1 = await a.engine.publish();
    const edited = big.slice();
    edited[100_000] ^= 0xff;
    await a.folder.write('big.bin', edited);
    await a.engine.scan();
    const p2 = await a.engine.publish();
    assert.ok(p2.chunksWritten < p1.chunksWritten / 10, `${p2.chunksWritten} vs ${p1.chunksWritten}`);
    const v = (await a.engine.versions('big.bin'))[0];
    assert.deepEqual(new Uint8Array(await (await a.engine.readVersion(v.file!)).arrayBuffer()), edited);
});

test('復元: 前の版に戻し、戻したことも記録し、取り消せる。他の人の版にも戻せる', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('報告書.txt', 'v1');
    await a.engine.scan();
    await a.folder.writeText('報告書.txt', 'v2');
    await a.engine.scan();
    // まだ記録していない編集がある状態で戻す → 先に今の状態を記録する
    await a.folder.writeText('報告書.txt', 'v3（未記録）');
    const v1 = (await a.engine.versions('報告書.txt')).find((v) => v.seq === 1)!;
    const r = await a.engine.restore('報告書.txt', v1.file!, v1.record);
    assert.equal(await a.folder.readText('報告書.txt'), 'v1');
    const vs = await a.engine.versions('報告書.txt');
    assert.equal(vs.length, 4, 'v1・v2・v3（戻す前に記録）・戻した記録');
    assert.equal(vs[0].reason, 'restore');
    assert.equal(vs[0].restoredFrom?.file, v1.file);
    assert.equal(await blobText(await a.engine.readVersion(r.previous!)), 'v3（未記録）');
    // 戻したあとの確認では、新しい記録を作らない
    assert.equal((await a.engine.scan()).record, null);
    // 取り消し
    await a.engine.restore('報告書.txt', r.previous, null);
    assert.equal(await a.folder.readText('報告書.txt'), 'v3（未記録）');

    // B は A の版に戻せる
    await a.engine.publish();
    await a.folder.copyTo(b.folder, isHistory);
    await b.engine.fetch();
    const av1 = (await b.engine.versions('報告書.txt')).find((v) => v.seq === 1 && !v.own)!;
    await b.engine.restore('報告書.txt', av1.file!, av1.record);
    assert.equal(await b.folder.readText('報告書.txt'), 'v1');
    assert.equal(await b.engine.unpublishedCount(), 1);
});

test('復元: 消したファイルを戻す。元々無かったファイルの取り消しは消すこと', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('d/x.txt', '中身');
    await a.folder.writeText('残す.txt', '別のファイル'); // フォルダが空に見えると削除を記録しない（別の試験）ので、1 つ残す
    await a.engine.scan();
    await a.folder.remove('d/x.txt');
    await a.engine.scan();
    const v = (await a.engine.versions('d/x.txt')).find((x) => x.op === 'put')!;
    const r = await a.engine.restore('d/x.txt', v.file!, v.record);
    assert.equal(r.previous, null);
    assert.equal(await a.folder.readText('d/x.txt'), '中身');
    await a.engine.restore('d/x.txt', null, null);
    assert.equal(await a.folder.stat('d/x.txt'), null);
});

test('復元: この PC に中身が揃っていない版は、フォルダに触らずに断る', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    const v = (await a.engine.versions('x.txt'))[0];
    await a.local.remove('chunks', true);
    assert.equal(await codeOf(a.engine.restore('x.txt', v.file!, v.record)), 'corrupt');
    assert.equal(await a.folder.readText('x.txt'), '1');
});

test('他の人が消したファイルを Drive が消しても、自分の削除として記録しない', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.copyTo(b.folder);
    await b.engine.fetch();
    await b.engine.scan();
    await a.folder.remove('x.txt');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.copyTo(b.folder, isHistory);
    await b.engine.fetch();
    await b.folder.remove('x.txt'); // Drive が削除を運んだ
    const s = await b.engine.scan();
    assert.equal(s.record, null);
    assert.equal(await b.engine.unpublishedCount(), 0);
});

test('記録の書き込みが途中で失敗しても（Service Worker が止まった等）、同じ変更を 2 回記録しない', async () => {
    const a = await makeDevice('Aさん');
    await a.folder.writeText('x.txt', '1');
    a.meta.beforeCommit = () => { throw new Error('止まった'); };
    await assert.rejects(a.engine.scan());
    a.meta.beforeCommit = null;
    const r = await a.engine.scan();
    assert.ok(r.record);
    assert.equal((await a.engine.versions('x.txt')).length, 1);
});

test('書き出し: 共有フォルダと同じ並びで、全部の版を書き出す', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.copyTo(b.folder, isHistory);
    await b.engine.fetch();
    await b.folder.writeText('y.txt', '2');
    await b.engine.scan();
    const out = new MemVfs();
    const r = await b.engine.exportTo(out);
    assert.equal(r.records, 2);
    assert.equal(out.allFiles().filter((p) => /^log\/[0-9a-f]{32}\/\d{8}-[0-9a-f]{64}\.json$/.test(p)).length, 2);
    assert.ok(out.allFiles().includes('vereve-export.json'));
    await b.engine.clearLocal();
    assert.equal((await b.engine.files()).length, 0);
    assert.deepEqual(b.local.allFiles(), []);
});

test('チームの目印の競合コピー（同時に 2 人がチームを作った）を知らせる', async () => {
    const a = await makeDevice('Aさん');
    await a.engine.createTeam('T1');
    const c = await makeDevice('Cさん');
    await c.engine.createTeam('T2');
    await a.folder.write(`${HISTORY_DIR}/team (1).json`, await c.folder.read(`${HISTORY_DIR}/team.json`));
    const st = await a.engine.teamStatus();
    assert.equal(st.state, 'match');
    assert.equal(st.warnings.length, 1);
});

test('書き込みの確かめ: 書けないフォルダなら not-writable', async () => {
    const a = await makeDevice('Aさん');
    await a.engine.checkWritable();
    assert.deepEqual(a.folder.allFiles(), [], '確かめのファイルは消す');
    a.folder.beforeWrite = () => { throw new Error('権限なし'); };
    assert.equal(await codeOf(a.engine.checkWritable()), 'not-writable');
});

test('ファイルの一覧: 系列の数と最後に変えた人', async () => {
    const { a, b } = await twoDevices();
    await a.folder.writeText('x.txt', '1');
    await a.engine.scan();
    await a.engine.publish();
    await a.folder.copyTo(b.folder, isHistory);
    await b.engine.fetch();
    await b.folder.writeText('x.txt', '2');
    await b.engine.scan();
    const fs = await b.engine.files();
    assert.equal(fs.length, 1);
    assert.equal(fs[0].devices, 2);
    assert.equal(fs[0].lastAuthor, 'Bさん');
    assert.equal(fs[0].lastOwn, true);
    assert.equal(fs[0].present, true);
});
