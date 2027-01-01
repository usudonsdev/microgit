/**
 * 拡張機能の画面（app.html）の入口。3 つの始まり方がある:
 *   ?demo=1            見本（メモリの上の Drive。Google につながない）。?demo=docx は Word、?demo=pptx は PowerPoint、?demo=audio は音声、?demo=video は動画の見本
 *   ?id=<ファイルの ID> Drive の画面のボタン・ツールバーのアイコンから来た
 *   それ以外           使い方の案内と、Drive のファイルの URL を貼る欄・見本へ
 */
import { MemoryCache, Session } from './core/engine.ts';
import { fileIdFromUrl, validFileId } from './core/driveurl.ts';
import { seedDemo, demoEdit } from './demo/seed.ts';
import { deckDemoEdit, planDemoEdit, seedDeckDemo, seedPlanDemo } from './demo/office.ts';
import { seedSongDemo, songDemoEdit } from './demo/audio.ts';
import { webAudioDecoder } from './platform/audiodecode.ts';
import { loadVideoClips, seedVideoDemo, videoDemoEdit } from './demo/video.ts';
import { htmlVideoOpener } from './platform/videoframes.ts';
import { GoogleDrive } from './platform/gdrive.ts';
import { IdbCache } from './platform/idbcache.ts';
import { loadConfig, rememberAccount, signOut, tokenSource, type ExtensionConfig } from './platform/chromeauth.ts';
import { clear, h } from './ui/dom.ts';
import { HistoryView } from './ui/view.ts';

const root = document.getElementById('root')!;

/**
 * 書き手の鍵。図の情報（repo.json）は書き手ごとに別のファイルへ書く（engine.ts の saveRepo）。
 * 同じブラウザでは同じ鍵を使い、ファイルを増やさない。消えても困らない（新しいファイルが 1 つ増えるだけで、読むときは全部を混ぜる）。
 */
