/**
 * コマンドの標準出力を、メモリに溜めずにファイルへ流し込む（差分に使う版の中身。extension.ts の writeShadowBlobToFile）。VS Code に依存しない。
 */
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';

/**
 * command の出力を dest に書き、sha256 と大きさを返す。失敗したら undefined。
 * プロセスの終わりとファイルの書き終わりは、どちらが先になるか決まっていない。前は「プロセスが終わってから、ファイルが閉じるのを待つ」
 * 作りで、ファイルが先に閉じると永久に待ち続けた（CI で見つかった。2026-12-29）。両方を最初から待つ
 */
export async function writeCommandOutput(command: string, args: readonly string[], cwd: string, dest: string): Promise<{ sha256: string; size: number } | undefined> {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = new Promise<number | null>((resolve) => {
        child.on('error', () => resolve(null));
        child.on('close', (code) => resolve(code));
    });
    const hash = createHash('sha256');
    let size = 0;
    const measure = new Transform({
        transform(chunk: Buffer, _enc, done) { hash.update(chunk); size += chunk.length; done(null, chunk); },
    });
    try {
        const [code] = await Promise.all([exited, pipeline(child.stdout, measure, fs.createWriteStream(dest))]);
        return code === 0 ? { sha256: hash.digest('hex'), size } : undefined;
    } catch {
        child.kill();
        return undefined;
    }
}
