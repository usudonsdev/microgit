/**
 * サイドバー（Activity Bar の専用ビュー）とグラフパネルの Webview を持つ層。
 * 拡張機能の本体（extension.ts）が作った表示用の内容（VerEveUiSnapshot）を受け取り、postMessage で Webview へ渡す。
 * Webview からの操作（コマンド実行・区間の切り替え・再描画の依頼）は、メッセージで受けて VS Code のコマンドに橋渡しする。
 * 画面の HTML・CSS・Webview 内のスクリプトは、getSidebarHtml・getGraphHtml のテンプレート文字列に入っている
 * （中身は文字列なので、手を入れると表示と動作が変わる）。
 * 前提：画面が見えていないあいだは内容を作らない（Git の起動が要るため。#73）。見えるようになったら refreshRequester で再作成を頼む。
 */

import * as vscode from 'vscode';
import { applyCsp } from './webviewCsp';
import { filterCommitsByMainInterval, type MainIntervalOption } from './mainHead';

/** グラフに出す 1 コミット。tags は mb-<数字> など、そのコミットを指すタグ。timestamp は表示用に整えた日時の文字列。 */
export interface GraphCommit {
    hash: string;
    parents: string[];
    tags: string[];
    subject: string;
    timestamp: string;
    /** その保存で何が変わったかの要約（例：売上：3 セル）。形式を理解できるファイルで、計算済みのときだけ */
    diffSummary?: string;
    /** 作成時のメインリポジトリ HEAD（Main-Head trailer） */
    mainHead?: string;
}

/**
 * 画面に出す内容の全体。extension.ts が作って update に渡す。
 * active は、有効で、記録できるブランチにいるときだけ true。hasShadow は、active のうえで shadow が存在するときだけ true。
 * workspaceOpen が false のときは、ワークスペースが開かれていない。
 */
export interface VerEveUiSnapshot {
    enabled: boolean;
    targetBranch?: string;
    currentBranch?: string;
    onTarget: boolean;
    active: boolean;
    currentTag: string;
    currentHead?: string;
    commits: GraphCommit[];
    /** メインコミット区間フィルタ用オプション */
    mainIntervals?: MainIntervalOption[];
    hasShadow: boolean;
    workspaceOpen: boolean;
}

/**
 * Activity Bar の専用ビューとグラフパネルを管理し、状態変更をリアルタイム反映する
 */
export class VerEveUi implements vscode.WebviewViewProvider {
    /** サイドバーのビューの識別子。package.json の views の id（vereve.sidebar）と一致していること。 */
    public static readonly viewType = 'vereve.sidebar';

    private view?: vscode.WebviewView;
    private graphPanel?: vscode.WebviewPanel;
    private latest: VerEveUiSnapshot = emptySnapshot();
    /** サイドバー／グラフ共通のメインコミット区間フィルタ */
    private selectedIntervalId = 'all';
    /**
     * 見えるようになったときに、最新の内容を作らせる（#73）。画面が見えていないあいだは内容を作らない（Git の起動が要るため）
     * ので、サイドバーが開かれた・グラフのタブに戻った時点で、ここから拡張側に頼む
     */
    private refreshRequester?: () => void;

    /** extensionUri は、サイドバーの Webview が読んでよいローカルのリソースの根（localResourceRoots）に使う。 */
    constructor(private readonly extensionUri: vscode.Uri) {}

    /** 画面が見えるようになったときに呼ぶ関数を登録する。呼ばれた側（extension.ts）が、最新の内容を作って update を呼ぶ。 */
    setRefreshRequester(requester: () => void): void {
        this.refreshRequester = requester;
    }

    /** サイドバーかグラフのどちらかが、いま利用者に見えているか */
    isVisible(): boolean {
        return Boolean(this.view?.visible || this.graphPanel?.visible);
    }

