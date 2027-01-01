import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitZip, writeStoredZip, inflateSegment, DIRECTORY_NAME } from '../../src/core/zip.ts';
import { buildLayer, decompose, diffManifests, indexManifest, materialize, parseLayerHeader, parseManifest, type ObjectIndex, type ObjectReader } from '../../src/core/layers.ts';
import { sha256Hex } from '../../src/core/hash.ts';
import { budgetSheets, makeXlsx, pseudoImage } from '../../src/demo/seed.ts';

const IMG = pseudoImage(2 * 1024 * 1024, 7);

/** 層をメモリに置いて読む口 */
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
    return { layers, reader };
}

test('ZIP を部品の区間に分け、つなぐと元に戻る', () => {
    const z = makeXlsx(budgetSheets(0), IMG);
    const segs = splitZip(z)!;
    assert.ok(segs);
    assert.equal(segs[segs.length - 1].name, DIRECTORY_NAME);
    let n = 0;
    for (const s of segs) { assert.equal(s.start, n); n = s.end; }
    assert.equal(n, z.length);
    assert.ok(segs.some((s) => s.name === 'xl/worksheets/sheet2.xml'));
});

test('ZIP でないもの・壊れた ZIP は null（全体を 1 部品にする）', () => {
    assert.equal(splitZip(new Uint8Array(100)), null);
    const z = makeXlsx(budgetSheets(0), new Uint8Array(10));
    const broken = z.slice(0, z.length - 5);
    assert.equal(splitZip(broken), null);
});

test('deflate の部品も展開できる', async () => {
    const data = new TextEncoder().encode('こんにちは'.repeat(100));
    const cs = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const comp = new Uint8Array(await new Response(cs).arrayBuffer());
    const out = await inflateSegment(comp, { method: 8, dataStart: 0, compressedSize: comp.length });
    assert.deepEqual(out, data);
});

test('層: 1 シートだけ変えた版は、変わったシートと目次と目録だけを層に入れる', async () => {
    const { layers, reader } = store();
    const idx: ObjectIndex = new Map();
    // 外注費の金額だけを変えた版（新しい文字は無いので、文字の表は変わらない）
    const v0 = makeXlsx(budgetSheets(1), IMG);
    const l0 = await buildLayer(await decompose(v0), idx);
    layers.set(l0.layerId!, l0.bytes!);
    indexManifest(l0.manifest, idx, { hash: l0.manifestHash, layer: l0.layerId!, length: l0.manifestLength });
    assert.ok(l0.newBytes > IMG.length, '最初の層は全部入る');

    const v1 = makeXlsx(budgetSheets(2), IMG);
    const l1 = await buildLayer(await decompose(v1), idx);
    layers.set(l1.layerId!, l1.bytes!);
    assert.ok(l1.newBytes < 10_000, `2 つ目の層は小さい（${l1.newBytes} バイト）`);
    assert.ok(l1.bytes!.length < 20_000);

    // 組み立てるとバイト単位で同じ
    const m1 = await parseManifest(await reader.get(l1.manifestHash, l1.layerId!, l1.manifestLength), l1.layerId!);
    assert.deepEqual(await materialize(m1, reader), v1);
    const m0 = await parseManifest(await reader.get(l0.manifestHash, l0.layerId!, l0.manifestLength), l0.layerId!);
    assert.deepEqual(await materialize(m0, reader), v0);

    const d = diffManifests(m0, m1);
    const changed = d.filter((x) => x.state === 'changed').map((x) => x.name).sort();
    assert.deepEqual(changed, [DIRECTORY_NAME, 'xl/worksheets/sheet2.xml']);
    assert.equal(d.find((x) => x.name === 'xl/media/image1.png')!.state, 'same');
});

/** 全部の部品のローカルヘッダーに更新時刻を書く（LibreOffice などが保存のたびにするのと同じ）。odd の部品だけ別の時刻 */
function stamp(zip: Uint8Array, t: number, odd?: string): Uint8Array {
    const out = zip.slice();
    for (const s of splitZip(out)!) {
        if (s.method < 0) { continue; }
        const v = s.name === odd ? t + 1 : t;
        new DataView(out.buffer, out.byteOffset + s.start + 10, 4).setUint32(0, v, true);
    }
    return out;
}

