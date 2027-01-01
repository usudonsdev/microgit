/**
 * 履歴の一覧に出す差分の要約の置き場（diffSummaries.ts）の単体テスト。VS Code は使わない。
 * 観点：件名からパスを取り出す。1 件ずつ計算し、保存の処理中は始めない。残した結果は次に開いたとき使う。失敗したものは繰り返さない。
 */
import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { DiffSummaries, savedPathOf, wantsSummary } from '../../diffSummaries';
import { buildDriftCommitMessage, buildMicroCommitMessage } from '../../mainHead';

const until = async (f: () => boolean) => { const end = Date.now() + 3000; while (!f()) { assert.ok(Date.now() < end, '時間切れ'); await new Promise((r) => setTimeout(r, 5)); } };

describe('差分の要約', () => {
    it('保存の記録の件名からパスを取り出す（空白・AI の印つきも）。まとめて記録したものは対象外', () => {
        assert.equal(savedPathOf(buildMicroCommitMessage('資料/売上 at 1月.xlsx', false).split('\n')[0]), '資料/売上 at 1月.xlsx');
        assert.equal(savedPathOf(buildMicroCommitMessage('a.csv', true).split('\n')[0]), 'a.csv');
        assert.equal(savedPathOf(buildDriftCommitMessage(['a.csv', 'b.csv']).split('\n')[0]), undefined);
        assert.ok(wantsSummary('x/A.XLSX'));
        for (const p of ['a.ts', 'a.mp4', '.csv', 'csv']) { assert.ok(!wantsSummary(p), p); }
    });
    it('1 件ずつ計算して残し、保存の処理中は待つ。失敗は繰り返さない', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-sum-'));
        try {
            const file = path.join(dir, 'c', 'summaries.jsonl');
            let busy = true;
            let active = 0;
            let ready = 0;
            const calls: string[] = [];
            const deps = {
                delayMs: 5, busy: () => busy, onReady: () => { ready++; },
                compute: async (r: { hash: string }) => {
                    assert.equal(++active, 1, '同時に 1 件だけ');
                    calls.push(r.hash);
                    await new Promise((x) => setTimeout(x, 5));
                    active--;
                    if (r.hash === 'bad') { throw new Error('x'); }
                    return `要約 ${r.hash}`;
                },
            };
            const s = new DiffSummaries(file, deps);
            const reqs = ['a', 'bad', 'b'].map((hash) => ({ hash, path: 'x.csv' }));
            s.request(reqs);
            await new Promise((r) => setTimeout(r, 40));
            assert.deepEqual(calls, [], '保存の処理中に始めた');
            busy = false;
            await until(() => ready === 1);
            assert.equal(s.get('a'), '要約 a');
            assert.equal(s.get('bad'), undefined);
            s.request(reqs);
            await new Promise((r) => setTimeout(r, 40));
            assert.deepEqual(calls, ['a', 'bad', 'b', 'bad'], '例外は、次の更新で試し直す');
            for (let k = 0; k < 4; k++) { s.request(reqs); await new Promise((r) => setTimeout(r, 40)); }
            assert.equal(calls.filter((c) => c === 'bad').length, 3, '試し直すのは 3 回まで');
            assert.equal(new DiffSummaries(file, { ...deps, version: '2' }).get('b'), undefined, '計算のしかたの版が違えば使わない');
            fs.appendFileSync(file, '\n壊れた行');
            assert.equal(new DiffSummaries(file, deps).get('b'), '要約 b');
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
});
