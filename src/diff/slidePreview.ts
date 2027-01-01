/**
 * スライドの差分を、スライドの形（図形を実際の位置に置いた小さな絵）で見せるためのデータの型と、文字の大きさの読み方。
 * 本物の描画ではない：図形の位置・文字・単色の塗り・画像だけ。影・線の種類・テーマの模様などは出ない。
 */
import { ZipReader } from './zip';
import { decodePng, isPng, pngDataUri } from './png';
import { downscale } from './image';

/** そのまま渡してよい画像の大きさ。これより大きい PNG は縮め、大きい JPEG は出さない */
const RAW_MAX = 300 * 1024;
const THUMB = 320;

/** スライドの中の画像を、画面に出せる data: の形にする。budget は 1 つの差分で使ってよい残りのバイト数 */
export function mediaUri(zip: ZipReader, part: string, budget: { bytes: number }, maxPixels: number): string | undefined {
    const e = zip.entries.get(part);
    if (!e || e.uncompressedSize > 20 * 1024 * 1024 || budget.bytes <= 0) { return undefined; }
    let uri: string | undefined;
    try {
        const b = zip.read(part)!;
        if (isPng(b)) {
            uri = b.length <= RAW_MAX ? `data:image/png;base64,${b.toString('base64')}` : pngDataUri(downscale(decodePng(b, Math.min(maxPixels, 40_000_000)), THUMB, THUMB));
        } else if (b.length <= RAW_MAX && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
            uri = `data:image/jpeg;base64,${b.toString('base64')}`;
        }
    } catch { return undefined; } // 読めない画像は、枠だけ出す
    if (!uri || uri.length > budget.bytes) { return undefined; }
    budget.bytes -= uri.length;
    return uri;
}