    /**
     * サイドバーが開かれたときに VS Code から呼ばれる。Webview に HTML を設定し、メッセージの受信・破棄・表示の切り替えを結びつけ、いまの内容を送る。
     * 起動のときの更新は、まだ見えていなくて内容を作っていないため、開かれたこの時点で最新を作らせる。
     */
    resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionUri],
        };
        webviewView.webview.html = applyCsp(getSidebarHtml());
        webviewView.webview.onDidReceiveMessage((message) => {
            void this.handleSidebarMessage(message);
        });
        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.view = undefined;
            }
        });
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) { this.refreshRequester?.(); }
        });
        this.postToSidebar();
        // 起動のときの更新は、まだ見えていなかったので内容を作っていない。開かれた今、最新を作らせる
        this.refreshRequester?.();
    }

    /** 新しい内容を受け取り、サイドバーとグラフ（開いていれば）へ送る。 */
    update(snapshot: VerEveUiSnapshot): void {
        this.latest = snapshot;
        this.postToSidebar();
        this.postToGraph();
    }

    /** グラフパネルを開く（開いていれば前面に出す）。ワークスペースが無い・verEve が無効または記録できないブランチ・shadow が無いときは、警告を出して開かない。 */
    showGraphPanel(): void {
        if (!this.latest.workspaceOpen) {
            vscode.window.showWarningMessage('ワークスペースを開いてからグラフを表示してください。');
            return;
        }
        if (!this.latest.active) {
            vscode.window.showWarningMessage('verEve が無効、または記録可能なブランチ上にいないためグラフを表示できません。');
            return;
        }
        if (!this.latest.hasShadow) {
            vscode.window.showWarningMessage('シャドウリポジトリがまだ存在しません。ファイルを保存して履歴を作ってください。');
            return;
        }

        if (this.graphPanel) {
            this.graphPanel.reveal(vscode.ViewColumn.One);
            this.postToGraph();
            return;
        }

        this.graphPanel = vscode.window.createWebviewPanel(
            'vereveGraph',
            'verEve Graph',
            vscode.ViewColumn.One,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        this.graphPanel.webview.html = applyCsp(getGraphHtml());
        this.graphPanel.webview.onDidReceiveMessage((message) => {
            void this.handleGraphMessage(message);
        });
        this.graphPanel.onDidDispose(() => {
            this.graphPanel = undefined;
        });
        const panel = this.graphPanel;
        this.graphPanel.onDidChangeViewState(() => {
            if (panel.visible) { this.refreshRequester?.(); }
        });
        this.postToGraph();
    }

    /** 選択中のメインコミット区間を返す。内容に無い区間が選ばれていたら（ブランチを変えたときなど）、「すべて」に戻す。 */
    private resolveInterval(): MainIntervalOption {
        const intervals = this.latest.mainIntervals?.length
            ? this.latest.mainIntervals
            : emptySnapshot().mainIntervals!;
        const found = intervals.find((i) => i.id === this.selectedIntervalId);
        if (found) {
            return found;
        }
        this.selectedIntervalId = 'all';
        return intervals.find((i) => i.id === 'all') ?? { id: 'all', label: 'すべて（ブランチ全体）', mainHead: null };
    }

    /** Webview へ送る内容を作る。選択中の区間でコミットを絞り込み、絞り込んだ数と全体の数を添える。 */
    private viewPayload(): VerEveUiSnapshot & { selectedIntervalId: string; filteredCount: number; totalCount: number } {
        const interval = this.resolveInterval();
        const filtered = filterCommitsByMainInterval(this.latest.commits, interval.mainHead);
        return {
            ...this.latest,
            commits: filtered,
            selectedIntervalId: interval.id,
            filteredCount: filtered.length,
            totalCount: this.latest.commits.length,
        };
    }

    /** サイドバーが開いていれば、いまの内容を送る（開いていなければ何もしない）。 */
    private postToSidebar(): void {
        this.view?.webview.postMessage({ type: 'update', payload: this.viewPayload() });
    }

    /** グラフパネルが開いていれば、グラフに要る項目だけを送る（開いていなければ何もしない）。 */
    private postToGraph(): void {
        const payload = this.viewPayload();
        this.graphPanel?.webview.postMessage({
            type: 'update',
            payload: {
                commits: payload.commits,
                currentHead: payload.currentHead,
                currentTag: payload.currentTag,
                active: payload.active,
                hasShadow: payload.hasShadow,
                mainIntervals: payload.mainIntervals,
                selectedIntervalId: payload.selectedIntervalId,
                filteredCount: payload.filteredCount,
                totalCount: payload.totalCount,
            },
        });
    }

    /** メインコミット区間の選択を変え、サイドバーとグラフの両方に反映する。空の id は「すべて」にする。サイドバーとグラフで選択を共有する。 */
    private setIntervalFilter(intervalId: string): void {
        this.selectedIntervalId = intervalId || 'all';
        this.postToSidebar();
        this.postToGraph();
    }

    /**
     * サイドバーの Webview からのメッセージを処理する。command ごとに VS Code のコマンドを呼ぶか、区間・再描画の処理をする。
     * 知らない command は無視する。hash・intervalId は文字列のときだけ使う（Webview からの入力は型を確かめる）。
     */
    private async handleSidebarMessage(message: {
        command?: string;
        hash?: string;
        intervalId?: string;
    }): Promise<void> {
        switch (message.command) {
            case 'toggle':
                await vscode.commands.executeCommand('vereve.toggle');
                return;
            case 'showGraph':
                this.showGraphPanel();
                return;
            case 'jumpToCommit':
                if (typeof message.hash === 'string') {
                    await vscode.commands.executeCommand('vereve.jumpToCommit', message.hash);
                }
                return;
            case 'jumpPrompt':
                await vscode.commands.executeCommand('vereve.jumpToCommit');
                return;
            case 'exportLogs':
                await vscode.commands.executeCommand('vereve.exportLogs');
                return;
            case 'showDiff':
                await vscode.commands.executeCommand('vereve.showStructuredDiff', typeof message.hash === 'string' ? message.hash : undefined);
                return;
            case 'setInterval':
                if (typeof message.intervalId === 'string') {
                    this.setIntervalFilter(message.intervalId);
                }
                return;
            case 'ready':
                this.postToSidebar();
                return;
        }
    }

    /** グラフの Webview からのメッセージを処理する。扱うのは jumpToCommit（hash が文字列のとき）、setInterval、ready（再送の依頼）だけ。 */
    private async handleGraphMessage(message: {
        command?: string;
        hash?: string;
        intervalId?: string;
    }): Promise<void> {
        if (message.command === 'jumpToCommit' && typeof message.hash === 'string') {
            await vscode.commands.executeCommand('vereve.jumpToCommit', message.hash);
            return;
        }
        if (message.command === 'setInterval' && typeof message.intervalId === 'string') {
            this.setIntervalFilter(message.intervalId);
            return;
        }
        if (message.command === 'ready') {
            this.postToGraph();
        }
    }
}

