/**
 * 1 つのファイルの履歴の画面。図・選んだ版の詳しい説明・操作（記録・取り込み・ブランチ・上げる・戻す・採用・取り出す）。
 */
import { NeedFolderAccessError, type DiffRow, type Session } from '../core/engine.ts';
import { MAIN, own, type Commit } from '../core/repo.ts';
import { branchLabel, KIND_LABEL, renderGraph } from './graph.ts';
import { clear, confirmDialog, formatBytes, formatTime, h, promptDialog } from './dom.ts';

export interface ViewOptions {
    /** 見本のとき: 「見本の編集を上げる」で使う中身を作る */
    demoEdit?: (n: number) => Uint8Array;
    /** 履歴を置くフォルダに書けなかったとき、フォルダを選んでもらう（Picker）。選べなければ false */
    grantFolder?: () => Promise<boolean>;
}

const STATE_LABEL: Record<DiffRow['state'], string> = { added: '増えた', removed: '消えた', changed: '変わった', same: '同じ' };

export class HistoryView {
    readonly root: HTMLElement;
    private readonly s: Session;
    private readonly opts: ViewOptions;
    private selected: string | null = null;
    private compareWith: string | null = null;
    private busy = false;
    private demoCount = 0;
    private readonly toast = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite', 'data-testid': 'toast' });

    constructor(session: Session, opts: ViewOptions = {}) {
        this.s = session;
        this.opts = opts;
        this.root = h('div', { class: 'app' });
    }

    async start(): Promise<void> {
        this.selected = this.s.repo.branches[MAIN] ?? null;
        await this.render();
    }

    private say(text: string, kind: 'ok' | 'err' = 'ok'): void {
        this.toast.textContent = text;
        this.toast.className = `toast toast-${kind} is-shown`;
        this.toast.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    }

    /** 操作を 1 つ行う。間は画面を止め、失敗したら知らせる。フォルダの許可が要るときは選んでもらってやり直す */
    private async run(label: string, fn: () => Promise<string | void>): Promise<void> {
        if (this.busy) { return; }
        this.busy = true;
        this.root.classList.add('is-busy');
        this.say(`${label}…`);
        try {
            let msg: string | void;
            try {
                msg = await fn();
            } catch (e) {
                if (e instanceof NeedFolderAccessError && this.opts.grantFolder && (await this.opts.grantFolder())) {
                    msg = await fn();
                } else {
                    throw e;
                }
            }
            for (const r of this.s.lastRenamed) {
                this.say(`ほかの人が同時にブランチ「${r.name}」を進めていたため、片方を「${r.movedTo}」として残しました。`, 'err');
            }
            if (this.s.lastRenamed.length === 0) { this.say(msg || `${label}ました`); }
        } catch (e) {
            this.say(e instanceof Error ? e.message : String(e), 'err');
        } finally {
            this.busy = false;
            this.root.classList.remove('is-busy');
            await this.render();
        }
    }

