/**
 * 履歴の形（記録・目録・チームの目印）。正本は docs/drive-extension-format.md。
 * ここを変えるときは、その文書と FORMAT_VERSION を同じ変更で直す。
 */
import { isHash } from './hash.js';
import { isBuiltinIgnoredPath } from './ignore.js';

/** 形式の版。共有フォルダの team.json・記録・目録に書く。読み手は知らない版を書き換えない・取り込まない */
export const FORMAT_VERSION = 1;
/** この拡張機能が読める形式の版 */
export const SUPPORTED_FORMATS: readonly number[] = [1];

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

export interface TeamInfo {
    format: number;
    type: 'vereve.team';
    teamId: string;
    name: string;
    created: string;
    createdBy: string;
}

/** ファイルの 1 つの版の中身＝チャンクの並び。これを正規の JSON にしたもののハッシュが、その版の名前 */
export interface FileManifest {
    format: number;
    type: 'vereve.file';
    size: number;
    chunker: string;
    /** [チャンクのハッシュ, 大きさ] の並び */
    chunks: [string, number][];
}

export type Change =
    | { op: 'put'; path: string; file: string; size: number; mtime: number }
    | { op: 'delete'; path: string };

export type RecordReason = 'save' | 'restore';

/** スナップショットの記録（保存として見つけた変更の 1 まとまり） */
export interface SnapshotRecord {
    format: number;
    type: 'vereve.snapshot';
    device: string;
    /** 書いた時点の端末の名前（画面に出すため。人が付けた名前で、識別には使わない） */
    author: string;
    seq: number;
    /** 同じ端末の 1 つ前の記録のハッシュ。最初は null */
    parent: string | null;
    time: string;
    reason: RecordReason;
    /** reason が restore のとき: 戻した元の版（ファイルの目録のハッシュ）と、その版が載っていた記録 */
    restoredFrom?: { file: string; record: string };
    changes: Change[];
}

export interface StoredRecord {
    hash: string;
    rec: SnapshotRecord;
    origin: 'own' | 'foreign';
    /** 取り込んだ・作った時刻（ミリ秒） */
    at: number;
}

/**
 * 正規の JSON（キーの並びを固定し、空白を入れない）。ハッシュを決めるため、同じ値は必ず同じバイト列にする。
 * キーは辞書順に並べる（どの端末・どの版の拡張機能でも同じ並びになるように、作る順番に頼らない）。
 */
export function canonicalJson(v: unknown): string {
    if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
        if (typeof v === 'number' && !Number.isFinite(v)) { throw new Error('有限でない数は書けない'); }
        return JSON.stringify(v);
    }
    if (Array.isArray(v)) { return `[${v.map(canonicalJson).join(',')}]`; }
    if (typeof v === 'object') {
        const o = v as Record<string, unknown>;
        const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
    }
    throw new Error(`JSON にできない値: ${typeof v}`);
}

export function encodeJson(v: unknown): Uint8Array {
    return new TextEncoder().encode(canonicalJson(v));
}

export function recordFileName(seq: number, hash: string): string {
    return `${String(seq).padStart(8, '0')}-${hash}.json`;
}

