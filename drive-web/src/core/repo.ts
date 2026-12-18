/**
 * 図の情報（repo.json）: 版（コミット）・ブランチ・層の置き場所。追うファイル 1 つにつき 1 つ、Drive の `.vereve` フォルダに置く。
 * 形の説明は docs/drive-web-versioning-design.md §4.2。
 *
 * 不変条件:
 *   - コミットは書いたあと変えない。ID は中身（id を除く）の正準 JSON の SHA-256。
 *   - 本線（main）の先頭の中身は、Drive のファイルの今の中身と同じであるべき（R1。Drive の画面で見えるのは本線の最新）。
 *     Drive の画面で誰かが上書きすると食い違う。そのときは「記録していない変更」として記録してから、ほかの操作をする（engine.ts）。
 *   - 2 人が同じ repo.json を書くと、後から書いたほうが先の人の版を消す（Drive には書き込みの条件付き更新が無い）。
 *     そのため書き手ごとに別のファイルに書き、読むときに全部を混ぜる（mergeRepo。engine.ts の saveRepo）。
 *   - Drive から読んだ repo.json は信じない。形・型を全部確かめ、コミットの ID を中身から計算し直す（parseRepo）。
 *     表はプロトタイプを持たない（Object.create(null)）。持ち物かどうかは own() で見る（`in` を使わない）。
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
    return { format: 1, app: 'vereve-drive-web', target, branches: Object.create(null), commits: Object.create(null), layers: Object.create(null) };
}

export async function commitId(c: Omit<Commit, 'id'>): Promise<string> {
    return sha256Hex(utf8.encode(canonicalJson(c)));
}

const HEX64 = /^[0-9a-f]{64}$/;
const BRANCH_NAME = /^[^\u0000-\u001f~^:?*[\\]{1,60}$/u;

export function validBranchName(name: string): boolean {
    return BRANCH_NAME.test(name) && name.trim() === name && name.length > 0;
}

/** 図の情報に入っている名前として正しいか。利用者が付けた名前か、mergeRepo が食い違いを残すために付けた「名前~短い ID(-n)」 */
export function validStoredBranchName(name: string): boolean {
    // 食い違いが重なると「名前~ID~ID」になる。末尾から外していく
    let base = name;
    for (let i = 0; i < 16; i++) {
        const m = /^(.*)~[0-9a-f]{7}(?:-\d{1,4})?$/.exec(base);
        if (!m) { break; }
        base = m[1];
    }
    return name.length <= 300 && validBranchName(base);
}

/** 自分の持ち物か（`in` はプロトタイプの constructor・toString なども見るので使わない） */
export function own(o: object, k: string): boolean {
    return Object.hasOwn(o, k);
}

const KINDS: CommitKind[] = ['import', 'record', 'upload', 'restore', 'adopt'];
const isStr = (v: unknown, max = 2000): v is string => typeof v === 'string' && v.length <= max;
const isNat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Drive から読んだ repo.json の形を確かめる。他の人が書いたもの・壊れたもの・わざと作ったものを信じない。
 * - 欄の型・ID の形を全部確かめる。プロトタイプの名前（constructor など）を ID・ブランチ名として通さない
 * - コミットの ID を中身から計算し直す（同じ ID で中身を差し替えたもの・親が自分になるような循環を拒む）
 * - 返す表はプロトタイプを持たない（Object.create(null)）
 */
