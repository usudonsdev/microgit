import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitZip } from '../../src/core/zip.ts';
import {
    buildLayer, decompose, indexManifest, materialize, parseLayerHeader, parseManifest, MAX_MANIFEST_DEPTH,
    type ManifestBase, type ManifestLoader, type ManifestRef, type ObjectIndex, type ObjectReader,
} from '../../src/core/layers.ts';
import { canonicalJson } from '../../src/core/hash.ts';
import { budgetSheets, makeXlsx, pseudoImage } from '../../src/demo/seed.ts';

const IMG = pseudoImage(300 * 1024, 3);

/** 層をメモリに置き、目録をたどって読む口（エンジンの manifestAt と同じ役） */
function store() {
    const layers = new Map<string, Uint8Array>();
    const reader: ObjectReader = {
        async get(hash, layerId) {
            const b = layers.get(layerId)!;
            const h = parseLayerHeader(b);
            const [o, n] = h.objects.get(hash)!;
            return b.slice(h.dataOffset + o, h.dataOffset + o + n);
        },
    };
    const load: ManifestLoader = async (r) => parseManifest(await reader.get(r.hash, r.layer, r.length), r.layer, load);
    return { layers, reader, load };
}

/** 版を順に積む（エンジンと同じく、親の目録を索引にして、その上に目録を重ねる） */
async function stack(files: Uint8Array[]) {
    const s = store();
    const out: { ref: ManifestRef; depth: number }[] = [];
    let base: ManifestBase | undefined;
    for (const f of files) {
        const idx: ObjectIndex = new Map();
        if (base) { indexManifest(base.manifest, idx, base.ref); }
        const b = await buildLayer(await decompose(f), idx, base);
        const layer = b.layerId ?? idx.get(b.manifestHash)![0];
        if (b.layerId) { s.layers.set(b.layerId, b.bytes!); }
        const ref = { hash: b.manifestHash, layer, length: b.manifestLength };
        out.push({ ref, depth: b.manifest.depth ?? 0 });
        base = { manifest: b.manifest, ref };
    }
    return { ...s, out };
}

function stamp(zip: Uint8Array, t: number): Uint8Array {
    const out = zip.slice();
    for (const z of splitZip(out)!) {
        if (z.method >= 0) { new DataView(out.buffer, out.byteOffset + z.start + 10, 4).setUint32(0, t, true); }
    }
    return out;
}

test('目録を重ねる: 変わった部品だけを書き、読むと元をたどって組み立てられる', async () => {
    const files = [0, 1, 2, 3].map((i) => makeXlsx(budgetSheets(i), IMG));
    const { out, reader, load } = await stack(files);
    assert.deepEqual(out.map((o) => o.depth), [0, 1, 2, 3]);
    for (let i = 0; i < files.length; i++) {
        const m = await load(out[i].ref);
        assert.deepEqual(await materialize(m, reader), files[i], `${i} 番目の版`);
    }
    // 重ねた目録は丸ごとの目録より小さい（部品の少ない Excel の見本でも半分以下。200 部品の PowerPoint では 1/100。dev-log）
    assert.ok(out[2].ref.length * 2 < out[0].ref.length, `${out[2].ref.length} / ${out[0].ref.length}`);
});

test('目録を重ねる: 保存の時刻が全部変わっても部品は写しになり、時刻は版ごとに元どおり', async () => {
    const files = [stamp(makeXlsx(budgetSheets(1), IMG), 0x5d921234), stamp(makeXlsx(budgetSheets(2), IMG), 0x5d925678)];
    const { out, reader, load } = await stack(files);
    for (let i = 0; i < files.length; i++) {
        assert.deepEqual(await materialize(await load(out[i].ref), reader), files[i]);
    }
    const stored = JSON.parse(new TextDecoder().decode(await reader.get(out[1].ref.hash, out[1].ref.layer, out[1].ref.length)));
    assert.ok(stored.s.some((e: unknown) => Array.isArray(e)), '写しがある');
    assert.equal(stored.zipTime, 0x5d925678);
});