/** 何も記録が無い状態の内容。画面を作る前の初期値と、区間の一覧が空のときの代わりに使う（区間は「すべて」だけ）。 */
function emptySnapshot(): VerEveUiSnapshot {
    return {
        enabled: false,
        onTarget: false,
        active: false,
        currentTag: 'mb-1',
        commits: [],
        mainIntervals: [{ id: 'all', label: 'すべて（ブランチ全体）', mainHead: null }],
        hasShadow: false,
        workspaceOpen: false,
    };
}

/** サイドバーの Webview の HTML 全体（スタイルとスクリプトを含む）を返す。中身はテンプレート文字列で、そのまま HTML になる（文字列の中にコメントを足すと、画面と動作が変わりうる）。 */
function getSidebarHtml(): string {
    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root {
    color-scheme: light dark;
    --bg: var(--vscode-sideBar-background, #252526);
    --fg: var(--vscode-foreground, #cccccc);
    --muted: var(--vscode-descriptionForeground, #9d9d9d);
    --border: var(--vscode-panel-border, #444);
    --btn: var(--vscode-button-background, #0e639c);
    --btn-fg: var(--vscode-button-foreground, #ffffff);
    --btn2: var(--vscode-button-secondaryBackground, #3a3d41);
    --btn2-fg: var(--vscode-button-secondaryForeground, #ffffff);
    --active: var(--vscode-charts-green, #3fb950);
    --warn: var(--vscode-charts-orange, #d29922);
    --card: var(--vscode-editor-background, #1e1e1e);
  }
  body {
    margin: 0;
    padding: 12px;
    font-family: var(--vscode-font-family, sans-serif);
    font-size: var(--vscode-font-size, 13px);
    color: var(--fg);
    background: var(--bg);
  }
  h1 { font-size: 13px; margin: 0 0 10px; font-weight: 600; }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px;
    margin-bottom: 10px;
  }
  .row { display: flex; justify-content: space-between; gap: 8px; margin: 4px 0; }
  .label { color: var(--muted); }
  .value { font-weight: 600; text-align: right; word-break: break-all; }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
  }
  .badge.on { background: rgba(63, 185, 80, 0.2); color: var(--active); }
  .badge.off { background: rgba(128, 128, 128, 0.2); color: var(--muted); }
  .badge.warn { background: rgba(210, 153, 34, 0.2); color: var(--warn); }
  .actions { display: grid; gap: 6px; margin-bottom: 10px; }
  button {
    border: none;
    border-radius: 4px;
    padding: 7px 10px;
    cursor: pointer;
    font: inherit;
  }
  button.primary { background: var(--btn); color: var(--btn-fg); }
  button.secondary { background: var(--btn2); color: var(--btn2-fg); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .list { display: grid; gap: 4px; max-height: 50vh; overflow: auto; }
  .item {
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 6px 8px;
    cursor: pointer;
    background: transparent;
    text-align: left;
    color: inherit;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
  }
  .item:hover { outline: 1px solid var(--btn); }
  .item-row { display: flex; gap: 4px; align-items: stretch; }
  .item-row .item { flex: 1; min-width: 0; }
  .item-diff { padding: 2px 6px; font-size: 11px; background: var(--btn2); color: var(--btn2-fg); border: 1px solid var(--border); border-radius: 4px; cursor: pointer; }
  .item.active { border-color: var(--active); background: rgba(63, 185, 80, 0.08); }
  .item-compact { display: flex; justify-content: space-between; gap: 8px; }
  .item-label { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .item-summary { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item-time { color: var(--muted); font-size: 11px; white-space: nowrap; flex-shrink: 0; }
  .empty { color: var(--muted); font-size: 12px; }
  .filter-row { margin-bottom: 8px; }
  .filter-row label {
    display: block;
    color: var(--muted);
    font-size: 11px;
    margin-bottom: 4px;
  }
  select#interval-filter {
    width: 100%;
    box-sizing: border-box;
    padding: 6px 8px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--fg);
    font: inherit;
  }
  .filter-meta { color: var(--muted); font-size: 11px; margin: 0 0 8px; }
  .hover-tip {
    position: fixed;
    z-index: 1000;
    max-width: 320px;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--fg);
    font-size: 11px;
    line-height: 1.45;
    pointer-events: none;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
    white-space: pre-wrap;
    word-break: break-all;
  }
  .hover-tip[hidden] { display: none; }
</style>
</head>
<body>
  <h1>verEve Control</h1>
  <div class="card" id="status-card">
    <div class="row"><span class="label">状態</span><span id="status-badge" class="badge off">OFF</span></div>
    <div class="row"><span class="label">マイクロ空間</span><span class="value" id="target-branch">-</span></div>
    <div class="row"><span class="label">現在ブランチ</span><span class="value" id="current-branch">-</span></div>
    <div class="row"><span class="label">マイクロタグ</span><span class="value" id="current-tag">-</span></div>
    <div class="row"><span class="label">HEAD</span><span class="value" id="current-head">-</span></div>
  </div>

  <div class="actions">
    <button class="primary" id="btn-toggle">有効化 / 無効化</button>
    <button class="secondary" id="btn-graph">グラフを開く</button>
    <button class="secondary" id="btn-jump">タグ / ハッシュへジャンプ</button>
    <button class="secondary" id="btn-export">ログをエクスポート</button>
    <button class="secondary" id="btn-diff">差分を見る</button>
  </div>

  <h1>最近のマイクロ履歴</h1>
  <div class="filter-row">
    <label for="interval-filter">メインコミット区間</label>
    <select id="interval-filter"></select>
  </div>
  <p class="filter-meta" id="filter-meta"></p>
  <div class="list" id="commit-list"><div class="empty">履歴はまだありません</div></div>
  <div id="sidebar-tip" class="hover-tip" hidden></div>

  <script>
    const vscode = acquireVsCodeApi();
    const statusBadge = document.getElementById('status-badge');
    const targetBranch = document.getElementById('target-branch');
    const currentBranch = document.getElementById('current-branch');
    const currentTag = document.getElementById('current-tag');
    const currentHead = document.getElementById('current-head');
    const commitList = document.getElementById('commit-list');
    const btnGraph = document.getElementById('btn-graph');
    const btnJump = document.getElementById('btn-jump');
    const btnExport = document.getElementById('btn-export');
    const sidebarTip = document.getElementById('sidebar-tip');
    const intervalFilter = document.getElementById('interval-filter');
    const filterMeta = document.getElementById('filter-meta');

    document.getElementById('btn-toggle').onclick = () => vscode.postMessage({ command: 'toggle' });
    btnGraph.onclick = () => vscode.postMessage({ command: 'showGraph' });
    btnJump.onclick = () => vscode.postMessage({ command: 'jumpPrompt' });
    btnExport.onclick = () => vscode.postMessage({ command: 'exportLogs' });
    document.getElementById('btn-diff').onclick = () => vscode.postMessage({ command: 'showDiff' });
    intervalFilter.onchange = () => {
      vscode.postMessage({ command: 'setInterval', intervalId: intervalFilter.value });
    };

    function short(hash) {
      return hash ? hash.substring(0, 7) : '-';
    }

    function fillIntervalOptions(intervals, selectedId) {
      const list = Array.isArray(intervals) ? intervals : [];
      intervalFilter.innerHTML = '';
      list.forEach((opt) => {
        const o = document.createElement('option');
        o.value = opt.id;
        o.textContent = opt.label;
        intervalFilter.appendChild(o);
      });
      intervalFilter.value = selectedId || 'all';
      if (intervalFilter.value !== (selectedId || 'all') && list.length) {
        intervalFilter.value = list[0].id;
      }
    }

    function commitLabel(c) {
      if (c.tags && c.tags.length) {
        return c.tags[c.tags.length - 1];
      }
      return short(c.hash);
    }

    function isAiCommit(c) {
      return /\\[AI\\]/i.test(c.subject || '');
    }

    /** subject から更新内容（相対パス等）を取り出す */
    function updateSummary(c) {
      const subject = c.subject || '';
      const m = subject.match(/saved\\s+(.+?)\\s+at\\s+/i);
      if (m && m[1]) {
        return m[1].replace(/^\\[AI\\]\\s*/i, '').trim();
      }
      const cleaned = subject.replace(/^micro:\\s*/i, '').replace(/^\\[AI\\]\\s*/i, '').trim();
      return cleaned || short(c.hash);
    }

    /** 非ホバー時: ブランチ先端は mb-N、それ以外は短縮ハッシュ。AI は [AI] 付き */
    function compactDisplay(c) {
      const summary = updateSummary(c);
      const tipTag = (c.tags || []).filter((t) => /^mb-\\d+$/.test(t)).pop();
      const head = tipTag || short(c.hash);
      if (isAiCommit(c)) {
        return head + ' [AI] (' + summary + ')';
      }
      return head + ' (' + summary + ')';
    }

    function shortTime(timestamp) {
      if (!timestamp) { return '-'; }
      const parts = String(timestamp).split(' ');
      const timePart = parts.length > 1 ? parts[parts.length - 1] : timestamp;
      return timePart.length >= 5 ? timePart.slice(0, 5) : timePart;
    }

    function commitDetailText(c) {
      const lines = [
        'hash: ' + (c.hash || '-'),
        'message: ' + (c.subject || '(no message)'),
        'time: ' + (c.timestamp || '-'),
        'main-head: ' + (c.mainHead ? short(c.mainHead) : '(none)'),
      ];
      if (c.diffSummary) { lines.push('changes: ' + c.diffSummary); }
      if (isAiCommit(c)) {
        lines.push('source: AI agent');
      }
      if (c.tags && c.tags.length) {
        lines.push('tags: ' + c.tags.join(', '));
      }
      if (c.parents && c.parents.length) {
        lines.push('parents: ' + c.parents.map(short).join(', '));
      }
      return lines.join('\\n');
    }

    function showTip(tipEl, text, target) {
      tipEl.textContent = text;
      tipEl.hidden = false;
      const rect = target.getBoundingClientRect();
      tipEl.style.left = Math.min(rect.left, window.innerWidth - 330) + 'px';
      tipEl.style.top = (rect.bottom + 6) + 'px';
    }

    function hideTip(tipEl) {
      tipEl.hidden = true;
    }

    function render(payload) {
      const active = !!payload.active;
      const enabled = !!payload.enabled;
      statusBadge.className = 'badge ' + (active ? 'on' : (enabled ? 'warn' : 'off'));
      statusBadge.textContent = active ? 'ACTIVE' : (enabled ? '待機中' : 'OFF');
      targetBranch.textContent = payload.targetBranch || '-';
      currentBranch.textContent = payload.currentBranch || '-';
      currentTag.textContent = payload.currentTag || '-';
      currentHead.textContent = short(payload.currentHead);

      btnGraph.disabled = !active || !payload.hasShadow;
      btnJump.disabled = !active || !payload.hasShadow;
      btnExport.disabled = !payload.onTarget;

      fillIntervalOptions(payload.mainIntervals, payload.selectedIntervalId);
      const total = typeof payload.totalCount === 'number' ? payload.totalCount : 0;
      const filtered = typeof payload.filteredCount === 'number' ? payload.filteredCount : 0;
      filterMeta.textContent = total
        ? ('表示 ' + filtered + ' / 全体 ' + total)
        : '';

      const commits = Array.isArray(payload.commits) ? payload.commits.slice(0, 30) : [];
      if (!commits.length) {
        commitList.innerHTML = '<div class="empty">' +
          (payload.workspaceOpen
            ? (total > 0
              ? 'この区間にマイクロ履歴はありません。区間フィルタを変えてください。'
              : '履歴はまだありません。ファイルを保存してください。')
            : 'ワークスペースを開いてください。') +
          '</div>';
        return;
      }

      hideTip(sidebarTip);
      commitList.innerHTML = '';
      commits.forEach((c) => {
        const btn = document.createElement('button');
        btn.className = 'item' + (c.hash === payload.currentHead ? ' active' : '');
        btn.disabled = !active;
        btn.innerHTML =
          '<div class="item-compact">' +
            '<span class="item-label"></span>' +
            '<span class="item-time"></span>' +
          '</div>';
        btn.querySelector('.item-label').textContent = compactDisplay(c);
        btn.querySelector('.item-time').textContent = shortTime(c.timestamp);
        if (c.diffSummary) {
          const sum = document.createElement('div');
          sum.className = 'item-summary';
          sum.textContent = c.diffSummary;
          btn.appendChild(sum);
        }
        btn.onmouseenter = () => showTip(sidebarTip, commitDetailText(c), btn);
        btn.onmouseleave = () => hideTip(sidebarTip);
        btn.onclick = () => vscode.postMessage({ command: 'jumpToCommit', hash: c.hash });
        // その保存で何が変わったか（構造を理解した差分。docs/structured-diff.md）
        const diffBtn = document.createElement('button');
        diffBtn.className = 'item-diff';
        diffBtn.textContent = '差分';
        diffBtn.title = 'この保存で変わったところを見る';
        diffBtn.onclick = (e) => { e.stopPropagation(); vscode.postMessage({ command: 'showDiff', hash: c.hash }); };
        const row = document.createElement('div');
        row.className = 'item-row';
        row.appendChild(btn);
        row.appendChild(diffBtn);
        commitList.appendChild(row);
      });
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'update') {
        render(msg.payload || {});
      }
    });

    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
}

/** グラフパネルの Webview の HTML 全体（スタイルとスクリプトを含む）を返す。注意はサイドバー側（getSidebarHtml）と同じ。 */
function getGraphHtml(): string {
    return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<style>
  body {
    margin: 0;
    padding: 16px;
    font-family: var(--vscode-font-family, sans-serif);
    background: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-editor-foreground, #fff);
    overflow-x: auto;
  }
  #graph-area { display: block; }
  .header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 8px; flex-wrap: wrap; }
  h3 { margin: 0; color: var(--vscode-descriptionForeground, #888); font-weight: 600; }
  .meta { color: var(--vscode-descriptionForeground, #888); font-size: 12px; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-bottom: 10px;
  }
  .toolbar label { color: var(--vscode-descriptionForeground, #888); font-size: 12px; }
  select#interval-filter {
    min-width: 260px;
    max-width: 100%;
    padding: 4px 8px;
    border-radius: 4px;
    border: 1px solid var(--vscode-panel-border, #555);
    background: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-editor-foreground, #fff);
    font: inherit;
  }
  #empty { padding: 20px; color: var(--vscode-descriptionForeground, #888); }
  .node { cursor: pointer; fill: #007acc; transition: 0.15s; }
  .node:hover { fill: #fff; }
  .node.current { fill: #3fb950; stroke: #fff; stroke-width: 2px; }
  .line { stroke: #555; stroke-width: 3px; fill: none; }
  .node-label {
    fill: var(--vscode-editor-foreground, #ccc);
    font-size: 11px;
    font-family: var(--vscode-editor-font-family, monospace);
    pointer-events: none;
  }
  .node-label.tag {
    fill: #58a6ff;
    font-weight: 600;
  }
  .hover-tip {
    position: fixed;
    z-index: 1000;
    max-width: 360px;
    padding: 8px 10px;
    border-radius: 6px;
    border: 1px solid var(--vscode-panel-border, #555);
    background: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-editor-foreground, #fff);
    font-size: 11px;
    line-height: 1.45;
    pointer-events: none;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    white-space: pre-wrap;
    word-break: break-all;
  }
  .hover-tip[hidden] { display: none; }
</style>
</head>
<body>
  <div class="header">
    <h3>verEve タイムライン</h3>
    <div class="meta" id="meta"></div>
  </div>
  <div class="toolbar">
    <label for="interval-filter">メインコミット区間</label>
    <select id="interval-filter"></select>
  </div>
  <div id="empty" hidden>履歴がまだありません。</div>
  <svg id="graph-area" width="100%" height="80px"></svg>
  <div id="graph-tip" class="hover-tip" hidden></div>
  <script>
    const vscode = acquireVsCodeApi();
    const svg = document.getElementById('graph-area');
    const empty = document.getElementById('empty');
    const meta = document.getElementById('meta');
    const graphTip = document.getElementById('graph-tip');
    const intervalFilter = document.getElementById('interval-filter');

    intervalFilter.onchange = () => {
      vscode.postMessage({ command: 'setInterval', intervalId: intervalFilter.value });
    };

    function short(hash) {
      return hash ? hash.substring(0, 7) : '-';
    }

    function fillIntervalOptions(intervals, selectedId) {
      const list = Array.isArray(intervals) ? intervals : [];
      intervalFilter.innerHTML = '';
      list.forEach((opt) => {
        const o = document.createElement('option');
        o.value = opt.id;
        o.textContent = opt.label;
        intervalFilter.appendChild(o);
      });
      intervalFilter.value = selectedId || 'all';
      if (intervalFilter.value !== (selectedId || 'all') && list.length) {
        intervalFilter.value = list[0].id;
      }
    }

    function commitLabel(commit) {
      if (commit.tags && commit.tags.length) {
        return commit.tags[commit.tags.length - 1];
      }
      return short(commit.hash);
    }

    function isAiCommit(commit) {
      return /\\[AI\\]/i.test(commit.subject || '');
    }

    function updateSummary(commit) {
      const subject = commit.subject || '';
      const m = subject.match(/saved\\s+(.+?)\\s+at\\s+/i);
      if (m && m[1]) {
        return m[1].replace(/^\\[AI\\]\\s*/i, '').trim();
      }
      const cleaned = subject.replace(/^micro:\\s*/i, '').replace(/^\\[AI\\]\\s*/i, '').trim();
      return cleaned || short(commit.hash);
    }

    function compactDisplay(commit) {
      const summary = updateSummary(commit);
      const tipTag = (commit.tags || []).filter((t) => /^mb-\\d+$/.test(t)).pop();
      const head = tipTag || short(commit.hash);
      if (isAiCommit(commit)) {
        return head + ' [AI] (' + summary + ')';
      }
      return head + ' (' + summary + ')';
    }

    function shortTime(timestamp) {
      if (!timestamp) { return '-'; }
      const parts = String(timestamp).split(' ');
      const timePart = parts.length > 1 ? parts[parts.length - 1] : timestamp;
      return timePart.length >= 5 ? timePart.slice(0, 5) : timePart;
    }

    function commitDetailText(commit) {
      const lines = [
        'hash: ' + (commit.hash || '-'),
        'message: ' + (commit.subject || '(no message)'),
        'time: ' + (commit.timestamp || '-'),
        'main-head: ' + (commit.mainHead ? short(commit.mainHead) : '(none)'),
      ];
      if (isAiCommit(commit)) {
        lines.push('source: AI agent');
      }
      if (commit.tags && commit.tags.length) {
        lines.push('tags: ' + commit.tags.join(', '));
      }
      if (commit.parents && commit.parents.length) {
        lines.push('parents: ' + commit.parents.map(short).join(', '));
      }
      return lines.join('\\n');
    }

    function showTip(text, target) {
      graphTip.textContent = text;
      graphTip.hidden = false;
      const rect = target.getBoundingClientRect();
      graphTip.style.left = Math.min(rect.left, window.innerWidth - 370) + 'px';
      graphTip.style.top = (rect.bottom + 8) + 'px';
    }

    function hideTip() {
      graphTip.hidden = true;
    }

    function render(payload) {
      fillIntervalOptions(payload.mainIntervals, payload.selectedIntervalId);
      const commitsAsc = Array.isArray(payload.commits) ? payload.commits.slice().reverse() : [];
      const total = typeof payload.totalCount === 'number' ? payload.totalCount : commitsAsc.length;
      const filtered = typeof payload.filteredCount === 'number' ? payload.filteredCount : commitsAsc.length;
      meta.textContent = (payload.currentTag || '-') + ' · ' +
        (payload.currentHead ? payload.currentHead.substring(0, 7) : '-') +
        ' · 表示 ' + filtered + '/' + total;

      hideTip();
      while (svg.firstChild) { svg.removeChild(svg.firstChild); }

      if (!commitsAsc.length) {
        empty.hidden = false;
        empty.textContent = total > 0
          ? 'この区間にマイクロ履歴はありません。区間フィルタを変えてください。'
          : '履歴がまだありません。';
        svg.setAttribute('height', '40px');
        return;
      }
      empty.hidden = true;

      const nodeMap = new Map();
      const yInterval = 52;
      const laneSpacing = 56;
      const leftPad = 28;
      const branchLanes = new Map();
      let currentMaxLane = 0;

      commitsAsc.forEach((c, i) => {
        let lane = 0;
        if (i > 0) {
          const prevCommit = commitsAsc[i - 1];
          if (!c.parents.includes(prevCommit.hash)) {
            currentMaxLane++;
            lane = currentMaxLane;
          } else {
            lane = branchLanes.get(prevCommit.hash) || 0;
          }
        }
        branchLanes.set(c.hash, lane);
        nodeMap.set(c.hash, {
          x: leftPad + (lane * laneSpacing),
          y: i * yInterval + 28,
          lane,
        });
      });

      // ラベルは全レーンの右外側の共通列に置き、枝同士の文字被りを防ぐ
      const labelColumnX = leftPad + ((currentMaxLane + 1) * laneSpacing) + 16;
      const approxLabelWidth = 220;
      const svgWidth = Math.max(labelColumnX + approxLabelWidth + 24, 280);
      svg.setAttribute('height', (commitsAsc.length * yInterval + 40) + 'px');
      svg.setAttribute('width', svgWidth + 'px');
      svg.style.minWidth = svgWidth + 'px';
      svg.style.overflow = 'visible';

      commitsAsc.forEach((c) => {
        const childPos = nodeMap.get(c.hash);
        c.parents.forEach((pHash) => {
          const parentPos = nodeMap.get(pHash);
          if (!parentPos) { return; }
          const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          line.setAttribute('x1', childPos.x);
          line.setAttribute('y1', childPos.y);
          line.setAttribute('x2', parentPos.x);
          line.setAttribute('y2', parentPos.y);
          line.setAttribute('class', 'line');
          svg.appendChild(line);
        });
      });

      commitsAsc.forEach((commit) => {
        const pos = nodeMap.get(commit.hash);
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', pos.x);
        circle.setAttribute('cy', pos.y);
        circle.setAttribute('r', commit.hash === payload.currentHead ? '9' : '8');
        circle.setAttribute('class', 'node' + (commit.hash === payload.currentHead ? ' current' : ''));
        circle.onclick = () => vscode.postMessage({ command: 'jumpToCommit', hash: commit.hash });
        circle.onmouseenter = () => showTip(commitDetailText(commit), circle);
        circle.onmouseleave = hideTip;
        svg.appendChild(circle);

        // ノードからラベル列への短いガイド線
        const guide = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        guide.setAttribute('x1', pos.x + 10);
        guide.setAttribute('y1', pos.y);
        guide.setAttribute('x2', labelColumnX - 6);
        guide.setAttribute('y2', pos.y);
        guide.setAttribute('stroke', '#444');
        guide.setAttribute('stroke-width', '1');
        guide.setAttribute('stroke-dasharray', '2 3');
        svg.appendChild(guide);

        const hasTag = commit.tags && commit.tags.length;
        const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label.setAttribute('x', labelColumnX);
        label.setAttribute('y', pos.y + 4);
        label.setAttribute('class', 'node-label' + (hasTag || isAiCommit(commit) ? ' tag' : ''));
        label.textContent = compactDisplay(commit) + '  ' + shortTime(commit.timestamp);
        svg.appendChild(label);
      });
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'update') {
        render(msg.payload || {});
      }
    });

    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
}
