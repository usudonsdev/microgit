/**
 * 設定: この PC の名前・確認の間隔・大きさの上限・記録しないファイル・保存場所の使用量・書き出し・全部消す。
 */
import { BUILTIN_IGNORES } from '../core/ignore.js';
import { HandleVfs } from '../platform/handlevfs.js';
import { loadFolderHandle } from '../platform/idbmeta.js';
import { readStatus } from '../platform/ops.js';
import { clearEverything, getEngine, getSettings, saveSettings } from '../platform/runtime.js';
import { callOp, errorMessage } from './client.js';
import { formatSize, h, toast } from './dom.js';
import { adoptFolder } from './setup.js';

export async function renderSettings(main: HTMLElement, go: (hash: string) => void): Promise<void> {
    const engine = await getEngine();
    const dev = await engine.deviceOrNull();
    const s = await getSettings();
    const folder = await loadFolderHandle();

    const name = h('input', { id: 's-name', type: 'text', maxlength: 100, value: dev?.name ?? '' });
    const interval = h('input', { id: 's-interval', type: 'number', min: 0.5, max: 60, step: 0.5, value: s.intervalMin });
    const maxMb = h('input', { id: 's-max', type: 'number', min: 1, max: 4096, step: 1, value: s.maxFileMB });
    const excludes = h('textarea', { id: 's-ex', rows: 6, spellcheck: false });
    excludes.value = s.excludes.join('\n');

    const save = async () => {
        const iv = Number(interval.value);
        const mx = Number(maxMb.value);
        if (!(iv >= 0.5 && iv <= 60)) { toast('確認の間隔は 0.5〜60 分にしてください。', 'error'); interval.focus(); return; }
        if (!(mx >= 1 && mx <= 4096)) { toast('大きさの上限は 1〜4096 MB にしてください。', 'error'); maxMb.focus(); return; }
        await saveSettings({ intervalMin: iv, maxFileMB: mx, excludes: excludes.value.split('\n').map((x) => x.trim()).filter(Boolean) });
        if (name.value.trim()) { await callOp('setDeviceName', { name: name.value.trim() }).catch((e) => toast(errorMessage(e), 'error')); }
        toast('設定を保存しました。');
    };

    // 診断: 共有フォルダで改名（move）が使えたか。実機で確かめる項目（docs/drive-extension-release.md）
    const diag = h('p', { className: 'note', id: 'diag-rename' }, '');
    void (async () => {
        const lp = (await readStatus()).lastPublish;
        if (!lp) { diag.textContent = '診断: まだ共有に出していません。'; return; }
        diag.textContent = lp.renameFallbacks
            ? `診断: 前回の共有で、改名（move）が使えず、写しで書いたファイルが ${lp.renameFallbacks} 個ありました（${lp.renameError ?? ''}）。履歴は正しく読めます。`
            : '診断: 前回の共有では、改名（move）が使えました。';
    })();
    const usage = h('p', {}, '使用量を調べています…');
    const persistBtn = h('button', { type: 'button' }, '消されにくくする');
    void (async () => {
        const est = await navigator.storage.estimate();
        const persisted = await navigator.storage.persisted();
        usage.textContent = `この PC の履歴が使っている容量: 約 ${formatSize(est.usage ?? 0)}。${persisted ? 'ブラウザが容量の都合で消さない設定になっています。' : ''}`;
        persistBtn.hidden = persisted;
    })();
    persistBtn.addEventListener('click', async () => {
        const ok = await navigator.storage.persist();
        toast(ok ? 'ブラウザが容量の都合で履歴を消さない設定にしました。' : 'この設定はできませんでした（拡張機能は「容量の上限なし」の権限で守られています）。');
        persistBtn.hidden = ok;
    });

    const exportBtn = h('button', {
        type: 'button', onclick: async () => {
            if (!window.showDirectoryPicker) { toast('このブラウザはフォルダを選べません。', 'error'); return; }
            let dest: FileSystemDirectoryHandle;
            try { dest = await window.showDirectoryPicker({ id: 'vereve-export', mode: 'readwrite' }); } catch { return; }
            try {
                const r = await engine.exportTo(new HandleVfs(dest));
                toast(`${r.records} 件の記録と ${r.blobs} 個の部品を書き出しました。`);
            } catch (e) { toast(errorMessage(e), 'error'); }
        },
    }, '履歴を書き出す');

    const clearBtn = h('button', {
        type: 'button', className: 'danger', onclick: async () => {
            if (!confirm('この PC の履歴と設定を全部消します。共有フォルダに出した履歴と、フォルダの文書は消えません。よろしいですか？')) { return; }
            await clearEverything();
            toast('この PC の履歴と設定を消しました。');
            go('setup');
        },
    }, 'この PC の履歴を全部消す');

    const changeFolder = h('button', {
        type: 'button', onclick: async () => {
            if (!window.showDirectoryPicker) { return; }
            try {
                const h2 = await window.showDirectoryPicker({ id: 'vereve-shared', mode: 'readwrite' });
                await adoptFolder(h2);
                go('setup');
            } catch { /* やめた */ }
        },
    }, 'フォルダを選び直す');

    main.append(
        h('h1', {}, '設定'),
        h('section', { className: 'panel form' },
            h('h2', {}, '記録のしかた'),
            h('label', { for: 's-name' }, 'この PC の名前（チームの人の画面に出ます）'), name,
            h('label', { for: 's-interval' }, '変更を確かめる間隔（分。0.5 分＝30 秒より短くはできません）'), interval,
            h('label', { for: 's-max' }, 'これより大きいファイルは記録しない（MB）'), maxMb,
            h('label', { for: 's-ex' }, '記録しないファイル（1 行に 1 つ。例: *.bak、下書き/**、古い資料/）'), excludes,
            h('details', {}, h('summary', {}, 'いつも記録しないファイル（変えられません）'),
                h('p', { className: 'note' }, 'Office や OS が保存のときに作る一時ファイル、Google ドキュメント等のショートカット（.gdoc など。中身がパソコンに無いので記録できません。Google の版の履歴を使ってください）、履歴のフォルダそのもの。'),
                h('code', { className: 'block' }, BUILTIN_IGNORES.map((x) => x.replace('\r', '\\r')).join('  '))),
            h('div', { className: 'actions' }, h('button', { type: 'button', className: 'primary', onclick: save }, '保存する')),
        ),
        h('section', { className: 'panel' },
            h('h2', {}, 'フォルダ'),
            h('p', {}, folder ? h('span', {}, '記録しているフォルダ: ', h('strong', {}, folder.name)) : 'まだ選んでいません。'),
            h('p', { className: 'note' }, '別のフォルダを選ぶと、そのフォルダのファイルを新しく記録し始めます。前のフォルダの履歴は、この PC の中だけに残ります（別のチームに入っても、前のフォルダの履歴はそのチームに出しません）。'),
            h('div', { className: 'actions' }, changeFolder, h('button', { type: 'button', onclick: () => go('setup') }, 'はじめの設定をやり直す')),
        ),
        h('section', { className: 'panel' },
            h('h2', {}, 'この PC の保存場所'),
            usage,
            h('p', { className: 'note' }, '履歴は Chrome の中の、この拡張機能だけの保存場所にあります。拡張機能を削除すると、この PC の履歴も消えます（共有に出した分は共有フォルダに残ります）。'),
            h('div', { className: 'actions' }, persistBtn, exportBtn, clearBtn),
        ),
        h('section', { className: 'panel' },
            h('h2', {}, '困ったとき'),
            h('p', {}, '「この PC の ID が、ほかの PC と重なっています」と出たときだけ使います。共有に出した記録は、別の系列として残ります。まだ共有していない記録は、新しい ID の記録として、あとで共有に出せます。'),
            h('div', { className: 'actions' }, h('button', {
                type: 'button', onclick: async () => {
                    if (!confirm('この PC の ID を作り直しますか？')) { return; }
                    try { await callOp('resetDevice'); toast('ID を作り直しました。'); } catch (e) { toast(errorMessage(e), 'error'); }
                },
            }, 'この PC の ID を作り直す')),
            h('p', { className: 'note' }, `この PC の ID: ${dev?.id ?? '—'}`),
            diag,
        ),
    );
}
