/**
 * 1 つのファイルの履歴の画面。見た目と操作の流れは GitLab のリポジトリの画面に寄せる（運営者の依頼 2026-12-18）:
 *   左のメニュー（概要・コミット・ブランチ・グラフ・比較）、上にパンくず、ページごとの見出しと操作。
 *   GitLab のロゴ・名前・絵の素材は使わない（構成と操作の流れだけを借りる。docs/drive-web-versioning-design.md §3.1）。
 *
 * ページ（URL の # の後ろ。?id= や ?demo= はそのまま残る）:
 *   #/                     概要（本線の最新の部品の一覧と、最後の版）
 *   #/tree/<ブランチか版>   概要を、ほかのブランチ・版で
 *   #/commits/<ブランチ>    コミットの一覧（日付ごと）
 *   #/commit/<版>[/<相手>]  コミットの詳しい説明と、部品ごとの差分
 *   #/branches             ブランチの一覧（本線に対する進み・遅れ、採用・上げる）
 *   #/graph                版とブランチの図
 *   #/compare/<元>/<先>     2 つの版の比較
 */
import { type DiffRow, type DocumentDiff, type DriveStatus, type Session, type SheetDiff } from '../core/engine.ts';
import type { BlockChange, Seg } from '../core/textdiff.ts';
import type { SlideChange } from '../core/pptx.ts';
import type { Cell, CellChange } from '../core/xlsx.ts';
import { aheadBehind, ancestors, MAIN, orderCommits, own, type Commit } from '../core/repo.ts';
import { branchLabel, KIND_LABEL, renderGraph } from './graph.ts';
import { avatar, clear, confirmDialog, dropdown, formatBytes, formatTime, formDialog, h, s as svg, timeAgo } from './dom.ts';
import { PEAK_COLUMNS, type AudioDecoder, type AudioDiff, type AudioRegion, type AudioSide } from '../core/audio.ts';
import { WHOLE_NAME } from '../core/layers.ts';
import type { VideoDiff, VideoOpener, VideoRegion } from '../core/video.ts';
import { icon } from './icons.ts';

export interface ViewOptions {
    /** 見本のとき: 「見本の編集を上げる」で使う中身を作る */
    demoEdit?: (n: number) => Uint8Array;
    /** 見本のとき: 「見本の編集を上げる」のコミットの説明 */
    demoMessage?: (n: number) => string;
    /** 本物の Drive につないでいるとき: サインアウト */
    signOut?: () => Promise<void>;
    /** 音声を読む口（Web Audio。platform/audiodecode.ts）。無ければ音声の差分を出さない */
    decodeAudio?: AudioDecoder;
    /** 動画を開く口（<video> と canvas。platform/videoframes.ts）。無ければ動画の差分を出さない */
    openVideo?: VideoOpener;
}

const STATE_LABEL: Record<DiffRow['state'], string> = { added: '増えた', removed: '消えた', changed: '変わった', same: '同じ' };
const CELL_LABEL: Record<CellChange['state'], string> = { added: '入れた', removed: '消した', changed: '変えた', style: '書式だけ' };
const SLIDE_LABEL: Record<SlideChange['state'], string> = { added: '足した', removed: '消した', changed: '変えた', moved: '動かした' };
const BLOCK_LABEL: Record<BlockChange['state'], string> = { added: '足した', removed: '消した', changed: '変えた' };
const AUDIO_LABEL: Record<AudioRegion['state'], string> = { added: '足した', removed: '消した', changed: '変えた' };

/** 秒を「分:秒.1 桁」にする（1:05.3） */
function clock(t: number): string {
    const m = Math.floor(t / 60);
    const sec = t - m * 60;
    return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}
const secs = (t: number) => `${t.toFixed(1)} 秒`;
/** 音の区間を文にする（音声のファイルと、動画の音で使う） */
function regionText(r: AudioRegion): string {
    if (r.state === 'added') { return `${clock(r.after[0])} に ${secs(r.after[1] - r.after[0])}を足した`; }
    if (r.state === 'removed') { return `前の版の ${clock(r.before[0])}〜${clock(r.before[1])}（${secs(r.before[1] - r.before[0])}）を消した`; }
    if (r.gainDb !== undefined) { return `${clock(r.after[0])}〜${clock(r.after[1])} の音量だけを ${r.gainDb > 0 ? '+' : ''}${r.gainDb.toFixed(1)} dB`; }
    return `前の版の ${clock(r.before[0])}〜${clock(r.before[1])} を、${clock(r.after[0])}〜${clock(r.after[1])}（${secs(r.after[1] - r.after[0])}）に変えた`;
}
/** 文字の差分を出す部品（ここが変わったときは、上の本文・スライドの差分を見てもらう） */
const DOC_PART = /^(word\/document\.xml|ppt\/slides\/[^/]+\.xml|ppt\/notesSlides\/[^/]+\.xml|ppt\/presentation\.xml)$/;
const BLOCK_LIMIT = 200;
/** 1 枚のシートで画面に出すセルの数の上限（それ以上は数だけ出す。取り出して Excel で見てもらう） */
const CELL_LIMIT = 300;

type Route =
    | { page: 'overview'; ref: string }
    | { page: 'commits'; ref: string }
    | { page: 'commit'; id: string; base?: string }
    | { page: 'branches' }
    | { page: 'graph' }
    | { page: 'compare'; from?: string; to?: string };

function parseRoute(hash: string): Route {
    const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
    switch (parts[0]) {
        case 'tree': return { page: 'overview', ref: parts[1] ?? MAIN };
        case 'commits': return { page: 'commits', ref: parts[1] ?? MAIN };
        case 'commit': return parts[1] ? { page: 'commit', id: parts[1], base: parts[2] } : { page: 'commits', ref: MAIN };
        case 'branches': return { page: 'branches' };
        case 'graph': return { page: 'graph' };
        case 'compare': return { page: 'compare', from: parts[1], to: parts[2] };
        default: return { page: 'overview', ref: MAIN };
    }
}

export function href(...parts: string[]): string {
    return `#/${parts.map(encodeURIComponent).join('/')}`;
}

export class HistoryView {
    readonly root: HTMLElement;
    private readonly s: Session;
    private readonly opts: ViewOptions;
    private busy = false;
    private demoCount = 0;
    private readonly toast = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite', 'data-testid': 'toast' });
    private renderSeq = 0;
    /** 聞き比べに使う音（版の ID ごと）。ページを描き直すときに止めて、URL を返す */
    private players = new Map<string, { audio: HTMLAudioElement; url: string }>();
    /** 見比べに使う動画の URL（版の ID ごと）。ページを描き直すときに返す */
    private videoUrls = new Map<string, string>();

    constructor(session: Session, opts: ViewOptions = {}) {
        this.s = session;
        this.opts = opts;
        this.root = h('div', { class: 'app' });
    }

    async start(): Promise<void> {
        window.addEventListener('hashchange', () => { void this.render(); });
        await this.render();
    }

    private go(hash: string): void {
        if (location.hash === hash) { void this.render(); } else { location.hash = hash; }
    }

    private toastTimer: ReturnType<typeof setTimeout> | undefined;

    private say(text: string, kind: 'ok' | 'err' = 'ok'): void {
        // 済んだ知らせは数秒で消す（GitLab の左下の知らせと同じ）。失敗は、次の操作まで残す
        clearTimeout(this.toastTimer);
        if (kind === 'ok' && !text.endsWith('…')) { this.toastTimer = setTimeout(() => { this.toast.className = 'toast'; }, 6000); }
        this.toast.textContent = text;
        this.toast.className = `toast toast-${kind} is-shown`;
        this.toast.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    }

    /** 操作を 1 つ行う。間は画面を止め、失敗したら知らせる。フォルダの許可が要るときは選んでもらってやり直す。next は終わったあとに開くページ */
    private async run(label: string, fn: () => Promise<{ msg?: string; next?: string } | void>): Promise<void> {
        if (this.busy) { return; }
        this.busy = true;
        this.root.classList.add('is-busy');
        this.say(`${label}…`);
        let next: string | undefined;
        try {
            const r = await fn();
            next = r?.next;
            for (const x of this.s.lastRenamed) {
                this.say(`ほかの人が同時にブランチ「${x.name}」を進めていたため、片方を「${x.movedTo}」として残しました。`, 'err');
            }
            if (this.s.lastRenamed.length === 0) { this.say(r?.msg || `${label}ました`); }
        } catch (e) {
            this.say(e instanceof Error ? e.message : String(e), 'err');
        } finally {
            this.busy = false;
            this.root.classList.remove('is-busy');
            if (next) { this.go(next); } else { await this.render(); }
        }
    }

