/**
 * 入口。3 つの始まり方がある:
 *   ?demo=1            見本（メモリの上の Drive。Google につながない）。?demo=docx は Word、?demo=pptx は PowerPoint の見本
 *   ?state=...         Drive の画面の「アプリで開く」から来た（state にファイルの ID）
 *   それ以外           Drive のファイルを選ぶ（Picker）か、見本へ
 */
import { MemoryCache, Session } from './core/engine.ts';
import { seedDemo, demoEdit } from './demo/seed.ts';
import { deckDemoEdit, planDemoEdit, seedDeckDemo, seedPlanDemo } from './demo/office.ts';
import { GoogleDrive } from './platform/gdrive.ts';
import { IdbCache } from './platform/idbcache.ts';
import { loadConfig, parseDriveState, pick, tokenSource, type AppConfig } from './platform/google.ts';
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
    const pick = kind === 'docx' ? { d: seedPlanDemo(), demoEdit: planDemoEdit, demoMessage: (n: number) => `案 ${n}: 目的を書き直す` }
        : kind === 'pptx' ? { d: seedDeckDemo(), demoEdit: deckDemoEdit, demoMessage: (n: number) => `案 ${n}: まとめの言葉を変える` }
            : { d: seedDemo(), demoEdit };
    const s = await Session.open(pick.d.drive, new MemoryCache(), pick.d.fileId);
    await openSession(s, { demoEdit: pick.demoEdit, demoMessage: pick.demoMessage });
}

async function real(cfg: AppConfig): Promise<void> {
    const state = parseDriveState(location.search);
    const token = tokenSource(cfg);
    const drive = new GoogleDrive(token);
    const grantFolder = cfg.apiKey && cfg.appId ? async () => !!(await pick(cfg, await token(), true)) : undefined;
    const open = async (id: string) => {
        screen(h('p', {}, '開いています…'));
        const s = await Session.open(drive, new IdbCache(), id, { writer: writerKey() });
        await openSession(s, { grantFolder });
    };
    if (state?.action === 'open' && state.ids[0]) {
        // サインインの窓はクリックからでないと止められることがあるので、ボタンを押してもらう
        screen(h('p', {}, 'Drive の画面から開きました。'), h('button', { class: 'btn btn-primary', onclick: () => open(state.ids[0]).catch(fail) }, 'Google でサインインして開く'));
        return;
    }
    screen(
        h('p', {}, 'Google ドライブの画面で、ファイルを右クリック →「アプリで開く」→「verEve」で開けます。'),
        cfg.apiKey && cfg.appId ? h('button', { class: 'btn btn-primary', onclick: async () => {
            try {
                const id = await pick(cfg, await token(), false);
                if (id) { await open(id); }
            } catch (e) { fail(e); }
        } }, 'Drive のファイルを選ぶ') : null,
        demoLinks('見本で試す（Google につながずに、画面と動きを見られます）'));
}

function demoLinks(lead: string): HTMLElement {
    return h('p', { class: 'demo-links' }, `${lead}: `,
        h('a', { href: '?demo=1', 'data-testid': 'demo-link' }, 'Excel'), ' · ',
        h('a', { href: '?demo=docx', 'data-testid': 'demo-link-docx' }, 'Word'), ' · ',
        h('a', { href: '?demo=pptx', 'data-testid': 'demo-link-pptx' }, 'PowerPoint'));
}

async function main(): Promise<void> {
    if (new URLSearchParams(location.search).has('demo')) { await demo(); return; }
    const cfg = await loadConfig();
    if (!cfg) {
        screen(
            h('p', {}, 'Google につなぐ設定（config.json）がまだありません。運営者が Google Cloud で OAuth のクライアントを作り、置く必要があります（docs/drive-web-setup.md）。'),
            demoLinks('見本で試す'));
        return;
    }
    await real(cfg);
}

/**
 * ほかのサイトの枠（iframe）の中では動かない。CSP の frame-ancestors は <meta> では効かないため（置き場所のサーバーの
 * 応答ヘッダーで frame-ancestors 'none' を付けるのが本筋。docs/drive-web-setup.md）、ここでも止める。
 * 枠の中に入れられると、見えない枠の上で「戻す」「採用」を押させる（クリックジャッキング）ことができる。
 */
function framed(): boolean {
    try { return window.top !== window.self; } catch { return true; }
}

if (framed()) {
    screen(h('p', { class: 'err', role: 'alert' }, 'この画面は、ほかのページの中では開けません。'), h('p', {}, h('a', { href: location.href, target: '_top', rel: 'noopener' }, 'この画面だけで開く')));
} else {
    main().catch(fail);
}
