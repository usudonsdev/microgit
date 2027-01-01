#!/usr/bin/env node
/**
 * scripts/verify-published.mjs を、手元に立てた偽の Marketplace と Open VSX で試す（ストアには触らない）。
 * 使い方: node scripts/test/verify-published.mjs   （ci.yml で流す）
 *
 * 観点: 全 target が一致すれば成功／gzip で返っても展開して比べる／まだ見えない target があれば、時間切れで失敗／
 * 中身が違えば待たずにすぐ失敗／別の版の VSIX は数えない。
 */
import assert from 'assert';
import { execFile } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { gzipSync } from 'zlib';
import { verifyOnce } from '../verify-published.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const run = promisify(execFile);
const sha = (b) => createHash('sha256').update(b).digest('hex');

const vsix = {
    'linux-x64': Buffer.from('PK\x03\x04 linux-x64 body'),
    'win32-x64': Buffer.from('PK\x03\x04 win32-x64 body'),
    universal: Buffer.from('PK\x03\x04 universal body'),
};
const expected = Object.entries(vsix).map(([target, b]) => ({ target, sha256: sha(b) }));

/** state を変えると、ストアの見え方が変わる偽のサーバー */
function fakeStore(state) {
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        if (req.method === 'POST' && u.pathname === '/_apis/public/gallery/extensionquery') {
            const versions = [
                // 別の版は数えない
                { version: '0.9.0', targetPlatform: 'linux-x64', files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source: `${base}/blob/bad` }] },
                ...state.visible.map((t) => ({
                    version: '1.0.0',
                    ...(t === 'universal' ? {} : { targetPlatform: t }),
                    files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source: `${base}/blob/${t}` }],
                })),
            ];
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ results: [{ extensions: [{ versions }] }] }));
            return;
        }
        const m = u.pathname.match(/^\/api\/pub\/ext\/(?:([\w-]+)\/)?1\.0\.0$/);
        if (m) {
            const t = m[1] ?? 'universal';
            if (!state.visible.includes(t)) { res.statusCode = 404; res.end('{"error":"not found"}'); return; }
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ files: { download: `${base}/blob/${t}` } }));
            return;
        }
        const b = u.pathname.match(/^\/blob\/([\w-]+)$/);
        if (b) {
            if (b[1] === 'bad') { res.end('other version'); return; }
            const body = state.tamper === b[1] ? Buffer.from('PK\x03\x04 tampered') : vsix[b[1]];
            res.end(state.gzip ? gzipSync(body) : body);
            return;
        }
        res.statusCode = 404; res.end();
    });
    let base = '';
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        base = `http://127.0.0.1:${server.address().port}`;
        resolve({ server, base });
    }));
}

const state = { visible: Object.keys(vsix), gzip: false, tamper: undefined };
const { server, base } = await fakeStore(state);
const common = { expected, extensionId: 'pub.ext', version: '1.0.0', marketplaceUrl: base, openvsxUrl: base };
try {
    for (const store of ['marketplace', 'openvsx']) {
        state.visible = Object.keys(vsix); state.gzip = false; state.tamper = undefined;
        let r = await verifyOnce({ ...common, store });
        assert.ok(r.every((x) => x.ok), `${store}: 全部一致するはず ${JSON.stringify(r)}`);

        state.gzip = true;
        r = await verifyOnce({ ...common, store });
        assert.ok(r.every((x) => x.ok), `${store}: gzip でも一致するはず`);

        state.gzip = false; state.visible = ['linux-x64'];
        r = await verifyOnce({ ...common, store });
        assert.deepStrictEqual(r.map((x) => x.ok), [true, false, false], `${store}: 見えない target は ok=false`);
        assert.ok(!r.some((x) => x.mismatch));

        state.visible = Object.keys(vsix); state.tamper = 'win32-x64';
        r = await verifyOnce({ ...common, store });
        assert.ok(r.find((x) => x.target === 'win32-x64').mismatch, `${store}: 中身の違いを見つけるはず`);
    }

    // CLI: 中身が違えばすぐ失敗、見えないままなら時間切れで失敗、揃えば成功
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-published-'));
    const json = path.join(dir, 'vsix.json');
    fs.writeFileSync(json, JSON.stringify(expected));
    const cli = (store) => run(process.execPath, [
        path.join(ROOT, 'scripts', 'verify-published.mjs'), '--vsix-json', json, '--store', store,
        '--extension', 'pub.ext', '--version', '1.0.0', '--marketplace-url', base, '--openvsx-url', base,
        '--timeout-min', '0.02', '--interval-sec', '0.2',
    ]);
    state.tamper = undefined; state.visible = Object.keys(vsix);
    await cli('marketplace');
    await cli('openvsx');
    state.tamper = 'universal';
    await assert.rejects(cli('openvsx'), /違う/);
    state.tamper = undefined; state.visible = ['universal'];
    await assert.rejects(cli('marketplace'), /見えなかった/);
    console.log('verify-published: OK');
} finally {
    server.close();
}
