/**
 * 動画の見本（?demo=video。設計 §5.4）: チームで直してきた 4 つの版の短い動画を、メモリの上の Drive に置く。
 * 動画は scripts/make-demo-video.sh が ffmpeg の作り物で作り、拡張機能に同梱する（static/demo/。合わせて 0.7 MB ほど）。
 * 動画をコードで作るにはエンコーダが要るので、音声の見本（その場で WAV を作る）と違って、ファイルを読む。
 *   版 0: A B C / 版 1: A のあとに D を挟む / 版 2: B を E に差し替える / 版 3: A の頭の 1 秒を切る
 */
import { FakeDrive } from '../core/fakeDrive.ts';
import type { Demo } from './seed.ts';

export const WEBM_MIME = 'video/webm';
export const VIDEO_DEMO_FILES = [0, 1, 2, 3].map((i) => `demo/video-${i}.webm`);

/** 同梱の動画を読む（拡張機能のページから相対の URL で） */
export async function loadVideoClips(base = ''): Promise<Uint8Array[]> {
    return Promise.all(VIDEO_DEMO_FILES.map(async (f) => {
        const r = await fetch(base + f);
        if (!r.ok) { throw new Error(`見本の動画 ${f} を読めません（${r.status}）`); }
        return new Uint8Array(await r.arrayBuffer());
    }));
}

export function seedVideoDemo(clips: Uint8Array[]): Demo {
    const drive = new FakeDrive('あなた');
    const shared = drive.addFolder('チームの共有ドライブ');
    const folder = drive.addFolder('紹介の動画', shared.id);
    const times = ['2026-12-02T11:00:00+09:00', '2026-12-05T16:40:00+09:00', '2026-12-09T10:15:00+09:00', '2026-12-14T19:30:00+09:00'];
    const who = ['鈴木', '佐藤', '鈴木', '佐藤'];
    let t = Date.parse(times[0]);
    drive.clock = () => new Date(t);
    const f = drive.putAs(who[0], { name: '紹介の動画.webm', parent: folder.id, mimeType: WEBM_MIME }, clips[0]);
    for (let i = 1; i < clips.length; i++) {
        t = Date.parse(times[i]);
        drive.putAs(who[i], f.id, clips[i]);
    }
    drive.clock = null;
    return { drive, fileId: f.id };
}

/** 「見本の編集」: 前の版の動画に順に差し替える（動画はその場で作れないため） */
export function videoDemoEdit(clips: Uint8Array[]): (n: number) => Uint8Array {
    return (n) => clips[n % clips.length];
}
