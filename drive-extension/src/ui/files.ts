/**
 * ファイルの一覧と、ファイルごとの版の並び（自分の系列と、チームの人の系列）。
 * 違いの表示・ダウンロード・この版に戻す、をここから行う。
 *
 * 言葉: 利用者に Git の言葉（コミット・ブランチ・マージ）を見せない。「版」「記録」「系列（だれの PC の履歴か）」と言う。
 */
import { collapse, diffLines, splitLines } from '../core/diff.js';
import type { Version } from '../core/engine.js';
import { decodeText } from '../core/text.js';
import { getEngine } from '../platform/runtime.js';
import { callOp, errorMessage } from './client.js';
import { clear, formatSize, formatTime, h, laneColor, toast } from './dom.js';

export async function renderFiles(main: HTMLElement, go: (hash: string) => void): Promise<void> {
    const engine = await getEngine();
    const files = await engine.files();
    const filter = h('input', { type: 'search', id: 'file-filter', placeholder: 'ファイル名で絞り込む', 'aria-label': 'ファイル名で絞り込む' });
    const tbody = h('tbody', {});
    const draw = () => {
        clear(tbody);
        const q = filter.value.trim().toLowerCase();
        const shown = files.filter((f) => !q || f.path.toLowerCase().includes(q));
        if (!shown.length) {
            tbody.append(h('tr', {}, h('td', { colspan: 5, className: 'empty' }, files.length ? '当てはまるファイルがありません。' : 'まだ記録がありません。フォルダの中のファイルを保存すると、ここに出ます。')));
        }
        for (const f of shown) {
            const link = h('a', { href: `#file/${encodeURIComponent(f.path)}` }, f.path);
            tbody.append(h('tr', {},
                h('td', { className: 'path' }, link, f.present ? null : h('span', { className: 'tag tag-muted' }, 'フォルダに無い')),
                h('td', {}, f.lastOwn ? h('span', {}, f.lastAuthor, h('span', { className: 'tag' }, 'この PC')) : f.lastAuthor),
                h('td', { className: 'nowrap' }, formatTime(f.lastTime)),
                h('td', { className: 'num' }, String(f.versions)),
                h('td', { className: 'num' }, String(f.devices)),
            ));
        }
    };
    filter.addEventListener('input', draw);
    main.append(
        h('h1', {}, 'ファイルと履歴'),
        h('p', { className: 'lead' }, 'ファイルを選ぶと、保存ごとの版が並びます。チームの人の版は、その人の PC の名前で分けて表示します。'),
        filter,
        h('table', { className: 'grid' },
            h('caption', { className: 'sr-only' }, '記録のあるファイル'),
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'ファイル'), h('th', { scope: 'col' }, '最後に変えた人'), h('th', { scope: 'col' }, '日時'), h('th', { scope: 'col' }, '版の数'), h('th', { scope: 'col' }, '系列'))),
            tbody),
    );
    draw();
    void go;
}

async function versionBytes(file: string): Promise<Uint8Array> {
    const engine = await getEngine();
    return new Uint8Array(await (await engine.readVersion(file)).arrayBuffer());
}

