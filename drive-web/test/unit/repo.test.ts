import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyRepo, mergeRepo, orderCommits, parseRepo, isAncestor, type Commit, type Repo } from '../../src/core/repo.ts';
import { layoutGraph } from '../../src/core/layout.ts';

const L = 'a'.repeat(64);
let n = 0;
function c(repo: Repo, parents: string[], time: string, branch = 'main'): string {
    n++;
    const id = n.toString(16).padStart(64, '0');
    const commit: Commit = { id, parents, branch, kind: 'record', message: `c${n}`, author: 'x', time, manifest: { hash: L, layer: L, length: 1 }, size: 1, sha256: L, added: 0 };
    repo.commits[id] = commit;
    repo.branches[branch] = id;
    return id;
}
function base(): Repo { const r = emptyRepo('F'); r.layers[L] = { fileId: 'x', headerLength: 20, bytes: 30 }; return r; }

test('mergeRepo: 進んだほうのブランチを取る', () => {
    const a = base();
    const c1 = c(a, [], '2026-12-01T00:00:00Z');
    const b: Repo = JSON.parse(JSON.stringify(a));
    const c2 = c(b, [c1], '2026-12-02T00:00:00Z');
    const m = mergeRepo(a, b);
    assert.equal(m.repo.branches.main, c2);
    assert.equal(m.renamed.length, 0);
    assert.equal(mergeRepo(b, a).repo.branches.main, c2);
});

test('mergeRepo: 同時に積んだら、新しいほうを残し、もう片方を別の名前で残す（消さない）', () => {
    const a = base();
    const c1 = c(a, [], '2026-12-01T00:00:00Z');
    const b: Repo = JSON.parse(JSON.stringify(a));
    const ca = c(a, [c1], '2026-12-02T00:00:00Z');
    const cb = c(b, [c1], '2026-12-03T00:00:00Z');
    const m = mergeRepo(a, b);
    assert.equal(m.repo.branches.main, cb);
    assert.equal(m.renamed.length, 1);
    assert.equal(m.repo.branches[m.renamed[0].movedTo], ca);
    assert.ok(ca in m.repo.commits && cb in m.repo.commits);
});

test('parseRepo: 親の無いコミット・別のファイル・層の無いコミットを拒む', () => {
    const a = base();
    const c1 = c(a, [], '2026-12-01T00:00:00Z');
    assert.doesNotThrow(() => parseRepo(JSON.stringify(a), 'F'));
    assert.throws(() => parseRepo(JSON.stringify(a), 'G'));
    const b: Repo = JSON.parse(JSON.stringify(a));
    b.commits[c1].parents = ['f'.repeat(64)];
    assert.throws(() => parseRepo(JSON.stringify(b), 'F'));
    const d: Repo = JSON.parse(JSON.stringify(a));
    d.layers = {};
    assert.throws(() => parseRepo(JSON.stringify(d), 'F'));
    const e: Repo = JSON.parse(JSON.stringify(a));
    e.branches['a~b'] = c1;
    assert.throws(() => parseRepo(JSON.stringify(e), 'F'));
});

test('orderCommits: 子が親より先（時計が狂っていても）', () => {
    const a = base();
    const c1 = c(a, [], '2026-12-05T00:00:00Z');
    const c2 = c(a, [c1], '2026-12-01T00:00:00Z');
    const o = orderCommits(a).map((x) => x.id);
    assert.deepEqual(o, [c2, c1]);
    assert.ok(isAncestor(a, c1, c2));
});

test('layoutGraph: 分かれて採用で合流する図', () => {
    const a = base();
    const c1 = c(a, [], '2026-12-01T00:00:00Z');
    const c2 = c(a, [c1], '2026-12-02T00:00:00Z');
    const b1 = c(a, [c1], '2026-12-03T00:00:00Z', 'b');
    const c3 = c(a, [c2, b1], '2026-12-04T00:00:00Z');
    const lay = layoutGraph(orderCommits(a));
    const col = (id: string) => lay.nodes.find((x) => x.id === id)!.col;
    assert.equal(col(c3), 0);
    assert.equal(col(c2), 0);
    assert.equal(col(b1), 1);
    assert.equal(col(c1), 0);
    assert.equal(lay.width, 2);
    assert.equal(lay.edges.length, 4);
});