    private async render(): Promise<void> {
        const st = await this.s.status().catch(() => null);
        const repo = this.s.repo;
        const hasCommits = Object.keys(repo.commits).length > 0;
        if (this.selected && !own(repo.commits, this.selected)) { this.selected = repo.branches[MAIN] ?? null; }
        clear(this.root);
        const file = this.s.file;
        const header = h('header', { class: 'top' },
            h('div', { class: 'brand' }, 'verEve', h('span', { class: 'brand-sub' }, 'Drive の版とブランチ')),
            h('div', { class: 'file' },
                h('span', { class: 'file-name', 'data-testid': 'file-name' }, file.name),
                file.webViewLink && file.webViewLink !== '#' ? h('a', { href: file.webViewLink, target: '_blank', rel: 'noopener', class: 'link' }, 'Drive で開く') : null),
            st ? h('div', { class: `status ${st.recorded ? 'status-ok' : 'status-warn'}`, 'data-testid': 'status' },
                st.recorded ? 'Drive の今の版は記録済み' : hasCommits ? 'Drive に記録していない変更があります' : 'まだ記録がありません') : null);
        const toolbar = h('div', { class: 'toolbar' });
        if (!hasCommits) {
            toolbar.append(
                h('button', { class: 'btn btn-primary', 'data-testid': 'import', onclick: () => this.run('Drive に残っている版を取り込み', async () => {
                    const r = await this.s.importRevisions((d, t, what) => this.say(`${what}（${d}/${t}）`));
                    this.selected = this.s.repo.branches[MAIN] ?? null;
                    return `Drive に残っていた版を ${r.imported} 個取り込みました${r.skipped ? `（${r.skipped} 個は読めませんでした）` : ''}`;
                }) }, 'Drive に残っている版を取り込む'),
                h('span', { class: 'hint' }, 'Drive はふつう 30 日分の版を残しています。取り込んだ版は、それより古くなっても消えません。'));
        } else {
            toolbar.append(
                h('button', { class: 'btn btn-primary', 'data-testid': 'record', disabled: !!st?.recorded, onclick: () => this.recordNow() }, 'Drive の今の版を記録'),
                h('button', { class: 'btn', 'data-testid': 'new-branch', onclick: () => this.newBranch(this.selected ?? repo.branches[MAIN]) }, 'ブランチを作る'),
                this.uploadControl(),
                this.opts.demoEdit ? h('button', { class: 'btn btn-ghost', 'data-testid': 'demo-edit', onclick: () => this.demoUpload() }, '見本の編集を上げる') : '');
        }
        const main = h('main', { class: 'body' });
        if (hasCommits) {
            const graph = renderGraph(repo, this.selected, (id) => { this.selected = id; this.compareWith = null; void this.render(); });
            main.append(h('section', { class: 'pane pane-graph', 'aria-label': '版とブランチの図' }, graph));
            main.append(h('section', { class: 'pane pane-detail', 'aria-label': '選んだ版', 'data-testid': 'detail' }, await this.detail()));
        } else {
            main.append(h('section', { class: 'empty' },
                h('h2', {}, 'このファイルの履歴を始めましょう'),
                h('p', {}, 'ファイル名に v1・v2 を付けなくても、版を残し、ブランチを分け、前の版にさかのぼれます。'),
                h('p', {}, '履歴は、このファイルと同じフォルダの「.vereve」フォルダに置きます。中身は Google と、あなたのパソコンの外には出ません。')));
        }
        const store = this.s.storage();
        const footer = hasCommits ? h('footer', { class: 'foot', 'data-testid': 'storage' },
            `層の合計 ${formatBytes(store.layers)}`,
            h('span', { class: 'muted' }, `（Drive の版で丸ごと持つと ${formatBytes(store.whole)}・${Object.keys(repo.commits).length} 版）`)) : null;
        // 読めなかった図の情報のファイルがあれば知らせる（そのファイルにしか無い版は見えていない）
        const broken = this.s.unreadable.length
            ? h('p', { class: 'err', role: 'alert', 'data-testid': 'unreadable' },
                `読めなかった図の情報のファイルが ${this.s.unreadable.length} 個あります（${this.s.unreadable.map((u) => `${u.name}: ${u.reason}`).join(' / ')}）。そのファイルにしか無い版は表示されていません。`)
            : null;
        this.root.append(header, broken ?? '', toolbar, this.toast, main, footer ?? '');
    }

    private uploadControl(): HTMLElement {
        const repo = this.s.repo;
        const select = h('select', { class: 'select', 'aria-label': '上げる先のブランチ', 'data-testid': 'upload-branch' },
            ...Object.keys(repo.branches).sort((a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : a.localeCompare(b))).map((b) => h('option', { value: b }, branchLabel(b))));
        const input = h('input', {
            type: 'file', class: 'visually-hidden', 'data-testid': 'upload-input',
            onchange: () => {
                const f = input.files?.[0];
                input.value = '';
                if (f) { void this.upload(select.value, f); }
            },
        });
        return h('span', { class: 'upload' },
            h('button', { class: 'btn', onclick: () => input.click() }, '手元のファイルを上げる'), h('span', { class: 'muted' }, '先:'), select, input);
    }

