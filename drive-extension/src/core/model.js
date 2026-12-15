/**
 * 履歴の形（記録・目録・チームの目印）。正本は docs/drive-extension-format.md。
 * ここを変えるときは、その文書と FORMAT_VERSION を同じ変更で直す。
 */
import { isHash } from './hash.js';
/** 形式の版。共有フォルダの team.json・記録・目録に書く。読み手は知らない版を書き換えない・取り込まない */
export const FORMAT_VERSION = 1;
/** この拡張機能が読める形式の版 */
export const SUPPORTED_FORMATS = [1];
/** 共有フォルダの中の、履歴を置くフォルダの名前（設計 §3 / §3.1。全員が同じ相対パス） */
export const HISTORY_DIR = '.microgit-history';
export const TEAM_FILE = 'team.json';
export const CHUNKS_DIR = 'chunks';
export const LOG_DIR = 'log';
export const DEVICE_ID_RE = /^[0-9a-f]{32}$/;
/** 記録のファイル名: 8 桁の連番-記録のハッシュ.json */
export const RECORD_NAME_RE = /^(\d{8})-([0-9a-f]{64})\.json$/;
/** Drive の競合コピー（「名前 (1).json」）。同じハッシュなら無視、違えば警告（設計 §4） */
export const RECORD_DUP_RE = /^(\d{8})-([0-9a-f]{64}) \((\d+)\)\.json$/;
/** チャンクの競合コピー（「<hash> (1)」） */
export const CHUNK_DUP_RE = /^([0-9a-f]{64}) \((\d+)\)$/;
/**
 * 正規の JSON（キーの並びを固定し、空白を入れない）。ハッシュを決めるため、同じ値は必ず同じバイト列にする。
 * キーは辞書順に並べる（どの端末・どの版の拡張機能でも同じ並びになるように、作る順番に頼らない）。
 */
export function canonicalJson(v) {
    if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
        if (typeof v === 'number' && !Number.isFinite(v)) {
            throw new Error('有限でない数は書けない');
        }
        return JSON.stringify(v);
    }
    if (Array.isArray(v)) {
        return `[${v.map(canonicalJson).join(',')}]`;
    }
    if (typeof v === 'object') {
        const o = v;
        const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
    }
    throw new Error(`JSON にできない値: ${typeof v}`);
}
export function encodeJson(v) {
    return new TextEncoder().encode(canonicalJson(v));
}
export function recordFileName(seq, hash) {
    return `${String(seq).padStart(8, '0')}-${hash}.json`;
}
export function chunkPath(hash) {
    return `${CHUNKS_DIR}/${hash.slice(0, 2)}/${hash}`;
}
const isStr = (v) => typeof v === 'string';
const isInt = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/** 共有フォルダの中の相対パスとして安全か（「..」・絶対パス・制御文字を拒む。他人の記録で外へ書かせないため） */
export function isSafeRelPath(p) {
    if (!isStr(p) || p === '' || p.length > 1024) {
        return false;
    }
    // 制御文字（U+0000〜U+001F）を拒む。正規表現に制御文字を書かないよう、文字コードで見る
    for (let i = 0; i < p.length; i++) {
        if (p.charCodeAt(i) < 0x20) {
            return false;
        }
    }
    return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !s.includes('\\'));
}
/** 他の端末から読んだ記録の形を確かめる。おかしければ理由を返す（取り込まない） */
export function validateRecord(v) {
    if (!v || typeof v !== 'object') {
        return 'JSON のオブジェクトでない';
    }
    const r = v;
    if (r.type !== 'vereve.snapshot') {
        return 'type が違う';
    }
    if (!isInt(r.format)) {
        return 'format が無い';
    }
    if (!SUPPORTED_FORMATS.includes(r.format)) {
        return `形式の版 ${r.format} に対応していない`;
    }
    if (!isStr(r.device) || !DEVICE_ID_RE.test(r.device)) {
        return 'device が正しくない';
    }
    if (!isStr(r.author) || r.author.length > 200) {
        return 'author が正しくない';
    }
    if (!isInt(r.seq) || r.seq < 1) {
        return 'seq が正しくない';
    }
    if (!(r.parent === null || isHash(r.parent))) {
        return 'parent が正しくない';
    }
    if (!isStr(r.time) || Number.isNaN(Date.parse(r.time))) {
        return 'time が正しくない';
    }
    if (r.reason !== 'save' && r.reason !== 'restore') {
        return 'reason が正しくない';
    }
    if (r.restoredFrom !== undefined) {
        const f = r.restoredFrom;
        if (!f || !isHash(f.file) || !isHash(f.record)) {
            return 'restoredFrom が正しくない';
        }
    }
    if (!Array.isArray(r.changes)) {
        return 'changes が無い';
    }
    for (const c of r.changes) {
        const ch = c;
        if (!ch || !isSafeRelPath(ch.path)) {
            return 'changes のパスが正しくない';
        }
        if (ch.op === 'put') {
            if (!isHash(ch.file) || !isInt(ch.size) || !isInt(ch.mtime)) {
                return 'changes の put が正しくない';
            }
        }
        else if (ch.op !== 'delete') {
            return 'changes の op が正しくない';
        }
    }
    return null;
}
export function validateManifest(v) {
    if (!v || typeof v !== 'object') {
        return 'JSON のオブジェクトでない';
    }
    const m = v;
    if (m.type !== 'vereve.file') {
        return 'type が違う';
    }
    if (!isInt(m.format) || !SUPPORTED_FORMATS.includes(m.format)) {
        return '形式の版に対応していない';
    }
    if (!isInt(m.size) || !isStr(m.chunker) || !Array.isArray(m.chunks)) {
        return '項目が足りない';
    }
    let total = 0;
    for (const c of m.chunks) {
        if (!Array.isArray(c) || c.length !== 2 || !isHash(c[0]) || !isInt(c[1])) {
            return 'chunks が正しくない';
        }
        total += c[1];
    }
    if (total !== m.size) {
        return 'チャンクの大きさの合計が size と違う';
    }
    return null;
}
export function validateTeam(v) {
    if (!v || typeof v !== 'object') {
        return 'JSON のオブジェクトでない';
    }
    const t = v;
    if (t.type !== 'vereve.team') {
        return 'type が違う';
    }
    if (!isInt(t.format)) {
        return 'format が無い';
    }
    if (!isStr(t.teamId) || !/^[0-9a-f]{32}$/.test(t.teamId)) {
        return 'teamId が正しくない';
    }
    if (!isStr(t.name)) {
        return 'name が無い';
    }
    return null;
}
//# sourceMappingURL=model.js.map