function writerKey(): string {
    const k = 'vereve.writer';
    try {
        let v = localStorage.getItem(k);
        if (!v || !/^[0-9a-f]{16}$/.test(v)) {
            v = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
            localStorage.setItem(k, v);
        }
        return v;
    } catch {
        return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
}

function screen(...children: (Node | string | null)[]): void {
    clear(root);
    root.append(h('div', { class: 'landing' }, h('div', { class: 'brand brand-lg' }, 'verEve', h('span', { class: 'brand-sub' }, 'Drive の版とブランチ')), ...children.filter((c): c is Node | string => c !== null)));
}

function fail(e: unknown): void {
    screen(h('p', { class: 'err', role: 'alert' }, e instanceof Error ? e.message : String(e)), h('p', {}, h('a', { href: './' }, '最初の画面へ')));
}

async function openSession(s: Session, opts: ConstructorParameters<typeof HistoryView>[1]): Promise<void> {
    document.title = `${s.file.name} — verEve`;
    const v = new HistoryView(s, opts);
    clear(root);
    root.append(v.root);
    await v.start();
}

async function demo(): Promise<void> {
    const kind = new URLSearchParams(location.search).get('demo');
    const clips = kind === 'video' ? await loadVideoClips() : [];
    const pick = kind === 'video' ? { d: seedVideoDemo(clips), demoEdit: videoDemoEdit(clips), demoMessage: (n: number) => `案 ${n}: 別の版の動画に差し替える` }
        : kind === 'docx' ? { d: seedPlanDemo(), demoEdit: planDemoEdit, demoMessage: (n: number) => `案 ${n}: 目的を書き直す` }
        : kind === 'pptx' ? { d: seedDeckDemo(), demoEdit: deckDemoEdit, demoMessage: (n: number) => `案 ${n}: まとめの言葉を変える` }
            : kind === 'audio' ? { d: seedSongDemo(), demoEdit: songDemoEdit, demoMessage: (n: number) => `案 ${n}: 終わりに 1 音足す` }
                : { d: seedDemo(), demoEdit };
    const s = await Session.open(pick.d.drive, new MemoryCache(), pick.d.fileId);
    await openSession(s, { demoEdit: pick.demoEdit, demoMessage: pick.demoMessage, decodeAudio: webAudioDecoder, openVideo: htmlVideoOpener });
}

async function real(cfg: ExtensionConfig | null, id: string | null): Promise<void> {
    if (!id) {
        const input = h('input', { class: 'input', type: 'url', placeholder: 'https://drive.google.com/file/d/…', 'aria-label': 'Drive のファイルの URL', 'data-testid': 'url-input' });
        const err = h('p', { class: 'err', role: 'alert' });
        screen(
            h('p', {}, 'Google ドライブの画面でファイルを開くか、一覧で 1 つ選ぶと、右下に「verEve の履歴」のボタンが出ます。ツールバーの verEve のアイコンからも開けます。'),
            h('form', { class: 'url-form', onsubmit: (e: Event) => {
                e.preventDefault();
                const got = fileIdFromUrl(input.value);
                if (!got) { err.textContent = 'Drive のファイルの URL として読めませんでした（「リンクをコピー」の URL を貼ってください）。'; return; }
                location.search = `?id=${encodeURIComponent(got)}`;
            } }, h('label', {}, 'または、ファイルの URL を貼る: ', input), ' ', h('button', { class: 'btn btn-primary', type: 'submit', 'data-testid': 'url-open' }, '開く')),
            err,
            demoLinks('見本で試す（Google につながずに、画面と動きを見られます）'));
        return;
    }
    if (!cfg) {
        screen(h('p', { class: 'err', role: 'alert', 'data-testid': 'no-config' }, 'この拡張機能には、Google につなぐ設定（OAuth のクライアント）が入っていません。開発用に作ったものなら、VEREVE_CLIENT_ID を付けて作り直してください（docs/drive-web-setup.md）。'), demoLinks('見本で試す'));
        return;
    }
    screen(h('p', {}, '開いています…（初めてのときは Google の画面で、Drive のファイルの読み書きを許可してください）'));
    const drive = new GoogleDrive(tokenSource(cfg));
    const s = await Session.open(drive, new IdbCache(), id, { writer: writerKey() });
    void drive.emailAddress().then(rememberAccount).catch(() => undefined);
    await openSession(s, { signOut: async () => { await signOut(); location.reload(); }, decodeAudio: webAudioDecoder, openVideo: htmlVideoOpener });
}

function demoLinks(lead: string): HTMLElement {
    return h('p', { class: 'demo-links' }, `${lead}: `,
        h('a', { href: '?demo=1', 'data-testid': 'demo-link' }, 'Excel'), ' · ',
        h('a', { href: '?demo=docx', 'data-testid': 'demo-link-docx' }, 'Word'), ' · ',
        h('a', { href: '?demo=pptx', 'data-testid': 'demo-link-pptx' }, 'PowerPoint'), ' · ',
        h('a', { href: '?demo=audio', 'data-testid': 'demo-link-audio' }, '音声'), ' · ',
        h('a', { href: '?demo=video', 'data-testid': 'demo-link-video' }, '動画'));
}

async function main(): Promise<void> {
    const q = new URLSearchParams(location.search);
    if (q.has('demo')) { await demo(); return; }
    const id = q.get('id');
    await real(await loadConfig(), validFileId(id) ? id : null);
}

/**
 * ほかのページの枠（iframe）の中では動かない。拡張機能の画面は web_accessible_resources に入れていないので、
 * ふつうのサイトからは枠に入れられないが、念のためここでも止める（見えない枠の上で「戻す」「採用」を押させる攻撃を防ぐ）。
 */
function framed(): boolean {
    try { return window.top !== window.self; } catch { return true; }
}

if (framed()) {
    screen(h('p', { class: 'err', role: 'alert' }, 'この画面は、ほかのページの中では開けません。'), h('p', {}, h('a', { href: location.href, target: '_top', rel: 'noopener' }, 'この画面だけで開く')));
} else {
    main().catch(fail);
}
