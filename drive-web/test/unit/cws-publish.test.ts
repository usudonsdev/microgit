import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error 型の無い .mjs（リリースの CI の道具）
import { parseArgs, run } from '../../scripts/cws-publish.mjs';

const ITEM = 'abcdefghijklmnopabcdefghijklmnop';
const ENV = { CWS_ITEM_ID: ITEM, CWS_CLIENT_ID: 'c', CWS_CLIENT_SECRET: 's', CWS_REFRESH_TOKEN: 'r' };

function zipFile(): string {
    const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cws-')), 'x.zip');
    fs.writeFileSync(p, 'PK');
    return p;
}

/** 決まった応答を順に返す偽の fetch。呼ばれた URL と method を残す。 */
function fakeFetch(replies: Array<{ status?: number; body: unknown }>) {
    const calls: Array<{ url: string; method: string }> = [];
    const fn = async (url: string, init?: { method?: string }) => {
        calls.push({ url, method: init?.method ?? 'GET' });
        const r = replies.shift();
        if (!r) { throw new Error(`想定外の呼び出し: ${url}`); }
        return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    };
    return { fn, calls };
}

test('ストアへの公開: 引数と秘密の形を確かめる', () => {
    const z = ['--zip', 'a.zip', '--version', '0.1.0'];
    assert.equal(parseArgs(z, ENV).publish, true);
    assert.equal(parseArgs([...z, '--no-publish'], ENV).publish, false);
    assert.throws(() => parseArgs(['--zip', 'a.zip', '--version', 'v0.1.0'], ENV), /版の形/);
    assert.throws(() => parseArgs(z, { ...ENV, CWS_ITEM_ID: 'short' }), /CWS_ITEM_ID/);
    assert.throws(() => parseArgs(z, { ...ENV, CWS_REFRESH_TOKEN: '' }), /CWS_REFRESH_TOKEN/);
    assert.throws(() => parseArgs([...z, '--target', 'all'], ENV), /--target/);
});

test('ストアへの公開: 上げて・版を確かめて・審査に出す', async () => {
    const { fn, calls } = fakeFetch([
        { body: { access_token: 't' } },
        { body: { uploadState: 'SUCCESS' } },
        { body: { crxVersion: '0.1.0' } },
        { body: { status: ['ITEM_PENDING_REVIEW'] } },
    ]);
    const opts = parseArgs(['--zip', zipFile(), '--version', '0.1.0'], ENV);
    const r = await run(opts, ENV, { fetch: fn, log: () => {} });
    assert.deepEqual(r, { uploaded: true, published: true, status: ['ITEM_PENDING_REVIEW'] });
    assert.deepEqual(calls.map((c) => c.method), ['POST', 'PUT', 'GET', 'POST']);
    assert.ok(calls[3]!.url.endsWith(`/items/${ITEM}/publish`));
});

test('ストアへの公開: 失敗・版の食い違いでは審査に出さない', async () => {
    const opts = parseArgs(['--zip', zipFile(), '--version', '0.1.0'], ENV);
    const failed = fakeFetch([
        { body: { access_token: 't' } },
        { body: { uploadState: 'FAILURE', itemError: [{ error_code: 'PKG_INVALID_VERSION_NUMBER', error_detail: '同じ版' }] } },
    ]);
    await assert.rejects(run(opts, ENV, { fetch: failed.fn, log: () => {} }), /PKG_INVALID_VERSION_NUMBER/);

    const other = fakeFetch([
        { body: { access_token: 't' } },
        { body: { uploadState: 'SUCCESS' } },
        { body: { crxVersion: '0.0.9' } },
    ]);
    await assert.rejects(run(opts, ENV, { fetch: other.fn, log: () => {} }), /0\.0\.9/);
    assert.ok(!other.calls.some((c) => c.url.endsWith('/publish')));

    const refused = fakeFetch([
        { body: { access_token: 't' } },
        { body: { uploadState: 'IN_PROGRESS' } },
        { body: { uploadState: 'SUCCESS' } },
        { body: { crxVersion: '0.1.0' } },
        { body: { status: ['ITEM_NOT_UPDATABLE'], statusDetail: ['審査中'] } },
    ]);
    await assert.rejects(run(opts, ENV, { fetch: refused.fn, sleep: async () => {}, log: () => {} }), /ITEM_NOT_UPDATABLE/);

    const http = fakeFetch([{ status: 400, body: { error: 'invalid_grant' } }]);
    await assert.rejects(run(opts, ENV, { fetch: http.fn, log: () => {} }), /HTTP 400/);
});