export function chunkPath(hash: string): string {
    return `${CHUNKS_DIR}/${hash.slice(0, 2)}/${hash}`;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * 共有フォルダの中の相対パスとして安全か。他人の記録で、フォルダの外や履歴のフォルダに書かせないため。
 * 拒むもの: 「..」「.」・空の部品・絶対パス・「\」・制御文字、最初の部品が履歴のフォルダ（.microgit-history。
 * 大文字小文字を問わない）、外せない既定の除外（ロック・一時ファイルなど。ignore.ts）に当たる部品。
 * 後の 2 つは、正直な端末の記録には出てこない（記録のときに外す）ので、拒んでも正しい記録を捨てない。
 */
export function isSafeRelPath(p: unknown): p is string {
    if (!isStr(p) || p === '' || p.length > 1024) { return false; }
    // 制御文字（U+0000〜U+001F と U+007F）を拒む。正規表現に制御文字を書かないよう、文字コードで見る
    for (let i = 0; i < p.length; i++) { const c = p.charCodeAt(i); if (c < 0x20 || c === 0x7f) { return false; } }
    const parts = p.split('/');
    if (!parts.every((s) => s !== '' && s !== '.' && s !== '..' && !s.includes('\\'))) { return false; }
    if (parts[0].toLowerCase() === HISTORY_DIR) { return false; }
    return !isBuiltinIgnoredPath(p);
}

const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const WIN_BAD_CHARS_RE = /[<>:"|?*]/;

/**
 * Windows でも作れる名前か（予約された装置の名前 CON・PRN・AUX・NUL・COM1〜9・LPT1〜9（拡張子つきも）、
 * 末尾の「.」や空白、< > : " | ? * を含む部品を拒む）。
 * なぜ validateRecord で使わないか: Mac や Linux の人は「Q&A?.txt」のような名前を正しく作れる。記録ごと捨てると、
 * その人の以降の記録が全部「保留」のまま止まる（鎖が切れる）。そこで、記録は取り込み、
 * 「フォルダに無い名前を新しく作る」復元のときだけ、この検査で断る（engine.restore）。
 */
export function isPortablePath(p: string): boolean {
    return p.split('/').every((s) => !WIN_RESERVED_RE.test(s) && !/[. ]$/.test(s) && !WIN_BAD_CHARS_RE.test(s));
}

/**
 * パスを比べるための形（Unicode の NFC）。macOS は濁点を分けた形（NFD）でファイル名を返すことがあり、
 * Windows は合わせた形（NFC）で返す。同じ名前を別のファイルと見ないよう、索引のキーと比べるときは必ずこの形にする。
 */
export function nfc(p: string): string { return p.normalize('NFC'); }

/** 他の端末から読んだ記録の形を確かめる。おかしければ理由を返す（取り込まない） */
export function validateRecord(v: unknown): string | null {
    if (!v || typeof v !== 'object') { return 'JSON のオブジェクトでない'; }
    const r = v as Record<string, unknown>;
    if (r.type !== 'vereve.snapshot') { return 'type が違う'; }
    if (!isInt(r.format)) { return 'format が無い'; }
    if (!SUPPORTED_FORMATS.includes(r.format)) { return `形式の版 ${r.format} に対応していない`; }
    if (!isStr(r.device) || !DEVICE_ID_RE.test(r.device)) { return 'device が正しくない'; }
    if (!isStr(r.author) || r.author.length > 200) { return 'author が正しくない'; }
    if (!isInt(r.seq) || r.seq < 1) { return 'seq が正しくない'; }
    if (!(r.parent === null || isHash(r.parent))) { return 'parent が正しくない'; }
    if (!isStr(r.time) || Number.isNaN(Date.parse(r.time))) { return 'time が正しくない'; }
    if (r.reason !== 'save' && r.reason !== 'restore') { return 'reason が正しくない'; }
    if (r.restoredFrom !== undefined) {
        const f = r.restoredFrom as Record<string, unknown>;
        if (!f || !isHash(f.file) || !isHash(f.record)) { return 'restoredFrom が正しくない'; }
    }
    if (!Array.isArray(r.changes)) { return 'changes が無い'; }
    for (const c of r.changes as unknown[]) {
        const ch = c as Record<string, unknown>;
        if (!ch || !isSafeRelPath(ch.path)) { return 'changes のパスが正しくない'; }
        if (ch.op === 'put') {
            if (!isHash(ch.file) || !isInt(ch.size) || !isInt(ch.mtime)) { return 'changes の put が正しくない'; }
        } else if (ch.op !== 'delete') {
            return 'changes の op が正しくない';
        }
    }
    return null;
}

export function validateManifest(v: unknown): string | null {
    if (!v || typeof v !== 'object') { return 'JSON のオブジェクトでない'; }
    const m = v as Record<string, unknown>;
    if (m.type !== 'vereve.file') { return 'type が違う'; }
    if (!isInt(m.format) || !SUPPORTED_FORMATS.includes(m.format)) { return '形式の版に対応していない'; }
    if (!isInt(m.size) || !isStr(m.chunker) || !Array.isArray(m.chunks)) { return '項目が足りない'; }
    let total = 0;
    for (const c of m.chunks as unknown[]) {
        if (!Array.isArray(c) || c.length !== 2 || !isHash(c[0]) || !isInt(c[1])) { return 'chunks が正しくない'; }
        total += c[1] as number;
    }
    if (total !== m.size) { return 'チャンクの大きさの合計が size と違う'; }
    return null;
}

export function validateTeam(v: unknown): string | null {
    if (!v || typeof v !== 'object') { return 'JSON のオブジェクトでない'; }
    const t = v as Record<string, unknown>;
    if (t.type !== 'vereve.team') { return 'type が違う'; }
    if (!isInt(t.format)) { return 'format が無い'; }
    if (!isStr(t.teamId) || !/^[0-9a-f]{32}$/.test(t.teamId)) { return 'teamId が正しくない'; }
    if (!isStr(t.name)) { return 'name が無い'; }
    return null;
}