export async function parseRepo(text: string, target: string): Promise<Repo> {
    const j = JSON.parse(text) as Record<string, unknown>;
    const bad = (why: string): never => { throw new Error(`図の情報（repo.json）の形が違います: ${why}`); };
    if (!j || typeof j !== 'object' || j.format !== 1 || j.app !== 'vereve-drive-web') { bad('知らない形'); }
    if (j.target !== target) { bad('別のファイルの図'); }
    const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : bad('欄が足りない'));
    const rawLayers = obj(j.layers);
    const rawCommits = obj(j.commits);
    const rawBranches = obj(j.branches);
    const layers: Record<string, LayerInfo> = Object.create(null);
    for (const [id, v] of Object.entries(rawLayers)) {
        const l = obj(v);
        if (!HEX64.test(id) || !isStr(l.fileId, 200) || !(l.fileId as string).length || !isNat(l.headerLength) || (l.headerLength as number) <= 8 || !isNat(l.bytes)) { bad('層の情報'); }
        layers[id] = { fileId: l.fileId as string, headerLength: l.headerLength as number, bytes: l.bytes as number };
    }
    const commits: Record<string, Commit> = Object.create(null);
    for (const [id, v] of Object.entries(rawCommits)) {
        const c = obj(v);
        const m = obj(c.manifest);
        if (!HEX64.test(id) || c.id !== id) { bad('コミットの ID'); }
        if (!Array.isArray(c.parents) || c.parents.length > 8 || c.parents.some((p) => typeof p !== 'string' || !HEX64.test(p) || !own(rawCommits, p))) { bad(`親の無いコミット ${id.slice(0, 7)}`); }
        if (!isStr(m.hash, 64) || !HEX64.test(m.hash as string) || !isStr(m.layer, 64) || !own(layers, m.layer as string) || !isNat(m.length)) { bad(`層の無いコミット ${id.slice(0, 7)}`); }
        if (!isStr(c.time, 40) || Number.isNaN(Date.parse(c.time as string))) { bad('時刻'); }
        if (!isStr(c.branch, 300) || !isStr(c.message) || !isStr(c.author, 200) || !KINDS.includes(c.kind as CommitKind)) { bad(`コミット ${id.slice(0, 7)} の欄`); }
        if (!isNat(c.size) || !isNat(c.added) || !isStr(c.sha256, 64) || !HEX64.test(c.sha256 as string)) { bad(`コミット ${id.slice(0, 7)} の大きさ`); }
        if (c.driveRevisionId !== undefined && !isStr(c.driveRevisionId, 200)) { bad('Drive の版の ID'); }
        const body: Omit<Commit, 'id'> = {
            parents: [...(c.parents as string[])], branch: c.branch as string, kind: c.kind as CommitKind, message: c.message as string,
            author: c.author as string, time: c.time as string, manifest: { hash: m.hash as string, layer: m.layer as string, length: m.length as number },
            size: c.size as number, sha256: c.sha256 as string, added: c.added as number,
            ...(c.driveRevisionId !== undefined ? { driveRevisionId: c.driveRevisionId as string } : {}),
        };
        if ((await commitId(body)) !== id) { bad(`コミット ${id.slice(0, 7)} の中身が ID と合いません`); }
        commits[id] = { id, ...body };
    }
    const branches: Record<string, string> = Object.create(null);
    for (const [name, id] of Object.entries(rawBranches)) {
        if (!validStoredBranchName(name) || typeof id !== 'string' || !own(commits, id)) { bad(`ブランチ「${name}」`); }
        branches[name] = id as string;
    }
    return { format: 1, app: 'vereve-drive-web', target, branches, commits, layers };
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
        const c = own(repo.commits, x) ? repo.commits[x] : undefined;
        if (c) { stack.push(...c.parents); }
    }
    return false;
}

/** id から辿れるコミット全部（id を含む） */
export function ancestors(repo: Repo, id: string): Set<string> {
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length) {
        const x = stack.pop()!;
        if (seen.has(x) || !own(repo.commits, x)) { continue; }
        seen.add(x);
        stack.push(...repo.commits[x].parents);
    }
    return seen;
}

/** ブランチ b が a より何版進み（ahead）、何版遅れているか（behind）。GitLab のブランチ一覧の「↑ ↓」 */
export function aheadBehind(repo: Repo, a: string, b: string): { ahead: number; behind: number } {
    const A = ancestors(repo, a);
    const B = ancestors(repo, b);
    let ahead = 0;
    let behind = 0;
    for (const x of B) { if (!A.has(x)) { ahead++; } }
    for (const x of A) { if (!B.has(x)) { behind++; } }
    return { ahead, behind };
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
        commits: Object.assign(Object.create(null), b.commits, a.commits),
        layers: Object.assign(Object.create(null), b.layers, a.layers),
        branches: Object.assign(Object.create(null), a.branches),
    };
    const renamed: MergeResult['renamed'] = [];
    for (const [name, bid] of Object.entries(b.branches)) {
        const aid = own(repo.branches, name) ? repo.branches[name] : undefined;
        if (aid === undefined || aid === bid) { repo.branches[name] = bid; continue; }
        if (isAncestor(repo, aid, bid)) { repo.branches[name] = bid; continue; }
        if (isAncestor(repo, bid, aid)) { continue; }
        const ta = Date.parse(repo.commits[aid].time);
        const tb = Date.parse(repo.commits[bid].time);
        const [kept, other] = ta > tb || (ta === tb && aid > bid) ? [aid, bid] : [bid, aid];
        let alt = `${name}~${other.slice(0, 7)}`;
        for (let i = 2; own(repo.branches, alt) && repo.branches[alt] !== other; i++) { alt = `${name}~${other.slice(0, 7)}-${i}`; }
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