test('層: 保存の時刻だけが違う部品は「同じ」で、層にも入らない。組み立てると時刻まで元どおり', async () => {
    const { layers, reader } = store();
    const idx: ObjectIndex = new Map();
    const v0 = stamp(makeXlsx(budgetSheets(1), IMG), 0x5d921234);
    const l0 = await buildLayer(await decompose(v0), idx);
    layers.set(l0.layerId!, l0.bytes!);
    indexManifest(l0.manifest, idx, { hash: l0.manifestHash, layer: l0.layerId!, length: l0.manifestLength });
    // 次の保存: 全部の部品の時刻が変わる（画像の部品だけさらに別の時刻）
    const v1 = stamp(makeXlsx(budgetSheets(2), IMG), 0x5d925678, 'xl/media/image1.png');
    const l1 = await buildLayer(await decompose(v1), idx);
    layers.set(l1.layerId!, l1.bytes!);
    assert.ok(l1.newBytes < 10_000, `時刻だけ違う部品は層に入らない（${l1.newBytes} バイト）`);
    assert.equal(l1.manifest.zipTime, 0x5d925678);
    const m1 = await parseManifest(await reader.get(l1.manifestHash, l1.layerId!, l1.manifestLength), l1.layerId!);
    assert.equal(m1.segments.find((x) => x.name === 'xl/media/image1.png')!.time, 0x5d925679);
    assert.deepEqual(await materialize(m1, reader), v1);
    const m0 = await parseManifest(await reader.get(l0.manifestHash, l0.layerId!, l0.manifestLength), l0.layerId!);
    assert.deepEqual(await materialize(m0, reader), v0);
    const changed = diffManifests(m0, m1).filter((x) => x.state === 'changed').map((x) => x.name).sort();
    assert.deepEqual(changed, [DIRECTORY_NAME, 'xl/worksheets/sheet2.xml']);
    // 壊れた時刻の欄は読まない
    const bad = JSON.parse(new TextDecoder().decode(await reader.get(l1.manifestHash, l1.layerId!, l1.manifestLength)));
    bad.zipTime = -1;
    await assert.rejects(parseManifest(new TextEncoder().encode(JSON.stringify(bad)), l1.layerId!), /時刻/);
});

test('層: 部品が消えると removed（whiteout）', async () => {
    const idx: ObjectIndex = new Map();
    const a = await buildLayer(await decompose(makeXlsx(budgetSheets(0), IMG)), idx);
    const s = budgetSheets(0).slice(0, 2);
    const b = await buildLayer(await decompose(makeXlsx(s, IMG)), idx);
    const d = diffManifests(a.manifest, b.manifest);
    assert.ok(d.some((x) => x.name === 'xl/worksheets/sheet3.xml' && x.state === 'removed'));
});

test('ZIP でない大きなファイルは、チャンクで変わったところだけ層に入れる（TranslayFS の考え方）', async () => {
    const { layers, reader } = store();
    const idx: ObjectIndex = new Map();
    const a = pseudoImage(4 * 1024 * 1024, 1);
    const la = await buildLayer(await decompose(a), idx);
    layers.set(la.layerId!, la.bytes!);
    indexManifest(la.manifest, idx);
    const b = a.slice();
    b.set(new TextEncoder().encode('途中を少し書き換えた'), 2 * 1024 * 1024);
    const lb = await buildLayer(await decompose(b), idx);
    layers.set(lb.layerId!, lb.bytes!);
    assert.ok(lb.newBytes < 1024 * 1024, `変わったチャンクだけ（${lb.newBytes} バイト）`);
    const m = await parseManifest(await reader.get(lb.manifestHash, lb.layerId!, lb.manifestLength), lb.layerId!);
    assert.equal(await sha256Hex(await materialize(m, reader)), await sha256Hex(b));
});

test('同じ中身なら新しいチャンクは無い（目録だけの層になる。同じ中身の版は engine が目録ごと使い回す）', async () => {
    const idx: ObjectIndex = new Map();
    const v = makeXlsx(budgetSheets(0), new Uint8Array(10));
    const l = await buildLayer(await decompose(v), idx);
    indexManifest(l.manifest, idx, { hash: l.manifestHash, layer: l.layerId!, length: l.manifestLength });
    const again = await buildLayer(await decompose(v), idx);
    assert.equal(again.newObjects, 0);
    assert.equal(again.newBytes, 0);
});

test('壊れたチャンクは組み立てで止まる', async () => {
    const { layers, reader } = store();
    const idx: ObjectIndex = new Map();
    const l = await buildLayer(await decompose(new TextEncoder().encode('abc')), idx);
    const bad = l.bytes!.slice();
    bad[bad.length - l.manifestLength - 1] ^= 1;
    layers.set(l.layerId!, bad);
    await assert.rejects(materialize(l.manifest, reader));
});