    /** ブランチの名前か版の ID を、版の ID にする */
    private resolve(ref: string | undefined): string | null {
        if (!ref) { return null; }
        const repo = this.s.repo;
        if (own(repo.branches, ref)) { return repo.branches[ref]; }
        if (own(repo.commits, ref)) { return ref; }
        return null;
    }

    private sortedBranches(): string[] {
        return Object.keys(this.s.repo.branches).sort((a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : a.localeCompare(b)));
    }

    // ---- 枠（左のメニュー・パンくず） ----

    private async render(): Promise<void> {
        const seq = ++this.renderSeq;
        this.stopPlayers();
        const route = parseRoute(location.hash);
        const st = await this.s.status().catch(() => null);
        const hasCommits = Object.keys(this.s.repo.commits).length > 0;
        let content: HTMLElement;
        let crumb: string;
        if (!hasCommits) {
            content = this.emptyPage();
            crumb = '概要';
        } else {
            try {
                [content, crumb] = await this.page(route, st);
            } catch (e) {
                content = h('div', { class: 'alert alert-danger', role: 'alert' }, e instanceof Error ? e.message : String(e));
                crumb = 'エラー';
            }
        }
        if (seq !== this.renderSeq) { return; } // 後から始めた描画が先に終わった
        clear(this.root);
        this.root.append(this.sidebar(route, hasCommits), h('div', { class: 'main' }, this.topbar(crumb, st, hasCommits), this.alerts(st, hasCommits), h('div', { class: 'content' }, content)), this.toast);
    }

    private sidebar(route: Route, hasCommits: boolean): HTMLElement {
        const file = this.s.file;
        const repo = this.s.repo;
        const item = (page: Route['page'], to: string, ic: Parameters<typeof icon>[0], label: string, count?: number) =>
            h('a', { class: `nav-item${route.page === page || (page === 'commits' && route.page === 'commit') ? ' is-active' : ''}`, href: to, 'data-testid': `nav-${page}`, 'aria-current': route.page === page ? 'page' : undefined },
                icon(ic), h('span', {}, label), count !== undefined ? h('span', { class: 'count' }, String(count)) : null);
        const store = this.s.storage();
        return h('nav', { class: 'sidebar', 'aria-label': 'ページ' },
            h('div', { class: 'brand' }, 'verEve', h('span', { class: 'brand-sub' }, 'Drive の版とブランチ')),
            h('a', { class: 'project', href: '#/' },
                h('span', { class: 'project-avatar', 'aria-hidden': 'true' }, [...file.name][0] ?? '?'),
                h('span', { class: 'project-name', 'data-testid': 'file-name', title: file.name }, file.name)),
            item('overview', '#/', 'overview', '概要'),
            hasCommits ? h('div', { class: 'nav-group' },
                h('div', { class: 'nav-group-title' }, 'リポジトリ'),
                item('commits', href('commits', MAIN), 'commit', 'コミット', Object.keys(repo.commits).length),
                item('branches', '#/branches', 'branch', 'ブランチ', Object.keys(repo.branches).length),
                item('graph', '#/graph', 'graph', 'グラフ'),
                item('compare', '#/compare', 'compare', '比較')) : null,
            hasCommits ? h('div', { class: 'sidebar-foot', 'data-testid': 'storage', title: 'Drive の容量に数える量' },
                icon('layers'), ` 層の合計 ${formatBytes(store.layers)}`,
                h('div', { class: 'muted small' }, `Drive の版で丸ごと持つと ${formatBytes(store.whole)}・${Object.keys(repo.commits).length} 版`)) : null,
            this.opts.signOut ? h('button', { class: 'btn btn-sm btn-link sign-out', 'data-testid': 'sign-out', onclick: () => { void this.opts.signOut!(); } }, 'サインアウト') : null);
    }

    private topbar(crumb: string, st: DriveStatus | null, hasCommits: boolean): HTMLElement {
        const file = this.s.file;
        return h('header', { class: 'topbar' },
            h('ol', { class: 'crumbs', 'aria-label': 'いまの場所' },
                h('li', {}, icon('drive'), ' Google ドライブ'),
                h('li', {}, h('a', { href: '#/' }, file.name)),
                h('li', { 'aria-current': 'page' }, crumb)),
            st ? h('span', { class: `badge ${st.recorded ? 'badge-success' : 'badge-warning'}`, 'data-testid': 'status' },
                st.recorded ? 'Drive の今の版は記録済み' : hasCommits ? 'Drive に記録していない変更があります' : 'まだ記録がありません') : null,
            file.webViewLink && file.webViewLink !== '#' ? h('a', { href: file.webViewLink, target: '_blank', rel: 'noopener', class: 'btn btn-sm' }, 'Drive で開く') : null);
    }

    private alerts(st: DriveStatus | null, hasCommits: boolean): HTMLElement {
        const box = h('div', { class: 'alerts' });
        if (st && !st.recorded && hasCommits) {
            box.append(h('div', { class: 'alert alert-warning' },
                h('span', {}, 'Drive の画面で、記録していない変更があります。記録すると、コミットの一覧に入ります。'),
                h('button', { class: 'btn btn-confirm btn-sm', 'data-testid': 'record', onclick: () => this.recordNow() }, 'Drive の今の版を記録')));
        }
        // 読めなかった図の情報のファイルがあれば知らせる（そのファイルにしか無い版は見えていない）
        if (this.s.unreadable.length) {
            box.append(h('div', { class: 'alert alert-danger', role: 'alert', 'data-testid': 'unreadable' },
                `読めなかった図の情報のファイルが ${this.s.unreadable.length} 個あります（${this.s.unreadable.map((u) => `${u.name}: ${u.reason}`).join(' / ')}）。そのファイルにしか無い版は表示されていません。`));
        }
        return box;
    }

    private async page(route: Route, st: DriveStatus | null): Promise<[HTMLElement, string]> {
        switch (route.page) {
            case 'overview': return [await this.overviewPage(route.ref, st), '概要'];
            case 'commits': return [this.commitsPage(route.ref), 'コミット'];
            case 'commit': return [await this.commitPage(route.id, route.base), `コミット ${route.id.slice(0, 8)}`];
            case 'branches': return [this.branchesPage(), 'ブランチ'];
            case 'graph': return [this.graphPage(), 'グラフ'];
            case 'compare': return [await this.comparePage(route.from, route.to), '比較'];
        }
    }

    // ---- ページ ----

    private emptyPage(): HTMLElement {
        return h('section', { class: 'empty-state' },
            h('div', { class: 'empty-icon', 'aria-hidden': 'true' }, icon('commit', 40)),
            h('h1', {}, 'このファイルには、まだ履歴がありません'),
            h('p', {}, 'ファイル名に v1・v2 を付けなくても、版を残し、ブランチを分け、前の版にさかのぼれます。'),
            h('p', { class: 'muted' }, '履歴は、このファイルと同じフォルダの「.vereve」フォルダに置きます。中身は Google と、あなたのパソコンの外には出ません。'),
            h('button', { class: 'btn btn-confirm', 'data-testid': 'import', onclick: () => this.run('Drive に残っている版を取り込み', async () => {
                const r = await this.s.importRevisions((d, t, what) => this.say(`${what}（${d}/${t}）`));
                return { msg: `Drive に残っていた版を ${r.imported} 個取り込みました${r.skipped ? `（${r.skipped} 個は読めませんでした）` : ''}`, next: '#/' };
            }) }, 'Drive に残っている版を取り込む'),
            h('p', { class: 'muted small' }, 'Drive はふつう 30 日分の版を残しています。取り込んだ版は、それより古くなっても消えません。'));
    }