    private recordNow(): void {
        void (async () => {
            const msg = await promptDialog('Drive の今の版を記録', 'この版の説明（あとで図に出ます）', '記録する', '');
            if (msg === null) { return; }
            await this.run('記録し', async () => {
                const c = await this.s.record(msg);
                if (c) { this.selected = c.id; return '記録しました'; }
                return 'もう記録されています';
            });
        })();
    }

    private async upload(branch: string, f: File): Promise<void> {
        if (f.name.split('.').pop()?.toLowerCase() !== this.s.file.name.split('.').pop()?.toLowerCase()) {
            if (!(await confirmDialog('拡張子が違います', [`「${f.name}」を「${this.s.file.name}」の版として上げようとしています。よろしいですか。`], '上げる'))) { return; }
        }
        const msg = await promptDialog(`「${branchLabel(branch)}」に上げる`, 'この版の説明', '上げる', f.name);
        if (msg === null) { return; }
        if (branch === MAIN && !(await confirmDialog('本線に上げる', ['本線に上げると、Drive のファイルの中身がこのファイルに変わります（今の中身は版として残ります）。'], '上げる'))) { return; }
        const bytes = new Uint8Array(await f.arrayBuffer());
        await this.run('上げ', async () => { const c = await this.s.commitFile(branch, bytes, msg); this.selected = c.id; });
    }

    private async demoUpload(): Promise<void> {
        const branches = Object.keys(this.s.repo.branches).filter((b) => b !== MAIN);
        const here = this.selected ? this.s.repo.commits[this.selected]?.branch : undefined;
        const branch = here && branches.includes(here) ? here : branches[0];
        if (!branch) { this.say('先に「ブランチを作る」で、見本の編集を上げるブランチを作ってください。', 'err'); return; }
        this.demoCount++;
        const n = this.demoCount;
        await this.run('見本の編集を上げ', async () => { const c = await this.s.commitFile(branch, this.opts.demoEdit!(n), `案 ${n}: 6 月の売上を見直す`); this.selected = c.id; });
    }

    private newBranch(at: string | null | undefined): void {
        if (!at) { return; }
        void (async () => {
            const name = await promptDialog('ブランチを作る', `${at.slice(0, 7)} の版から分けます。ブランチの名前`, '作る', '');
            if (name === null) { return; }
            await this.run('ブランチを作り', async () => { await this.s.createBranch(name, at); return `ブランチ「${name}」を作りました。「手元のファイルを上げる」で、このブランチに版を足せます。`; });
        })();
    }

