/**
 * 入口。3 つの始まり方がある:
 *   ?demo=1            見本（メモリの上の Drive。Google につながない）
 *   ?state=...         Drive の画面の「アプリで開く」から来た（state にファイルの ID）
 *   それ以外           Drive のファイルを選ぶ（Picker）か、見本へ
 */
import { MemoryCache, Session } from './core/engine.ts';
import { seedDemo, demoEdit } from './demo/seed.ts';
import { GoogleDrive } from './platform/gdrive.ts';
import { IdbCache } from './platform/idbcache.ts';
import { loadConfig, parseDriveState, pick, tokenSource, type AppConfig } from './platform/google.ts';
import { clear, h } from './ui/dom.ts';
import { HistoryView } from './ui/view.ts';

const root = document.getElementById('root')!;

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
    const d = seedDemo();
    const s = await Session.open(d.drive, new MemoryCache(), d.fileId);
    await openSession(s, { demoEdit });
}

async function real(cfg: AppConfig): Promise<void> {
    const state = parseDriveState(location.search);
    const token = tokenSource(cfg);
    const drive = new GoogleDrive(token);
    const grantFolder = cfg.apiKey && cfg.appId ? async () => !!(await pick(cfg, await token(), true)) : undefined;
    const open = async (id: string) => {
        screen(h('p', {}, '開いています…'));
        const s = await Session.open(drive, new IdbCache(), id);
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
        h('p', {}, h('a', { href: '?demo=1' }, '見本で試す（Google につながずに、画面と動きを見られます）')));
}

async function main(): Promise<void> {
    if (new URLSearchParams(location.search).has('demo')) { await demo(); return; }
    const cfg = await loadConfig();
    if (!cfg) {
        screen(
            h('p', {}, 'Google につなぐ設定（config.json）がまだありません。運営者が Google Cloud で OAuth のクライアントを作り、置く必要があります（docs/drive-web-setup.md）。'),
            h('p', {}, h('a', { href: '?demo=1', 'data-testid': 'demo-link' }, '見本で試す')));
        return;
    }
    await real(cfg);
}

main().catch(fail);
