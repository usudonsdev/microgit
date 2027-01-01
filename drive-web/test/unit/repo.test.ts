import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitId, emptyRepo, mergeRepo, orderCommits, parseRepo, isAncestor, validStoredBranchName, type Commit, type Repo } from '../../src/core/repo.ts';
import { layoutGraph } from '../../src/core/layout.ts';

const L = 'a'.repeat(64);
let n = 0;
async function c(repo: Repo, parents: string[], time: string, branch = 'main'): Promise<string> {
    n++;
    const body: Omit<Commit, 'id'> = { parents, branch, kind: 'record', message: `c${n}`, author: 'x', time, manifest: { hash: L, layer: L, length: 1 }, size: 1, sha256: L, added: 0 };
    const id = await commitId(body);
    repo.commits[id] = { id, ...body };
    repo.branches[branch] = id;
    return id;
}
function base(): Repo { const r = emptyRepo('F'); r.layers[L] = { fileId: 'x', headerLength: 20, bytes: 30 }; return r; }
const copy = (r: Repo): any => JSON.parse(JSON.stringify(r));

test('mergeRepo: 進んだほうのブランチを取る', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    const b: Repo = copy(a);
    const c2 = await c(b, [c1], '2026-12-02T00:00:00Z');
    const m = mergeRepo(a, b);
    assert.equal(m.repo.branches.main, c2);
    assert.equal(m.renamed.length, 0);
    assert.equal(mergeRepo(b, a).repo.branches.main, c2);
});

test('mergeRepo: 同時に積んだら、新しいほうを残し、もう片方を別の名前で残す（消さない）', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    const b: Repo = copy(a);
    const ca = await c(a, [c1], '2026-12-02T00:00:00Z');
    const cb = await c(b, [c1], '2026-12-03T00:00:00Z');
    const m = mergeRepo(a, b);
    assert.equal(m.repo.branches.main, cb);
    assert.equal(m.renamed.length, 1);
    assert.equal(m.repo.branches[m.renamed[0].movedTo], ca);
    assert.ok(Object.hasOwn(m.repo.commits, ca) && Object.hasOwn(m.repo.commits, cb));
});

test('parseRepo: 親の無いコミット・別のファイル・層の無いコミット・使えないブランチ名を拒む', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    await assert.doesNotReject(parseRepo(JSON.stringify(a), 'F'));
    await assert.rejects(parseRepo(JSON.stringify(a), 'G'));
    const b = copy(a);
    b.commits[c1].parents = ['f'.repeat(64)];
    await assert.rejects(parseRepo(JSON.stringify(b), 'F'));
    const d = copy(a);
    d.layers = {};
    await assert.rejects(parseRepo(JSON.stringify(d), 'F'));
    const e = copy(a);
    e.branches['a~b'] = c1;
    await assert.rejects(parseRepo(JSON.stringify(e), 'F'));
});

test('parseRepo: 同じ ID のまま中身を差し替えたコミットを拒む', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    for (const tamper of [
        (x: any) => { x.sha256 = 'b'.repeat(64); },
        (x: any) => { x.message = '差し替え'; },
        (x: any) => { x.manifest.length = 2; },
        (x: any) => { x.parents = [c1]; },
    ]) {
        const t = copy(a);
        tamper(t.commits[c1]);
        await assert.rejects(parseRepo(JSON.stringify(t), 'F'), /ID と合いません|親/);
    }
});

test('parseRepo: プロトタイプの名前（constructor・__proto__ など）を ID やブランチ名として通さない', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    // 親に constructor: `in` で調べると Object.prototype にあるので通ってしまう
    const p = copy(a);
    p.commits[c1].parents = ['constructor'];
    await assert.rejects(parseRepo(JSON.stringify(p), 'F'));
    const br = copy(a);
    br.branches.x = 'toString';
    await assert.rejects(parseRepo(JSON.stringify(br), 'F'));
    const ly = copy(a);
    ly.commits[c1].manifest.layer = 'hasOwnProperty';
    await assert.rejects(parseRepo(JSON.stringify(ly), 'F'));
    // JSON の __proto__ は自分の欄になる。表がプロトタイプを持たないので、汚染されない
    const text = JSON.stringify(a).replace('"branches":{', '"branches":{"__proto__":"' + c1 + '",');
    const r = await parseRepo(text, 'F');
    assert.equal(Object.getPrototypeOf(r.branches), null);
    assert.equal(({} as any).main, undefined);
    // 型の違う欄
    const ty = copy(a);
    ty.commits[c1].size = '1';
    await assert.rejects(parseRepo(JSON.stringify(ty), 'F'));
});

test('parseRepo: 食い違いで別の名前に移したブランチ（名前~短い ID）は読める', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    const b: Repo = copy(a);
    const ca = await c(a, [c1], '2026-12-02T00:00:00Z');
    await c(b, [c1], '2026-12-03T00:00:00Z');
    const m = mergeRepo(a, b);
    const r = await parseRepo(JSON.stringify(m.repo), 'F');
    assert.equal(r.branches[m.renamed[0].movedTo], ca);
    assert.ok(validStoredBranchName('main~abcdef0~1234567-2'));
    assert.ok(!validStoredBranchName('~abcdef0'));
});

test('orderCommits: 子が親より先（時計が狂っていても）', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-05T00:00:00Z');
    const c2 = await c(a, [c1], '2026-12-01T00:00:00Z');
    const o = orderCommits(a).map((x) => x.id);
    assert.deepEqual(o, [c2, c1]);
    assert.ok(isAncestor(a, c1, c2));
});

test('layoutGraph: 分かれて採用で合流する図', async () => {
    const a = base();
    const c1 = await c(a, [], '2026-12-01T00:00:00Z');
    const c2 = await c(a, [c1], '2026-12-02T00:00:00Z');
    const b1 = await c(a, [c1], '2026-12-03T00:00:00Z', 'b');
    const c3 = await c(a, [c2, b1], '2026-12-04T00:00:00Z');
    const lay = layoutGraph(orderCommits(a));
    const col = (id: string) => lay.nodes.find((x) => x.id === id)!.col;
    assert.equal(col(c3), 0);
    assert.equal(col(c2), 0);
    assert.equal(col(b1), 1);
    assert.equal(col(c1), 0);
    assert.equal(lay.width, 2);
    assert.equal(lay.edges.length, 4);
});
