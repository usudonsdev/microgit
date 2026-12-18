/**
 * 図の情報（repo.json）: 版（コミット）・ブランチ・層の置き場所。追うファイル 1 つにつき 1 つ、Drive の `.vereve` フォルダに置く。
 * 形の説明は docs/drive-web-versioning-design.md §4.2。
 *
 * 不変条件:
 *   - コミットは書いたあと変えない。ID は中身（id を除く）の正準 JSON の SHA-256。
 *   - 本線（main）の先頭の中身は、Drive のファイルの今の中身と同じであるべき（R1。Drive の画面で見えるのは本線の最新）。
 *     Drive の画面で誰かが上書きすると食い違う。そのときは「記録していない変更」として記録してから、ほかの操作をする（engine.ts）。
 *   - 2 人が同時に repo.json を書くと、片方の書き込みが消えうる（Drive には書き込みの条件付き更新が無い）。
 *     書く前に読み直して混ぜ（mergeRepo）、書いたあとに読み直して自分のコミットが残っているか確かめる（engine.ts の saveRepo）。
 */
import { canonicalJson, sha256Hex, utf8 } from './hash.ts';

export const MAIN = 'main';

export type CommitKind = 'import' | 'record' | 'upload' | 'restore' | 'adopt';

export interface Commit {
    id: string;
    parents: string[];
    /** 作ったときのブランチ（図の色分けに使う。ブランチの先頭は branches が正本） */
    branch: string;
    kind: CommitKind;
    message: string;
    author: string;
    /** ISO 8601 */
    time: string;
    manifest: { hash: string; layer: string; length: number };
    size: number;
    sha256: string;
    /** この版で新しく層に入れたバイト数（チャンクだけ。目録を除く）。0 なら前の層だけで組み立てられる */
    added: number;
    /** 本線のコミットのとき、そのときの Drive の版の ID（Drive の今の版が記録済みかを見る） */
    driveRevisionId?: string;
}

export interface LayerInfo {
    /** 層を置いた Drive のファイルの ID */
    fileId: string;
    /** 層の頭（"VVL1"・長さ・見出し）のバイト数。頭だけを先に読むため */
    headerLength: number;
    bytes: number;
}

export interface Repo {
    format: 1;
    app: 'vereve-drive-web';
    /** 追う Drive のファイルの ID */
    target: string;
    branches: Record<string, string>;
    commits: Record<string, Commit>;
    layers: Record<string, LayerInfo>;
}

export function emptyRepo(target: string): Repo {
    return { format: 1, app: 'vereve-drive-web', target, branches: {}, commits: {}, layers: {} };
}

export async function commitId(c: Omit<Commit, 'id'>): Promise<string> {
    return sha256Hex(utf8.encode(canonicalJson(c)));
}