    /** ブランチを選ぶ箱（GitLab の左上のブランチの切り替え） */
    private refSelect(current: string, onchange: (ref: string) => void, testid: string, allowCommit = true): HTMLElement {
        const sel = h('select', { class: 'select ref-select', 'aria-label': 'ブランチ', 'data-testid': testid, onchange: () => onchange(sel.value) },
            ...this.sortedBranches().map((b) => h('option', { value: b, selected: b === current }, branchLabel(b))),
            allowCommit && !own(this.s.repo.branches, current) && own(this.s.repo.commits, current) ? h('option', { value: current, selected: true }, `版 ${current.slice(0, 8)}`) : null);
        return h('span', { class: 'ref' }, icon('branch'), sel);
    }

    /** 最後のコミットの箱（GitLab の概要の上の箱） */
    private lastCommitBox(c: Commit): HTMLElement {
        return h('div', { class: 'card last-commit' },
            avatar(c.author, 32),
            h('div', { class: 'lc-body' },
                h('a', { class: 'commit-title', href: href('commit', c.id) }, c.message),
                h('div', { class: 'muted small' }, h('strong', {}, c.author), ' が ', timeAgo(c.time), ' に作成 · ', KIND_LABEL[c.kind])),
            h('a', { class: 'sha-btn', href: href('commit', c.id), title: c.id }, c.id.slice(0, 8)));
    }

    private async overviewPage(ref: string, st: DriveStatus | null): Promise<HTMLElement> {
        const id = this.resolve(ref);
        if (!id) { throw new Error(`「${ref}」というブランチ・版はありません`); }
        const c = this.s.commit(id);
        const repo = this.s.repo;
        const rows = await this.s.tree(id);
        const head = h('div', { class: 'project-head' },
            h('span', { class: 'project-avatar project-avatar-lg', 'aria-hidden': 'true' }, [...this.s.file.name][0] ?? '?'),
            h('div', {},
                h('h1', {}, this.s.file.name),
                h('div', { class: 'stats' },
                    h('a', { href: href('commits', MAIN) }, icon('commit'), ` ${Object.keys(repo.commits).length} コミット`),
                    h('a', { href: '#/branches' }, icon('branch'), ` ${Object.keys(repo.branches).length} ブランチ`),
                    h('span', {}, icon('file'), ` ${formatBytes(c.size)}`),
                    st?.file.modifiedTime ? h('span', { class: 'muted' }, 'Drive の更新 ', timeAgo(st.file.modifiedTime)) : null)));
        const bar = h('div', { class: 'tree-bar' },
            this.refSelect(ref, (r) => this.go(r === MAIN ? '#/' : href('tree', r)), 'tree-ref'),
            h('span', { class: 'spacer' }),
            h('a', { class: 'btn', href: href('commits', own(repo.branches, ref) ? ref : MAIN) }, '履歴'),
            h('button', { class: 'btn', 'data-testid': 'download', onclick: () => this.download(c) }, icon('download'), ' 取り出す'),
            dropdown('＋', [
                { label: 'ファイルを上げる', testid: 'menu-upload', onclick: () => this.uploadDialog(own(repo.branches, ref) ? ref : MAIN) },
                { label: '新しいブランチ', testid: 'menu-new-branch', onclick: () => this.newBranchDialog(id) },
            ], { testid: 'plus-menu' }));
        const table = h('table', { class: 'table tree' },
            h('thead', {}, h('tr', {}, h('th', {}, '部品'), h('th', {}, '最後のコミット'), h('th', { class: 'num' }, '大きさ'), h('th', { class: 'num' }, '最後の更新'))),
            h('tbody', {}, ...rows.map((r) => h('tr', { 'data-testid': 'tree-row' },
                h('td', { title: r.name }, icon('file'), ' ', r.label),
                h('td', {}, h('a', { class: 'muted-link', href: href('commit', r.last.id) }, r.last.message)),
                h('td', { class: 'num' }, formatBytes(r.size)),
                h('td', { class: 'num' }, timeAgo(r.last.time))))));
        return h('div', {}, head, bar, this.lastCommitBox(c),
            h('div', { class: 'card card-flush' }, table),
            h('p', { class: 'muted small' }, 'Excel・Word・PowerPoint は中の部品（シート・本文・スライド・画像）ごとに、ほかの形式はファイル全体を 1 つの部品として扱います。'));
    }

    private commitsPage(ref: string): HTMLElement {
        const id = this.resolve(ref);
        if (!id) { throw new Error(`「${ref}」というブランチはありません`); }
        const reach = ancestors(this.s.repo, id);
        const list = orderCommits(this.s.repo).filter((c) => reach.has(c.id));
        const out = h('div', {},
            h('div', { class: 'page-head' }, h('h1', {}, 'コミット'), h('span', { class: 'spacer' }),
                this.refSelect(ref, (r) => this.go(href('commits', r)), 'commits-ref', false)));
        let day = '';
        let group: HTMLElement | null = null;
        for (const c of list) {
            const d = new Date(c.time).toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
            if (d !== day) {
                day = d;
                group = h('ul', { class: 'card card-flush commit-list' });
                out.append(h('h2', { class: 'day' }, d, h('span', { class: 'muted' }, ` ${list.filter((x) => new Date(x.time).toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }) === d).length} 件`)), group);
            }
            group!.append(this.commitRow(c));
        }
        return out;
    }

    private commitRow(c: Commit): HTMLElement {
        const heads = Object.entries(this.s.repo.branches).filter(([, x]) => x === c.id).map(([b]) => b);
        return h('li', { class: 'commit-row', 'data-testid': 'commit-row', 'data-id': c.id },
            avatar(c.author, 32),
            h('div', { class: 'cr-body' },
                h('a', { class: 'commit-title', href: href('commit', c.id) }, c.message),
                ...heads.map((b) => h('span', { class: `chip${b === MAIN ? ' chip-main' : ''}` }, branchLabel(b))),
                h('div', { class: 'muted small' }, h('strong', {}, c.author), ' が ', timeAgo(c.time), ' に作成 · ', KIND_LABEL[c.kind],
                    c.added ? h('span', { class: 'layer' }, ` · 層 +${formatBytes(c.added)}`) : h('span', {}, ' · 層 ±0'))),
            h('div', { class: 'cr-actions' },
                h('a', { class: 'sha-btn', href: href('commit', c.id), title: c.id }, c.id.slice(0, 8)),
                h('a', { class: 'btn btn-icon', href: href('tree', c.id), title: 'この版の部品を見る', 'aria-label': 'この版の部品を見る' }, icon('file'))));
    }

