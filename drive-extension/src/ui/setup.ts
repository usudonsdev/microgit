/**
 * はじめの設定（ウィザード）。設計 §9 の確認の項目を、Chrome 拡張でできる範囲で順に行う。
 *
 * Chrome 拡張では、Drive for desktop が入っているか・起動しているかを直接は調べられない（ファイルの場所も
 * プロセスも見えない）。そこで、利用者にフォルダを選んでもらい、そのフォルダに書けるか（確認 5）と、
 * チームの目印（§3.1）を確かめる。Drive for desktop の入れ方は、手順を写さず Google の公式ヘルプへ案内する（§9.1）。
 */
import type { TeamStatus } from '../core/engine.js';
import type { TeamInfo } from '../core/model.js';
import { getEngine } from '../platform/runtime.js';
import { saveFolderHandle, loadFolderHandle } from '../platform/idbmeta.js';
import { callOp, errorMessage } from './client.js';
import { clear, h, toast } from './dom.js';

/** Google の公式ヘルプ（Drive for desktop の使い方）。手順はこちらが正本 */
export const DRIVE_HELP_URL = 'https://support.google.com/drive/answer/10838124';

type Step = 'intro' | 'name' | 'folder' | 'team' | 'done';

export function renderSetup(main: HTMLElement, go: (hash: string) => void): void {
    let step: Step = 'intro';
    const steps: { id: Step; label: string }[] = [
        { id: 'intro', label: 'はじめに' }, { id: 'name', label: 'この PC の名前' }, { id: 'folder', label: 'フォルダを選ぶ' },
        { id: 'team', label: 'チーム' }, { id: 'done', label: '完了' },
    ];
    const body = h('div', { className: 'wizard-body' });
    const nav = h('ol', { className: 'wizard-steps', 'aria-label': '設定の手順' });

    const show = (s: Step) => { step = s; void draw(); };

    async function draw(): Promise<void> {
        clear(nav);
        const idx = steps.findIndex((x) => x.id === step);
        steps.forEach((x, i) => nav.append(h('li', { className: i === idx ? 'current' : i < idx ? 'done' : '', 'aria-current': i === idx ? 'step' : null }, x.label)));
        clear(body);
        const heading = h('h2', { tabindex: -1 }, steps[idx].label);
        body.append(heading);
        if (step === 'intro') { drawIntro(); }
        if (step === 'name') { await drawName(); }
        if (step === 'folder') { await drawFolder(); }
        if (step === 'team') { await drawTeam(); }
        if (step === 'done') { drawDone(); }
        heading.focus();
    }

    function drawIntro(): void {
        body.append(
            h('p', {}, 'この拡張機能は、選んだフォルダの中を約 1 分ごとに確かめ（Chrome が動いている間）、中身が変わったファイルの版をこの PC に残します。あとから前の版に戻せます。確かめる間に何度保存しても、残るのは確かめた時点の中身です。'),
            h('p', {}, 'チームの人と履歴を共有するには、Google ドライブを「パソコンのフォルダ」として使えるようにするアプリ「パソコン版 Google ドライブ」（英語名 Google Drive for desktop）が要ります。'),
            h('ul', {},
                h('li', {}, 'ふだんの記録は、この PC の中だけで行います。共有フォルダには書きません。'),
                h('li', {}, '「共有に出す」を押したときだけ、履歴を共有フォルダに書きます。'),
                h('li', {}, '「共有から取り込む」を押すと、チームの人が共有に出した履歴を、この PC に取り込みます。'),
                h('li', {}, '個人で使うだけなら、パソコン版 Google ドライブが無くても、ふつうのフォルダで記録できます。'),
            ),
            h('p', {}, 'パソコン版 Google ドライブの入れ方は、Google の公式ヘルプを見てください（画面や名前が変わることがあるので、ここには手順を書いていません）。'),
            h('p', {}, h('a', { href: DRIVE_HELP_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Google ドライブ ヘルプ: パソコン版 Google ドライブを使用する（新しいタブで開きます）')),
            h('div', { className: 'actions' }, h('button', { type: 'button', className: 'primary', onclick: () => show('name') }, '次へ')),
        );
    }

    async function drawName(): Promise<void> {
        const engine = await getEngine();
        const dev = await engine.deviceOrNull();
        const input = h('input', { id: 'device-name', type: 'text', maxlength: 100, autocomplete: 'off', placeholder: '例: 山田のノート PC', value: dev?.name && dev.name !== 'この PC' ? dev.name : '' });
        body.append(
            h('p', {}, 'チームの人の画面で、だれの履歴かを見分けるための名前です。あとから設定で変えられます。'),
            h('label', { for: 'device-name' }, 'この PC の名前'), input,
            h('div', { className: 'actions' },
                h('button', { type: 'button', onclick: () => show('intro') }, '戻る'),
                h('button', {
                    type: 'button', className: 'primary', onclick: async () => {
                        const name = input.value.trim();
                        if (!name) { toast('名前を入れてください。', 'error'); input.focus(); return; }
                        await engine.ensureDevice(name);
                        await callOp('setDeviceName', { name }).catch(() => undefined);
                        show('folder');
                    },
                }, '次へ'),
            ),
        );
    }

    async function drawFolder(): Promise<void> {
        const current = await loadFolderHandle();
        const result = h('div', { className: 'check', role: 'status', 'aria-live': 'polite' });
        const next = h('button', { type: 'button', className: 'primary', disabled: !current, onclick: () => show('team') }, '次へ');
        const check = async () => {
            result.textContent = 'フォルダに書き込めるか確かめています…';
            try {
                await callOp('checkWritable');
                result.textContent = '✓ このフォルダに書き込めます。';
                result.className = 'check ok';
                next.disabled = false;
            } catch (e) {
                result.textContent = errorMessage(e);
                result.className = 'check ng';
                next.disabled = true;
            }
        };
        const pick = async () => {
            if (!window.showDirectoryPicker) {
                toast('このブラウザはフォルダを選ぶ機能に対応していません。パソコンの Chrome か Edge を使ってください。', 'error');
                return;
            }
            let handle: FileSystemDirectoryHandle;
            try {
                handle = await window.showDirectoryPicker({ id: 'vereve-shared', mode: 'readwrite', startIn: 'documents' });
            } catch (e) {
                if ((e as Error).name !== 'AbortError') { toast(errorMessage(e), 'error'); }
                return;
            }
            await adoptFolder(handle);
            await draw();
        };
        body.append(
            h('p', {}, '記録するフォルダを選んでください。チームで共有するなら、パソコン版 Google ドライブがパソコンに出している共有フォルダ（例: Windows の「G:」ドライブの中の「共有ドライブ」や「マイドライブ」の下のフォルダ）を選びます。'),
            h('p', { className: 'note' }, 'フォルダは「オフラインで使用可能」（ミラーリング）にしておくと確実です。オンライン専用のファイルは、開くたびにダウンロードが要るため、記録が遅れることがあります。'),
            h('p', {}, current ? h('span', {}, '選んでいるフォルダ: ', h('strong', {}, current.name)) : 'まだ選んでいません。'),
            h('div', { className: 'actions' },
                h('button', { type: 'button', onclick: () => show('name') }, '戻る'),
                h('button', { type: 'button', className: current ? '' : 'primary', onclick: pick }, current ? '別のフォルダを選ぶ' : 'フォルダを選ぶ'),
                next,
            ),
            result,
        );
        if (current) { await check(); }
    }

    async function drawTeam(): Promise<void> {
        const box = h('div', {});
        body.append(box);
        let ts: TeamStatus;
        try {
            ts = await (await getEngine()).teamStatus();
        } catch (e) {
            box.append(h('p', { className: 'alert' }, errorMessage(e)));
            return;
        }
        for (const w of ts.warnings) { box.append(h('p', { className: 'alert' }, w)); }
        const back = h('button', { type: 'button', onclick: () => show('folder') }, '戻る');
        const skip = h('button', { type: 'button', onclick: () => show('done') }, '今は共有しない（あとで設定）');
        const join = async () => {
            try { const t = await callOp<TeamInfo>('joinTeam'); toast(`チーム「${t.name}」に参加しました。`); show('done'); } catch (e) { toast(errorMessage(e), 'error'); }
        };
        if (ts.state === 'none') {
            const input = h('input', { id: 'team-name', type: 'text', maxlength: 100, placeholder: '例: 営業部 2026 年度' });
            box.append(
                h('p', {}, 'このフォルダには、まだチームの目印がありません。あなたが最初の人なら、チームを作ってください。フォルダの中に「.microgit-history」というフォルダを作り、目印のファイルを置きます。'),
                h('p', { className: 'note' }, 'チームの人は、同じ共有フォルダを選ぶと、このチームに参加できます。'),
                h('label', { for: 'team-name' }, 'チームの名前'), input,
                h('div', { className: 'actions' }, back, skip, h('button', {
                    type: 'button', className: 'primary', onclick: async () => {
                        try { const t = await callOp<TeamInfo>('createTeam', { name: input.value }); toast(`チーム「${t.name}」を作りました。`); show('done'); } catch (e) { toast(errorMessage(e), 'error'); void draw(); }
                    },
                }, 'チームを作る')),
            );
        } else if (ts.state === 'not-joined') {
            box.append(
                h('p', {}, 'このフォルダは、チーム「', h('strong', {}, ts.folderTeam!.name), '」の共有フォルダです。'),
                h('div', { className: 'actions' }, back, skip, h('button', { type: 'button', className: 'primary', onclick: join }, 'このチームに参加する')),
            );
        } else if (ts.state === 'match') {
            box.append(
                h('p', {}, '✓ チーム「', h('strong', {}, ts.folderTeam!.name), '」に参加しています。'),
                h('div', { className: 'actions' }, back, h('button', { type: 'button', className: 'primary', onclick: () => show('done') }, '次へ')),
            );
        } else if (ts.state === 'mismatch') {
            box.append(
                h('p', { className: 'alert' }, `このフォルダは別のチーム「${ts.folderTeam!.name}」のものです。この PC は「${ts.myTeam!.name}」に参加しています。`),
                h('p', {}, 'フォルダを選び間違えたなら「戻る」で選び直してください。このフォルダのチームに移るなら「このチームに参加し直す」を押します。この PC の記録は消えません。新しいチームに出すのは、このフォルダを選んでからの記録だけです（前のフォルダの記録は、この PC の中だけに残ります）。'),
                h('div', { className: 'actions' }, back, h('button', { type: 'button', onclick: join }, 'このチームに参加し直す')),
            );
        } else if (ts.state === 'unsupported') {
            box.append(
                h('p', { className: 'alert' }, 'このフォルダの履歴は、この拡張機能より新しい形式です。Chrome の拡張機能を更新してください。それまで、共有に出すことと取り込むことはしません。'),
                h('div', { className: 'actions' }, back, skip),
            );
        } else {
            box.append(
                h('p', { className: 'alert' }, 'チームの目印のファイルが読めません。Drive の同期の途中かもしれません。しばらく待ってから、もう一度開いてください。'),
                h('div', { className: 'actions' }, back, skip),
            );
        }
    }

    function drawDone(): void {
        body.append(
            h('p', {}, '設定が終わりました。これから、フォルダの中を約 1 分ごとに確かめ、中身が変わったファイルをこの PC に記録します。'),
            h('ul', {},
                h('li', {}, '記録するのは Chrome が動いている間だけです。Chrome を閉じている間の保存は、次に Chrome を開いたときの中身として 1 つ記録します。'),
                h('li', {}, 'ツールバーの verEve のアイコンから、「共有に出す」「共有から取り込む」ができます。'),
                h('li', {}, 'アイコンに出る数字は、まだ共有していない記録の数です。「!」は、フォルダへのアクセスの許可が要ることを示します。'),
            ),
            h('div', { className: 'actions' }, h('button', { type: 'button', className: 'primary', onclick: () => go('files') }, '履歴を見る')),
        );
        void callOp('scan', { peek: true }).catch(() => undefined);
    }

    main.append(h('section', { className: 'wizard', 'aria-labelledby': 'wizard-title' },
        h('h1', { id: 'wizard-title' }, 'はじめの設定'), nav, body));
    void draw();
}

/**
 * 選んだフォルダを使う。前のフォルダと違うときは、前のフォルダの索引（どのファイルを記録済みか）を引き継がない。
 * 記録そのもの（履歴）は消さない。
 */
export async function adoptFolder(handle: FileSystemDirectoryHandle): Promise<void> {
    const prev = await loadFolderHandle();
    const same = prev ? await prev.isSameEntry(handle).catch(() => false) : false;
    await saveFolderHandle(handle);
    if (prev && !same) {
        const engine = await getEngine();
        await engine.forgetIndex();
    }
}
