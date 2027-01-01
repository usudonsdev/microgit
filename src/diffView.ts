/**
 * 構造を理解した差分（docs/structured-diff.md）を表示する Webview のパネル。
 * 拡張機能（diffCommand.ts）が計算した結果（StructuredDiff の JSON）を postMessage で渡し、Webview の中のスクリプトが描く。
 * - 結果の文字列（セルの値・段落の文字・ファイル名）は、すべて textContent で入れる。innerHTML には固定の文字列しか入れない
 *   （ファイルの中身は利用者以外が書いたものでありうる。CSP でスクリプトは nonce 付きのものしか動かないが、二重に防ぐ）
 * - 画像は結果に入れた data:image/png だけを表示する（CSP の img-src data:）。src に入れる前に data:image/png;base64, で始まるか確かめる
 * - パネルは 1 つを使い回す（新しい差分を開くと中身を差し替える）
 */
import * as vscode from 'vscode';
import { applyCsp } from './webviewCsp';
import { DIFF_RENDER_CSS, DIFF_RENDER_JS } from './diffRender';
import type { StructuredDiff } from './diff/types';

export interface DiffViewInput {
    /** 表示の見出し（例：mb-3 3f2a1c0 の book.xlsx） */
    title: string;
    /** 何と何を比べたか（例：「1 つ前の保存 → この保存」） */
    subtitle: string;
    diff: StructuredDiff;
    driverLabel: string;
}

export class DiffView {
    private panel?: vscode.WebviewPanel;
    private pending?: DiffViewInput;
    private ready = false;

    show(input: DiffViewInput): void {
        this.pending = input;
        if (!this.panel) {
            this.ready = false;
            this.panel = vscode.window.createWebviewPanel('vereve.structuredDiff', `差分: ${input.title}`, vscode.ViewColumn.Active, {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [],
            });
            this.panel.webview.html = applyCsp(DIFF_HTML, undefined, { dataImages: true });
            this.panel.webview.onDidReceiveMessage((m: { command?: string }) => {
                if (m && m.command === 'ready') { this.ready = true; this.flush(); }
            });
            this.panel.onDidDispose(() => { this.panel = undefined; this.ready = false; });
        } else {
            this.panel.title = `差分: ${input.title}`;
            this.panel.reveal(vscode.ViewColumn.Active);
        }
        this.flush();
    }

    /** テスト用：いま表示している内容 */
    get current(): DiffViewInput | undefined { return this.pending; }

    private flush(): void {
        if (!this.panel || !this.ready || !this.pending) { return; }
        void this.panel.webview.postMessage({ type: 'diff', payload: this.pending });
    }

    dispose(): void { this.panel?.dispose(); }
}

/** パネルの HTML（描画の確認のために export する）。差分そのものの描き方は diffRender.ts（履歴の図と共通） */
export const DIFF_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: 13px; padding: 14px 20px; }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .sub { color: var(--vscode-descriptionForeground); }
${DIFF_RENDER_CSS}
</style>
</head>
<body>
<h1 id="title">読み込み中…</h1>
<div class="sub" id="sub"></div>
<div id="diff"></div>
<script>
${DIFF_RENDER_JS}
  const vscode = acquireVsCodeApi();
  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (!msg || msg.type !== 'diff' || !msg.payload) { return; }
    document.getElementById('title').textContent = msg.payload.title;
    document.getElementById('sub').textContent = msg.payload.subtitle + '（' + msg.payload.driverLabel + '）';
    vdMake(document.getElementById('diff'), msg.payload.diff || {});
  });
  vscode.postMessage({ command: 'ready' });
</script>
</body>
</html>`;