    private async commitPage(id: string, baseArg?: string): Promise<HTMLElement> {
        const c = this.s.commit(id);
        const repo = this.s.repo;
        const isMainHead = repo.branches[MAIN] === c.id;
        const containing = this.sortedBranches().filter((b) => ancestors(repo, repo.branches[b]).has(c.id));
        const heads = this.sortedBranches().filter((b) => repo.branches[b] === c.id);
        const base = baseArg && own(repo.commits, baseArg) ? baseArg : c.parents[0];
        const head = h('div', { class: 'page-head commit-head' },
            h('div', {},
                h('span', { class: 'muted' }, 'コミット '), h('code', { class: 'sha-full', title: c.id }, c.id.slice(0, 8)),
                h('span', { class: 'muted' }, ' 作成: '), avatar(c.author, 20), ' ', h('strong', {}, c.author), ' ', h('span', { class: 'muted' }, timeAgo(c.time))),
            h('span', { class: 'spacer' }),
            h('a', { class: 'btn', href: href('tree', c.id) }, '部品を見る'),
            dropdown('操作', [
                { label: '取り出す（ダウンロード）', testid: 'download', onclick: () => this.download(c) },
                !isMainHead ? { label: 'この版に戻す', testid: 'restore', onclick: () => this.restore(c) } : null,
                { label: 'ここからブランチを作る', testid: 'branch-here', onclick: () => this.newBranchDialog(c.id) },
                ...heads.filter((b) => b !== MAIN).map((b) => ({ label: `「${b}」を本線に採用`, testid: 'adopt-here', onclick: () => this.adopt(b) })),
            ], { testid: 'commit-options' }));
        const info = h('div', { class: 'card commit-box', 'data-testid': 'detail' },
            h('h1', { class: 'commit-message' }, c.message),
            h('dl', { class: 'props' },
                h('dt', {}, '親'), h('dd', {}, ...(c.parents.length ? c.parents.flatMap((p, i) => [i ? ' + ' : '', h('a', { class: 'sha-link', href: href('commit', p) }, p.slice(0, 8))]) : ['（最初の版）'])),
                h('dt', {}, '種類'), h('dd', {}, KIND_LABEL[c.kind]),
                h('dt', {}, '含まれるブランチ'), h('dd', {}, ...containing.map((b) => h('a', { class: `chip${b === MAIN ? ' chip-main' : ''}`, href: href('commits', b) }, branchLabel(b)))),
                h('dt', {}, '日時'), h('dd', {}, formatTime(c.time)),
                h('dt', {}, '大きさ'), h('dd', {}, formatBytes(c.size)),
                h('dt', {}, 'この版の層'), h('dd', { 'data-testid': 'layer-size' }, c.added === 0 ? '0（前の層の部品だけで組み立てられます）' : `${formatBytes(c.added)}（ファイル全体の ${((c.added / Math.max(1, c.size)) * 100).toFixed(c.added / c.size < 0.01 ? 2 : 0)}%）`)));
        const others = Object.values(repo.commits).filter((x) => x.id !== c.id).sort((a, b) => b.time.localeCompare(a.time));
        const sel = h('select', { class: 'select', 'data-testid': 'compare', onchange: () => this.go(sel.value ? href('commit', c.id, sel.value) : href('commit', c.id)) },
            h('option', { value: '' }, c.parents[0] ? '1 つ前の版' : '（比べる版なし）'),
            ...others.map((o) => h('option', { value: o.id, selected: baseArg === o.id }, `${o.id.slice(0, 8)} ${o.message.slice(0, 30)}（${formatTime(o.time)}）`)));
        const d = await this.s.diff(c.id, base);
        const sheets = d.base ? await this.s.cellDiff(c.id, base).catch(() => [] as SheetDiff[]) : [];
        const doc = d.base ? await this.s.documentDiff(c.id, base).catch(() => null) : null;
        const audio = d.base ? await this.audioSection(c.id, d.base.id) ?? this.videoSection(c.id, d.base.id) : null;
        const stack = await this.s.layerStack(c.id);
        const layers = h('details', { class: 'card layer-stack', 'data-testid': 'layer-stack' },
            h('summary', {}, icon('layers'), ` 層の重なり: ${stack.length} 枚の層から組み立てる`),
            h('p', { class: 'muted small' }, 'OverlayFS と同じ考え方です。書いた層は二度と変えず（下の層）、版ごとに変わった部品だけを新しい層（上の層）に足し、重ねて 1 つのファイルに見せます。上が新しい層。'),
            h('table', { class: 'table' },
                h('thead', {}, h('tr', {}, h('th', {}, '層'), h('th', {}, '作った版'), h('th', { class: 'num' }, 'この版が読む量'), h('th', { class: 'num' }, '層の大きさ'))),
                h('tbody', {}, ...stack.map((l) => h('tr', {},
                    h('td', {}, h('code', {}, l.layerId.slice(0, 8)), l.by?.id === c.id ? h('span', { class: 'badge badge-info' }, 'この版の層') : null),
                    h('td', {}, l.by ? h('a', { class: 'muted-link', href: href('commit', l.by.id) }, `${l.by.id.slice(0, 8)} ${l.by.message}`) : '—'),
                    h('td', { class: 'num' }, formatBytes(l.bytes)),
                    h('td', { class: 'num' }, formatBytes(l.layerBytes)))))));
        return h('div', {}, head, info, layers,
            h('div', { class: 'diff-bar' }, h('label', { class: 'muted' }, '比べる相手: ', sel)),
            doc ? this.documentView(doc) : null,
            audio,
            this.diffView(d.rows, !!d.base, sheets, !!doc || !!audio));
    }

    /** 差分（GitLab の「N 個のファイルを変更」と、左のファイルの木・右のファイルごとの見出し） */
    private diffView(rows: DiffRow[], hasBase: boolean, sheets: SheetDiff[] = [], docShown = false): HTMLElement {
        const cells = new Map(sheets.map((x) => [x.part, x]));
        // 部品は同じでも、文字の表が変わってセルの値が変わったシートは「変わった」に出す
        const shown = (r: DiffRow) => r.state !== 'same' || (cells.get(r.name)?.changes.length ?? 0) > 0;
        const changed = hasBase ? rows.filter(shown) : rows;
        const same = hasBase ? rows.filter((r) => !shown(r)) : [];
        const cellCount = sheets.reduce((n, x) => n + x.changes.length, 0);
        let plus = 0;
        let minus = 0;
        for (const r of changed) {
            const delta = (r.after ?? 0) - (r.before ?? 0);
            if (delta > 0) { plus += delta; } else { minus -= delta; }
        }
        const summary = h('div', { class: 'diff-summary' },
            hasBase ? `${changed.length} 個の部品を変更` : `最初の版: ${rows.length} 個の部品`,
            hasBase && plus ? h('span', { class: 'plus' }, ` +${formatBytes(plus)}`) : null,
            hasBase && minus ? h('span', { class: 'minus' }, ` −${formatBytes(minus)}`) : null,
            hasBase && !plus && !minus && changed.length ? h('span', { class: 'muted' }, '（大きさは同じ）') : null,
            sheets.length ? h('span', { class: 'cell-count', 'data-testid': 'cell-count' }, ` · セル ${cellCount} 個`) : null);
        const treeNav = h('ul', { class: 'diff-tree', 'aria-label': '変わった部品' },
            ...changed.map((r, i) => h('li', {}, h('a', { href: `#diff-${i}`, onclick: (e: Event) => { e.preventDefault(); document.getElementById(`diff-${i}`)?.scrollIntoView({ block: 'start' }); } },
                h('span', { class: `dot dot-${r.state}` }), r.label))));
        const files = h('div', { class: 'diff-files' },
            ...changed.map((r, i) => h('div', { class: `diff-file st-${r.state}`, id: `diff-${i}`, 'data-testid': 'diff-row' },
                h('div', { class: 'diff-file-head' },
                    icon('file'), h('span', { class: 'diff-file-name', title: r.name }, r.label),
                    h('span', { class: `badge badge-${r.state}` }, STATE_LABEL[r.state]),
                    h('span', { class: 'spacer' }),
                    h('span', { class: 'num muted' }, `${r.before !== undefined ? formatBytes(r.before) : '—'} → ${r.after !== undefined ? formatBytes(r.after) : '—'}`)),
                cells.has(r.name) ? this.cellTable(cells.get(r.name)!) : h('div', { class: 'diff-file-body muted small' }, h('code', {}, r.name),
                    r.state === 'changed' ? (docShown && r.name === WHOLE_NAME && this.s.isAudio() ? ' の中身が変わりました。音の違いは上の波形に出ています。'
                        : docShown && r.name === WHOLE_NAME && this.s.isVideo() ? ' の中身が変わりました。場面の違いは上に出ています。'
                        : docShown && DOC_PART.test(r.name) ? ' の中身が変わりました。文字の違いは上の差分に出ています。'
                            : ' の中身が変わりました。中身の違いを出すのは、Excel のセル、Word の本文・PowerPoint のスライドの文字と、音声・動画です。') : r.state === 'added' ? ' が増えました。' : r.state === 'removed' ? ' が消えました。' : ''))));
        if (hasBase && changed.length === 0) { files.append(h('p', { class: 'muted' }, '中身は同じです。')); }
        const wrap = h('div', { class: 'diff' }, summary, h('div', { class: 'diff-layout' }, treeNav, files));
        if (same.length) {
            wrap.append(h('details', { class: 'same' }, h('summary', {}, `変わらなかった部品 ${same.length} 個（層に入れていません）`),
                h('ul', { class: 'same-list' }, ...same.map((r) => h('li', { class: 'st-same', 'data-testid': 'diff-row' }, r.label, h('span', { class: 'muted' }, ` ${formatBytes(r.after ?? 0)}`))))));
        }
        return wrap;
    }

    // ---- 音声（設計 §5.5） ----

    /** 音声の差分の欄。音声でない・読む口が無い・同じ中身なら null。読めない形なら、その旨の欄 */
    private async audioSection(id: string, base: string): Promise<HTMLElement | null> {
        if (!this.opts.decodeAudio || !this.s.isAudio()) { return null; }
        try {
            const d = await this.s.audioDiff(id, base, this.opts.decodeAudio);
            return d ? this.audioView(d, base, id) : null;
        } catch {
            return h('section', { class: 'card doc-diff', 'data-testid': 'audio-diff' },
                h('h2', { class: 'doc-diff-title' }, icon('file'), ' 音の差分'),
                h('p', { class: 'muted small', 'data-testid': 'audio-unreadable' }, 'この形の音は、このブラウザでは読めませんでした（部品ごとの差分だけを出します）。Chrome は mp3・m4a（AAC）・WAV・FLAC・Ogg を読めます。'));
        }
    }

