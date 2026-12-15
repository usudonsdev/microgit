/** 単体テストの道具: 端末（Engine＋ローカルの置き場＋メタ）を、共有フォルダ（MemVfs）につないで作る */
import { Engine, DEFAULT_SETTINGS, type Settings } from '../../src/core/engine.js';
import { MemoryMeta } from '../../src/core/meta.js';
import { MemVfs } from '../../src/core/memvfs.js';

export interface Device {
    engine: Engine;
    folder: MemVfs;
    local: MemVfs;
    meta: MemoryMeta;
    settings: Settings;
}

let clock = Date.parse('2026-12-15T00:00:00Z');

export async function makeDevice(name: string, folder = new MemVfs(), settings: Partial<Settings> = {}): Promise<Device> {
    const local = new MemVfs();
    const meta = new MemoryMeta();
    const s: Settings = { ...DEFAULT_SETTINGS, ...settings };
    // dev.folder を差し替えると、選ぶフォルダを変えたことになる（試験でフォルダを選び直すため）
    const dev = { folder } as Device;
    const engine = new Engine({
        meta, local, folder: async () => dev.folder, settings: async () => s,
        // 記録の時刻が必ず進むように（時刻で並べる画面の試験のため）
        now: () => (clock += 1000),
        chunker: { min: 64, avg: 256, max: 1024 },
    });
    await engine.ensureDevice(name);
    return Object.assign(dev, { engine, local, meta, settings: s });
}

export const text = (s: string) => new TextEncoder().encode(s);
export async function blobText(b: Blob): Promise<string> { return new TextDecoder().decode(new Uint8Array(await b.arrayBuffer())); }

/** 疑似乱数のバイト列（決まった種） */
export function pseudoRandom(n: number, seed = 1): Uint8Array {
    const u = new Uint8Array(n);
    let s = seed >>> 0;
    for (let i = 0; i < n; i++) {
        s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
        u[i] = s & 0xff;
    }
    return u;
}