function download(name: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 「報告書.docx」→「報告書 (2026-12-15 10.30).docx」。ダウンロードした版が今のファイルを上書きしないように */
function versionFileName(path: string, time: string): string {
    const base = path.slice(path.lastIndexOf('/') + 1);
    const d = new Date(time);
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
    const dot = base.lastIndexOf('.');
    return dot > 0 ? `${base.slice(0, dot)} (${stamp})${base.slice(dot)}` : `${base} (${stamp})`;
}

export async function renderFile(main: HTMLElement, path: string, go: (hash: string) => void): Promise<void> {
    const engine = await getEngine();
    const versions = await engine.versions(path);
    const current = await engine.currentFile(path);
    const diffBox = h('section', { className: 'diff', 'aria-live': 'polite', 'aria-label': '違いの表示' });
    const byFile = new Map<string, Set<string>>();
    for (const v of versions) { if (v.file) { (byFile.get(v.file) ?? byFile.set(v.file, new Set()).get(v.file)!).add(v.device); } }

    // 系列（端末）の凡例
    const lanes = new Map<string, { author: string; own: boolean }>();
    for (const v of versions) { if (!lanes.has(v.device)) { lanes.set(v.device, { author: v.author, own: v.own }); } }
    const legend = h('ul', { className: 'legend', 'aria-label': '系列（だれの PC の履歴か）' });
    for (const [dev, l] of lanes) {
        legend.append(h('li', {}, h('span', { className: 'dot', style: `background:${laneColor(dev, l.own)}`, 'aria-hidden': 'true' }), l.own ? `${l.author}（この PC）` : l.author));
    }

    const previousInLane = (v: Version): Version | undefined => versions.find((x) => x.device === v.device && x.time < v.time && x.file);

    async function showDiff(v: Version, against: 'prev' | 'current'): Promise<void> {
        clear(diffBox);
        const other = against === 'prev' ? previousInLane(v)?.file ?? null : current;
        const otherLabel = against === 'prev' ? 'ひとつ前の版' : '今のファイル';
        diffBox.append(h('h2', {}, `${formatTime(v.time)} の版と${otherLabel}の違い`));
        if (!v.file) { diffBox.append(h('p', {}, 'この記録は「消した」記録なので、中身はありません。')); return; }
        try {
            const a = other ? decodeText(await versionBytes(other)) : { text: '', encoding: 'utf-8' as const };
            const b = decodeText(await versionBytes(v.file));
            if (!a || !b) {
                diffBox.append(h('p', {}, 'このファイルは文字だけのファイルではないため（Word・Excel・画像など）、違いをここに表示できません。「ダウンロード」で版を取り出して、そのアプリで開いて比べてください。'));
                return;
            }
            const ops = diffLines(splitLines(a.text), splitLines(b.text));
            if (!ops) { diffBox.append(h('p', {}, '違いが大きすぎて表示できません。ダウンロードして比べてください。')); return; }
            if (!ops.some((o) => o.t !== '=')) { diffBox.append(h('p', {}, '中身は同じです。')); return; }
            const pre = h('div', { className: 'diff-lines', role: 'table', 'aria-label': '行ごとの違い' });
            for (const hk of collapse(ops)) {
                if (hk.t === 'skip') { pre.append(h('div', { className: 'skip', role: 'row' }, `… 同じ行が ${hk.count} 行 …`)); continue; }
                const sign = hk.t === '+' ? '+' : hk.t === '-' ? '−' : ' ';
                const label = hk.t === '+' ? '増えた行' : hk.t === '-' ? '消えた行' : '同じ行';
                pre.append(h('div', { className: `line ${hk.t === '+' ? 'add' : hk.t === '-' ? 'del' : ''}`, role: 'row' },
                    h('span', { className: 'sign', 'aria-label': label, role: 'cell' }, sign), h('span', { className: 'text', role: 'cell' }, hk.line || ' ')));
            }
            diffBox.append(h('p', { className: 'note' }, `緑の「+」が ${formatTime(v.time)} の版で増えた行、赤の「−」が${otherLabel}にあって、この版で消えた行です。`), pre);
        } catch (e) {
            diffBox.append(h('p', { className: 'alert' }, errorMessage(e)));
        }
        diffBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function restore(v: Version): Promise<void> {
        const dlg = h('dialog', { className: 'confirm', 'aria-labelledby': 'restore-title' });
        const ok = h('button', { type: 'button', className: 'primary danger' }, 'この版に戻す');
        const cancel = h('button', { type: 'button' }, 'やめる');
        dlg.append(
            h('h2', { id: 'restore-title' }, 'この版に戻しますか？'),
            h('p', {}, `フォルダの「${path}」を、${v.author} の ${formatTime(v.time)} の版で置き換えます。`),
            h('p', {}, '戻す前に、今の中身を記録します。あとから「元に戻す」で、今の状態に戻せます。'),
            h('p', { className: 'note' }, 'ファイルを Word や Excel で開いているときは、先に閉じてください。'),
            h('div', { className: 'actions' }, cancel, ok),
        );
        document.body.append(dlg);
        dlg.showModal();
        cancel.focus();
        const answer = await new Promise<boolean>((resolve) => {
            ok.addEventListener('click', () => resolve(true));
            cancel.addEventListener('click', () => resolve(false));
            dlg.addEventListener('cancel', () => resolve(false));
        });
        dlg.close();
        dlg.remove();
        if (!answer || !v.file) { return; }
        try {
            const r = await callOp<{ record: string | null; previous: string | null }>('restore', { path, file: v.file, record: v.record });
            toast(r.record ? '戻しました。' : 'すでにその版の中身でした。', 'info', r.record ? {
                label: '元に戻す',
                run: async () => {
                    try { await callOp('restore', { path, file: r.previous, record: null }); toast('元に戻しました。'); go(`file/${encodeURIComponent(path)}`); } catch (e) { toast(errorMessage(e), 'error'); }
                },
            } : undefined);
            go(`file/${encodeURIComponent(path)}`);
        } catch (e) {
            toast(errorMessage(e), 'error');
        }
    }

    const tbody = h('tbody', {});
    for (const v of versions) {
        const color = laneColor(v.device, v.own);
        const what = v.op === 'delete' ? '消した' : v.reason === 'restore' ? `前の版に戻した（${formatSize(v.size)}）` : formatSize(v.size);
        const tags: (HTMLElement | null)[] = [];
        if (v.file && v.file === current) { tags.push(h('span', { className: 'tag tag-ok' }, '今の中身')); }
        if (v.file && (byFile.get(v.file)?.size ?? 0) > 1) { tags.push(h('span', { className: 'tag tag-muted', title: 'ほかの系列にも、同じ中身の版があります' }, '同じ内容が他の系列にも')); }
        const name = v.file ? versionFileName(path, v.time) : '';
        tbody.append(h('tr', {},
            h('td', { className: 'nowrap' }, formatTime(v.time)),
            h('td', { className: 'nowrap' }, h('span', { className: 'dot', style: `background:${color}`, 'aria-hidden': 'true' }), v.own ? `${v.author}（この PC）` : v.author),
            h('td', {}, what, ...tags),
            // td に display:flex を当てると表のセルでなくなり、罫線がずれる。中に div を置く
            h('td', {}, h('div', { className: 'row-actions' },
                v.file ? h('button', { type: 'button', className: 'small', onclick: () => showDiff(v, 'prev') }, '前の版との違い') : null,
                v.file && current && v.file !== current ? h('button', { type: 'button', className: 'small', onclick: () => showDiff(v, 'current') }, '今との違い') : null,
                v.file ? h('button', { type: 'button', className: 'small', onclick: async () => { try { download(name, new Blob([(await versionBytes(v.file!)) as Uint8Array<ArrayBuffer>])); } catch (e) { toast(errorMessage(e), 'error'); } } }, 'ダウンロード') : null,
                v.file && v.file !== current ? h('button', { type: 'button', className: 'small', onclick: () => restore(v) }, 'この版に戻す') : null,
            )),
        ));
    }

    main.append(
        h('p', {}, h('a', { href: '#files' }, '← ファイルの一覧')),
        h('h1', { className: 'path' }, path),
        legend,
        h('table', { className: 'grid versions' },
            h('caption', { className: 'sr-only' }, `${path} の版`),
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '日時'), h('th', { scope: 'col' }, 'だれの版'), h('th', { scope: 'col' }, '中身'), h('th', { scope: 'col' }, '操作'))),
            tbody),
        diffBox,
    );
    if (!versions.length) { main.append(h('p', {}, 'このファイルの記録はありません。')); }
}