    private async detail(): Promise<HTMLElement> {
        if (!this.selected) { return h('p', {}, '版を選んでください'); }
        const c = this.s.commit(this.selected);
        const repo = this.s.repo;
        const headsHere = Object.entries(repo.branches).filter(([, id]) => id === c.id).map(([b]) => b);
        const isMainHead = repo.branches[MAIN] === c.id;
        const box = h('div', { class: 'detail' });
        box.append(
            h('h2', { class: 'detail-title' }, c.message),
            h('dl', { class: 'props' },
                h('dt', {}, '版'), h('dd', {}, h('code', {}, c.id.slice(0, 7)), ` ${KIND_LABEL[c.kind]}`),
                h('dt', {}, '作った人'), h('dd', {}, c.author),
                h('dt', {}, '日時'), h('dd', {}, formatTime(c.time)),
                h('dt', {}, 'ブランチ'), h('dd', {}, headsHere.length ? headsHere.map(branchLabel).join('、') + '（の先頭）' : branchLabel(c.branch)),
                h('dt', {}, '大きさ'), h('dd', {}, formatBytes(c.size)),
                h('dt', {}, 'この版の層'), h('dd', { 'data-testid': 'layer-size' }, c.added === 0 ? '0（前の層の部品だけで組み立てられます）' : `${formatBytes(c.added)}（ファイル全体の ${((c.added / Math.max(1, c.size)) * 100).toFixed(c.added / c.size < 0.01 ? 2 : 0)}%）`)));
        const actions = h('div', { class: 'actions' },
            h('button', { class: 'btn', 'data-testid': 'download', onclick: () => this.download(c) }, '取り出す（ダウンロード）'),
            !isMainHead ? h('button', { class: 'btn', 'data-testid': 'restore', onclick: () => this.restore(c) }, 'この版に戻す') : null,
            h('button', { class: 'btn', onclick: () => this.newBranch(c.id) }, 'ここからブランチを作る'),
            ...headsHere.filter((b) => b !== MAIN).map((b) => h('button', { class: 'btn btn-primary', 'data-testid': 'adopt', onclick: () => this.adopt(b) }, `「${b}」を本線に採用`)));
        box.append(actions);
        // 比べる
        const others = Object.values(repo.commits).filter((x) => x.id !== c.id).sort((a, b) => b.time.localeCompare(a.time));
        const base = this.compareWith ?? c.parents[0] ?? null;
        const sel = h('select', { class: 'select', 'data-testid': 'compare', onchange: () => { this.compareWith = sel.value || null; void this.render(); } },
            h('option', { value: '' }, c.parents[0] ? '1 つ前の版' : '（比べる版なし）'),
            ...others.map((o) => h('option', { value: o.id, selected: this.compareWith === o.id }, `${o.id.slice(0, 7)} ${o.message.slice(0, 30)}（${formatTime(o.time)}）`)));
        box.append(h('div', { class: 'compare' }, h('h3', {}, '比べる'), h('label', { class: 'muted' }, '相手: ', sel)));
        try {
            const d = await this.s.diff(c.id, base ?? undefined);
            box.append(this.diffTable(d.rows, !!d.base));
        } catch (e) {
            box.append(h('p', { class: 'err' }, `比べられませんでした: ${e instanceof Error ? e.message : String(e)}`));
        }
        return box;
    }

    private diffTable(rows: DiffRow[], hasBase: boolean): HTMLElement {
        const changed = rows.filter((r) => r.state !== 'same');
        const same = rows.filter((r) => r.state === 'same');
        const row = (r: DiffRow) => h('tr', { class: `st-${r.state}`, 'data-testid': 'diff-row' },
            h('td', {}, h('span', { class: `badge badge-${r.state}` }, STATE_LABEL[r.state])),
            h('td', { title: r.name }, r.label),
            h('td', { class: 'num' }, r.before !== undefined ? formatBytes(r.before) : '—'),
            h('td', { class: 'num' }, r.after !== undefined ? formatBytes(r.after) : '—'));
        const table = h('table', { class: 'diff' },
            h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, '部品'), h('th', { class: 'num' }, '前'), h('th', { class: 'num' }, '後'))),
            h('tbody', {}, ...(hasBase ? changed : rows).map(row)));
        const wrap = h('div', {}, table);
        if (hasBase && changed.length === 0) { wrap.prepend(h('p', { class: 'muted' }, '中身は同じです。')); }
        if (hasBase && same.length) {
            wrap.append(h('details', { class: 'same' }, h('summary', {}, `変わらなかった部品 ${same.length} 個（層に入れていません）`),
                h('table', { class: 'diff' }, h('tbody', {}, ...same.map(row)))));
        }
        wrap.append(h('p', { class: 'muted small' }, 'セルの値・段落の文字の違いは、次の段で出します（いまは、どの部品が変わったかまで）。'));
        return wrap;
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
            return `「${name}」として取り出しました（Drive のファイルは変わりません）`;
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
            await this.run('戻し', async () => { const r = await this.s.restore(c.id); this.selected = r.id; return 'Drive のファイルを、選んだ版の中身にしました'; });
        })();
    }

    private adopt(branch: string): void {
        void (async () => {
            const ok = await confirmDialog(`「${branch}」を本線に採用`, [
                `Drive の「${this.s.file.name}」の中身を、ブランチ「${branch}」の先頭の中身にします（2 つの中身を混ぜることはしません）。`,
                '今の本線の中身は消えません。本線の 1 つ前の版として残ります。',
            ], '採用する');
            if (!ok) { return; }
            await this.run('採用し', async () => { const r = await this.s.adopt(branch); this.selected = r.id; return `ブランチ「${branch}」を本線に採用しました`; });
        })();
    }
}
