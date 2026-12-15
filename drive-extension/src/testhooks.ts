/**
 * E2E 試験だけの仕掛け（scripts/build.mjs --test-hooks のときだけ組み込む。ストアの zip には入らない。
 * scripts/package.mjs が「__vereveTest」の文字が無いことを確かめる）。
 *
 * なぜ要るか: フォルダを選ぶ画面（showDirectoryPicker）は自動で操作できない（Playwright では
 * AbortError になる。2026-12-15 に実測）。代わりに OPFS の中のフォルダを「共有フォルダ」として差し込み、
 * 2 つのブラウザのプロフィールの間でその中身を写して、Drive for desktop の同期を真似る。
 */
import { HandleVfs } from './platform/handlevfs.js';
import { loadFolderHandle } from './platform/idbmeta.js';
import { adoptFolder } from './ui/setup.js';

async function sharedVfs(): Promise<HandleVfs> {
    const h = await loadFolderHandle();
    if (!h) { throw new Error('フォルダが無い'); }
    return new HandleVfs(h);
}

function b64(u: Uint8Array): string {
    let s = '';
    for (let i = 0; i < u.length; i++) { s += String.fromCharCode(u[i]); }
    return btoa(s);
}
function unb64(s: string): Uint8Array {
    const b = atob(s);
    const u = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) { u[i] = b.charCodeAt(i); }
    return u;
}

async function walk(v: HandleVfs, dir = ''): Promise<string[]> {
    const out: string[] = [];
    for (const e of (await v.list(dir)) ?? []) {
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (e.kind === 'dir') { out.push(...await walk(v, p)); } else { out.push(p); }
    }
    return out.sort();
}

const api = {
    async useOpfsFolder(name: string): Promise<string> {
        const root = await navigator.storage.getDirectory();
        const base = await root.getDirectoryHandle('vereve-test-shared', { create: true });
        const h = await base.getDirectoryHandle(name, { create: true });
        await adoptFolder(h);
        return h.name;
    },
    async writeText(path: string, text: string): Promise<void> {
        await (await sharedVfs()).write(path, new TextEncoder().encode(text));
    },
    async readText(path: string): Promise<string | null> {
        const v = await sharedVfs();
        if (!(await v.stat(path))) { return null; }
        return new TextDecoder().decode(await v.read(path));
    },
    async remove(path: string): Promise<void> {
        await (await sharedVfs()).remove(path, true);
    },
    async dump(): Promise<{ path: string; b64: string }[]> {
        const v = await sharedVfs();
        const out: { path: string; b64: string }[] = [];
        for (const p of await walk(v)) { out.push({ path: p, b64: b64(await v.read(p)) }); }
        return out;
    },
    async load(files: { path: string; b64: string }[]): Promise<number> {
        const v = await sharedVfs();
        for (const f of files) { await v.write(f.path, unb64(f.b64)); }
        return files.length;
    },
    async list(): Promise<string[]> {
        return walk(await sharedVfs());
    },
};

(globalThis as unknown as { __vereveTest: typeof api }).__vereveTest = api;
