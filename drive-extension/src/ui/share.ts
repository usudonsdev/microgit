/**
 * 共有の画面: 共有に出す・取り込む、その結果（同期待ち・捨てたもの・注意）と、系列（チームの人の PC）の一覧。
 */
import type { FetchResult, PublishResult } from '../core/engine.js';
import { readStatus } from '../platform/ops.js';
import { getEngine } from '../platform/runtime.js';
import { callOp, errorMessage } from './client.js';
import { formatTime, h, laneColor, toast } from './dom.js';

export async function renderShare(main: HTMLElement, refresh: () => void): Promise<void> {
    const s = await readStatus();
    const engine = await getEngine();
    const lineages = await engine.lineages();
    const canShare = s.state === 'ok' && s.teamName !== null;

    const publish = async () => {
        try {
            const r = await callOp<PublishResult>('publish');
            toast(r.published ? `${r.published} 件の記録を共有に出しました（新しく書いた部品 ${r.chunksWritten} 個）。` : '共有に出す記録はありませんでした。');
        } catch (e) { toast(errorMessage(e), 'error'); }
        refresh();
    };
    const fetch = async () => {
        try {
            const r = await callOp<FetchResult>('fetch');
            toast(r.imported ? `${r.imported} 件を取り込みました。` : '新しく取り込む記録はありませんでした。');
        } catch (e) { toast(errorMessage(e), 'error'); }
        refresh();
    };

    main.append(
        h('h1', {}, 'チームとの共有'),
        h('p', { className: 'lead' }, 'ふだんの記録は、この PC の中だけにあります。チームの人に見せたいときに「共有に出す」を押すと、前に出したとき以降の記録を全部、共有フォルダの「.microgit-history」に書きます。パソコン版 Google ドライブがそれをチームの人の PC へ運びます。チームに参加する前（前のフォルダ）の記録は出しません。'),
        h('p', { className: 'note' }, '注意: 共有に出すと、途中の版（消した文章や、下書きの途中）も、共有フォルダに入れる人全員が読めるようになります。'),
        h('div', {}, s.state !== 'ok' ? h('p', { className: 'alert', role: 'alert' }, s.message) : null),
        h('div', { className: 'cards' },
            h('section', { className: 'card' },
                h('h2', {}, '共有に出す'),
                h('p', { className: 'big' }, String(s.unpublished), h('small', {}, ' 件')),
                h('p', {}, 'まだ共有していない、この PC の記録'),
                h('button', { type: 'button', className: 'primary', disabled: !canShare || s.unpublished === 0, onclick: publish }, '共有に出す'),
                s.lastPublish ? h('p', { className: 'note' }, `前回: ${formatTime(s.lastPublish.at)}・${s.lastPublish.published} 件`) : null,
            ),
            h('section', { className: 'card' },
                h('h2', {}, '共有から取り込む'),
                h('p', { className: 'big' }, String(s.incoming), h('small', {}, ' 件')),
                h('p', {}, '共有フォルダに届いている、チームの人の新しい記録'),
                h('button', { type: 'button', className: 'primary', disabled: !canShare, onclick: fetch }, '共有から取り込む'),
                s.lastFetch ? h('p', { className: 'note' }, `前回: ${formatTime(s.lastFetch.at)}・${s.lastFetch.imported} 件`) : null,
            ),
        ),
    );

    const lf = s.lastFetch;
    if (lf && (lf.pending.length || lf.discarded.length || lf.warnings.length)) {
        const sec = h('section', { className: 'panel' }, h('h2', {}, '前回の取り込みで、取り込めなかったもの'));
        if (lf.pending.length) {
            sec.append(h('p', {}, `同期待ち（${lf.pending.length} 件）: 記録は届いていますが、中身の部品がまだ届いていません。Drive の同期が終わってから、もう一度「共有から取り込む」を押してください。オンライン専用のフォルダでは、フォルダを「オフラインで使用可能」にすると届きます。`));
            sec.append(h('ul', {}, ...lf.pending.slice(0, 20).map((p) => h('li', {}, `${p.author} の ${p.seq} 番目の記録: ${p.reason}`))));
        }
        if (lf.discarded.length) {
            sec.append(h('p', {}, `使わなかったファイル（${lf.discarded.length} 個）: 書きかけか壊れているため、読みませんでした。同期の途中なら、次の取り込みで読めることがあります。`));
            sec.append(h('ul', {}, ...lf.discarded.slice(0, 20).map((d) => h('li', {}, `${d.name}: ${d.reason}`))));
        }
        for (const w of lf.warnings) { sec.append(h('p', { className: 'alert' }, w)); }
        main.append(sec);
    }

    const tbody = h('tbody', {});
    for (const l of lineages) {
        tbody.append(h('tr', {},
            h('td', {}, h('span', { className: 'dot', style: `background:${laneColor(l.device, l.own)}`, 'aria-hidden': 'true' }), l.own ? `${l.author}（この PC）` : l.author),
            h('td', { className: 'num' }, String(l.records)),
            h('td', {}, formatTime(l.last)),
        ));
    }
    main.append(h('section', { className: 'panel' },
        h('h2', {}, '系列（だれの PC の履歴か）'),
        h('p', {}, '同じファイルを 2 人が別々に直しても、自動ではまとめません。それぞれの PC の履歴として並べて見せます。'),
        lineages.length ? h('table', { className: 'grid' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'PC の名前'), h('th', { scope: 'col' }, '記録の数'), h('th', { scope: 'col' }, '最後の記録'))),
            tbody) : h('p', {}, 'まだ記録がありません。'),
    ));
}
