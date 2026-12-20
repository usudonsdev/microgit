/**
 * 動画のコマを <video> と canvas で取り出す（設計 §5.4）。
 * Blob の URL を <video muted> に入れ、currentTime を変えて seeked を待ち、canvas に描いて画素を読む。
 * 読める形はブラウザによる（Chrome は H.264・VP8/9・AV1。HEVC・ProRes は多くの PC で読めない。
 * Chromium の素の作りは H.264 も読めないことがある）。読めないときは投げる（画面は「この形は読めません」と出す）。
 */
import { blockAverage, type OpenedVideo, type VideoOpener } from '../core/video.ts';

/** 画素を読む大きさ（ここから 16 × 9 にます目の平均で縮める） */
const READ_W = 64;
const READ_H = 36;
/** 見本の絵の幅（高さは動画の比に合わせる） */
const THUMB_PX = 160;
/** シーク 1 回を待つ上限（ms）。壊れたファイルで止まらないため */
const SEEK_TIMEOUT = 8000;
/** 再生しながら拾うときの速さ。16 倍ではコマの間が 0.27 秒に開き、シークで埋める所が増えた（dev-log 2026-12-19-video） */
const SCAN_RATE = 8;
/** 再生しながら拾うとき、これだけコマが来なければ止まったとみなす（ms。タブが隠れると Chrome は再生を止める） */
const SCAN_STALL = 3000;

function once(v: HTMLVideoElement, ok: string, ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
        const done = (f: () => void) => { clearTimeout(timer); v.removeEventListener(ok, onOk); v.removeEventListener('error', onErr); f(); };
        const onOk = () => done(resolve);
        const onErr = () => done(() => reject(new Error(`動画を読めません（${v.error?.code ?? '?'}）`)));
        const timer = setTimeout(() => done(() => reject(new Error('動画の読み込みが時間内に終わりません'))), ms);
        v.addEventListener(ok, onOk);
        v.addEventListener('error', onErr);
    });
}

export const htmlVideoOpener: VideoOpener = async (bytes, mimeType) => {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType || 'video/mp4' }));
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    const close = () => { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); };
    try {
        const meta = once(v, 'loadeddata', SEEK_TIMEOUT);
        v.src = url;
        await meta;
        let duration = v.duration;
        if (!Number.isFinite(duration)) {
            // MediaRecorder で作った webm は長さを持たない。終わりまでシークすると分かる
            const s = once(v, 'seeked', SEEK_TIMEOUT);
            v.currentTime = 1e9;
            await s;
            duration = v.duration;
        }
        if (!v.videoWidth || !Number.isFinite(duration) || duration <= 0) { throw new Error('映像の入っていないファイルです'); }
        const read = document.createElement('canvas');
        read.width = READ_W;
        read.height = READ_H;
        const rctx = read.getContext('2d', { willReadFrequently: true })!;
        const seek = async (t: number) => {
            if (Math.abs(v.currentTime - t) < 1e-3 && v.readyState >= 2) { return; }
            const s = once(v, 'seeked', SEEK_TIMEOUT);
            v.currentTime = t;
            await s;
        };
        const grab = () => {
            rctx.drawImage(v, 0, 0, READ_W, READ_H);
            return blockAverage(rctx.getImageData(0, 0, READ_W, READ_H).data, READ_W, READ_H);
        };
        type FrameCb = (now: number, meta: { mediaTime: number }) => void;
        const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: FrameCb) => number }).requestVideoFrameCallback?.bind(v);
        const opened: OpenedVideo = {
            duration, width: v.videoWidth, height: v.videoHeight,
            async frame(t) {
                await seek(t);
                return grab();
            },
            scanSeconds: duration / SCAN_RATE,
            async scan(onFrame) {
                if (!rvfc || document.hidden) { return false; }
                await seek(0);
                return new Promise<boolean>((resolve) => {
                    let last = performance.now();
                    let over = false;
                    const finish = (ok: boolean) => {
                        if (over) { return; }
                        over = true;
                        clearInterval(watch);
                        v.removeEventListener('ended', onEnd);
                        v.pause();
                        v.playbackRate = 1;
                        resolve(ok);
                    };
                    const onEnd = () => finish(true);
                    const cb: FrameCb = (_now, meta) => {
                        if (over) { return; }
                        last = performance.now();
                        onFrame(meta.mediaTime, grab());
                        rvfc(cb);
                    };
                    const watch = setInterval(() => { if (performance.now() - last > SCAN_STALL) { finish(false); } }, 500);
                    v.addEventListener('ended', onEnd);
                    rvfc(cb);
                    v.playbackRate = SCAN_RATE;
                    v.play().catch(() => finish(false));
                });
            },
            async thumb(t) {
                await seek(t);
                const c = document.createElement('canvas');
                c.width = THUMB_PX;
                c.height = Math.max(1, Math.round((THUMB_PX * v.videoHeight) / v.videoWidth));
                c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
                return c.toDataURL('image/jpeg', 0.75);
            },
            close,
        };
        return opened;
    } catch (e) {
        close();
        throw e;
    }
};