test('目録を重ねる: 大きな部品の一部だけ変えると、チャンクは範囲の写しになる', async () => {
    const big = pseudoImage(3 * 1024 * 1024, 9);
    const edited = big.slice();
    edited.fill(0, 1_500_000, 1_501_000);
    const { out, reader, load } = await stack([big, edited]);
    assert.ok(out[1].ref.length < 600, `目録 ${out[1].ref.length} バイト`);
    assert.deepEqual(await materialize(await load(out[1].ref), reader), edited);
    assert.deepEqual(await materialize(await load(out[0].ref), reader), big);
});

test(`目録を重ねるのは ${MAX_MANIFEST_DEPTH} 段まで。超えたら丸ごと書き、また重ねる`, async () => {
    const files = Array.from({ length: MAX_MANIFEST_DEPTH + 3 }, (_, i) => stamp(makeXlsx(budgetSheets(i % 2), IMG), 0x5d920000 + i));
    const { out, reader, load } = await stack(files);
    const depths = out.map((o) => o.depth);
    assert.equal(Math.max(...depths), MAX_MANIFEST_DEPTH);
    assert.equal(depths[MAX_MANIFEST_DEPTH + 1], 0);
    assert.equal(depths[MAX_MANIFEST_DEPTH + 2], 1);
    assert.deepEqual(await materialize(await load(out[MAX_MANIFEST_DEPTH].ref), reader), files[MAX_MANIFEST_DEPTH]);
});

test('0.1.0 の目録（format 1）も読める', async () => {
    const files = [makeXlsx(budgetSheets(0), IMG)];
    const { out, reader, load } = await stack(files);
    const m = await load(out[0].ref);
    const v1 = { format: 1, kind: m.kind, chunker: m.chunker, size: m.size, sha256: m.sha256, zipTime: m.zipTime, segments: m.segments };
    const back = await parseManifest(new TextEncoder().encode(canonicalJson(v1)), out[0].ref.layer);
    assert.deepEqual(await materialize(back, reader), files[0]);
});

test('壊れた・わざと作った重ねた目録は読まない', async () => {
    const files = [0, 1].map((i) => makeXlsx(budgetSheets(i), IMG));
    const { out, reader, load } = await stack(files);
    const raw = JSON.parse(new TextDecoder().decode(await reader.get(out[1].ref.hash, out[1].ref.layer, out[1].ref.length)));
    const tryWith = (f: (j: any) => void) => {
        const j = structuredClone(raw);
        f(j);
        return parseManifest(new TextEncoder().encode(JSON.stringify(j)), out[1].ref.layer, load);
    };
    await assert.rejects(tryWith((j) => { j.depth = 5; }), /段の数/);
    await assert.rejects(tryWith((j) => { j.depth = MAX_MANIFEST_DEPTH + 1; }), /段の数/);
    await assert.rejects(tryWith((j) => { const e = j.s.find(Array.isArray); e[1] = 10_000; }), /写し/);
    await assert.rejects(tryWith((j) => { j.base[1] = 99; }), /層の番号/);
    await assert.rejects(tryWith((j) => { j.L.push('constructor'); }), /層の表/);
    await assert.rejects(tryWith((j) => { j.T = [[0, -1]]; }), /時刻/);
    await assert.rejects(tryWith((j) => { j.s.push({ n: 'x', z: 1, h: 'zz', l: 0 }); }), /部品/);
    // 元を読む口が無ければ読まない（黙って一部だけの目録にしない）
    await assert.rejects(parseManifest(new TextEncoder().encode(JSON.stringify(raw)), out[1].ref.layer), /元を読む口/);
    // たどる段の残りが 0 なら、元を読まずに止める
    await assert.rejects(parseManifest(new TextEncoder().encode(JSON.stringify(raw)), out[1].ref.layer, load, 0), /多すぎる/);
});