const HEX64 = /^[0-9a-f]{64}$/;
const BRANCH_NAME = /^[^\u0000-\u001f~^:?*[\\]{1,60}$/u;

export function validBranchName(name: string): boolean {
    return BRANCH_NAME.test(name) && name.trim() === name && name.length > 0;
}

/** Drive から読んだ repo.json の形を確かめる。他の人が書いたもの・壊れたものを信じない */
export function parseRepo(text: string, target: string): Repo {
    const j = JSON.parse(text) as Repo;
    const bad = (why: string): never => { throw new Error(`図の情報（repo.json）の形が違います: ${why}`); };
    if (j?.format !== 1 || j.app !== 'vereve-drive-web') { bad('知らない形'); }
    if (j.target !== target) { bad('別のファイルの図'); }
    if (typeof j.commits !== 'object' || typeof j.branches !== 'object' || typeof j.layers !== 'object') { bad('欄が足りない'); }
    for (const [id, c] of Object.entries(j.commits)) {
        if (!HEX64.test(id) || c.id !== id) { bad('コミットの ID'); }
        if (!Array.isArray(c.parents) || c.parents.some((p) => !(p in j.commits))) { bad(`親の無いコミット ${id.slice(0, 7)}`); }
        if (!c.manifest || !HEX64.test(c.manifest.hash) || !(c.manifest.layer in j.layers)) { bad(`層の無いコミット ${id.slice(0, 7)}`); }
        if (typeof c.time !== 'string' || Number.isNaN(Date.parse(c.time))) { bad('時刻'); }
    }
    for (const [name, id] of Object.entries(j.branches)) {
        if (!validBranchName(name) || !(id in j.commits)) { bad(`ブランチ「${name}」`); }
    }
    for (const [id, l] of Object.entries(j.layers)) {
        if (!HEX64.test(id) || typeof l.fileId !== 'string' || !(l.headerLength > 8)) { bad('層の情報'); }
    }
    return j;
}

/** a が b の祖先（a === b を含む）か */
export function isAncestor(repo: Repo, a: string, b: string): boolean {
    const seen = new Set<string>();
    const stack = [b];
    while (stack.length) {
        const x = stack.pop()!;
        if (x === a) { return true; }
        if (seen.has(x)) { continue; }
        seen.add(x);
        const c = repo.commits[x];
        if (c) { stack.push(...c.parents); }
    }
    return false;
}

export interface MergeResult {
    repo: Repo;
    /** 同じ名前のブランチが別々に進んでいたので、片方を別の名前で残したもの */
    renamed: { name: string; kept: string; movedTo: string }[];
}

/**
 * 2 つの repo.json を混ぜる。コミットと層は和集合（中身で名付けているので食い違わない）。
 * 同じ名前のブランチが違うコミットを指すとき: 片方がもう片方の祖先なら、進んだほう。
 * どちらでもなければ（2 人が同時に同じブランチに積んだ）、新しいほうを残し、もう片方を「名前~短い ID」で残す。
 * 消えるコミットを作らない。
 */
export function mergeRepo(a: Repo, b: Repo): MergeResult {
    const repo: Repo = {
        ...a,
        commits: { ...b.commits, ...a.commits },
        layers: { ...b.layers, ...a.layers },
        branches: { ...a.branches },
    };
    const renamed: MergeResult['renamed'] = [];
    for (const [name, bid] of Object.entries(b.branches)) {
        const aid = repo.branches[name];
        if (aid === undefined || aid === bid) { repo.branches[name] = bid; continue; }
        if (isAncestor(repo, aid, bid)) { repo.branches[name] = bid; continue; }
        if (isAncestor(repo, bid, aid)) { continue; }
        const ta = Date.parse(repo.commits[aid].time);
        const tb = Date.parse(repo.commits[bid].time);
        const [kept, other] = ta > tb || (ta === tb && aid > bid) ? [aid, bid] : [bid, aid];
        let alt = `${name}~${other.slice(0, 7)}`;
        for (let i = 2; alt in repo.branches && repo.branches[alt] !== other; i++) { alt = `${name}~${other.slice(0, 7)}-${i}`; }
        repo.branches[name] = kept;
        repo.branches[alt] = other;
        renamed.push({ name, kept, movedTo: alt });
    }
    return { repo, renamed };
}

/** 新しい順（子が親より先）に並べる。時刻が同じなら ID の順。時計の狂い（親より古い子）があっても子を先にする */
export function orderCommits(repo: Repo): Commit[] {
    const all = Object.values(repo.commits);
    const children = new Map<string, number>();
    for (const c of all) { for (const p of c.parents) { children.set(p, (children.get(p) ?? 0) + 1); } }
    const byTime = (x: Commit, y: Commit): number => Date.parse(y.time) - Date.parse(x.time) || (x.id < y.id ? -1 : 1);
    // 子がすべて出たコミットだけを候補にし、その中で新しいものから出す（Kahn 法）
    const ready = all.filter((c) => !children.get(c.id)).sort(byTime);
    const out: Commit[] = [];
    while (ready.length) {
        const c = ready.shift()!;
        out.push(c);
        for (const p of c.parents) {
            const n = (children.get(p) ?? 0) - 1;
            children.set(p, n);
            if (n === 0) {
                ready.push(repo.commits[p]);
                ready.sort(byTime);
            }
        }
    }
    return out;
}
