/**
 * 音声のファイルを Web Audio で読み、1 チャンネル・AUDIO_RATE にする（設計 §5.5）。
 * OfflineAudioContext の decodeAudioData は、文脈の速さ（AUDIO_RATE）にそろえて返す（自分で速さを変えなくてよい）。
 * 読める形はブラウザによる（Chrome は mp3・AAC（m4a）・WAV・FLAC・Ogg・Opus。AAC は Chromium の素の作りでは読めない）。
 * 読めないときは投げる（画面は「この形は読めません」と出し、部品ごとの差分だけにする）。
 */
import { AUDIO_RATE, type AudioDecoder } from '../core/audio.ts';

export const webAudioDecoder: AudioDecoder = async (bytes) => {
    const ctx = new OfflineAudioContext(1, 1, AUDIO_RATE);
    // decodeAudioData は渡した ArrayBuffer を手放す（detach）ので、写しを渡す
    const buf = await ctx.decodeAudioData(bytes.slice().buffer as ArrayBuffer);
    const ch = buf.numberOfChannels;
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < ch; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < d.length; i++) { mono[i] += d[i] / ch; }
    }
    return { samples: mono, channels: ch, duration: buf.duration };
};
