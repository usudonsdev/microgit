/**
 * 小さな ZIP の書き手と読み手（依存を増やさないため。Node の zlib だけを使う）。
 * 書き手: 各ファイルを deflate（効かなければ無圧縮）で入れる。日付は固定（同じ中身なら同じ zip になるように）。
 * 読み手: 中央ディレクトリを読み、各ファイルを展開して CRC を確かめる（package.mjs が、出来た zip を読み直して確かめる）。
 */
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
        t[n] = c >>> 0;
    }
    return t;
})();
export function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) { c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); }
    return (c ^ 0xffffffff) >>> 0;
}

// 1980-01-01 00:00（DOS の日付の最小）。ビルドのたびに zip のバイト列が変わらないように固定する
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

/** files: [{ name, data: Buffer }] → Buffer */
export function writeZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name, 'utf8');
        const crc = crc32(f.data);
        let method = 8;
        let body = zlib.deflateRawSync(f.data, { level: 9 });
        if (body.length >= f.data.length) { method = 0; body = f.data; }
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(method, 8);
        lh.writeUInt16LE(DOS_TIME, 10); lh.writeUInt16LE(DOS_DATE, 12); lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
        locals.push(lh, name, body);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(method, 10);
        ch.writeUInt16LE(DOS_TIME, 12); ch.writeUInt16LE(DOS_DATE, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20);
        ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
        centrals.push(ch, name);
        offset += lh.length + name.length + body.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}

/** Buffer → [{ name, data }]。CRC が合わなければ例外 */
export function readZip(buf) {
    const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (endAt < 0) { throw new Error('zip の終わりの印が無い'); }
    const count = buf.readUInt16LE(endAt + 10);
    let p = buf.readUInt32LE(endAt + 16);
    const out = [];
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) { throw new Error('中央ディレクトリが壊れている'); }
        const method = buf.readUInt16LE(p + 10);
        const crc = buf.readUInt32LE(p + 16);
        const csize = buf.readUInt32LE(p + 20);
        const nlen = buf.readUInt16LE(p + 28);
        const xlen = buf.readUInt16LE(p + 30);
        const clen = buf.readUInt16LE(p + 32);
        const lo = buf.readUInt32LE(p + 42);
        const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
        const lnlen = buf.readUInt16LE(lo + 26);
        const lxlen = buf.readUInt16LE(lo + 28);
        const body = buf.subarray(lo + 30 + lnlen + lxlen, lo + 30 + lnlen + lxlen + csize);
        const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
        if (crc32(data) !== crc) { throw new Error(`CRC が合わない: ${name}`); }
        out.push({ name, data });
        p += 46 + nlen + xlen + clen;
    }
    return out;
}