    private audioView(d: AudioDiff, beforeId: string, afterId: string): HTMLElement {
        const counts = { added: 0, removed: 0, changed: 0 };
        for (const r of d.regions) { counts[r.state]++; }
        const wave = (side: AudioSide, which: 'before' | 'after', id: string) => {
            const W = PEAK_COLUMNS;
            const H = 60;
            const total = Math.max(d.before.duration, d.after.duration, 0.001);
            // 2 つの版を同じ時間の物差しで描く（長さの違いが見て分かる）
            const scale = (t: number) => (t / total) * W;
            const width = scale(side.duration);
            const marks = d.regions.map((r) => {
                const [a, b] = which === 'before' ? r.before : r.after;
                const x = scale(a);
                const w = Math.max(2, scale(b) - x);
                return svg('rect', { class: `wave-region wave-${r.state}`, x, y: 0, width: w, height: H });
            });
            let path = '';
            for (let c = 0; c < W; c++) {
                const x = (c / W) * width;
                const lo = side.peaks[c * 2];
                const hi = side.peaks[c * 2 + 1];
                path += `M${x.toFixed(1)} ${(H / 2 - hi * (H / 2 - 2)).toFixed(1)}V${(H / 2 - lo * (H / 2 - 2) + 0.5).toFixed(1)}`;
            }
            return h('div', { class: 'wave-row' },
                h('div', { class: 'wave-label' }, h('strong', {}, which === 'before' ? '前' : '後'), ' ', h('code', {}, id.slice(0, 8)), h('span', { class: 'muted small' }, ` ${clock(side.duration)} · ${side.channels === 1 ? 'モノラル' : side.channels === 2 ? 'ステレオ' : `${side.channels} ch`}`)),
                svg('svg', { class: 'wave', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${which === 'before' ? '前' : '後'}の版の波形`, 'data-testid': `wave-${which}` },
                    svg('rect', { class: 'wave-bg', x: 0, y: 0, width, height: H }), ...marks, svg('path', { class: 'wave-line', d: path })));
        };
        const play = (which: 'before' | 'after', at: number) => h('button', {
            type: 'button', class: 'btn btn-sm', 'data-testid': `play-${which}`, title: `${which === 'before' ? '前' : '後'}の版を ${clock(at)} の少し前から聞く`,
            onclick: () => { void this.play(which === 'before' ? beforeId : afterId, at); },
        }, which === 'before' ? '▶ 前' : '▶ 後');
        return h('section', { class: 'card doc-diff audio-diff', 'data-testid': 'audio-diff' },
            h('h2', { class: 'doc-diff-title' }, icon('file'), ' 音の差分',
                h('span', { class: 'muted small' }, ` 足した ${counts.added} · 消した ${counts.removed} · 変えた ${counts.changed}（${clock(d.before.duration)} → ${clock(d.after.duration)}）`)),
            wave(d.before, 'before', beforeId),
            wave(d.after, 'after', afterId),
            d.tags.length ? h('table', { class: 'table tag-table', 'data-testid': 'audio-tags' },
                h('thead', {}, h('tr', {}, h('th', {}, 'タグ'), h('th', {}, '前'), h('th', {}, '後'))),
                h('tbody', {}, ...d.tags.map((t) => h('tr', {}, h('td', {}, t.label), h('td', { class: 'cell-before' }, t.before ?? '（無し）'), h('td', { class: 'cell-after' }, t.after ?? '（無し）'))))) : null,
            d.regions.length ? h('ol', { class: 'block-list' }, ...d.regions.map((r) => h('li', { class: `audio-region st-${r.state}`, 'data-testid': 'audio-region' },
                h('span', { class: `badge badge-slide-${r.state}` }, r.gainDb !== undefined ? '音量' : AUDIO_LABEL[r.state]),
                h('span', { class: 'audio-region-text' }, regionText(r)),
                h('span', { class: 'spacer' }),
                r.state !== 'added' ? play('before', r.before[0]) : null,
                r.state !== 'removed' ? play('after', r.after[0]) : null)))
                : h('p', { class: 'muted small' }, d.tags.length ? '音は同じです（タグだけが変わりました）。' : '聞こえ方は同じです（書き出し直しなど、ファイルの作りだけが変わりました）。'),
            h('p', { class: 'muted small' }, '比べているのは音の聞こえ方（0.05 秒ごとの、帯域ごとの強さ）です。書き出し直し・形式の違い（mp3 と WAV など）の小さな揺れは同じとみなします。'));
    }

    // ---- 動画（設計 §5.4） ----

    /**
     * 動画の差分の欄。動画でない・開く口が無いなら null。コマの取り出しは長い動画で数十秒かかるので、
     * 欄だけ先に返し、出来たら中身を入れ替える（その間も下の部品の差分は見られる）。
     */
    private videoSection(id: string, base: string): HTMLElement | null {
        const open = this.opts.openVideo;
        if (!open || !this.s.isVideo() || this.s.commit(base).sha256 === this.s.commit(id).sha256) { return null; }
        const seq = this.renderSeq;
        const status = h('p', { class: 'muted small', 'data-testid': 'video-progress' }, 'コマを取り出しています…');
        const card = h('section', { class: 'card doc-diff video-diff', 'data-testid': 'video-diff', 'aria-busy': 'true' },
            h('h2', { class: 'doc-diff-title' }, icon('file'), ' 場面の差分'), status);
        // 入れ物ごと差し替える（描き終わる前に結果が出ても、まだ画面に無い欄の replaceWith は効かないため）
        const slot = h('div', { class: 'video-slot' }, card);
        let last = 0;
        void this.s.videoDiff(id, base, open, this.opts.decodeAudio, (done, total) => {
            const now = Date.now();
            if (now - last > 100 || done === total) { last = now; status.textContent = `コマを取り出しています… ${done} / ${total}`; }
        }).then((d) => {
            if (seq !== this.renderSeq) { return; }
            slot.replaceChildren(...(d ? [this.videoView(d, base, id)] : []));
        }, () => {
            if (seq !== this.renderSeq) { return; }
            card.removeAttribute('aria-busy');
            status.replaceWith(h('p', { class: 'muted small', 'data-testid': 'video-unreadable' },
                'この形の動画は、このブラウザでは読めませんでした（部品ごとの差分だけを出します）。Chrome は H.264（mp4）・VP8/VP9・AV1（webm）を読めます。HEVC（H.265）・ProRes は、PC によって読めません。'));
        });
        return slot;
    }

    private videoView(d: VideoDiff, beforeId: string, afterId: string): HTMLElement {
        const counts = { added: 0, removed: 0, changed: 0 };
        for (const r of d.regions) { counts[r.state]++; }
        const W = 800;
        const H = 24;
        const total = Math.max(d.before.duration, d.after.duration, 0.001);
        // 2 つの版を同じ時間の物差しで描く（長さの違いが見て分かる）
        const scale = (t: number) => (t / total) * W;
        const band = (which: 'before' | 'after', id: string) => {
            const side = d[which];
            const marks = d.regions.map((r) => {
                const [a, b] = r[which];
                const x = scale(a);
                return svg('rect', { class: `wave-region wave-${r.state}`, x, y: 0, width: Math.max(2, scale(b) - x), height: H });
            });
            return h('div', { class: 'wave-row' },
                h('div', { class: 'wave-label' }, h('strong', {}, which === 'before' ? '前' : '後'), ' ', h('code', {}, id.slice(0, 8)),
                    h('span', { class: 'muted small' }, ` ${clock(side.duration)} · ${side.width}×${side.height}`)),
                svg('svg', { class: 'wave video-band', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${which === 'before' ? '前' : '後'}の版の時間の帯`, 'data-testid': `band-${which}` },
                    svg('rect', { class: 'wave-bg', x: 0, y: 0, width: scale(side.duration), height: H }), ...marks));
        };
        const player = h('video', { class: 'video-player', controls: true, muted: false, preload: 'metadata', 'data-testid': 'video-player', hidden: true });
        const playing = h('p', { class: 'muted small', 'data-testid': 'video-playing', hidden: true });
        const play = (which: 'before' | 'after', at: number) => h('button', {
            type: 'button', class: 'btn btn-sm', 'data-testid': `play-${which}`, title: `${which === 'before' ? '前' : '後'}の版を ${clock(at)} の少し前から見る`,
            onclick: () => { void this.playVideo(player, playing, which, which === 'before' ? beforeId : afterId, at); },
        }, which === 'before' ? '▶ 前' : '▶ 後');
        const thumb = (src: string | undefined, label: string) => src
            ? h('img', { class: 'video-thumb', src, alt: label, title: label, width: 120 })
            : h('span', { class: 'video-thumb video-thumb-none muted small' }, '—');
        const sceneText = (r: VideoRegion): string => {
            if (r.state === 'added') { return `${clock(r.after[0])} に ${secs(r.after[1] - r.after[0])}の場面を足した`; }
            if (r.state === 'removed') { return `前の版の ${clock(r.before[0])}〜${clock(r.before[1])}（${secs(r.before[1] - r.before[0])}）の場面を消した`; }
            return `前の版の ${clock(r.before[0])}〜${clock(r.before[1])} を、${clock(r.after[0])}〜${clock(r.after[1])}（${secs(r.after[1] - r.after[0])}）に変えた`;
        };
        return h('section', { class: 'card doc-diff video-diff', 'data-testid': 'video-diff' },
            h('h2', { class: 'doc-diff-title' }, icon('file'), ' 場面の差分',
                h('span', { class: 'muted small' }, ` 足した ${counts.added} · 消した ${counts.removed} · 変えた ${counts.changed}（${clock(d.before.duration)} → ${clock(d.after.duration)}）`)),
            band('before', beforeId),
            band('after', afterId),
            d.regions.length ? h('ol', { class: 'block-list' }, ...d.regions.map((r) => h('li', { class: `audio-region video-region st-${r.state}`, 'data-testid': 'video-region' },
                h('span', { class: `badge badge-slide-${r.state}` }, AUDIO_LABEL[r.state]),
                h('span', { class: 'video-thumbs' }, thumb(r.beforeThumb, '前の版のこの場面'), h('span', { class: 'muted' }, '→'), thumb(r.afterThumb, '後の版のこの場面')),
                h('span', { class: 'audio-region-text' }, sceneText(r)),
                h('span', { class: 'spacer' }),
                r.state !== 'added' ? play('before', r.before[0]) : null,
                r.state !== 'removed' ? play('after', r.after[0]) : null)))
                : h('p', { class: 'muted small' }, '見え方は同じです（書き出し直しなど、ファイルの作りだけが変わりました）。'),
            player, playing,
            d.audio ? h('div', { class: 'video-audio', 'data-testid': 'video-audio' },
                h('h3', { class: 'small' }, `音の違い ${d.audio.length} か所`),
                d.audio.length ? h('ul', { class: 'block-list' }, ...d.audio.map((r) => h('li', { class: `audio-region st-${r.state}`, 'data-testid': 'video-audio-region' },
                    h('span', { class: `badge badge-slide-${r.state}` }, r.gainDb !== undefined ? '音量' : AUDIO_LABEL[r.state]),
                    h('span', { class: 'audio-region-text' }, regionText(r)))))
                    : h('p', { class: 'muted small' }, '音は同じです。'))
                : d.audioOnly ? h('p', { class: 'muted small', 'data-testid': 'video-audio' }, d.audioOnly === 'before' ? '前の版にだけ音があります（後の版で音を消しました）。' : '後の版にだけ音があります（後の版で音を入れました）。') : null,
            h('p', { class: 'muted small' }, `比べているのは見え方（${d.hop.toFixed(2)} 秒ごとのコマを 16×9 に縮めた絵）${d.audio ? 'と音の聞こえ方' : ''}です。書き出し直し・画質・大きさの違いの小さな揺れは同じとみなします。`));
    }

    /** 版の動画を、at 秒の少し前から欄の中で再生する（前と後を同じ所から見比べるため） */
    private async playVideo(player: HTMLVideoElement, label: HTMLElement, which: 'before' | 'after', id: string, at: number): Promise<void> {
        let url = this.videoUrls.get(id);
        if (!url) {
            const bytes = await this.s.materialize(id);
            url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: this.s.file.mimeType || 'video/mp4' }));
            this.videoUrls.set(id, url);
        }
        player.hidden = false;
        label.hidden = false;
        label.textContent = `${which === 'before' ? '前' : '後'}の版（${id.slice(0, 8)}）を ${clock(Math.max(0, at - 0.5))} から再生中`;
        if (player.src !== url) {
            const ready = new Promise((r) => player.addEventListener('loadedmetadata', r, { once: true }));
            player.src = url;
            await ready;
        }
        player.currentTime = Math.max(0, at - 0.5);
        await player.play().catch(() => undefined);
    }

    /** 版の音を、at 秒の少し前から鳴らす（ほかに鳴っている音は止める。前と後を同じ所から聞き比べるため） */
    private async play(id: string, at: number): Promise<void> {
        for (const p of this.players.values()) { p.audio.pause(); }
        let p = this.players.get(id);
        if (!p) {
            const bytes = await this.s.materialize(id);
            const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: this.s.file.mimeType || 'audio/*' }));
            p = { audio: new Audio(url), url };
            this.players.set(id, p);
        }
        p.audio.currentTime = Math.max(0, at - 0.5);
        await p.audio.play().catch(() => undefined);
    }

    private stopPlayers(): void {
        for (const p of this.players.values()) { p.audio.pause(); URL.revokeObjectURL(p.url); }
        this.players.clear();
        for (const u of this.videoUrls.values()) { URL.revokeObjectURL(u); }
        this.videoUrls.clear();
    }

    /** Word の本文・PowerPoint のスライドの文字の差分（段落・表の行・画像ごと。変わった段落の中は文字の単位で色を付ける） */
    private documentView(doc: DocumentDiff): HTMLElement {
        if (doc.kind === 'docx') {
            const added = doc.changes.filter((c) => c.state === 'added').length;
            const removed = doc.changes.filter((c) => c.state === 'removed').length;
            const changed = doc.changes.length - added - removed;
            return h('section', { class: 'card doc-diff', 'data-testid': 'doc-diff' },
                h('h2', { class: 'doc-diff-title' }, icon('file'), ' 本文の差分',
                    h('span', { class: 'muted small' }, ` 変えた ${changed} · 足した ${added} · 消した ${removed}（${doc.beforeBlocks} → ${doc.afterBlocks} かたまり）`)),
                doc.changes.length ? h('ol', { class: 'block-list' }, ...doc.changes.slice(0, BLOCK_LIMIT).map((c) => this.blockRow(c)))
                    : h('p', { class: 'muted small' }, '本文の文字・表・画像は同じです（書式や、文書の情報だけが変わりました）。'),
                doc.changes.length > BLOCK_LIMIT ? h('p', { class: 'muted small' }, `ほか ${doc.changes.length - BLOCK_LIMIT} か所が変わっています。`) : null,
                h('p', { class: 'muted small' }, '文字の書式（太字・色）・コメント・変更履歴の消した文字は比べていません。'));
        }
        const counts = { added: 0, removed: 0, changed: 0, moved: 0 };
        for (const x of doc.slides) { counts[x.state]++; }
        return h('section', { class: 'card doc-diff', 'data-testid': 'doc-diff' },
            h('h2', { class: 'doc-diff-title' }, icon('file'), ' スライドの差分',
                h('span', { class: 'muted small' }, ` 変えた ${counts.changed} · 足した ${counts.added} · 消した ${counts.removed} · 動かした ${counts.moved}（${doc.beforeSlides} → ${doc.afterSlides} 枚）`)),
            doc.slides.length ? h('div', { class: 'slide-list' }, ...doc.slides.map((x) => this.slideCard(x)))
                : h('p', { class: 'muted small' }, 'スライドの文字・表・画像・ノートは同じです（デザインや、配置だけが変わりました）。'),
            h('p', { class: 'muted small' }, '図形の位置・大きさ・色、アニメーションは比べていません。'));
    }

    private slideCard(x: SlideChange): HTMLElement {
        const no = x.state === 'removed' ? `スライド ${x.before!.no}` : x.state === 'moved' || x.moved ? `スライド ${x.before!.no} → ${x.after!.no}` : `スライド ${x.after!.no}`;
        const title = (x.after ?? x.before)!.title;
        const renamed = x.state === 'changed' && x.before!.title !== x.after!.title;
        return h('div', { class: `slide-card st-${x.state}`, 'data-testid': 'slide-change' },
            h('div', { class: 'slide-head' },
                h('span', { class: 'slide-no' }, no),
                h('strong', { class: 'slide-title' }, renamed ? `${x.before!.title} → ${x.after!.title}` : title),
                h('span', { class: `badge badge-slide-${x.state}` }, SLIDE_LABEL[x.state])),
            x.state === 'moved' ? h('p', { class: 'muted small slide-body' }, '中身は同じで、順番だけが変わりました。')
                : x.changes.length ? h('ol', { class: 'block-list' }, ...x.changes.slice(0, BLOCK_LIMIT).map((c) => this.blockRow(c)))
                    : h('p', { class: 'muted small slide-body' }, '文字は同じです（配置やデザインだけが変わりました）。'));
    }

    private blockRow(c: BlockChange): HTMLElement {
        const b = (c.after ?? c.before)!;
        const tag = h('span', { class: 'block-kind' }, !b.label || b.label === b.kind ? b.kind : b.label.startsWith(b.kind) ? b.label : `${b.kind} · ${b.label}`);
        const segs = (list: Seg[]) => list.map((g) => g.op === '=' ? document.createTextNode(g.text) : h(g.op === '+' ? 'ins' : 'del', {}, g.text));
        let body: Node;
        if (c.state === 'changed' && b.kind === '画像' || (c.state === 'changed' && c.before!.media !== c.after!.media && c.before!.text === c.after!.text)) {
            body = h('span', {}, `${c.after!.text}（中身を差し替えた）`);
        } else if (c.state === 'changed') {
            body = h('span', {}, ...segs(c.inline ?? []));
        } else {
            body = h(c.state === 'added' ? 'ins' : 'del', {}, b.text);
        }
        return h('li', { class: `block-row block-${c.state}`, 'data-testid': 'block-change' },
            h('span', { class: `block-mark mark-${c.state}`, 'aria-label': BLOCK_LABEL[c.state] }, c.state === 'added' ? '+' : c.state === 'removed' ? '−' : '~'),
            tag, h('span', { class: 'block-text' }, body));
    }

    /** シート 1 枚のセルの差分（GitLab の左右に並べる差分の形: 番地 | 前 | 後） */
    private cellTable(sd: SheetDiff): HTMLElement {
        if (!sd.changes.length) {
            return h('div', { class: 'diff-file-body muted small' }, 'セルの値・式・書式は同じです（文字の表の番号の並びなど、内部の書き方だけが変わりました）。');
        }
        const show = (c: Cell | undefined) => c && (c.v !== '' || c.f !== undefined)
            ? h('div', {}, h('span', { class: 'cell-v' }, c.v === '' ? '（空）' : c.v), c.f !== undefined ? h('code', { class: 'cell-f' }, `=${c.f}`) : null, c.s ? h('span', { class: 'cell-s', title: '書式の番号（xl/styles.xml）' }, `書式 ${c.s}`) : null)
            : h('span', { class: 'muted' }, c?.s ? `（空・書式 ${c.s}）` : '—');
        const rows = sd.changes.slice(0, CELL_LIMIT).map((c) => h('tr', { class: `cell-row cell-${c.state}`, 'data-testid': 'cell-row' },
            h('th', { scope: 'row', class: 'cell-ref', title: c.beforeRef ? `前の版では ${c.beforeRef}（行の挿入・削除で動いた）` : undefined }, c.beforeRef ? h('span', { class: 'cell-moved' }, `${c.beforeRef} →`) : null, c.ref),
            h('td', { class: 'cell-before' }, show(c.before)),
            h('td', { class: 'cell-after' }, show(c.after)),
            h('td', { class: 'cell-state' }, h('span', { class: `badge badge-cell-${c.state}` }, CELL_LABEL[c.state]))));
        const rowNote = [
            sd.insertedRows.length ? `行を ${sd.insertedRows.length} 行挿入（${sd.insertedRows.slice(0, 5).join('・')}${sd.insertedRows.length > 5 ? ' ほか' : ''} 行目）` : '',
            sd.deletedRows.length ? `行を ${sd.deletedRows.length} 行削除（前の版の ${sd.deletedRows.slice(0, 5).join('・')}${sd.deletedRows.length > 5 ? ' ほか' : ''} 行目）` : '',
        ].filter(Boolean).join('、');
        return h('div', { class: 'cell-diff' },
            rowNote ? h('p', { class: 'cell-rows small', 'data-testid': 'row-note' }, `${rowNote}。それより下の行は中身で対応付けて比べています。`) : null,
            h('table', { class: 'cell-table' },
                h('thead', {}, h('tr', {}, h('th', { class: 'cell-ref' }, 'セル'), h('th', {}, '前'), h('th', {}, '後'), h('th', {}, ''))),
                h('tbody', {}, ...rows)),
            sd.changes.length > CELL_LIMIT ? h('p', { class: 'muted small cell-more' }, `ほか ${sd.changes.length - CELL_LIMIT} 個のセルが変わっています（全部は、取り出して Excel で見てください）。`) : null,
            h('p', { class: 'muted small cell-more' }, '値は Excel が最後に保存したときの値です（ここでは計算し直しません）。日付は通し番号のまま出ます。'));
    }

    private branchesPage(): HTMLElement {
        const repo = this.s.repo;
        const mainId = repo.branches[MAIN];
        const list = h('ul', { class: 'card card-flush branch-list' });
        for (const b of this.sortedBranches()) {
            const c = this.s.commit(repo.branches[b]);
            const ab = b === MAIN ? null : aheadBehind(repo, mainId, repo.branches[b]);
            list.append(h('li', { class: 'branch-row', 'data-testid': 'branch-row', 'data-branch': b },
                h('div', { class: 'br-body' },
                    h('div', {}, icon('branch'), ' ', h('a', { class: 'branch-name', href: href('commits', b) }, b === MAIN ? MAIN : b),
                        b === MAIN ? h('span', { class: 'badge badge-info' }, '本線 · Drive に見えている版') : null),
                    h('div', { class: 'muted small' }, h('a', { class: 'sha-link', href: href('commit', c.id) }, c.id.slice(0, 8)), ' · ', c.message, ' · ', timeAgo(c.time))),
                ab ? h('div', { class: 'ahead-behind', title: `本線より ${ab.behind} 版遅れ、${ab.ahead} 版進んでいます` },
                    h('span', { class: 'behind' }, `${ab.behind}`), h('span', { class: 'sep' }, '|'), h('span', { class: 'ahead' }, `${ab.ahead}`)) : h('div', { class: 'ahead-behind' }),
                h('div', { class: 'br-actions' },
                    this.opts.demoEdit && b !== MAIN ? h('button', { class: 'btn btn-sm btn-dashed', 'data-testid': 'demo-edit', onclick: () => this.demoUpload(b) }, '見本の編集を上げる') : null,
                    h('button', { class: 'btn btn-sm', 'data-testid': 'upload', onclick: () => this.uploadDialog(b) }, icon('upload'), ' 上げる'),
                    b !== MAIN ? h('a', { class: 'btn btn-sm', href: href('compare', MAIN, b) }, '比較') : null,
                    b !== MAIN && ab && ab.ahead > 0 ? h('button', { class: 'btn btn-sm btn-confirm', 'data-testid': 'adopt', onclick: () => this.adopt(b) }, icon('merge'), ' 本線に採用') : null)));
        }
        return h('div', {},
            h('div', { class: 'page-head' }, h('h1', {}, 'ブランチ'), h('span', { class: 'spacer' }),
                h('button', { class: 'btn btn-confirm', 'data-testid': 'new-branch', onclick: () => this.newBranchDialog(mainId) }, '新しいブランチ')),
            h('p', { class: 'muted small' }, '数字は本線に対して「遅れている版 | 進んでいる版」。採用すると、Drive のファイルがそのブランチの中身になります（中身を混ぜることはしません）。'),
            list);
    }

    private graphPage(): HTMLElement {
        const graph = renderGraph(this.s.repo, null, (id) => this.go(href('commit', id)));
        return h('div', {},
            h('div', { class: 'page-head' }, h('h1', {}, 'グラフ')),
            h('p', { class: 'muted small' }, '新しい版が上。線はブランチ、白抜きの点は採用（合流）。右端は、その版で新しく層に入れた量。'),
            h('section', { class: 'card card-flush graph-card', 'aria-label': '版とブランチの図' }, graph));
    }

    private async comparePage(fromArg?: string, toArg?: string): Promise<HTMLElement> {
        const repo = this.s.repo;
        const fromRef = fromArg ?? MAIN;
        const toRef = toArg ?? this.sortedBranches().find((b) => b !== MAIN) ?? MAIN;
        const options = (cur: string) => [
            ...this.sortedBranches().map((b) => h('option', { value: b, selected: b === cur }, `ブランチ ${branchLabel(b)}`)),
            ...orderCommits(repo).map((c) => h('option', { value: c.id, selected: c.id === cur }, `${c.id.slice(0, 8)} ${c.message.slice(0, 30)}`)),
        ];
        const from = h('select', { class: 'select', 'data-testid': 'compare-from' }, ...options(fromRef));
        const to = h('select', { class: 'select', 'data-testid': 'compare-to' }, ...options(toRef));
        const out = h('div', {},
            h('div', { class: 'page-head' }, h('h1', {}, '比較')),
            h('p', { class: 'muted small' }, '2 つのブランチ・版の中身を、部品ごとに比べます。'),
            h('div', { class: 'card compare-bar' },
                h('label', {}, h('span', { class: 'muted' }, '元 '), from),
                h('span', { class: 'muted' }, '…'),
                h('label', {}, h('span', { class: 'muted' }, '先 '), to),
                h('button', { class: 'btn btn-confirm', 'data-testid': 'compare-go', onclick: () => this.go(href('compare', from.value, to.value)) }, '比較')));
        if (fromArg === undefined) { return out; }
        const a = this.resolve(fromRef);
        const b = this.resolve(toRef);
        if (!a || !b) { throw new Error('比べるブランチ・版がありません'); }
        const only = [...ancestors(repo, b)].filter((x) => !ancestors(repo, a).has(x)).map((x) => this.s.commit(x)).sort((x, y) => y.time.localeCompare(x.time));
        const d = await this.s.diff(b, a);
        const sheets = await this.s.cellDiff(b, a).catch(() => [] as SheetDiff[]);
        const doc = await this.s.documentDiff(b, a).catch(() => null);
        const audio = await this.audioSection(b, a) ?? this.videoSection(b, a);
        out.append(
            h('h2', { class: 'section-title' }, `コミット ${only.length} 件`),
            only.length ? h('ul', { class: 'card card-flush commit-list' }, ...only.map((c) => this.commitRow(c))) : h('p', { class: 'muted' }, '先にだけある版はありません。'),
            ...(doc ? [this.documentView(doc)] : []),
            ...(audio ? [audio] : []),
            h('h2', { class: 'section-title' }, '変わった部品'),
            this.diffView(d.rows, true, sheets, !!doc || !!audio));
        return out;
    }

    // ---- 操作 ----

    private recordNow(): void {
        void (async () => {
            const v = await formDialog('Drive の今の版を記録', [{ name: 'msg', label: 'コミットの説明（あとで一覧に出ます）', type: 'text', testid: 'prompt-input' }], '記録する');
            if (!v) { return; }
            await this.run('記録し', async () => {
                const c = await this.s.record(String(v.msg));
                return c ? { msg: '記録しました', next: href('commit', c.id) } : { msg: 'もう記録されています' };
            });
        })();
    }

    private uploadDialog(branch: string): void {
        void (async () => {
            const v = await formDialog('ファイルを上げる', [
                { name: 'file', label: 'ファイル', type: 'file', testid: 'upload-input' },
                { name: 'branch', label: '上げる先のブランチ', type: 'select', value: branch, testid: 'upload-branch', options: this.sortedBranches().map((b) => ({ value: b, label: branchLabel(b) })), help: '本線に上げると、Drive のファイルの中身がこのファイルに変わります（今の中身は版として残ります）。' },
                { name: 'msg', label: 'コミットの説明', type: 'text', testid: 'upload-msg' },
            ], '上げる', 'upload-dialog');
            if (!v) { return; }
            const f = v.file as File;
            const target = String(v.branch);
            if (f.name.split('.').pop()?.toLowerCase() !== this.s.file.name.split('.').pop()?.toLowerCase()) {
                if (!(await confirmDialog('拡張子が違います', [`「${f.name}」を「${this.s.file.name}」の版として上げようとしています。よろしいですか。`], '上げる'))) { return; }
            }
            const bytes = new Uint8Array(await f.arrayBuffer());
            await this.run('上げ', async () => {
                const c = await this.s.commitFile(target, bytes, String(v.msg) || f.name);
                return { next: href('commit', c.id) };
            });
        })();
    }

    private async demoUpload(branch: string): Promise<void> {
        this.demoCount++;
        const n = this.demoCount;
        await this.run('見本の編集を上げ', async () => { await this.s.commitFile(branch, this.opts.demoEdit!(n), this.opts.demoMessage?.(n) ?? `案 ${n}: 6 月の売上を見直す`); });
    }

    private newBranchDialog(at: string | null | undefined): void {
        if (!at) { return; }
        void (async () => {
            const repo = this.s.repo;
            const v = await formDialog('新しいブランチ', [
                { name: 'name', label: 'ブランチの名前', type: 'text', testid: 'prompt-input' },
                { name: 'from', label: '作成元', type: 'select', value: at, testid: 'new-branch-from', options: [
                    ...this.sortedBranches().map((b) => ({ value: repo.branches[b], label: `ブランチ ${branchLabel(b)}（${repo.branches[b].slice(0, 8)}）` })),
                    ...(Object.values(repo.branches).includes(at) ? [] : [{ value: at, label: `版 ${at.slice(0, 8)}` }]),
                ] },
            ], 'ブランチを作る', 'new-branch-dialog');
            if (!v || !v.name) { return; }
            const name = String(v.name);
            await this.run('ブランチを作り', async () => {
                await this.s.createBranch(name, String(v.from));
                return { msg: `ブランチ「${name}」を作りました。「上げる」で、このブランチに版を足せます。`, next: '#/branches' };
            });
        })();
    }

    private download(c: Commit): void {
        void this.run('取り出し', async () => {
            const bytes = await this.s.materialize(c.id);
            const dot = this.s.file.name.lastIndexOf('.');
            const name = dot > 0 ? `${this.s.file.name.slice(0, dot)} (${c.id.slice(0, 7)})${this.s.file.name.slice(dot)}` : `${this.s.file.name} (${c.id.slice(0, 7)})`;
            const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: this.s.file.mimeType }));
            const a = h('a', { href: url });
            a.download = name;
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
            return { msg: `「${name}」として取り出しました（Drive のファイルは変わりません）` };
        });
    }

    private restore(c: Commit): void {
        void (async () => {
            const ok = await confirmDialog('この版に戻す', [
                `Drive の「${this.s.file.name}」の中身を、${formatTime(c.time)} の版（${c.message}）にします。`,
                '今の中身は消えません。本線の 1 つ前の版として残り、いつでもまた戻せます。',
                'Drive の画面で開いている人がいれば、その人の画面にも反映されます。',
            ], '戻す');
            if (!ok) { return; }
            await this.run('戻し', async () => { const r = await this.s.restore(c.id); return { msg: 'Drive のファイルを、選んだ版の中身にしました', next: href('commit', r.id) }; });
        })();
    }

    private adopt(branch: string): void {
        void (async () => {
            const ok = await confirmDialog(`「${branch}」を本線に採用`, [
                `Drive の「${this.s.file.name}」の中身を、ブランチ「${branch}」の先頭の中身にします（2 つの中身を混ぜることはしません）。`,
                '今の本線の中身は消えません。本線の 1 つ前の版として残ります。',
            ], '採用する');
            if (!ok) { return; }
            await this.run('採用し', async () => { const r = await this.s.adopt(branch); return { msg: `ブランチ「${branch}」を本線に採用しました`, next: href('commit', r.id) }; });
        })();
    }
}
