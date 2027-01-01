/**
 * verEve 拡張機能のエントリーポイント（activate / deactivate）。
 * VS Code のイベント（保存・ブランチ切替・設定変更）とコマンドを受け、保存を隠しリポジトリ（shadow）へ、内容が変わった保存ごとに 1 コミットで記録し、
 * Overlay の層づくり・過去へ戻る操作・画面（VerEveUi）の更新・親 refs への共有をつなぐ。
 * Git の記録の中身は microCommit.ts と fastMicroCommit.ts、層は overlay.ts と kernel/、隠しリポジトリの置き場は shadowStore.ts と layout.ts に任せる。
 * 前提：保存の記録は saveChain の 1 本の列で、1 件ずつ順番に行う。状態は、このファイルの変数と workspaceState に持つ。
 * 隠しリポジトリを読む Git の呼び出しは、runGit 系（shadowStore.ts の同種の関数を含む）か flushPendingGitWrites を通す（速い記録が貯めた書き出しを、その手前で吐き出させるため。ADR-0015）。
 * 内部コマンド vereve.internal.* は、テストと計測のためのもので、package.json には出さない。
 */
import { execFile, execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { promisify } from 'util';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    checkoutLayers,
    collectShadowTrackedFiles,
    computePath,
    describeOverlayEngine,
    ensureLayerExists,
    ensureOverlayDirs,
    exportCommitLayer,
    getOverlayPaths,
    isOverlayCheckoutEnabled,
    readDag,
    removeFromWriteLayer,
    syncMergeToWorkspace,
    updateDagCurrent,
    writeLayerDir,
} from './overlay';
import { BackendSelector, parseBackendSetting } from './kernel/backendSelector';
import { ensureExecutable } from './kernel/executable';
import { FastMicroCommitter } from './fastMicroCommit';
import { ChangeDedupe, headSignature, RefreshCoalescer } from './refreshGate';
import { selectDirtyPaths, selectDocumentsToRevert } from './revertPolicy';
import { saveStatusMessage, SaveStatusResult } from './saveStatus';
import { SaveTimer, SaveTimingLog } from './saveTiming';
import { firstTagAtHead, readRef, readSymbolicHead, resolveGitDir } from './fastGit/refs';
import { recoverJournals } from './fastGit/journal';
import { flushPendingGitWrites, registerPendingFlusher } from './fastGit/pendingWrites';
import { GitRunner, isSafeGitRef, MicroCommitDelta, MicroCommitInput, MicroCommitOutcome, recordMicroCommitViaGitCli, recordPathsViaGitCli, resetShadowIndex } from './microCommit';
import { DriftEntry, findWorkspaceDrift, readRecordedIndexViaGit, RecordedEntry, recordWorkspaceDrift, WorkspaceHashCache } from './workspaceDrift';
import { IgnoreCache } from './ignorePolicy';
import { findInPath, KernelSettings, planLaunch } from './kernel/launchers';
import { LEGACY_MICROGIT_DIRS, MICROGIT_ROOT_NAME, aiPendingPath, logsDir, migrateLegacyMicrogitLayout } from './layout';
import {
    ensureMicrogitExcluded,
    ensureShadowRepoForBranch,
    fetchMicrogitRefsFromOrigin,
    importFromParentRefs,
    publishToParentRefs,
    getOriginUrlForDisplay,
    pushMicrogitRefsToOrigin,
    sanitizeBranchKey as sanitizeBranchKeyShared,
    shadowWorkTreePath,
} from './shadowStore';
import {
    buildDriftCommitMessage,
    buildMainIntervalOptions,
    buildMicroCommitMessage,
    parseMainHeadFromMessage,
} from './mainHead';
import { VerEveUi, VerEveUiSnapshot } from './ui';
import { LEGACY_CONFLICT_WARNING, evaluateLegacyConflict } from './legacyExtension';
import { LEGACY_SETTING_PREFIX, MIGRATED_SETTING_NAMES, SETTING_PREFIX, SettingScope, planSettingsMigration, settingsMigrationMessage } from './settingsMigration';
import { durabilityGitArgs, getDurability, setDurability } from './durability';
import { PublishQueue } from './publishQueue';
import { RecordedContents, SettleWatcher, decideExternalSave, isInsideGitDir, isJustWritten, isTransientFileName } from './externalSave';
import { buildPublishConfirmMessage } from './publishConfirm';
import { BlobTooLargeError, computeSummary, DiffCommandDeps, loadCommitDiff, registerStructuredDiff, saveVersionCopy } from './diffCommand';
import { DRIVERS_VERSION } from './diff/registry';
import { writeCommandOutput } from './blobFile';
import { DiffSummaries, savedPathOf, wantsSummary } from './diffSummaries';

/** workspaceState のキー：verEve が有効か（真偽値） */
const STATE_ENABLED = 'vereve.enabled';
/** workspaceState のキー：いま載せているマイクロ空間のメインブランチ名 */
const STATE_TARGET_BRANCH = 'vereve.targetBranch';
/** 作業ツリーの直下にある verEve の成果物のフォルダ名（現在の .microgit と、古い 3 フォルダ）。保存の記録の対象から外し、ブランチ切替で退避・復元する */
const ARTIFACT_ROOTS = [MICROGIT_ROOT_NAME, ...Object.values(LEGACY_MICROGIT_DIRS)] as const;

/** 現在ユーザーがどのタイムライン（マイクロブランチ）の延長線上にいるか */
let currentMicroBranchTag: string = 'mb-1';

/** activate で受け取った拡張機能のコンテキスト。workspaceState や保存先の参照に使う（activate の前は undefined） */
let extensionContext: vscode.ExtensionContext | undefined;
/** 左下のステータスバーの項目（ON / OFF とブランチ名）。クリックすると vereve.toggle */
let statusBarItem: vscode.StatusBarItem | undefined;
/** サイドバーとグラフの画面。見えていないときは、force でなければ内容を作らない（refreshUi） */
let verEveUi: VerEveUi | undefined;
/** 保存の記録を 1 件ずつ順番に流す列（enqueueSave）。vereve.internal.waitForSaves が、この列の終わりを待つ */
let saveChain: Promise<void> = Promise.resolve();
/** キュー上に残っている保存ジョブ数（同一内容の畳み込み判定に使う） */
let pendingSaveJobs = 0;
/** 直前に観測したメインブランチ名（専属マイクロ空間の載せ替え用） */
let lastKnownBranch: string | undefined;
/** 直近エンキューした保存ジョブ（キュー未消化中の同一内容連続保存を畳む） */
let lastEnqueuedSave: { absPath: string; contentHash: string } | undefined;
/** 親 refs への publish を間引く */
let publishTimer: ReturnType<typeof setTimeout> | undefined;
/** 間引き待ちの共有（親 refs への publish）の依頼。待つあいだに来た依頼は、最後の 1 件だけが残る */
let pendingPublishJob: { rootPath: string; branch: string } | undefined;
/** 最後の保存から、親 refs への共有を列に頼むまでの待ち時間（ミリ秒） */
const PUBLISH_DEBOUNCE_MS = 1500;
/**
 * 親 refs への共有を 1 本の列で流す（#72）。Git の起動を非同期にしたので、共有が走っている間に次の共有の時刻が来うる。
 * 重なったら終わってからもう 1 回だけ（最後の状態で）走らせ、利用者のコマンドの共有とも重ねない
 */
function createPublishQueue(): PublishQueue<{ rootPath: string; branch: string }> {
    return new PublishQueue<{ rootPath: string; branch: string }>(
        (job) => publishToParentRefs(job.rootPath, job.branch, (m, l) => ExtensionLogger.log(m, l)),
        (pubErr: unknown) => {
            const msg = pubErr instanceof Error ? pubErr.message : String(pubErr);
            ExtensionLogger.log(`親 refs への publish に失敗: ${msg}`, 'WARN');
        },
        // 別のブランチ（別のワークスペース）の共有は合流させない。合流すると、前のブランチの最後の共有が捨てられる
        (a, b) => a.rootPath === b.rootPath && a.branch === b.branch,
    );
}
/** 親 refs への共有の列。deactivate で閉じるので、activate で閉じていたら作り直す */
let publishQueue = createPublishQueue();
/** 終了（deactivate）のとき、走っている共有の git push を待つ上限 */
const PUBLISH_DEACTIVATE_WAIT_MS = 5000;
/**
 * 保存のあとの後片付け（画面の更新、timeline.log、log_latest.json）。保存の処理の列の中でやると、
 * 1 回 200 ms 前後かかって次の保存を待たせていた（#37 の計測）。保存が続く間はまとめ、落ち着いてから 1 回だけ行う
 */
const AFTER_SAVE_REFRESH_MS = 300;
/** 後片付けを予約しているタイマー（保存が続く間は張り直す） */
let afterSaveTimer: ReturnType<typeof setTimeout> | undefined;
/** 予約中の後片付けの対象。savedFile は、予約が重なったとき、あとの依頼に無ければ前の値を残す */
let afterSaveJob: { rootPath: string; savedFile?: string } | undefined;
/** 最後に記録した保存の結果（Overlay の状態の更新で、git rev-parse HEAD を起動しないため。#37） */
let lastSaveOutcome: { head: string; layerByKernel: boolean } | undefined;
/** 処理を終えた保存の数（テストが Git を起動せずに保存の終わりを待つため。#61） */
let savesProcessed = 0;
/** Overlay のバックエンド（カーネル版か Node.js 版か）を選ぶ（#14、docs/kernel-backend.md） */
let backendSelector: BackendSelector | undefined;

/**
 * 設定から Backend Selector を作る。カーネル版は必要になるまで起動しない（最初の保存か、過去に戻る操作のとき）。
 * 設定 vereve.overlayBackend: auto（既定）/ kernel / nodejs。vereve.kernel.*: QEMU の場所・動かし方・メモリ。
 */
function createBackendSelector(context: vscode.ExtensionContext): BackendSelector {
    const cfg = vscode.workspace.getConfiguration();
    const accel = cfg.get<string>('vereve.kernel.accel');
    const settings: KernelSettings = {
        qemuPath: cfg.get<string>('vereve.kernel.qemuPath') || undefined,
        accel: accel === 'whpx' || accel === 'tcg' ? accel : 'auto',
        memoryMb: cfg.get<number>('vereve.kernel.memoryMb') || 256,
    };
    const logDir = context.logUri.fsPath;
    return new BackendSelector({
        setting: parseBackendSetting(cfg.get('vereve.overlayBackend')),
        plan: () => {
            fs.mkdirSync(logDir, { recursive: true });
            return planLaunch({
                platform: process.platform,
                arch: process.arch,
                osRelease: os.release(),
                extensionPath: context.extensionPath,
                env: process.env,
                settings,
                logDir,
                exists: (p) => fs.existsSync(p),
                which: (cmd) => findInPath(cmd, process.env, process.platform, (p) => fs.existsSync(p)),
                // 同梱の agent・microgit-vm の実行ビット（VSIX で落ちることがある。#19）
                ensureExecutable: process.platform === 'win32' ? undefined : (p) => ensureExecutable(p, (m) => ExtensionLogger.log(m)),
            });
        },
        tryRunGit,
        log: (message, level) => ExtensionLogger.log(message, level),
        notify: (message) => { void vscode.window.showWarningMessage(`[verEve] ${message}`); },
    });
}

/**
 * 旧 MicroGit（usudonsdev.microgit）が同時に有効なら true。true の間は isEnabled() が常に false を返し、記録も有効化もしない
 * （同じ shadow リポジトリへ 2 つの拡張が書くため。理由は legacyExtension.ts）。旧拡張を止めたら、再読み込みで解ける。
 */
let legacyConflict = false;

/** 引き継ぎ済みの印（グローバルの設定は globalState、ワークスペースの設定はそのワークスペースの workspaceState） */
const STATE_SETTINGS_MIGRATED_GLOBAL = 'vereve.settingsMigrated.global';
const STATE_SETTINGS_MIGRATED_WORKSPACE = 'vereve.settingsMigrated.workspace';

/**
 * 旧設定 microgit.* を vereve.* へ一度だけ引き継ぎ、引き継いだら一度だけ知らせる（規則は settingsMigration.ts）。
 * 範囲ごとに印を分けるのは、ワークスペースの設定は、そのワークスペースを開いたときにしか読めないため。
 * globalState だけの印にすると、最初にフォルダなしで起動した人の、あとで開くワークスペースの旧設定が永久に引き継がれない。
 * 失敗したら印を付けない（次の起動でやり直す）。拡張機能を止めないよう、例外はログに出すだけ。
 */
async function migrateLegacySettings(context: vscode.ExtensionContext): Promise<void> {
    try {
        const scopes: SettingScope[] = [];
        if (!context.globalState.get<boolean>(STATE_SETTINGS_MIGRATED_GLOBAL)) { scopes.push('global'); }
        const hasWorkspace = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
        if (hasWorkspace && !context.workspaceState.get<boolean>(STATE_SETTINGS_MIGRATED_WORKSPACE)) { scopes.push('workspace'); }
        if (scopes.length === 0) { return; }

        const cfg = vscode.workspace.getConfiguration();
        const read = (prefix: string) => Object.fromEntries(MIGRATED_SETTING_NAMES.map((name) => {
            const found = cfg.inspect(prefix + name);
            return [name, { global: found?.globalValue, workspace: found?.workspaceValue }];
        }));
        const writes = planSettingsMigration(scopes, read(LEGACY_SETTING_PREFIX), read(SETTING_PREFIX));
        for (const w of writes) {
            await cfg.update(w.key, w.value, w.scope === 'global' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace);
        }
        if (scopes.includes('global')) { await context.globalState.update(STATE_SETTINGS_MIGRATED_GLOBAL, true); }
        if (scopes.includes('workspace')) { await context.workspaceState.update(STATE_SETTINGS_MIGRATED_WORKSPACE, true); }
        const message = settingsMigrationMessage(writes);
        if (message) {
            ExtensionLogger.log(message);
            void vscode.window.showInformationMessage(`[verEve] ${message}`);
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ExtensionLogger.log(`旧設定の引き継ぎに失敗しました（次の起動でやり直します）: ${message}`, 'WARN');
    }
}

/**
 * 拡張機能がアクティブになった際に呼び出されるエントリポイント
 */
export function activate(context: vscode.ExtensionContext) {
    extensionContext = context;
    // deactivate で閉じた列は二度と開かないので、同じ拡張機能ホストで activate し直されたら作り直す
    if (publishQueue.isClosed) { publishQueue = createPublishQueue(); }
    ExtensionLogger.initialize('verEve Output');
    ExtensionLogger.log('verEve 拡張機能が起動しました');

    // 旧 MicroGit が有効なら、記録を始めず警告する（isEnabled が false を返す）。設定の引き継ぎは衝突していても害がないので続ける
    const conflict = evaluateLegacyConflict((id) => vscode.extensions.getExtension(id));
    legacyConflict = conflict.blocked;
    if (conflict.blocked) {
        ExtensionLogger.log(`${conflict.warning}（記録を始めません）`, 'WARN');
        void vscode.window.showWarningMessage(`[verEve] ${conflict.warning}`);
    }

    // 旧 MicroGit の設定（microgit.*）を vereve.* へ引き継ぐ。非同期だが、書き込みが設定の変更として届くので、
    // 下の onDidChangeConfiguration が永続性・バックエンドの設定を読み直す
    void migrateLegacySettings(context);

    setDurability(vscode.workspace.getConfiguration().get('vereve.durability'));
    ExtensionLogger.log(`マイクロ履歴の永続性: ${getDurability()}`);
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('vereve.durability')) {
                setDurability(vscode.workspace.getConfiguration().get('vereve.durability'));
                ExtensionLogger.log(`マイクロ履歴の永続性を変更: ${getDurability()}`);
            }
            if (e.affectsConfiguration('vereve.overlayBackend') || e.affectsConfiguration('vereve.kernel')) {
                // 設定が変わったら作り直す。動いていたカーネル版は止める（次に必要になったとき新しい設定で起動する）
                const old = backendSelector;
                backendSelector = createBackendSelector(context);
                void old?.dispose();
                ExtensionLogger.log(`Overlay のバックエンドの設定を変更: ${backendSelector.setting}`);
            }
        })
    );

    backendSelector = createBackendSelector(context);
    ExtensionLogger.log(`Overlay のバックエンド: ${backendSelector.setting}（カーネル版は必要になったときに起動する）`);

    // 記録の対象外（無視の対象）の判定の覚えは、.gitignore が変わったら捨てる（ignorePolicy.ts）。
    // .git/info/exclude と core.excludesFile の変更は見ていない（変えたら再読み込みで反映される）
    const gitignoreWatcher = vscode.workspace.createFileSystemWatcher('**/.gitignore');
    gitignoreWatcher.onDidChange(() => ignoreCache.clear());
    gitignoreWatcher.onDidCreate(() => ignoreCache.clear());
    gitignoreWatcher.onDidDelete(() => ignoreCache.clear());
    context.subscriptions.push(gitignoreWatcher);
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('vereve.recordIgnoredFiles')) { ignoreCache.clear(); }
    }));

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    statusBarItem.name = 'verEve';
    statusBarItem.text = '$(circle-slash) verEve: OFF';
    statusBarItem.command = 'vereve.toggle';
    statusBarItem.tooltip = 'verEve の有効 / 無効を切り替え';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    verEveUi = new VerEveUi(context.extensionUri);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(VerEveUi.viewType, verEveUi, {
            webviewOptions: { retainContextWhenHidden: true },
        })
    );

    const workspaceFolders = vscode.workspace.workspaceFolders;
    // 見えていないあいだは画面の内容を作らない（#73）。見えるようになったときに、ここから最新を作らせる
    verEveUi.setRefreshRequester(() => { void refreshUi(workspaceFolders?.[0]?.uri.fsPath); });
    if (workspaceFolders) {
        const rootPath = workspaceFolders[0].uri.fsPath;
        syncBranchPolicy(rootPath);
        if (isActiveOnCurrentBranch(rootPath)) {
            const shadowRepoPath = shadowWorkTreePath(rootPath);
            if (fs.existsSync(shadowRepoPath)) {
                currentMicroBranchTag = detectCurrentTag(shadowRepoPath);
                ExtensionLogger.log(`前回のアクティブマイクロブランチを引き継ぎました: ${currentMicroBranchTag}`);
            }
        }
        void ExtensionLogger.exportLogFile(rootPath);
        refreshUi(rootPath);
    } else {
        refreshUi(undefined);
    }

    // 保存のたびに、保存の記録を列（saveChain）に足す（enqueueRecordSave）。次のときは足さない：成果物のフォルダの中・ワークスペースの外、
    // syncBranchPolicy が false（無効、または記録できないブランチ）、ルートに .git が無い（テスト用の test_dummy.py は除く）、
    // 列に未処理の仕事（pendingSaveJobs > 0）がある間の、直前と同じパス・同じ内容の保存。足した仕事は、走るときにもう一度ブランチと有効状態を確かめる
    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((document) => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            const absPath = document.uri.fsPath;
            if (isMicroGitArtifactPath(absPath, rootPath)) { return; }
            if (!isPathInsideRoot(absPath, rootPath)) { return; }
            // 発行時点の内容を固定（実行時のディスク／ジャンプ後状態に引きずられない）
            enqueueRecordSave(rootPath, absPath, () => captureSaveSnapshot(document), 'editor');
        })
    );

    // 構造を理解した差分（vereve.showStructuredDiff、docs/structured-diff.md）
    const diffDeps: DiffCommandDeps = {
        rootPath: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        shadowPath: (root) => shadowWorkTreePath(root),
        git: (cwd, args) => runGitAsync(cwd, args),
        readBlob: (cwd, rev, rel) => readShadowBlob(cwd, rev, rel),
        writeBlob: (cwd, rev, rel, dest) => writeShadowBlobToFile(cwd, rev, rel, dest),
        onComputed: (hash, d) => { diffSummariesFor(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath)?.set(hash, d.summary); },
        log: (m, l) => ExtensionLogger.log(m, l),
    };
    registerStructuredDiff(context, diffDeps);
    structuredDiffDeps = diffDeps;
    verEveUi.setDiffProvider({
        load: (hash, rel, signal) => loadCommitDiff(diffDeps, hash, rel, signal),
        saveCopy: (hash, rel, side) => saveVersionCopy(diffDeps, hash, rel, side),
    });
    context.subscriptions.push({ dispose: () => { diffSummaries?.store.dispose(); diffSummaries = undefined; structuredDiffDeps = undefined; } });

    // VS Code の外で保存されたファイルの記録（vereve.externalSaves.*、docs/external-saves.md）。既定は無効
    configureExternalSaves(context);
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('vereve.externalSaves')) { configureExternalSaves(context); }
        }),
        { dispose: () => disposeExternalSaves() },
    );

    // vereve.toggle：有効 / 無効を切り替える。有効にできるのは、名前付きブランチの上だけ（detached HEAD は不可）
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.toggle', async () => {
            if (!workspaceFolders) {
                vscode.window.showWarningMessage('ワークスペースを開いてから verEve を切り替えてください。');
                return;
            }
            const rootPath = workspaceFolders[0].uri.fsPath;
            if (isEnabled()) {
                await setEnabled(false);
                syncBranchPolicy(rootPath);
                vscode.window.showInformationMessage('[verEve] 無効にしました。各ブランチのマイクロ履歴は保持されます。');
                ExtensionLogger.log('verEve を無効化しました');
            } else {
                if (legacyConflict) {
                    vscode.window.showWarningMessage(`[verEve] ${LEGACY_CONFLICT_WARNING}`);
                    return;
                }
                const branch = getCurrentBranch(rootPath);
                if (!branch || branch === 'HEAD') {
                    vscode.window.showErrorMessage('有効なブランチ上でのみ verEve を有効化できます（detached HEAD 不可）。');
                    return;
                }
                await setEnabled(true);
                syncBranchPolicy(rootPath);
                vscode.window.showInformationMessage(
                    `[verEve] 有効化しました。ブランチごとに専属のマイクロ履歴を使います（現在: ${branch}）`
                );
                ExtensionLogger.log(`verEve を有効化しました。現在ブランチ: ${branch}`);
            }
            refreshUi(rootPath);
        })
    );

    // vereve.openPanel：サイドバーの画面を開く
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.openPanel', async () => {
            await vscode.commands.executeCommand(`${VerEveUi.viewType}.focus`);
        })
    );

    // vereve.enable：無効のときだけ vereve.toggle を呼んで有効にする
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.enable', async () => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            if (isEnabled()) {
                const branch = getCurrentBranch(rootPath) ?? getActiveMicroSpaceBranch() ?? '未設定';
                vscode.window.showInformationMessage(`[verEve] 既に有効です（現在のマイクロ空間: ${branch}）`);
                refreshUi(rootPath);
                return;
            }
            await vscode.commands.executeCommand('vereve.toggle');
        })
    );

    // vereve.disable：有効のときだけ vereve.toggle を呼んで無効にする
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.disable', async () => {
            if (!workspaceFolders) { return; }
            if (!isEnabled()) {
                vscode.window.showInformationMessage('[verEve] 既に無効です');
                refreshUi(workspaceFolders[0].uri.fsPath);
                return;
            }
            await vscode.commands.executeCommand('vereve.toggle');
        })
    );

    // vereve.jumpToCommit：指定のコミットまたは mb-* タグの時点へ戻る（有効で記録可能なブランチの上だけ）。引数が無ければ入力欄で聞く
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.jumpToCommit', async (explicitTarget?: string) => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            if (!syncBranchPolicy(rootPath)) {
                refreshUi(rootPath);
                vscode.window.showWarningMessage('verEve が無効、または記録可能なブランチ上にいないためタイムトラベルできません。');
                return;
            }
            const target = explicitTarget || await vscode.window.showInputBox({
                prompt: '戻りたいコミットハッシュ、またはタグ名を入力',
                placeHolder: 'mb-1'
            });
            if (!target) { return; }
            await sharedTimeTravel(target.trim(), rootPath);
            refreshUi(rootPath);
        })
    );

    // vereve.exportLogs：ログを .microgit/logs/log_latest.json に書き出す（有効で、記録可能なブランチの上だけ。書き込みの失敗は exportLogFile が握りつぶすので、成功の通知は書けたかどうかを表さない）
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.exportLogs', async () => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            syncBranchPolicy(rootPath);
            if (!isOnTargetBranch(rootPath)) {
                vscode.window.showWarningMessage('記録可能なブランチ上でのみログをエクスポートできます。');
                return;
            }
            try {
                await ExtensionLogger.exportLogFile(rootPath);
                vscode.window.showInformationMessage('[verEve] ログファイルを正常にエクスポートしました！');
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                vscode.window.showErrorMessage(`ログのエクスポートに失敗しました: ${message}`);
            }
        })
    );

    // vereve.showGraph：グラフの画面を開く
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.showGraph', async () => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            syncBranchPolicy(rootPath);
            // showGraphPanel は最新の内容（有効か・シャドウがあるか）を見て開くので、見えていなくても作り終えてから開く（#73）
            await refreshUi(rootPath, { force: true });
            verEveUi?.showGraphPanel();
        })
    );

    // vereve.publishMicroHistory：親 refs へ共有し、続けて origin の refs/microgit/* へ push する
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.publishMicroHistory', async () => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            const branch = getCurrentBranch(rootPath);
            if (!isEnabled() || !isRecordableBranch(branch)) {
                vscode.window.showWarningMessage('有効かつ名前付きブランチ上でのみ publish できます。');
                return;
            }
            // origin へ送る前に、何が出ていくかを見せて同意を取る（S-15）。origin が無ければ外には出ないので聞かない。
            // モーダルを閉じる・「キャンセル」は何もしない（親 refs の更新もしない）
            const originUrl = getOriginUrlForDisplay(rootPath);
            if (originUrl) {
                const publishLabel = 'Publish';
                const answer = await vscode.window.showWarningMessage(
                    '[verEve] マイクロ履歴を origin へ publish しますか？',
                    { modal: true, detail: buildPublishConfirmMessage(originUrl, branch!) },
                    publishLabel
                );
                if (answer !== publishLabel) {
                    ExtensionLogger.log('publish は確認ダイアログでキャンセルされた');
                    return;
                }
            }
            try {
                ensureShadowRepoForBranch(rootPath, branch!, (m, l) => ExtensionLogger.log(m, l));
                // 自動の共有と重ならないよう、同じ列に並ぶ（#72）。親 refs を更新し終えてから origin へ push する
                const pushed = await publishQueue.runExclusive(async () => {
                    await publishToParentRefs(rootPath, branch!, (m, l) => ExtensionLogger.log(m, l));
                    return pushMicrogitRefsToOrigin(rootPath, (m, l) => ExtensionLogger.log(m, l));
                });
                vscode.window.showInformationMessage(
                    pushed
                        ? `[verEve] 親 refs と origin の refs/microgit/* へ同期しました（${branch}）`
                        : `[verEve] 親 refs へ publish しました（origin への push はスキップまたは失敗）`
                );
                refreshUi(rootPath);
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                vscode.window.showErrorMessage(`[verEve] publish に失敗: ${message}`);
            }
        })
    );

    // vereve.fetchMicroHistory：origin の refs/microgit/* を取り込み、隠しリポジトリへ反映する。履歴が発散していたら新しい分岐として取り込む
    context.subscriptions.push(
        vscode.commands.registerCommand('vereve.fetchMicroHistory', async () => {
            if (!workspaceFolders) { return; }
            const rootPath = workspaceFolders[0].uri.fsPath;
            const branch = getCurrentBranch(rootPath);
            if (!isEnabled() || !isRecordableBranch(branch)) {
                vscode.window.showWarningMessage('有効かつ名前付きブランチ上でのみ fetch できます。');
                return;
            }
            try {
                // 親の refs/microgit/* を書き換えるので、走っている共有の git push と重ならないよう同じ列に並ぶ（#72）
                const result = await publishQueue.runExclusive(async () => {
                    fetchMicrogitRefsFromOrigin(rootPath, (m, l) => ExtensionLogger.log(m, l));
                    return importFromParentRefs(rootPath, branch!, (m, l) => ExtensionLogger.log(m, l));
                });
                reloadMicroTagFromShadow(rootPath);
                if (result.outcome === 'diverged' && result.forkTag) {
                    vscode.window.showWarningMessage(
                        `[verEve] 他デバイスの履歴が発散していたため、新しい分岐として取り込みました（${result.forkTag}）。現在の作業は変更していません。`
                    );
                } else {
                    vscode.window.showInformationMessage(`[verEve] refs/microgit を取り込みました（${branch}・${result.outcome}）`);
                }
                refreshUi(rootPath);
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err);
                vscode.window.showErrorMessage(`[verEve] fetch に失敗: ${message}`);
            }
        })
    );

    context.subscriptions.push(
        // テストと計測のための内部コマンド（package.json には出さない。#37）
        vscode.commands.registerCommand('vereve.internal.waitForSaves', async () => { await saveChain; }),
        // 処理を終えた保存の数と、最後に記録したコミット。テストが保存の最中に Git を起動しないため（#61）
        vscode.commands.registerCommand('vereve.internal.lastSave', () => ({ processed: savesProcessed, head: lastSaveOutcome?.head })),
        // 保存の列の終わりを待ち、予約中の後片付けを今すぐ行う
        vscode.commands.registerCommand('vereve.internal.flushAfterSave', async () => { await saveChain; await flushAfterSaveRefresh(); }),
        // 履歴の図で保存を選んだときの差分
        vscode.commands.registerCommand('vereve.internal.loadCommitDiff', (hash: string, rel?: string) => loadCommitDiff(diffDeps, hash, rel, new AbortController().signal)),
        // 履歴の一覧に出す差分の要約（計算済みなら）
        vscode.commands.registerCommand('vereve.internal.diffSummary', (hash: string) => diffSummaries?.store.get(hash)),
        // 保存ごとの段階の時間を返す。clear が真なら、返したあとで消す
        vscode.commands.registerCommand('vereve.internal.saveTimings', (clear?: boolean) => {
            const all = [...saveTimings.all];
            if (clear) { saveTimings.clear(); }
            return all;
        }),
        // vereve.overlayStatus：Overlay のバックエンド・記録の方式・保存の時間を文書に開いて見せる
        vscode.commands.registerCommand('vereve.overlayStatus', async () => {
            const kernelText = backendSelector ? await backendSelector.describe() : 'overlayBackend=?';
            const active = backendSelector?.readyKernel() ? 'kernel' : 'nodejs';
            const text =
                `active=${active}\n` +
                `useOverlayCheckout=${useOverlayCheckout()}\n` +
                `durability=${getDurability()}\n` +
                `microCommit=fast:${recorderStats.fast} git:${recorderStats.git}` +
                `${recorderStats.lastFallback ? ` (Git のコマンドにした理由: ${recorderStats.lastFallback})` : ''}\n` +
                `fastCommit: ${[...fastCommitters.values()].map((f) => `reloads=${f.stats.reloads} indexReloads=${f.stats.indexReloads} gitSpawns=${f.stats.gitSpawns} materialized=${f.stats.materializations}/${f.stats.materializedSaves}saves externalWins=${f.stats.externalWins} last=${Object.entries(f.stats.lastPhases).map(([k, v]) => `${k}:${v.toFixed(1)}`).join(",")}`).join(' / ') || '-'}\n\n` +
                `${saveTimings.describe()}\n\n` +
                `[kernel backend]\n${kernelText}\n\n` +
                `[nodejs backend（フォールバック）]\n${describeOverlayEngine()}`;
            ExtensionLogger.log(`[Overlay status]\n${text}`);
            vscode.window.showInformationMessage(`[verEve Overlay] ${active}`);
            await vscode.window.showTextDocument(
                await vscode.workspace.openTextDocument({ content: text, language: 'text' }),
                { preview: true }
            );
        })
    );

    // ブランチの切り替え（Git 拡張の HEAD の変化）を見て、マイクロ空間の載せ替えと画面の更新をする
    watchGitBranchChanges(context, () => {
        if (!workspaceFolders) { return; }
        const rootPath = workspaceFolders[0].uri.fsPath;
        syncBranchPolicy(rootPath);
        void refreshUi(rootPath);
    });
}

/**
 * 画面の更新を 1 つずつ・最新だけにする（#73）。以前は Git を同期で 4 回起動して約 200 ms ホストを止めていた（#67 の計測）。
 * Git を非同期にしたので、更新が重なったときに古い結果が新しい表示を上書きしないよう、RefreshCoalescer で
 * 「同時に 1 つ・重なった依頼は 1 回にまとめる・世代が進んだ結果は捨てる」にする
 */
let uiRefreshRoot: string | undefined;
/** 画面の更新の本体。依頼が重なったときの調停は RefreshCoalescer に任せる。内容は uiRefreshRoot の最新の値で作る */
const uiRefresher = new RefreshCoalescer(async (isCurrent) => {
    const snapshot = await buildUiSnapshot(uiRefreshRoot);
    if (!isCurrent()) { return; }
    verEveUi?.update(snapshot);
});

/**
 * ステータスバーと専用 UI（サイドバー / グラフ）を最新状態へ同期する。
 * サイドバーもグラフも見えていないときは内容を作らない（Git の起動が要るため。#73）。
 * 見えるようになったときに VerEveUi が頼み直す。force は、見えていなくても作り終えたいとき（グラフを開く前）
 */
function refreshUi(rootPath: string | undefined, options?: { force?: boolean }): Promise<void> {
    updateStatusBar(rootPath);
    uiRefreshRoot = rootPath;
    if (!rootPath) {
        // ワークスペースが無いときは Git を使わない。そのまま同期で渡す
        uiRefresher.invalidate();
        verEveUi?.update(emptyWorkspaceSnapshot());
        return Promise.resolve();
    }
    if (!options?.force && verEveUi && !verEveUi.isVisible()) {
        uiRefresher.invalidate(); // 走っている更新の古い結果が、見えるようになったあとに出ないように
        return Promise.resolve();
    }
    return uiRefresher.request();
}

/** 差分の計算に渡す関数の組（activate で作る）。履歴の一覧の要約の計算にも使う */
let structuredDiffDeps: DiffCommandDeps | undefined;
/** 履歴の一覧の要約の置き場（ワークスペースごと） */
let diffSummaries: { rootPath: string; store: DiffSummaries } | undefined;
/** 要約を計算する履歴の件数（サイドバーに出る件数と同じ） */
const SUMMARY_COMMITS = 30;

/** rootPath の要約の置き場。設定 vereve.diff.summaryInHistory が false なら undefined */
function diffSummariesFor(rootPath: string | undefined): DiffSummaries | undefined {
    if (!rootPath || !structuredDiffDeps) { return undefined; }
    if (!vscode.workspace.getConfiguration().get<boolean>('vereve.diff.summaryInHistory', true)) { return undefined; }
    if (diffSummaries?.rootPath !== rootPath) {
        diffSummaries?.store.dispose();
        const deps = structuredDiffDeps;
        diffSummaries = {
            rootPath,
            store: new DiffSummaries(path.join(rootPath, MICROGIT_ROOT_NAME, 'diff-cache', 'summaries.jsonl'), {
                compute: (r) => computeSummary(deps, rootPath, r.hash, r.path),
                busy: () => pendingSaveJobs > 0,
                version: DRIVERS_VERSION,
                onReady: () => { void refreshUi(rootPath); },
            }),
        };
    }
    return diffSummaries.store;
}

/** 履歴に差分の要約を付け、まだ無いものの計算を頼む（画面が見えているときだけ呼ばれる。計算は保存が落ち着いてから） */
function withDiffSummaries(rootPath: string, commits: VerEveUiSnapshot['commits']): VerEveUiSnapshot['commits'] {
    const store = diffSummariesFor(rootPath);
    if (!store) { return commits; }
    const wanted: { hash: string; path: string }[] = [];
    for (const c of commits.slice(0, SUMMARY_COMMITS)) {
        const p = savedPathOf(c.subject);
        if (p && wantsSummary(p)) { wanted.push({ hash: c.hash, path: p }); }
    }
    store.request(wanted);
    return commits.map((c) => { const s = store.get(c.hash); return s ? { ...c, diffSummary: s } : c; });
}

/** ワークスペースが開かれていないときの画面の内容（記録なし・非アクティブ） */
function emptyWorkspaceSnapshot(): VerEveUiSnapshot {
    return {
        enabled: isEnabled(),
        targetBranch: getActiveMicroSpaceBranch(),
        onTarget: false,
        active: false,
        currentTag: currentMicroBranchTag,
        commits: [],
        hasShadow: false,
        workspaceOpen: false,
    };
}

/** 画面に渡す内容を作る。Git は非同期で起動する。状態は最初に読んでおく */
async function buildUiSnapshot(rootPath: string | undefined): Promise<VerEveUiSnapshot> {
    if (!rootPath) { return emptyWorkspaceSnapshot(); }

    // 状態は始めの時点で読む（Git を待つあいだに状態が変われば、世代が進んで、この結果は捨てられる）
    const currentBranch = getCurrentBranch(rootPath);
    const microSpace = getActiveMicroSpaceBranch() ?? currentBranch;
    const onRecordable = isRecordableBranch(currentBranch);
    const enabled = isEnabled();
    const currentTag = currentMicroBranchTag;
    const active = enabled && onRecordable;
    const shadowRepoPath = shadowWorkTreePath(rootPath);
    const hasShadow = fs.existsSync(path.join(shadowRepoPath, '.git')) || fs.existsSync(shadowRepoPath);
    let commits: VerEveUiSnapshot['commits'] = [];
    let currentHead: string | undefined;

    if (active && hasShadow) {
        // HEAD は 1 回だけ、ファイル（書き出し待ちならメモリ）から読む。rev-parse --verify HEAD と rev-parse HEAD の
        // 2 回の同期の起動をやめた（#67 の計測で各約 50 ms）。HEAD が無い（まだ記録が無い）ときは履歴も空
        currentHead = await readShadowHead(shadowRepoPath);
        if (currentHead) { commits = withDiffSummaries(rootPath, await getMicroGraphData(shadowRepoPath)); }
    }

    const mainCommits = await getMainCommitLog(rootPath, 40);
    const mainIntervals = buildMainIntervalOptions(
        mainCommits,
        commits.map((c) => c.mainHead),
    );

    return {
        enabled,
        targetBranch: microSpace,
        currentBranch,
        onTarget: onRecordable,
        active,
        currentTag,
        currentHead,
        commits,
        mainIntervals,
        hasShadow: active && hasShadow,
        workspaceOpen: true,
    };
}

/**
 * 隠しリポジトリの HEAD のコミット（git rev-parse HEAD と同じ答え）。Git を起動しない。
 * 速い記録が書き出し待ちのあいだは HEAD のファイルが古いので、メモリの状態を先に使う（ADR-0015）。
 * 読めない（まだ記録が無い・reftable など）ときだけ、非同期で Git に聞く
 */
async function readShadowHead(shadowRepoPath: string): Promise<string | undefined> {
    try {
        const gitDir = resolveGitDir(shadowRepoPath);
        const fromMemory = fastCommitters.get(gitDir)?.headFromMemory();
        if (fromMemory) { return fromMemory; }
        const fromFile = readRef(gitDir, 'HEAD');
        if (fromFile) { return fromFile; }
    } catch { /* 下の Git に任せる */ }
    return (await tryRunGitAsync(shadowRepoPath, ['rev-parse', 'HEAD']))?.trim() || undefined;
}

/** 保存のあとの後片付けを予約する。保存が続く間は後ろへずらし、落ち着いてから 1 回だけ行う（#37） */
function scheduleAfterSaveRefresh(rootPath: string, savedFile?: string): void {
    afterSaveJob = { rootPath, savedFile: savedFile ?? afterSaveJob?.savedFile };
    if (afterSaveTimer) { clearTimeout(afterSaveTimer); }
    afterSaveTimer = setTimeout(() => {
        const job = afterSaveJob;
        afterSaveJob = undefined;
        afterSaveTimer = undefined;
        if (!job) { return; }
        // 保存の処理が走っていないときに行う（列に積むと、その間の保存を待たせる）
        void (async () => {
            // ジャーナルに溜まった分の Git のファイルを確定させ、ジャーナルを消す（ADR-0014。保存の時間には入らない）
            await checkpointFastCommitters();
            if (job.savedFile) { await generateMicroGitFileLog(job.rootPath, job.savedFile); }
            await ExtensionLogger.exportLogFile(job.rootPath);
            await refreshUi(job.rootPath);
        })();
    }, AFTER_SAVE_REFRESH_MS);
}

/** 予約した後片付けを今すぐ行う（テスト用） */
async function flushAfterSaveRefresh(): Promise<void> {
    const job = afterSaveJob;
    if (afterSaveTimer) { clearTimeout(afterSaveTimer); }
    afterSaveJob = undefined;
    afterSaveTimer = undefined;
    if (!job) { return; }
    await checkpointFastCommitters();
    if (job.savedFile) { await generateMicroGitFileLog(job.rootPath, job.savedFile); }
    await ExtensionLogger.exportLogFile(job.rootPath);
    await refreshUi(job.rootPath);
}

/** 保存の記録を saveChain の後ろに足す。前の仕事が失敗しても、この仕事は走る */
function enqueueSave(task: () => Promise<void>): void {
    saveChain = saveChain.then(task, task);
}

/**
 * 保存の記録を列（saveChain）に足す。source は、エディタの保存（onDidSaveTextDocument）か、VS Code の外の保存（ファイルの監視）か。
 * 記録してよくない（無効・記録できないブランチ・Git 管理外）なら足さない。readSnapshot は、足す時点の中身を返す
 * （記録しないときにファイルを読まないよう、確かめたあとで呼ぶ）
 */
function enqueueRecordSave(rootPath: string, absPath: string, readSnapshot: () => Buffer, source: 'editor' | 'external'): void {
    if (!syncBranchPolicy(rootPath)) {
        refreshUi(rootPath);
        return;
    }

    const gitPath = path.join(rootPath, '.git');
    const isTestFile = absPath.endsWith('test_dummy.py');
    if (!fs.existsSync(gitPath) && !isTestFile) {
        ExtensionLogger.log('Git管理外のフォルダのため、処理をスキップしました。', 'WARN');
        void ExtensionLogger.exportLogFile(rootPath);
        return;
    }

    const snapshot = readSnapshot();
    const contentHash = createHash('sha1').update(snapshot).digest('hex');

    // キュー消化前の同一パス・同一内容の連続エンキューだけ畳む
    if (
        pendingSaveJobs > 0 &&
        lastEnqueuedSave &&
        lastEnqueuedSave.absPath === absPath &&
        lastEnqueuedSave.contentHash === contentHash
    ) {
        ExtensionLogger.log(`同一内容のため保存ジョブを省略: ${absPath}`);
        return;
    }
    lastEnqueuedSave = { absPath, contentHash };
    // 監視からの同じ中身の通知（エディタの保存のあと）を記録しない
    recordedContents.remember(absPath, contentHash);

    ExtensionLogger.log(`${source === 'editor' ? 'ファイル保存イベント' : 'VS Code の外の保存'}を検知（スナップショット）: ${absPath}`);

    const enqueuedBranch = getCurrentBranch(rootPath);
    pendingSaveJobs++;
    // 段階ごとの時間（#37）。保存のイベントの時刻から数える
    const timer = new SaveTimer(performance.now());
    let saveResult = 'skipped';
    enqueueSave(async () => {
        timer.mark('queue');
        try {
            // 実行時点でブランチ／有効状態を再確認（投入後に切替されても誤記録しない）
            if (!syncBranchPolicy(rootPath)) {
                ExtensionLogger.log('保存ジョブ実行時: 記録不可のためスキップ', 'WARN');
                refreshUi(rootPath);
                return;
            }
            const runningBranch = getCurrentBranch(rootPath);
            if (enqueuedBranch && runningBranch && enqueuedBranch !== runningBranch) {
                ExtensionLogger.log(
                    `保存ジョブ実行時: ブランチが変わったためスキップ（${enqueuedBranch} → ${runningBranch}）`,
                    'WARN'
                );
                refreshUi(rootPath);
                return;
            }

            // 記録の対象外（親リポジトリの無視の対象。.env など）は、設定で許さない限り記録しない（5.12 の High）
            const savedRel = toPosixRelative(rootPath, absPath);
            if (savedRel && ignoredForRecording(rootPath, [savedRel]).has(savedRel)) {
                ExtensionLogger.log(`記録の対象外（.gitignore などの無視の対象）のため記録しません: ${savedRel}（設定 vereve.recordIgnoredFiles で記録できます）`);
                return;
            }
            // 保存を記録する前に、エディタを通らずに変わったファイル（ターミナルの AI・git pull・整形ツール）を先に記録する。
            // この保存が「以前と同じ中身」で過去へ戻っても、その変更が履歴に残る（5.12 の Blocker。設計方針 §2.1.2）。
            // 記録できなければ、ワークスペースを書き直しうるこの保存の記録をやめて知らせる
            try {
                await recordDriftBeforeChange(rootPath, savedRel);
            } catch (driftErr: unknown) {
                const msg = driftErr instanceof Error ? driftErr.message : String(driftErr);
                vscode.window.showErrorMessage(`[verEve] ${msg}。この保存は記録していません（ワークスペースは書き換えていません）`);
                saveResult = 'error';
                return;
            }
            timer.mark('policy'); // 差の確認（ふつうは stat だけ）も policy に数える
            lastSaveOutcome = undefined;
            const result = await runShadowCommit(rootPath, absPath, snapshot, timer, source);
            saveResult = result;
            if ((result === 'created' || result === 'rewound') && useOverlayCheckout()) {
                // 新しいコミットのときは何もしない。ワークスペースはもう保存した内容で、層は runShadowCommit で
                // 書き出してある（カーネル版は agent に、Node.js 版は .microgit/overlay/layers に）。
                // Node.js 版は以前ここで「過去の姿のビュー」を作り直していて、保存のたびに 0.5〜0.6 秒かかっていた（#41）。
                // ビューは、過去に戻るときに、いちばん近い展開済みのビューから必要な層だけ当てて作る。
                // 同じ中身に戻した（rewound）ときは、ワークスペースを合わせるので今までどおり。HEAD は記録した結果から取る（#37）
                const outcome = lastSaveOutcome as { head: string; layerByKernel: boolean } | undefined;
                if (result === 'rewound') {
                    const head = outcome?.head ?? tryRunGit(shadowWorkTreePath(rootPath), ['rev-parse', 'HEAD'])?.trim();
                    if (head) {
                        await applyOverlayCheckout(rootPath, head, { syncWorkspace: result === 'rewound' });
                        // ワークスペースを戻った先の姿にしたので、index も合わせる。残すと、次の保存に戻る前の
                        // 他のファイルの中身が混ざる（5.12 の High）。Overlay を使わないときはワークスペースを書き直さないので、index もそのまま
                        try {
                            resetShadowIndexTo(shadowWorkTreePath(rootPath), head);
                        } catch (idxErr: unknown) {
                            ExtensionLogger.log(`[記録] index を戻った先に合わせられませんでした: ${idxErr instanceof Error ? idxErr.message : String(idxErr)}`, 'WARN');
                        }
                    }
                }
                timer.mark('overlay');
            }
            // 画面・timeline.log・log_latest.json は列の外で、まとめて（#37）
            scheduleAfterSaveRefresh(rootPath, result === 'created' || result === 'rewound' ? absPath : undefined);
            timer.skip();
        } finally {
            // 記録できなかった（失敗・対象外・ブランチの切り替え）なら、覚えた中身を忘れる。同じ中身がもう一度書かれたら記録する
            if (saveResult !== 'created' && saveResult !== 'unchanged' && saveResult !== 'rewound') { recordedContents.forget(absPath); }
            saveTimings.add(timer.finish(saveResult));
            savesProcessed++;
            pendingSaveJobs = Math.max(0, pendingSaveJobs - 1);
            if (pendingSaveJobs === 0) {
                lastEnqueuedSave = undefined;
            }
        }
    });
}


/** ファイルの監視（VS Code の外の保存の記録）。無効なら undefined */
let externalWatcher: vscode.FileSystemWatcher | undefined;
/** 書き終わるまで待つ部品。無効なら undefined */
let settleWatcher: SettleWatcher | undefined;
/** パスごとの、最後に記録した（または verEve が書いた）中身のハッシュ。エディタの保存と監視の二重の記録を防ぐ */
const recordedContents = new RecordedContents();
/** 書き終わったと判定するまで、大きさと更新時刻が変わらずにいるべき時間（ミリ秒）。docs/external-saves.md */
const EXTERNAL_SETTLE_MS = 1000;
/** 新しいフォルダの通知で中を見るとき、候補にするファイルの数の上限（大きなフォルダを丸ごとコピーしたときに止まらないため） */
const EXTERNAL_DIR_SCAN_LIMIT = 1000;
/** verEve がワークスペースに書いている最中の数（入れ子あり） */
let workspaceWriteDepth = 0;
/** withWorkspaceWrites を始めた回数。調べているあいだに過去へ戻る操作があったかを見分ける */
let workspaceWriteGeneration = 0;
/** 書き終わったファイルの判定（Git を起動する）を 1 件ずつ流す列。git checkout などで大量の通知が来ても、Git を並列に大量起動しない */
let externalChain: Promise<void> = Promise.resolve();

/**
 * verEve 自身がワークスペースに書く処理（過去に戻る操作など）を包む。書いているあいだは、監視の通知を受け付けない。
 * 通知は書き終わったあと少し遅れても届く。それは handleSettledExternalFile が「shadow の HEAD と同じ中身」として落とす
 * （時間で区切って無視する案は、直後の利用者の本当の保存を落としたので採らない。docs/external-saves.md）
 */
async function withWorkspaceWrites<T>(fn: () => Promise<T>): Promise<T> {
    workspaceWriteDepth++;
    workspaceWriteGeneration++;
    try {
        return await fn();
    } finally {
        workspaceWriteDepth--;
    }
}

/** 設定 vereve.externalSaves.enabled に合わせて、ファイルの監視を作る・止める */
function configureExternalSaves(context: vscode.ExtensionContext): void {
    disposeExternalSaves();
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) { return; }
    if (!vscode.workspace.getConfiguration().get<boolean>('vereve.externalSaves.enabled', false)) { return; }
    const rootPath = folder.uri.fsPath;

    settleWatcher = new SettleWatcher(EXTERNAL_SETTLE_MS, (absPath) => {
        externalChain = externalChain
            .then(() => handleSettledExternalFile(rootPath, absPath))
            .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                ExtensionLogger.log(`VS Code の外の保存の記録に失敗: ${absPath}: ${msg}`, 'WARN');
            });
    }, {
        stat: (p) => {
            try {
                const st = fs.statSync(p);
                return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : undefined;
            } catch { return undefined; }
        },
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    });

    /** 記録の候補にしてよいパスか（成果物・ワークスペースの外・.git の中・一時ファイルは外す） */
    const acceptable = (absPath: string): boolean => {
        if (isMicroGitArtifactPath(absPath, rootPath) || !isPathInsideRoot(absPath, rootPath)) { return false; }
        const rel = toPosixRelative(rootPath, absPath);
        return !!rel && !isInsideGitDir(rel) && !isTransientFileName(rel);
    };
    const onChange = (uri: vscode.Uri, created: boolean) => {
        if (uri.scheme !== 'file') { return; }
        // verEve がワークスペースに書いているあいだ（過去へ戻る操作）の通知も受け取る。利用者の保存が混ざっているかもしれないため。
        // 自分で書いた分は、handleSettledExternalFile が「shadow の HEAD と同じ中身」として落とす（レビュー 2 の統合 #3）
        if (!isEnabled()) { return; }
        const absPath = uri.fsPath;
        if (!acceptable(absPath)) { return; }
        if (created) {
            // 新しいフォルダの中に、監視が見張り始める前に書かれたファイルは通知が来ないことがある（再帰の監視の競合。
            // テストで、フォルダを作ってすぐ書いたファイルがときどき記録されなかった）。フォルダの作成の通知で中を見る
            let isDir = false;
            try { isDir = fs.statSync(absPath).isDirectory(); } catch { return; }
            if (isDir) {
                for (const file of listFilesUnder(absPath, EXTERNAL_DIR_SCAN_LIMIT)) {
                    if (acceptable(file)) { settleWatcher?.notify(file); }
                }
                return;
            }
        }
        settleWatcher?.notify(absPath);
    };
    externalWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    externalWatcher.onDidChange((uri) => onChange(uri, false));
    externalWatcher.onDidCreate((uri) => onChange(uri, true));
    externalWatcher.onDidDelete((uri) => { settleWatcher?.forget(uri.fsPath); recordedContents.forget(uri.fsPath); });
    context.subscriptions.push(externalWatcher);
    ExtensionLogger.log('VS Code の外の保存の記録を有効にしました（vereve.externalSaves.enabled）');
}

/** dir の下のファイル（再帰。.git と成果物のフォルダには入らない）を、最大 limit 個返す */
function listFilesUnder(dir: string, limit: number): string[] {
    const out: string[] = [];
    const stack = [dir];
    while (stack.length > 0 && out.length < limit) {
        const d = stack.pop()!;
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
            if (out.length >= limit) { break; }
            const full = path.join(d, e.name);
            if (e.isDirectory()) {
                if (e.name !== '.git' && !ARTIFACT_ROOTS.includes(e.name as typeof ARTIFACT_ROOTS[number])) { stack.push(full); }
            } else if (e.isFile()) {
                out.push(full);
            }
        }
    }
    return out;
}

function disposeExternalSaves(): void {
    externalWatcher?.dispose();
    externalWatcher = undefined;
    settleWatcher?.dispose();
    settleWatcher = undefined;
}

/**
 * 書き終わったファイルを記録するか決め、するなら列に足す。記録しないのは：
 * 無効・verEve が書いている最中、大きすぎる・一時ファイル（decideExternalSave）、メインの Git が無視するファイル（.gitignore。ビルドの出力など）、
 * 最後に記録した中身と同じ（エディタの保存の二重）、shadow の HEAD と同じ中身（過去に戻る操作が書いたファイル。記録しても unchanged になるだけ）、
 * メインの HEAD と同じ中身（git checkout・pull などの書き換え）
 */
async function handleSettledExternalFile(rootPath: string, absPath: string): Promise<void> {
    if (!isEnabled()) { return; }
    const rel = toPosixRelative(rootPath, absPath);
    if (!rel) { return; }
    // 過去へ戻る操作の途中なら、終わるまで待ってから中身を読む（途中の中身や、戻る前の中身を記録しない）
    while (workspaceWriteDepth > 0) { await new Promise((r) => setTimeout(r, 100)); }
    const generation = workspaceWriteGeneration;
    let size: number;
    try {
        const st = fs.statSync(absPath);
        if (!st.isFile()) { return; }
        size = st.size;
    } catch { return; }
    const maxMb = vscode.workspace.getConfiguration().get<number>('vereve.externalSaves.maxFileSizeMb', 100);
    const decision = decideExternalSave(rel, size, Math.max(0, maxMb) * 1024 * 1024);
    if (!decision.record) {
        ExtensionLogger.log(`VS Code の外の保存を記録しない（${decision.reason}）: ${rel}`);
        return;
    }
    // 先に聞く：ビルドの出力が大量に来たときに、1 件ごとに中身を読んで何度も Git を起動しないため
    if (await isIgnoredByMainRepo(rootPath, rel)) { return; }

    let snapshot: Buffer;
    try { snapshot = fs.readFileSync(absPath); } catch { return; }
    const contentHash = createHash('sha1').update(snapshot).digest('hex');
    if (recordedContents.isKnown(absPath, contentHash)) { return; }
    // 過去に戻る操作が書いた中身（shadow の HEAD と同じ）。runGitAsync は速い記録の書き出しを先に吐き出させる（ADR-0015）
    const shadowBlob = await tryRunGitAsync(shadowWorkTreePath(rootPath), ['rev-parse', '--verify', '--quiet', `HEAD:${rel}`]);
    // git checkout・pull・stash などが書いた中身（メインの HEAD と同じ）
    if ((shadowBlob && gitBlobHash(snapshot, shadowBlob.trim()) === shadowBlob.trim()) || await equalsMainHeadBlob(rootPath, rel, snapshot)) {
        // 次に同じ中身の通知が来ても Git を起動しない
        recordedContents.remember(absPath, contentHash);
        return;
    }
    if (workspaceWriteGeneration !== generation) {
        // 調べているあいだに過去へ戻る操作があった。読んだ中身は戻る前のものかもしれないので、もう一度はじめから
        settleWatcher?.notify(absPath);
        return;
    }
    enqueueRecordSave(rootPath, absPath, () => snapshot, 'external');
}

/** メインのリポジトリが無視するファイル（.gitignore など）なら true。判定できなければ false（記録する側に倒す） */
async function isIgnoredByMainRepo(rootPath: string, rel: string): Promise<boolean> {
    try {
        // そのファイルのあるフォルダの中で聞く（サブモジュールの中のファイルは、外側のリポジトリからは判定できない）
        const parts = rel.split('/');
        const name = parts.pop()!;
        await execFileAsync('git', ['check-ignore', '-q', '--', `./${name}`], { cwd: path.join(rootPath, ...parts), windowsHide: true });
        return true; // 終了コード 0 = 無視される
    } catch {
        return false; // 1 = 無視されない、それ以外 = 判定できない
    }
}

/** 中身がメインのリポジトリの HEAD のそのパスの blob と同じなら true。HEAD に無い・判定できなければ false */
async function equalsMainHeadBlob(rootPath: string, rel: string, content: Buffer): Promise<boolean> {
    let headBlob: string;
    try {
        const { stdout } = await execFileAsync('git', ['rev-parse', '--verify', '--quiet', `HEAD:${rel}`], { cwd: rootPath, windowsHide: true });
        headBlob = String(stdout).trim();
    } catch { return false; }
    return headBlob.length > 0 && gitBlobHash(content, headBlob) === headBlob;
}

/** content を Git の blob にしたときのハッシュ。like（比べる相手のハッシュ）の長さで SHA-1 か SHA-256 かを決める */
function gitBlobHash(content: Buffer, like: string): string {
    const algo = like.length === 64 ? 'sha256' : 'sha1';
    return createHash(algo).update(`blob ${content.length}\0`).update(content).digest('hex');
}

/** 保存のたびに親 refs へ push しない。連続保存は最後の1回に間引く */
function schedulePublishToParent(rootPath: string, branch: string): void {
    pendingPublishJob = { rootPath, branch };
    if (publishTimer) {
        clearTimeout(publishTimer);
    }
    publishTimer = setTimeout(() => {
        const job = pendingPublishJob;
        pendingPublishJob = undefined;
        publishTimer = undefined;
        if (!job) { return; }
        // 前は publishToParentRefs を同期で呼び、拡張機能ホストを毎回約 520 ms 止めていた（#67 の計測）。
        // いまは列に頼むだけ。Git は非同期に起動し、エラーは列がログに出す（保存の処理は止めない）
        publishQueue.schedule(job);
    }, PUBLISH_DEBOUNCE_MS);
}

/** onDidSave 時点のファイル内容を固定する（以降のディスク変化の影響を受けない） */
function captureSaveSnapshot(document: vscode.TextDocument): Buffer {
    try {
        // 保存完了後なのでディスクが正本。バイナリもそのまま取れる。
        return fs.readFileSync(document.uri.fsPath);
    } catch {
        return Buffer.from(document.getText(), 'utf8');
    }
}

/** verEve が有効か。workspaceState から読む（未設定は無効） */
function isEnabled(): boolean {
    if (legacyConflict) { return false; }
    return extensionContext?.workspaceState.get<boolean>(STATE_ENABLED, false) ?? false;
}

/** UI / 状態表示用: いま載せているマイクロ空間のメインブランチ名 */
function getActiveMicroSpaceBranch(): string | undefined {
    return extensionContext?.workspaceState.get<string>(STATE_TARGET_BRANCH);
}

/** いま載せているマイクロ空間のブランチ名を workspaceState に保存する。undefined で消す */
async function setActiveMicroSpaceBranch(branch: string | undefined): Promise<void> {
    if (!extensionContext) { return; }
    await extensionContext.workspaceState.update(STATE_TARGET_BRANCH, branch);
}

/** 有効 / 無効を workspaceState に保存する */
async function setEnabled(enabled: boolean): Promise<void> {
    if (!extensionContext) { return; }
    await extensionContext.workspaceState.update(STATE_ENABLED, enabled);
}

/** 記録してよいブランチか。名前付きブランチなら true。未取得と detached HEAD（'HEAD'）は false */
function isRecordableBranch(branch: string | undefined): boolean {
    return Boolean(branch && branch !== 'HEAD');
}

/** ブランチ名をフォルダ名に使える形にする（shadowStore.ts の sanitizeBranchKey と同じ。英数字と . _ - 以外は _ になる） */
function sanitizeBranchKey(branch: string): string {
    return sanitizeBranchKeyShared(branch);
}

/**
 * メインの各ブランチに専属のマイクロ空間を載せ替える。
 * - ブランチ切替時: 前ブランチの成果物を退避し、新ブランチの空間を復元
 * - detached HEAD: 記録せず、直前ブランチの空間を退避
 * 戻り値は「自動記録してよい」（有効かつ名前付きブランチ上）ときのみ true。
 */
function syncBranchPolicy(rootPath: string): boolean {
    const currentBranch = getCurrentBranch(rootPath);

    if (!isEnabled()) {
        lastKnownBranch = currentBranch;
        updateStatusBar(rootPath);
        return false;
    }

    if (!isRecordableBranch(currentBranch)) {
        if (isRecordableBranch(lastKnownBranch)) {
            stashMicroGitArtifacts(rootPath, lastKnownBranch!);
            ExtensionLogger.log(`detached HEAD のためマイクロ空間を退避しました（${lastKnownBranch}）`, 'WARN');
            void setActiveMicroSpaceBranch(undefined);
        }
        lastKnownBranch = currentBranch;
        updateStatusBar(rootPath);
        return false;
    }

    const previous = lastKnownBranch;
    if (isRecordableBranch(previous) && previous !== currentBranch) {
        stashMicroGitArtifacts(rootPath, previous!);
        restoreMicroGitArtifacts(rootPath, currentBranch!);
        prepareShadowForBranch(rootPath, currentBranch!, true);
        ExtensionLogger.log(`マイクロ空間を切替: ${previous} → ${currentBranch}`);
    } else if (previous !== currentBranch) {
        restoreMicroGitArtifacts(rootPath, currentBranch!);
        prepareShadowForBranch(rootPath, currentBranch!, true);
        ExtensionLogger.log(`マイクロ空間を装着: ${currentBranch}`);
    } else {
        // 同じブランチ: gitfile / bare の存在だけ保証（親 refs の再 import はしない）
        prepareShadowForBranch(rootPath, currentBranch!, false);
    }

    lastKnownBranch = currentBranch;
    void setActiveMicroSpaceBranch(currentBranch);
    updateStatusBar(rootPath);
    return true;
}

/** bare + gitfile を用意。importFromParent=true のとき親 refs/microgit から取り込む */
function prepareShadowForBranch(rootPath: string, mainBranch: string, importFromParent: boolean): void {
    try {
        // 保存のたびに（同じブランチで importFromParent=false）ここを通るので、ジャーナルのチェックポイントと作り直しは、
        // shadow を付け替える・親から取り込むときだけにする（保存のたびにすると、毎回ジャーナルを閉じて確定させてしまい、
        // 次の保存が新しいジャーナルを作る＝ディレクトリの fsync が 1 回増える。CI の Linux・macOS で fsync が 2 回になった）
        if (importFromParent) { checkpointShadowSync(shadowWorkTreePath(rootPath)); } // 付け替える前の shadow の分
        ensureShadowRepoForBranch(rootPath, mainBranch, (m, l) => ExtensionLogger.log(m, l));
        if (importFromParent) { recoverShadowJournals(shadowWorkTreePath(rootPath)); }
        if (importFromParent) {
            importFromParentRefs(rootPath, mainBranch, (m, l) => ExtensionLogger.log(m, l));
        }
        reloadMicroTagFromShadow(rootPath);
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        ExtensionLogger.log(`シャドウ準備に失敗: ${message}`, 'ERROR');
    }
}

/** 隠しリポジトリの HEAD から、いまのタグ（currentMicroBranchTag）を読み直す。隠しリポジトリが無い・読めないときは mb-1 */
function reloadMicroTagFromShadow(rootPath: string): void {
    const shadowRepoPath = shadowWorkTreePath(rootPath);
    if (fs.existsSync(path.join(shadowRepoPath, '.git')) || fs.existsSync(shadowRepoPath)) {
        try {
            currentMicroBranchTag = detectCurrentTag(shadowRepoPath);
        } catch {
            currentMicroBranchTag = 'mb-1';
        }
    } else {
        currentMicroBranchTag = 'mb-1';
    }
}

/** 有効で、かつ記録してよいブランチの上にいるか */
function isOnTargetBranch(rootPath: string): boolean {
    return isEnabled() && isRecordableBranch(getCurrentBranch(rootPath));
}

/** isOnTargetBranch と同じ判定を返す別名 */
function isActiveOnCurrentBranch(rootPath: string): boolean {
    return isOnTargetBranch(rootPath);
}

/** ブランチ専属空間の退避先（拡張機能のストレージの下の branch-stash/<ブランチ名>）。activate の前は例外を投げる */
function getArtifactStashRoot(mainBranch: string): string {
    if (!extensionContext) {
        throw new Error('Extension context is not initialized');
    }
    const safeBranch = sanitizeBranchKey(mainBranch);
    const base = extensionContext.storageUri?.fsPath
        ?? path.join(extensionContext.globalStorageUri.fsPath, 'default-workspace');
    return path.join(base, 'branch-stash', safeBranch);
}

/** フォルダを src から dest へ移す。dest が既にあれば消して置き換える。rename できなければ、コピーして元を消す */
function moveDirectory(src: string, dest: string): void {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
    }
    try {
        fs.renameSync(src, dest);
    } catch {
        fs.cpSync(src, dest, { recursive: true });
        fs.rmSync(src, { recursive: true, force: true });
    }
}

/** ブランチ専属空間を作業ツリーから拡張機能ストレージへ退避する */
function stashMicroGitArtifacts(rootPath: string, mainBranch: string): void {
    migrateLegacyMicrogitLayout(rootPath);
    const stashRoot = getArtifactStashRoot(mainBranch);
    for (const dirName of ARTIFACT_ROOTS) {
        const src = path.join(rootPath, dirName);
        if (!fs.existsSync(src)) { continue; }
        try {
            moveDirectory(src, path.join(stashRoot, dirName));
            ExtensionLogger.log(`退避しました [${mainBranch}]: ${dirName}`);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            ExtensionLogger.log(`${dirName} の退避に失敗しました: ${message}`, 'ERROR');
        }
    }
}

/** ブランチ専属のマイクロ空間を作業ツリーへ戻す */
function restoreMicroGitArtifacts(rootPath: string, mainBranch: string): void {
    const stashRoot = getArtifactStashRoot(mainBranch);
    const packed = path.join(stashRoot, MICROGIT_ROOT_NAME);
    if (fs.existsSync(packed)) {
        try {
            moveDirectory(packed, path.join(rootPath, MICROGIT_ROOT_NAME));
            ExtensionLogger.log(`復元しました [${mainBranch}]: ${MICROGIT_ROOT_NAME}`);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            ExtensionLogger.log(`${MICROGIT_ROOT_NAME} の復元に失敗しました: ${message}`, 'ERROR');
        }
    }
    for (const [child, legacyName] of Object.entries(LEGACY_MICROGIT_DIRS)) {
        const src = path.join(stashRoot, legacyName);
        if (!fs.existsSync(src)) { continue; }
        const dest = path.join(rootPath, MICROGIT_ROOT_NAME, child);
        if (fs.existsSync(dest)) { continue; }
        try {
            moveDirectory(src, dest);
            ExtensionLogger.log(`復元しました [${mainBranch}]: ${legacyName} → ${MICROGIT_ROOT_NAME}/${child}`);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            ExtensionLogger.log(`${legacyName} の復元に失敗しました: ${message}`, 'ERROR');
        }
    }
}

/** ステータスバーの表示を更新する。無効なら OFF、記録可能なブランチならブランチ名。有効でも記録できない（detached HEAD、またはブランチ名が取れない）ときは「detached」と書いて警告色にする */
function updateStatusBar(rootPath: string | undefined): void {
    if (!statusBarItem) { return; }

    const current = rootPath ? getCurrentBranch(rootPath) : undefined;

    if (legacyConflict) {
        statusBarItem.text = '$(warning) verEve: 旧 MicroGit と衝突';
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        return;
    }

    if (!isEnabled()) {
        statusBarItem.text = '$(circle-slash) verEve: OFF';
        statusBarItem.backgroundColor = undefined;
        return;
    }

    if (isRecordableBranch(current)) {
        statusBarItem.text = `$(check) verEve: ${current}`;
        statusBarItem.backgroundColor = undefined;
    } else {
        statusBarItem.text = '$(warning) verEve: detached';
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    }
}

/** 現在のブランチ名。detached なら 'HEAD'、取れなければ undefined。ふつうの（git worktree でない）リポジトリでは .git/HEAD を直接読み、できなければ・worktree なら git rev-parse に聞く */
function getCurrentBranch(repoPath: string): string | undefined {
    // ふつうのリポジトリなら .git/HEAD を直接読む（保存のたびに Git を起動しない。#32）。
    // git rev-parse --abbrev-ref HEAD と同じく、detached なら 'HEAD' を返す
    try {
        const gitDir = resolveGitDir(repoPath);
        if (!fs.existsSync(path.join(gitDir, 'commondir'))) {
            const sym = readSymbolicHead(gitDir);
            if (sym?.startsWith('refs/heads/')) { return sym.slice('refs/heads/'.length); }
            if (!sym && readRef(gitDir, 'HEAD')) { return 'HEAD'; }
        }
    } catch { /* 下の git に任せる */ }
    try {
        const branch = runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
        return branch || undefined;
    } catch {
        return undefined;
    }
}

/** VS Code の Git 拡張（vscode.git）で、リポジトリの HEAD が変わったときに onChange を呼ぶ。Git 拡張が無ければ何もしない。まだ有効でなければ、有効になってから付ける */
function watchGitBranchChanges(context: vscode.ExtensionContext, onChange: () => void): void {
    const gitExtension = vscode.extensions.getExtension('vscode.git');
    if (!gitExtension) { return; }

    /** Git 拡張の API のうち、ここで使うリポジトリの型 */
    type GitRepo = { rootUri: vscode.Uri; state: { HEAD?: { name?: string; commit?: string; type?: number }; onDidChange: (listener: () => void) => vscode.Disposable } };
    // Git 拡張の onDidChange は、作業ツリーの状態（変更ファイルの一覧など）が変わるたびに鳴る。画面（ブランチ名・
    // HEAD・メインのコミットの区間）に関係するのは HEAD の名前とコミットだけなので、その印が前と同じ通知は捨てる（#73）
    const dedupe = new ChangeDedupe();
    /** 1 つのリポジトリの状態の変化を見て、HEAD の印が変わったときだけ onChange を呼ぶ */
    const watch = (repo: GitRepo) => {
        context.subscriptions.push(repo.state.onDidChange(() => {
            if (!dedupe.changed(repo.rootUri.fsPath, headSignature(repo.state.HEAD))) { return; }
            onChange();
        }));
    };
    /** 既に開いているリポジトリと、あとから開かれるリポジトリの両方に watch を付ける */
    const attach = (api: { repositories: GitRepo[]; onDidOpenRepository: (listener: (repo: GitRepo) => void) => vscode.Disposable }) => {
        for (const repo of api.repositories) { watch(repo); }
        context.subscriptions.push(api.onDidOpenRepository((repo) => { watch(repo); }));
    };

    /** Git 拡張が有効なら付けて true。まだ有効でない・API が取れない・失敗したときは false */
    const tryAttach = (): boolean => {
        try {
            if (!gitExtension.isActive) { return false; }
            const api = gitExtension.exports?.getAPI?.(1);
            if (!api) { return false; }
            attach(api);
            return true;
        } catch {
            return false;
        }
    };

    if (!tryAttach()) {
        void gitExtension.activate().then(() => {
            tryAttach();
            onChange();
        });
    }
}

/**
 * 引数配列で git を実行し、シェルインジェクションを避ける
 */
function runGit(
    cwd: string,
    args: string[],
    options?: { env?: NodeJS.ProcessEnv }
): string {
    // 隠しリポジトリを読む前に、速い記録が貯めている Git のファイルを書き出させる（ADR-0015）
    flushPendingGitWrites(cwd);
    // core.quotepath=false: 既定（true）では --name-only などが日本語などのパスを "\343\203\241..." のように
    // エスケープして出し、それをパスとして使うと別のファイルを指してしまう（#21 の N-6）
    // durabilityGitArgs: 保存の記録（commit-tree・update-ref など）を、設定した永続性の水準で書く（#11 の O-11）
    return execFileSync('git', ['-c', 'core.quotepath=false', ...durabilityGitArgs(), ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: options?.env ?? process.env,
    }).toString();
}

/** runGit が失敗したら、例外にせず undefined を返す版 */
function tryRunGit(cwd: string, args: string[]): string | undefined {
    try {
        return runGit(cwd, args);
    } catch {
        return undefined;
    }
}

/** execFile を Promise にしたもの（runGitAsync 用） */
const execFileAsync = promisify(execFile);

/**
 * runGit の非同期版（#73）。拡張機能ホストのイベントループを止めない。引数・環境・関所（ADR-0015）は runGit と同じ。
 * 関所の書き出しは同期だが、貯めている分が無ければ何もしない（保存の後片付けは、先にチェックポイントで書き出し済み）
 */
async function runGitAsync(cwd: string, args: string[]): Promise<string> {
    flushPendingGitWrites(cwd);
    const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...durabilityGitArgs(), ...args], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        env: process.env,
        maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
}

/**
 * テキストの差分エディタ用に、拡張機能ホストのメモリへ読み込む blob の大きさの上限。
 * 形式を理解した差分は、blob をメモリに読まずに一時ファイルへ流し込む（writeShadowBlobToFile。レビュー #4）
 */
const MAX_TEXT_BLOB_BYTES = 64 * 1024 * 1024;

/** shadow の blob（rev:relPath）をバイト列で読む（テキストの差分エディタ用）。無ければ undefined。速い記録の書き出しを先に吐き出させる（ADR-0015） */
async function readShadowBlob(cwd: string, rev: string, relPath: string): Promise<Buffer | undefined> {
    if (!isSafeGitRef(rev) || relPath.includes('\0')) { return undefined; }
    flushPendingGitWrites(cwd);
    try {
        // 先に大きさを確かめる。拡張機能ホストに巨大な blob を読み込まない
        const size = Number((await execFileAsync('git', ['cat-file', '-s', `${rev}:${relPath}`], { cwd, encoding: 'utf8', windowsHide: true })).stdout.trim());
        if (!(size >= 0)) { return undefined; }
        if (size > MAX_TEXT_BLOB_BYTES) { throw new BlobTooLargeError(size, MAX_TEXT_BLOB_BYTES); }
        const { stdout } = await execFileAsync('git', ['cat-file', 'blob', `${rev}:${relPath}`], {
            cwd, encoding: 'buffer', windowsHide: true, maxBuffer: MAX_TEXT_BLOB_BYTES + 1024,
        });
        return stdout as Buffer;
    } catch (err: unknown) {
        if (err instanceof BlobTooLargeError) { throw err; }
        return undefined;
    }
}

/**
 * shadow の blob（rev:relPath）を、メモリに溜めずにファイル dest へ流し込み、sha256 を返す。無ければ undefined。
 * 形式を理解した差分は、大きな動画でも拡張機能ホストのメモリを使わないよう、これで一時ファイルにしてから計算のプロセスに渡す（レビュー #4）
 */
async function writeShadowBlobToFile(cwd: string, rev: string, relPath: string, dest: string): Promise<{ sha256: string; size: number } | undefined> {
    if (!isSafeGitRef(rev) || relPath.includes('\0')) { return undefined; }
    flushPendingGitWrites(cwd);
    return writeCommandOutput('git', ['cat-file', 'blob', `${rev}:${relPath}`], cwd, dest);
}

async function tryRunGitAsync(cwd: string, args: string[]): Promise<string | undefined> {
    try {
        return await runGitAsync(cwd, args);
    } catch {
        return undefined;
    }
}

/** microCommit.ts に渡す Git の呼び出し（#32） */
const gitRunner: GitRunner = { run: runGit, tryRun: tryRunGit };

/** shadow の Git のディレクトリごとの速い記録（#32）。ブランチを切り替えると shadow の指す bare が変わるので、bare で分ける */
const fastCommitters = new Map<string, FastMicroCommitter>();
/**
 * 関所（ADR-0015）：隠しリポジトリを読む前に、その隠しリポジトリの速い記録が貯めている Git のファイルを書き出す。
 * target が無ければ全部。ふつうのリポジトリ（隠しリポジトリの外）への Git の呼び出しでは書き出さない
 */
registerPendingFlusher((target) => {
    const t = target ? path.resolve(target) : undefined;
    const inside = (dir: string) => !!t && (t === dir || t.startsWith(dir + path.sep));
    for (const fc of fastCommitters.values()) {
        if (!fc.hasPending) { continue; }
        if (!t || inside(path.resolve(fc.workTree)) || inside(path.resolve(fc.gitDir))) {
            try {
                fc.flush();
            } catch (e) {
                ExtensionLogger.log(`[記録] 貯めていた記録の書き出しに失敗（ジャーナルから次の起動で作り直します）: ${e instanceof Error ? e.message : String(e)}`, 'WARN');
            }
        }
    }
});
/** 速い記録を使えなかった理由（同じ理由を何度も出さない） */
const fastFallbackReasons = new Set<string>();
/** Overlay Status に出す：どちらで何回記録したか、最後に Git のコマンドにした理由 */
const recorderStats = { fast: 0, git: 0, lastFallback: '', last: '' as '' | 'fast' | 'git' };
/** 保存 1 回ごとの段階ごとの時間（#37）。Overlay Status に出す */
const saveTimings = new SaveTimingLog(200);
/** 直近の速い記録の段階ごとの時間（保存の計測の記録に載せる。#45） */
let lastCommitPhases: Record<string, number> | undefined;

/** すべての速い記録のジャーナルを、裏でチェックポイントする（ADR-0014） */
async function checkpointFastCommitters(): Promise<void> {
    await Promise.all([...fastCommitters.values()].map((fc) => fc.checkpoint().catch((e: unknown) => {
        ExtensionLogger.log(`[記録] ジャーナルのチェックポイントに失敗（次の起動で作り直します）: ${e instanceof Error ? e.message : String(e)}`, 'WARN');
    })));
}

/**
 * 速い記録を通らずに shadow の ref を書き換える前に呼ぶ（ADR-0014）。ジャーナルを空にしておけば、
 * 停電のあとの作り直しが、その書き換えをジャーナルの古い値で上書きすることはない
 */
function checkpointShadowSync(shadowRepoPath: string): void {
    try {
        fastCommitters.get(resolveGitDir(shadowRepoPath))?.checkpointSync();
    } catch (e) {
        ExtensionLogger.log(`[記録] ジャーナルのチェックポイントに失敗: ${e instanceof Error ? e.message : String(e)}`, 'WARN');
    }
}

/**
 * shadow を開くときに、前に停電などで止まったときのジャーナルから作り直す（ADR-0014）。
 * 速い記録も最初の保存のときに作り直すが、保存より先に履歴を見る・過去に戻ることがあるので、ここでも行う
 */
function recoverShadowJournals(shadowRepoPath: string): void {
    try {
        if (!fs.existsSync(shadowRepoPath)) { return; }
        const r = recoverJournals(resolveGitDir(shadowRepoPath));
        if (r.objectsRepaired || r.refsAdvanced || r.headRepaired || r.indexReset || r.reflogsRepaired || r.truncatedTails) {
            ExtensionLogger.log(`[記録] 前回止まったときのジャーナルから作り直しました: ${JSON.stringify(r)}`, 'WARN');
        }
    } catch (e) {
        ExtensionLogger.log(`[記録] ジャーナルからの作り直しに失敗: ${e instanceof Error ? e.message : String(e)}`, 'ERROR');
    }
}

/** 保存のたびの一時メッセージ。設定 vereve.showSaveStatus が true のときだけ出す（#68） */
function showSaveStatus(result: SaveStatusResult): void {
    const show = vscode.workspace.getConfiguration().get<boolean>('vereve.showSaveStatus') === true;
    const text = saveStatusMessage(show, result);
    if (text !== undefined) { vscode.window.setStatusBarMessage(text, 3000); }
}

/**
 * 1 回の保存を記録する。設定 vereve.fastMicroCommit（既定 true）なら、Git のプロセスを起動しない速い実装
 * （fastMicroCommit.ts）で記録し、前提から外れたときや失敗したときは Git の CLI の実装で記録する（#32）
 */
/**
 * VS Code の外の保存を記録する。過去と同じ中身でも HEAD を戻さず、いつも新しいコミットにする。
 * エディタの保存で「以前と同じ中身」なら利用者の取り消し（Ctrl+Z）とみなして過去へ戻るが、外部のツールが同じ中身を書き直すのは
 * ふつうのことで（帳票の再生成、git restore）、そこで戻すと、ほかのファイルの新しい保存までワークスペースから消えた（レビュー 2 の統合 #1・#2）
 */
function recordExternalCommit(input: MicroCommitInput): MicroCommitOutcome {
    checkpointShadowSync(input.shadowRepoPath); // Git のコマンドで書くので、ジャーナルを先に確定させる（ADR-0014）
    recorderStats.last = 'git';
    return recordPathsViaGitCli(gitRunner, { ...input, relativeFilePaths: [input.relativeFilePath] });
}

function recordMicroCommit(input: MicroCommitInput): MicroCommitOutcome {
    if (vscode.workspace.getConfiguration().get<boolean>('vereve.fastMicroCommit') !== false) {
        let gitDir = '';
        try {
            gitDir = resolveGitDir(input.shadowRepoPath);
            let fc = fastCommitters.get(gitDir);
            if (!fc) {
                fc = new FastMicroCommitter(input.shadowRepoPath, () => getDurability() === 'power');
                fastCommitters.set(gitDir, fc);
            }
            const out = fc.record(input);
            lastCommitPhases = { ...fc.stats.lastPhases };
            recorderStats.fast++;
            recorderStats.last = 'fast';
            return out;
        } catch (e) {
            // Git のコマンドで記録する前に、ジャーナルの分を確定させて空にする（作り直しと食い違わないように）
            try { fastCommitters.get(gitDir)?.checkpointSync(); } catch { /* 確定できなくても、次の起動で作り直す */ }
            fastCommitters.get(gitDir)?.invalidate();
            const reason = e instanceof Error ? e.message : String(e);
            recorderStats.lastFallback = reason;
            if (!fastFallbackReasons.has(reason)) {
                fastFallbackReasons.add(reason);
                ExtensionLogger.log(`[記録] 速い記録を使わず Git のコマンドで記録します: ${reason}`, 'WARN');
            }
        }
    }
    recorderStats.git++;
    recorderStats.last = 'git';
    return recordMicroCommitViaGitCli(gitRunner, input);
}

/** メインのリポジトリの HEAD のコミット。ファイルを直接読み、読めなければ git rev-parse（#32。保存のたびに Git を起動しない） */
function readMainHead(mainRepoPath: string): string | undefined {
    try {
        const v = readRef(resolveGitDir(mainRepoPath), 'HEAD');
        if (v) { return v; }
    } catch { /* 下の git に任せる */ }
    return tryRunGit(mainRepoPath, ['rev-parse', 'HEAD'])?.trim();
}

/** absolutePath を、rootPath からの / 区切りの相対パスにする。ルートの外・ルートそのものなら undefined */
function toPosixRelative(rootPath: string, absolutePath: string): string | undefined {
    if (!isPathInsideRoot(absolutePath, rootPath)) { return undefined; }
    const relative = path.relative(rootPath, absolutePath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) { return undefined; }
    return relative.split(path.sep).join('/');
}

/** targetPath が rootPath と同じか、その下か（文字列としてパスを比べる。シンボリックリンクは解決しない） */
function isPathInsideRoot(targetPath: string, rootPath: string): boolean {
    const resolvedTarget = path.resolve(targetPath);
    const resolvedRoot = path.resolve(rootPath);
    return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

/** リポジトリ内の相対パスとして安全か。空・絶対パス・.. を含むもの・ルートの外に出るものは false。過去へ戻るときにファイルを書く前の確認に使う */
function isSafeRepoRelativePath(relPath: string, rootPath: string): boolean {
    if (!relPath || path.isAbsolute(relPath)) { return false; }
    const normalized = path.normalize(relPath);
    if (normalized.split(path.sep).includes('..')) { return false; }
    return isPathInsideRoot(path.resolve(rootPath, normalized), rootPath);
}

/** verEve の成果物のフォルダ（ARTIFACT_ROOTS）の中のパスか。保存の記録と、過去へ戻るときの反映の対象から外すために使う */
function isMicroGitArtifactPath(filePath: string, rootPath: string): boolean {
    const resolved = path.resolve(filePath);
    return ARTIFACT_ROOTS.some((dirName) => {
        const artifactRoot = path.join(rootPath, dirName);
        return resolved === artifactRoot || resolved.startsWith(artifactRoot + path.sep);
    });
}

/** 隠しリポジトリの履歴（git log --graph --all）を .microgit/logs/timeline.log に書く。失敗はログに出すだけで、例外にしない */
async function generateMicroGitFileLog(rootPath: string, savedFilePath: string): Promise<void> {
    const shadowRepoPath = shadowWorkTreePath(rootPath);
    const fileName = path.basename(savedFilePath);
    const logFolderPath = logsDir(rootPath);
    const logFilePath = path.join(logFolderPath, 'timeline.log');

    try {
        if (!fs.existsSync(shadowRepoPath)) { return; }

        // 非同期で起動する（#67 の計測：同期だと約 57 ms ホストを止めていた）。中身は同期のときと同じ
        const logOutput = await runGitAsync(shadowRepoPath, [
            'log',
            '--graph',
            '--all',
            '--oneline',
            '--decorate',
            '--date=short'
        ]);

        const logContent = `[verEve タイムライン履歴 - ${fileName}]\n同期時刻: ${new Date().toLocaleString()}\n現在のタグ: ${currentMicroBranchTag}\n\n${logOutput}`;

        if (!fs.existsSync(logFolderPath)) {
            fs.mkdirSync(logFolderPath, { recursive: true });
        }

        fs.writeFileSync(logFilePath, logContent, 'utf8');
        ExtensionLogger.log(`.microgit/logs/timeline.log を自動更新しました (${fileName})`);
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        ExtensionLogger.log(`ログ生成に失敗しました: ${message}`, 'ERROR');
    }
}

/** Overlay（層）を使うか。設定を overlay.ts の isOverlayCheckoutEnabled に渡して決める */
function useOverlayCheckout(): boolean {
    return isOverlayCheckoutEnabled((key) =>
        vscode.workspace.getConfiguration().get<boolean>(key)
    );
}

/** Cursor Agent / Tab 編集でマークされたパスなら true を返し、pending から外す */
function consumeAiPending(rootPath: string, relativeFilePath: string): boolean {
    const pendingPath = aiPendingPath(rootPath);
    try {
        if (!fs.existsSync(pendingPath)) { return false; }
        const raw = JSON.parse(fs.readFileSync(pendingPath, 'utf8')) as unknown;
        if (!Array.isArray(raw)) { return false; }
        const list = raw.filter((x): x is string => typeof x === 'string');
        const norm = relativeFilePath.replace(/\\/g, '/');
        const idx = list.findIndex((p) => p.replace(/\\/g, '/') === norm);
        if (idx < 0) { return false; }
        list.splice(idx, 1);
        fs.writeFileSync(pendingPath, JSON.stringify(list, null, 2), 'utf8');
        return true;
    } catch {
        return false;
    }
}

/**
 * 反映で中身が変わった文書を、開いているエディタで読み直す。
 * 未保存の編集がある文書（isDirty）は読み直さない: revert は未保存の編集を黙って捨てるため（診断 S-15。選び方は revertPolicy.ts）。
 * ディスクは既に書き換わっているので、読み直さなかった文書は次の保存時に VS Code が衝突を知らせる。
 */
/**
 * エディタに未保存の編集があるファイルの相対パス（設計方針 §2.1.1 の B）。反映（巻き戻し・タイムトラベル）はこのパスを書きも消しもしない。
 */
function collectDirtyPaths(rootPath: string): Set<string> {
    return selectDirtyPaths(
        vscode.workspace.textDocuments.map((doc) => ({ rel: toPosixRelative(rootPath, doc.uri.fsPath), isDirty: doc.isDirty })),
    );
}

/** 反映から外したファイル（未保存の編集あり）を、ログと画面で知らせる。保存すると、その内容が新しい記録になる */
function reportSkippedDirty(skippedDirty: readonly string[]): void {
    if (!skippedDirty.length) { return; }
    for (const rel of skippedDirty) {
        ExtensionLogger.log(`[反映] 未保存の編集があるため、書き換えず・消さずに残した: ${rel}`, 'WARN');
    }
    void vscode.window.showWarningMessage(
        `[verEve] ${skippedDirty.length} 件のファイルは未保存の編集があるため、巻き戻しの対象から外しました。` +
        'このファイルは指定の時点とは違う内容のままです。保存すると、いまの内容が新しい記録になります（詳細は verEve Output）'
    );
}

async function revertTouchedDocuments(rootPath: string, touched: Set<string>): Promise<void> {
    const docs = vscode.workspace.textDocuments.map((doc) => ({
        doc,
        rel: toPosixRelative(rootPath, doc.uri.fsPath),
        isDirty: doc.isDirty,
    }));
    const { revert, skippedDirty } = selectDocumentsToRevert(docs, touched);
    for (const d of revert) {
        try {
            await vscode.commands.executeCommand('workbench.action.files.revert', d.doc.uri);
        } catch { /* ignore */ }
    }
    if (skippedDirty.length) {
        for (const d of skippedDirty) {
            ExtensionLogger.log(`[反映] 未保存の編集があるため読み直さなかった（ディスクの内容は書き換わっている）: ${d.rel}`, 'WARN');
        }
        void vscode.window.showWarningMessage(
            `[verEve] ${skippedDirty.length} 件のファイルは未保存の編集があるため、エディタの内容を残しました。` +
            'ディスク上は巻き戻し後の内容です。保存すると衝突の確認が出ます（詳細は verEve Output）'
        );
    }
}

/**
 * カーネル版で targetHash の時点にワークスペースを合わせる（#14）。
 * 使えた・終わったら true。使えない・失敗したら false（呼び出し側が Node 版で続ける）。
 * ゲストから受け取ったものは Boundary Guard（src/boundaryGuard.ts）を通してから書く。
 */
async function applyKernelCheckout(rootPath: string, targetHash: string): Promise<boolean> {
    const selector = backendSelector;
    if (!selector?.wantsKernel) { return false; }
    const kernel = await selector.ensureKernel();
    if (!kernel) { return false; }

    const shadowRepoPath = shadowWorkTreePath(rootPath);
    const paths = ensureOverlayDirs(rootPath);
    // 消してよいのは verEve が記録したことのあるパスだけ（Node 版の syncMergeToWorkspace と同じ範囲）
    const managed = new Set([...readDag(paths).managedFiles, ...collectShadowTrackedFiles(shadowRepoPath, tryRunGit)]);
    // 未保存の編集があるファイルと、記録の対象外（無視の対象）は書きも消しもしない
    const kernelSkip = collectSyncSkipPaths(rootPath, managed);
    try {
        const result = await kernel.checkout({
            workspaceRoot: rootPath,
            shadowRepo: shadowRepoPath,
            target: targetHash,
            managedFiles: managed,
            cacheFile: path.join(paths.meta, 'kernel-sync-cache.json'),
            skipPaths: kernelSkip.skip,
        });
        updateDagCurrent(paths, targetHash, currentMicroBranchTag);
        await revertTouchedDocuments(rootPath, new Set([...result.written, ...result.deleted]));
        const t = result.timings;
        ExtensionLogger.log(
            `[Overlay/kernel] ${targetHash.substring(0, 7)} ${result.ensure.snapshot ? '写しの層' : '差分の層'} depth=${result.ensure.depth} ` +
            `written=${result.written.length} deleted=${result.deleted.length} unchanged=${result.unchanged} rejected=${result.rejected.length} skippedDirty=${result.skippedDirty.length} ` +
            `ensure=${t.ensureMs}ms view=${t.viewMs}ms sync=${t.syncMs}ms total=${t.totalMs}ms`
        );
        reportSkippedDirty(result.skippedDirty.filter((rel) => kernelSkip.dirty.has(rel)));
        if (result.rejected.length) {
            for (const r of result.rejected) {
                ExtensionLogger.log(`[Overlay/kernel] 反映しなかった: ${r.path}（${r.reason}${r.detail ? `: ${r.detail}` : ''}）`, 'WARN');
            }
            void vscode.window.showWarningMessage(
                `[verEve] ${result.rejected.length} 件のファイルは、この PC では安全に書けないため反映しませんでした（詳細は verEve Output）`
            );
        }
        return true;
    } catch (err: unknown) {
        selector.reportError(err);
        return false;
    }
}

/**
 * computePath → checkoutLayers（ユーザー空間 materialize）→ workspace 同期（Node.js 版）。
 * カーネル版が使えるときは、先にカーネル版で試す（applyKernelCheckout）。
 */
async function applyOverlayCheckout(
    rootPath: string,
    targetHash: string,
    options?: { syncWorkspace?: boolean },
): Promise<void> {
    // ワークスペースに書くあいだ、監視からの記録を止める（利用者の保存ではない）
    return withWorkspaceWrites(() => applyOverlayCheckoutInner(rootPath, targetHash, options));
}

async function applyOverlayCheckoutInner(
    rootPath: string,
    targetHash: string,
    options?: { syncWorkspace?: boolean },
): Promise<void> {
    const shadowRepoPath = shadowWorkTreePath(rootPath);
    const syncWorkspace = options?.syncWorkspace !== false;

    if (syncWorkspace) {
        if (await applyKernelCheckout(rootPath, targetHash)) { return; }
    } else if (backendSelector?.readyKernel()) {
        // 保存の直後: カーネル版は保存のときに層を作ってある（runShadowCommit）。ワークスペースはもう保存した内容なので何もしない
        return;
    }

    const paths = ensureOverlayDirs(rootPath);
    writeLayerDir(paths, currentMicroBranchTag);

    const layerPath = computePath(shadowRepoPath, targetHash, runGit, tryRunGit);
    for (const hash of layerPath) {
        ensureLayerExists(shadowRepoPath, paths, hash, runGit, tryRunGit);
    }

    const result = checkoutLayers(paths, layerPath, currentMicroBranchTag);
    updateDagCurrent(paths, targetHash, currentMicroBranchTag);

    if (!syncWorkspace) {
        ExtensionLogger.log(
            `[Overlay/${result.backend}] merge 更新のみ method=${result.method} ` +
            `applied=${result.appliedLayers} files=${result.fileCount} ` +
            `path=${layerPath.map((h) => h.substring(0, 7)).join('→')} write=${currentMicroBranchTag}`
        );
        return;
    }

    const tracked = collectShadowTrackedFiles(shadowRepoPath, tryRunGit);
    const { skip: skipPaths, dirty: dirtyPaths } = collectSyncSkipPaths(rootPath, [...readDag(paths).managedFiles, ...tracked]);
    const { written, deleted, skipped, conflicts, skippedDirty: skippedAll } = syncMergeToWorkspace(
        rootPath,
        paths,
        isSafeRepoRelativePath,
        isMicroGitArtifactPath,
        tracked,
        skipPaths,
    );
    const skippedDirty = skippedAll.filter((rel) => dirtyPaths.has(rel));
    reportSkippedDirty(skippedDirty);

    await revertTouchedDocuments(rootPath, new Set([...written, ...deleted]));

    ExtensionLogger.log(
        `[Overlay/${result.backend}] method=${result.method} applied=${result.appliedLayers} ` +
        `path=${layerPath.map((h) => h.substring(0, 7)).join('→')} ` +
        `write=${currentMicroBranchTag} written=${written.length} deleted=${deleted.length} skipped=${skipped} skippedDirty=${skippedDirty.length} conflicts=${conflicts.length} ` +
        `(${describeOverlayEngine()})`
    );
    for (const rel of conflicts) {
        ExtensionLogger.log(`[Overlay/nodejs] 反映しなかった（利用者のファイルやディレクトリとぶつかる）: ${rel}`, 'WARN');
    }
}

/**
 * 隠しリポジトリの micro-history を target（ハッシュまたは mb-* タグ）に付け替えて HEAD にし、ワークスペースのファイルを合わせる。vereve.jumpToCommit が呼ぶ。
 * Overlay を使うかどうかに関わらず通る共通の入口で、使うときは applyOverlayCheckout に任せる。コミットは消さない。
 * target が isSafeGitRef に合わない・隠しリポジトリが無いときは、画面に出して何もしない。途中の失敗も例外にせず、画面にエラーを出す。
 * Overlay を使わないときは、target のコミットで変わったファイル（無ければ全ファイル）を git show で 1 つずつ書き戻す（Git に無いものは消す）
 */
async function sharedTimeTravel(target: string, rootPath: string): Promise<void> {
    // ワークスペースに書くあいだ、監視からの記録を止める（利用者の保存ではない）
    return withWorkspaceWrites(() => sharedTimeTravelInner(target, rootPath));
}

async function sharedTimeTravelInner(target: string, rootPath: string): Promise<void> {
    const shadowRepoPath = shadowWorkTreePath(rootPath);

    if (!isSafeGitRef(target)) {
        vscode.window.showErrorMessage('不正なコミット参照です。ハッシュまたは mb-* タグのみ指定できます。');
        return;
    }

    if (!fs.existsSync(shadowRepoPath)) {
        vscode.window.showWarningMessage('シャドウリポジトリがありません。');
        return;
    }

    try {
        const targetHash = runGit(shadowRepoPath, ['rev-parse', target]).trim();
        if (!isSafeGitRef(targetHash)) {
            throw new Error('コミット参照を解決できませんでした');
        }
        // 戻る前に、エディタを通らずに変わったファイルを先に記録する（5.12 の Blocker。設計方針 §2.1.2）。
        // 記録できなければ戻らない（下の catch で知らせる。ワークスペースはまだ何も書き換えていない）
        await recordDriftBeforeChange(rootPath);
        checkpointShadowSync(shadowRepoPath);
        runGit(shadowRepoPath, ['update-ref', 'refs/heads/micro-history', targetHash]);
        runGit(shadowRepoPath, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);
        // index も戻った先に合わせる。HEAD だけ動かすと、次の保存に戻る前の他のファイルの中身が混ざる（5.12 の High）
        resetShadowIndexTo(shadowRepoPath, targetHash);

        if (target.startsWith('mb-')) {
            currentMicroBranchTag = target;
        } else {
            const attachedTag = tryRunGit(shadowRepoPath, ['tag', '--points-at', 'HEAD', '-l', 'mb-*'])?.trim();
            if (attachedTag) {
                currentMicroBranchTag = attachedTag.split('\n')[0];
            }
        }

        if (useOverlayCheckout()) {
            await applyOverlayCheckout(rootPath, targetHash, { syncWorkspace: true });
        } else {
            const affectedFilesStr = runGit(shadowRepoPath, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']).trim();
            const affectedFiles = affectedFilesStr.split('\n').filter(Boolean);

            if (affectedFiles.length === 0) {
                const allFilesStr = runGit(shadowRepoPath, ['ls-tree', '--name-only', '-r', 'HEAD']).trim();
                affectedFiles.push(...allFilesStr.split('\n').filter(Boolean));
            }

            const { skip: skipPaths, dirty: dirtyPaths } = collectSyncSkipPaths(rootPath, affectedFiles);
            const skippedDirty: string[] = [];
            for (const relPath of affectedFiles) {
                if (!isSafeRepoRelativePath(relPath, rootPath)) {
                    ExtensionLogger.log(`不正なパスをスキップしました: ${relPath}`, 'WARN');
                    continue;
                }
                if (dirtyPaths.has(relPath)) { skippedDirty.push(relPath); continue; } // §2.1.1 の B
                if (skipPaths.has(relPath)) { continue; } // 記録の対象外（無視の対象）
                const targetWorkspacePath = path.join(rootPath, relPath);
                try {
                    flushPendingGitWrites(shadowRepoPath); // ADR-0015
                    const fileContent = execFileSync('git', ['show', `HEAD:${relPath}`], {
                        cwd: shadowRepoPath,
                        stdio: ['pipe', 'pipe', 'pipe'],
                        windowsHide: true,
                    });
                    if (!fs.existsSync(path.dirname(targetWorkspacePath))) {
                        fs.mkdirSync(path.dirname(targetWorkspacePath), { recursive: true });
                    }
                    fs.writeFileSync(targetWorkspacePath, fileContent);
                } catch {
                    if (fs.existsSync(targetWorkspacePath)) {
                        fs.unlinkSync(targetWorkspacePath);
                    }
                }
            }
            reportSkippedDirty(skippedDirty);
        }

        vscode.window.showInformationMessage(`[verEve] ${target} の状態に一発復元しました！`);
        ExtensionLogger.log(`[タイムトラベル] ${target} の時点に復元。現在のアクティブタグ: ${currentMicroBranchTag}`);
        await ExtensionLogger.exportLogFile(rootPath);
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`タイムトラベルに失敗しました: ${message}`);
    }
}

/** マイクロコミットの作者・記録者（commit-tree の環境） */
function microCommitEnv(): NodeJS.ProcessEnv {
    return {
        ...process.env,
        // 互換のため旧名のまま：履歴に残る作者。fastMicroCommit（reflog の識別）と同じ値でなければならず、
        // 改名すると既存の履歴と作者が混在する（docs/design-policy.md の改名の節）
        GIT_AUTHOR_NAME: 'MicroGit',
        GIT_AUTHOR_EMAIL: 'microgit@local',
        GIT_COMMITTER_NAME: 'MicroGit',
        GIT_COMMITTER_EMAIL: 'microgit@local',
    };
}

/**
 * 新しいコミットの層を書き出す（Overlay を使うときだけ）。カーネル版が起動済みならカーネル版で、そうでなければ Node 版で。
 * カーネル版で作れたら true。recordedPaths はこのコミットで記録したパス（Node 版の書き込み層から外す。ログにも出す）。runShadowCommit と recordDriftBeforeChange が呼ぶ
 */
async function writeCommitLayer(
    mainRepoPath: string,
    shadowRepoPath: string,
    commitHash: string,
    parentHash: string | undefined,
    recordedPaths: readonly string[],
    delta?: MicroCommitDelta,
): Promise<boolean> {
    const label = recordedPaths.length > 1 ? `${recordedPaths[0]} ほか ${recordedPaths.length - 1} 件` : (recordedPaths[0] ?? '');
    // まだ起動していなければ裏で起動を始め、今回は Node 版の層を書き出す。
    // カーネル版で層を作れたら、Node 版の層とビューは作らない（あとで Node 版に切り替わったら ensureLayerExists が作る）
    let recordedByKernel = false;
    if (useOverlayCheckout() && backendSelector?.wantsKernel) {
        const kernel = backendSelector.readyKernel();
        if (!kernel) {
            void backendSelector.ensureKernel();
        } else {
            try {
                // 速い記録が「親からの変化」を知っていれば、それで層を作る（Git を起動しない。#37）
                const r = await kernel.recordCommit(shadowRepoPath, commitHash, delta);
                recordedByKernel = true;
                ExtensionLogger.log(
                    `[Overlay/kernel] 層を記録: ${commitHash.substring(0, 7)} ${r.snapshot ? '写しの層' : '差分の層'}${r.fromDelta ? '（記録の変化から）' : ''} ` +
                    `depth=${r.depth} bytes=${r.bytes} ${r.elapsedMs}ms (${label})`
                );
            } catch (kernelErr: unknown) {
                backendSelector.reportError(kernelErr);
            }
        }
    }
    if (useOverlayCheckout() && !recordedByKernel) {
        try {
            const overlayPaths = ensureOverlayDirs(mainRepoPath);
            exportCommitLayer(
                shadowRepoPath,
                overlayPaths,
                commitHash,
                parentHash,
                currentMicroBranchTag,
                runGit,
                tryRunGit,
            );
            for (const rel of recordedPaths) { removeFromWriteLayer(overlayPaths, currentMicroBranchTag, rel); }
            ExtensionLogger.log(
                `[Overlay] レイヤ+ビュー展開: layers/${commitHash.substring(0, 7)} ` +
                `view=${commitHash.substring(0, 7)} (${label})`
            );
        } catch (overlayErr: unknown) {
            const msg = overlayErr instanceof Error ? overlayErr.message : String(overlayErr);
            ExtensionLogger.log(`[Overlay] レイヤ書き出しに失敗: ${msg}`, 'WARN');
        }
    }
    return recordedByKernel;
}

/** ワークスペースのファイルの blob の覚え（workspaceDrift.ts）。保存のたびに、記録したことのある全パスを読み直さないため */
const workspaceHashCache = new WorkspaceHashCache();
/** 記録の対象外（親リポジトリの無視の対象）の判定の覚え（ignorePolicy.ts）。ワークスペースの .gitignore が変わったら捨てる */
const ignoreCache = new IgnoreCache();
/** 無視の判定に失敗したことをログに出したか（同じ警告を何度も出さない） */
let ignoreCheckFailureLogged = false;

/** 設定 vereve.recordIgnoredFiles（既定 false）。true なら無視の対象も記録する（5.0.0〜6.0.0 の前の動き） */
function recordIgnoredFiles(): boolean {
    return vscode.workspace.getConfiguration().get<boolean>('vereve.recordIgnoredFiles') === true;
}

/**
 * rels のうち、記録の対象外（親リポジトリの無視の対象）のもの。設定で記録するときは空。
 * 判定できなかった（Git が失敗した）パスは対象外にしない（記録が止まらないように。ログに 1 回だけ出す）
 */
function ignoredForRecording(rootPath: string, rels: readonly string[]): Set<string> {
    if (recordIgnoredFiles() || rels.length === 0) { return new Set(); }
    const r = ignoreCache.filter(rootPath, rels);
    if (r.failed && !ignoreCheckFailureLogged) {
        ignoreCheckFailureLogged = true;
        ExtensionLogger.log('[記録] 無視の対象（.gitignore）かどうかを Git で判定できなかったため、記録の対象に含めました', 'WARN');
    }
    return r.ignored;
}

/** いまの記録（shadow の index）。速い記録のメモリから読み（Git を起動しない）、使えなければ git ls-files で読む */
function readRecordedEntries(shadowRepoPath: string): Map<string, RecordedEntry> {
    if (vscode.workspace.getConfiguration().get<boolean>('vereve.fastMicroCommit') !== false) {
        try {
            const gitDir = resolveGitDir(shadowRepoPath);
            let fc = fastCommitters.get(gitDir);
            if (!fc) {
                fc = new FastMicroCommitter(shadowRepoPath, () => getDurability() === 'power');
                fastCommitters.set(gitDir, fc);
            }
            return fc.recordedEntries();
        } catch { /* 下の Git に任せる */ }
    }
    return readRecordedIndexViaGit(gitRunner, shadowRepoPath);
}

/**
 * ワークスペースと記録の差を、先に 1 つのコミットとして記録する（総合レビュー 2026-12 の 5.12 の Blocker。設計方針 §2.1.2）。
 * 記録は保存のイベントでしか起きないので、ターミナルの AI・git pull・整形ツールが書いた変更は記録に無い。
 * そのまま「同じ中身に戻した保存」や「過去へ戻る」でワークスペースを書き直すと、その変更が履歴のどこにも無いまま消えていた。
 * 保存を記録する前（savedRel はそのファイル。比べない）と、過去へ戻る前に呼ぶ。
 * 比べるのは、記録（index）にあるパスと、Overlay が管理するパス（過去へ戻ると消される）。消えたファイル・未保存の編集があるファイル・
 * 記録の対象外（無視の対象）は比べない。差があれば記録して true
 */
async function recordDriftBeforeChange(rootPath: string, savedRel?: string): Promise<boolean> {
    untouchablePaths = new Set();
    const shadowRepoPath = shadowWorkTreePath(rootPath);
    if (!fs.existsSync(path.join(shadowRepoPath, '.git'))) { return false; }
    let drift: DriftEntry[];
    try {
        const recorded = readRecordedEntries(shadowRepoPath);
        const extra = useOverlayCheckout() ? readDag(getOverlayPaths(rootPath)).managedFiles : [];
        if (recorded.size === 0 && extra.length === 0) { return false; }
        const dirty = collectDirtyPaths(rootPath);
        drift = findWorkspaceDrift({
            workspaceRoot: rootPath,
            recorded,
            extraPaths: extra,
            skip: (rel) =>
                rel === savedRel ||
                dirty.has(rel) ||
                !isSafeRepoRelativePath(rel, rootPath) ||
                isMicroGitArtifactPath(path.join(rootPath, ...rel.split('/')), rootPath),
            cache: workspaceHashCache,
            onUnreadable: (rel, err) => {
                untouchablePaths.add(rel);
                ExtensionLogger.log(`[記録] 読めないので記録との差を調べられませんでした: ${rel}（${err instanceof Error ? err.message : String(err)}）`, 'WARN');
            },
        });
        // 書き出しの途中のファイルは、書き終わってから監視が記録する（途中の壊れた中身を履歴に残さない）。それまで書き換えない
        const unsettled = new Set(unsettledPaths(rootPath));
        for (const d of drift) { if (!unsettled.has(d.rel) && awaitIfJustWritten(rootPath, d.rel)) { unsettled.add(d.rel); } }
        for (const d of drift) { if (unsettled.has(d.rel)) { untouchablePaths.add(d.rel); } }
        drift = drift.filter((d) => !unsettled.has(d.rel));
        if (!drift.length) { return false; }
        const ignored = ignoredForRecording(rootPath, drift.map((d) => d.rel));
        drift = drift.filter((d) => !ignored.has(d.rel));
        if (!drift.length) { return false; }
    } catch (err: unknown) {
        ExtensionLogger.log(`[記録] ワークスペースと記録の差を調べられませんでした: ${err instanceof Error ? err.message : String(err)}`, 'WARN');
        return false;
    }

    // 速い記録を通らずに Git のコマンドで書くので、ジャーナルを確定させる（ADR-0014）。貯めている分は runGit の関所が書き出す（ADR-0015）
    checkpointShadowSync(shadowRepoPath);
    let outcome: MicroCommitOutcome;
    try {
        const rels = drift.map((d) => d.rel);
        outcome = recordWorkspaceDrift(gitRunner, {
            workspaceRoot: rootPath,
            shadowRepoPath,
            drift,
            currentTag: currentMicroBranchTag,
            message: () => {
                const mainHeadAtSave = readMainHead(rootPath);
                return buildDriftCommitMessage(rels, mainHeadAtSave && isSafeGitRef(mainHeadAtSave) ? mainHeadAtSave : undefined);
            },
            commitEnv: microCommitEnv(),
        });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        ExtensionLogger.log(`[記録] エディタを通らない変更の記録に失敗しました: ${message}`, 'ERROR');
        throw new Error(`エディタを通らない変更（${drift.length} 件）を記録できませんでした: ${message}`);
    }
    if (outcome.kind !== 'created') { return false; }
    currentMicroBranchTag = outcome.tag;
    await writeCommitLayer(rootPath, shadowRepoPath, outcome.commit, outcome.parent, drift.map((d) => d.rel));
    for (const d of drift) {
        ExtensionLogger.log(`[記録] エディタを通らずに変わっていたファイルを先に記録: ${d.rel}（${d.kind === 'added' ? '記録に無かった' : '中身が違った'}）`, 'WARN');
    }
    ExtensionLogger.log(`[記録] ワークスペースとの差を記録: ${outcome.commit.substring(0, 7)} tag=${currentMicroBranchTag}（${drift.length} 件）`);
    vscode.window.setStatusBarMessage(
        `[verEve] エディタを通らずに変わった ${drift.length} 件のファイルを、先に記録しました（${outcome.commit.substring(0, 7)}）`,
        5000,
    );
    const branch = getCurrentBranch(rootPath);
    if (isRecordableBranch(branch)) {
        schedulePublishToParent(rootPath, branch!);
    }
    return true;
}

/**
 * shadow の index を commit の tree に合わせる（5.12 の High。microCommit.ts の resetShadowIndex）。
 * ワークスペースを commit の姿に書き直したとき（過去へ戻る、同じ中身に戻した保存で Overlay が書き直したとき）に呼ぶ。
 * 速い記録は、次の記録で index のファイルが変わったことに気づいて読み直す
 */
function resetShadowIndexTo(shadowRepoPath: string, commit: string): void {
    checkpointShadowSync(shadowRepoPath); // ADR-0014。貯めている分は runGit の関所が先に書き出す（ADR-0015）
    resetShadowIndex(gitRunner, shadowRepoPath, commit);
}

/**
 * 過去へ戻るときに書きも消しもしないパス：エディタに未保存の編集があるもの（§2.1.1 の B）と、
 * 記録の対象外（無視の対象。以前の版で記録されていても、いまは verEve が管理しない）
 */
function collectSyncSkipPaths(rootPath: string, managed: Iterable<string>): { skip: Set<string>; dirty: Set<string> } {
    const dirty = collectDirtyPaths(rootPath);
    const list = [...new Set(managed)];
    const ignored = ignoredForRecording(rootPath, list);
    // 書き出しの途中のファイル（監視が待っている）と、読めなかったファイルは、中身がまだ履歴に無い。書き換え・削除すると失われるので触らない
    const busy = untouchablePaths;
    const kept = list.filter((rel) => busy.has(rel));
    if (kept.length) {
        ExtensionLogger.log(`[反映] 書き出しの途中、または読めないため、書き換えず・消さずに残した: ${kept.join('、')}`, 'WARN');
        void vscode.window.showWarningMessage(`[verEve] ほかのアプリが使用中のファイルは、そのまま残しました：${kept.slice(0, 3).join('、')}${kept.length > 3 ? ` ほか ${kept.length - 3} 件` : ''}`);
    }
    for (const rel of ignored) {
        ExtensionLogger.log(`[反映] 記録の対象外（無視の対象）のため、書き換えず・消さずに残した: ${rel}`);
    }
    return { skip: new Set([...dirty, ...ignored, ...busy]), dirty };
}

/**
 * 直前の確認（recordDriftBeforeChange）で、中身が記録と違うのに履歴に残せなかったパス（書き出しの途中・読めない）。
 * 書き出しの途中かどうかは、記録と中身が違うものだけで見る。過去へ戻る操作で verEve が書いたファイルも、少しのあいだ監視が待つため
 */
let untouchablePaths = new Set<string>();

/** 監視が書き終わりを待っているパス（外の保存の記録が有効なときだけ） */
function unsettledPaths(rootPath: string): string[] {
    return (settleWatcher?.pendingPaths ?? []).map((p) => toPosixRelative(rootPath, p)).filter((r): r is string => !!r);
}

/**
 * 通知がまだ届いていなくても、書いたばかりのファイルなら書き出しの途中とみなし、監視に書き終わりを待たせて true
 * （外の保存の記録が有効なときだけ。無効なら書き終わりを待つ人がいないので、今までどおり先に記録する）
 */
function awaitIfJustWritten(rootPath: string, rel: string): boolean {
    if (!settleWatcher) { return false; }
    const abs = path.join(rootPath, ...rel.split('/'));
    try {
        if (!isJustWritten(fs.statSync(abs), Date.now(), EXTERNAL_SETTLE_MS)) { return false; }
    } catch { return false; }
    settleWatcher.notify(abs);
    return true;
}

/**
 * runShadowCommit の結果。created=新しいコミットを作った / unchanged=変更なし / rewound=過去のコミットと同じ中身だったので、
 * 新しいコミットを作らず HEAD を戻した / skipped=記録の対象外 / error=失敗
 */
type ShadowCommitResult = 'created' | 'unchanged' | 'rewound' | 'skipped' | 'error';

/** 現在のメインブランチ向けに bare+gitfile シャドウを用意する */
function ensureShadowRepo(mainRepoPath: string): void {
    const branch = getCurrentBranch(mainRepoPath);
    if (!isRecordableBranch(branch)) {
        throw new Error('記録可能なブランチ上でのみシャドウを初期化できます');
    }
    ensureShadowRepoForBranch(mainRepoPath, branch!, (m, l) => ExtensionLogger.log(m, l));
    // .microgit/ を利用者の git add -A に混ぜない（5.12 の High。1 回の実行で 1 回だけ Git を起動する）
    ensureMicrogitExcluded(mainRepoPath, (m, l) => ExtensionLogger.log(m, l));
}

/**
 * 保存された 1 ファイルを隠しリポジトリ（shadow）に記録する。snapshotContent（保存イベントの時点の内容）を shadow に書き、
 * recordMicroCommit でコミットする。コミットを作ったときは、Overlay を使うなら層を書き出す。作った・HEAD を戻した（rewound）ときは、親 refs への共有を予約する。
 * 失敗は例外にせず 'error' を返す（画面にもエラーを出す）。saveChain の中から、1 件ずつ呼ばれる
 */
async function runShadowCommit(
    mainRepoPath: string,
    savedFilePath: string,
    snapshotContent: Buffer,
    timer?: SaveTimer,
    source: 'editor' | 'external' = 'editor',
): Promise<ShadowCommitResult> {
    const relativeFilePath = toPosixRelative(mainRepoPath, savedFilePath);
    if (!relativeFilePath) {
        ExtensionLogger.log(`ワークスペース外のファイルのためスキップ: ${savedFilePath}`, 'WARN');
        return 'skipped';
    }

    const shadowRepoPath = shadowWorkTreePath(mainRepoPath);
    const shadowFilePath = path.join(shadowRepoPath, ...relativeFilePath.split('/'));

    if (!isPathInsideRoot(shadowFilePath, shadowRepoPath)) {
        ExtensionLogger.log(`不正なシャドウパスのためスキップ: ${relativeFilePath}`, 'WARN');
        return 'skipped';
    }

    try {
        ensureShadowRepo(mainRepoPath);
        timer?.mark('ensure');
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        ExtensionLogger.log(`シャドウ初期化に失敗しました: ${message}`, 'ERROR');
        vscode.window.showErrorMessage(`[verEve] シャドウ初期化に失敗しました: ${message}`);
        return 'error';
    }

    if (!fs.existsSync(path.dirname(shadowFilePath))) {
        fs.mkdirSync(path.dirname(shadowFilePath), { recursive: true });
    }
    try {
        // 実行時ディスクではなく、ジョブ発行時スナップショットを書く
        fs.writeFileSync(shadowFilePath, snapshotContent);
        timer?.mark('write');
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        ExtensionLogger.log(`シャドウへの書き込みに失敗しました: ${message}`, 'ERROR');
        vscode.window.showErrorMessage(`[verEve] ファイル書き込みに失敗しました: ${message}`);
        return 'error';
    }

    try {
        // Git の部分は microCommit.ts（#32。VS Code に依存しないので、ベンチと差分テストから呼べる）
        const record = source === 'external' ? recordExternalCommit : recordMicroCommit;
        const outcome = record({
            shadowRepoPath,
            relativeFilePath,
            currentTag: currentMicroBranchTag,
            message: () => {
                const fromAi = consumeAiPending(mainRepoPath, relativeFilePath);
                const mainHeadAtSave = readMainHead(mainRepoPath);
                return buildMicroCommitMessage(
                    relativeFilePath,
                    fromAi,
                    mainHeadAtSave && isSafeGitRef(mainHeadAtSave) ? mainHeadAtSave : undefined,
                );
            },
            commitEnv: microCommitEnv(),
        });
        timer?.mark('commit');
        timer?.recorded();
        if (timer) {
            timer.timing.recorder = recorderStats.last;
            if (recorderStats.last === 'fast') { timer.timing.commitPhases = lastCommitPhases; }
        }
        if (outcome.kind === 'unchanged') {
            return 'unchanged';
        }
        if (outcome.kind === 'rewound') {
            currentMicroBranchTag = outcome.tag;
            ExtensionLogger.log(
                `[同一変更/${outcome.reason}] 新規コミットなし。HEAD→${outcome.commit.substring(0, 7)} (active=${currentMicroBranchTag})`
            );
            showSaveStatus({ kind: 'rewound', commit: outcome.commit });
            const branchRewind = getCurrentBranch(mainRepoPath);
            if (isRecordableBranch(branchRewind)) {
                schedulePublishToParent(mainRepoPath, branchRewind!);
            }
            lastSaveOutcome = { head: outcome.commit, layerByKernel: false };
            return 'rewound';
        }
        const commitHash = outcome.commit;
        const currentHead = outcome.parent ?? '';
        currentMicroBranchTag = outcome.tag;

        const recordedByKernel = await writeCommitLayer(mainRepoPath, shadowRepoPath, commitHash, currentHead || undefined, [relativeFilePath], outcome.delta);

        timer?.mark('layer');
        timer?.restorable();
        if (timer) { timer.timing.layer = recordedByKernel ? 'kernel' : useOverlayCheckout() ? 'nodejs' : 'none'; }
        lastSaveOutcome = { head: commitHash, layerByKernel: recordedByKernel };

        const branch = getCurrentBranch(mainRepoPath);
        if (isRecordableBranch(branch)) {
            schedulePublishToParent(mainRepoPath, branch!);
        }
        timer?.skip();

        ExtensionLogger.log(`シャドウコミット作成: ${commitHash.substring(0, 7)} (${relativeFilePath}) tag=${currentMicroBranchTag}`);
        showSaveStatus({ kind: 'created', commit: commitHash, tag: currentMicroBranchTag });
        return 'created';
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        ExtensionLogger.log(`シャドウコミットに失敗しました: ${message}`, 'ERROR');
        vscode.window.showErrorMessage(`[verEve] 記録に失敗しました: ${message}`);
        return 'error';
    }
}

/** 隠しリポジトリの HEAD に付いている mb-* タグ（複数なら先頭）。無ければ mb-1。ファイルかメモリから読み、読めなければ Git に聞く */
function detectCurrentTag(shadowRepoPath: string): string {
    // git tag --points-at HEAD -l 'mb-*' の最初（名前の順）と同じ答えを、HEAD とタグのファイルを直接読んで出す
    // （保存のたびに Git を起動しない。#37）。読めなければ Git に任せる
    try {
        const gitDir = resolveGitDir(shadowRepoPath);
        // 速い記録が書き出しを待っているあいだは、ファイルは古い。メモリの状態から答える（ADR-0015）
        const fromMemory = fastCommitters.get(gitDir)?.headTagFromMemory();
        if (fromMemory) { return fromMemory; }
        if (readRef(gitDir, 'HEAD')) {
            return firstTagAtHead(gitDir) ?? 'mb-1';
        }
    } catch { /* 下の Git に任せる */ }
    try {
        const attached = runGit(shadowRepoPath, ['tag', '--points-at', 'HEAD', '-l', 'mb-*']).trim();
        if (attached) {
            return attached.split('\n')[0];
        }
    } catch { /* fall through */ }
    return 'mb-1';
}

/**
 * 出力チャンネル verEve Output へのログと、メモリ上の記録（最大 maxRecords 件）。記録は exportLogFile で log_latest.json に書く。
 * メンバーはすべて static
 */
class ExtensionLogger {
    /** VS Code の出力チャンネル。initialize の前は undefined（その間の log は、出力せず記録だけ残す） */
    private static outputChannel: vscode.OutputChannel;
    /** 書き出し用のメモリ上のログ。maxRecords を超えたら古いものから捨てる */
    private static logRecords: Array<{ timestamp: string; level: string; message: string }> = [];
    /** logRecords に残す件数の上限 */
    private static readonly maxRecords = 2000;

    /** 出力チャンネルを作る。activate の最初に 1 回呼ぶ */
    public static initialize(channelName: string) {
        this.outputChannel = vscode.window.createOutputChannel(channelName);
    }

    /** 出力チャンネルとメモリ上の記録に 1 件足す。level は INFO / WARN / ERROR */
    public static log(message: string, level: 'INFO' | 'WARN' | 'ERROR' = 'INFO') {
        const timestamp = new Date().toISOString();
        if (this.outputChannel) {
            this.outputChannel.appendLine(`[${timestamp}] [${level}] ${message}`);
        }
        this.logRecords.push({ timestamp, level, message });
        if (this.logRecords.length > this.maxRecords) {
            this.logRecords.splice(0, this.logRecords.length - this.maxRecords);
        }
    }

    /** メモリ上のログを .microgit/logs/log_latest.json に書く。有効で記録可能なブランチの上でなければ何もしない。書き込みの失敗は無視する */
    public static async exportLogFile(workspaceRoot: string) {
        // 対象ブランチ以外では成果物を作らない（他ブランチへの混入防止）
        if (!isOnTargetBranch(workspaceRoot)) { return; }
        try {
            ensureMicrogitExcluded(workspaceRoot, (m, l) => ExtensionLogger.log(m, l)); // .microgit/ を作る前に（5.12 の High）
            const logFolder = logsDir(workspaceRoot);
            fs.mkdirSync(logFolder, { recursive: true });
            fs.writeFileSync(path.join(logFolder, 'log_latest.json'), JSON.stringify(this.logRecords, null, 2), 'utf8');
        } catch { /* ignore export errors */ }
    }
}

/** メインのコミットの一覧の覚え。HEAD のコミットが同じなら一覧も同じなので、Git を起動しない（#73） */
let mainCommitLogCache: { key: string; head: string; value: Array<{ hash: string; subject: string }> } | undefined;

/** メインのリポジトリの直近 limit 件のコミット（hash と 1 行目の件名）。HEAD が前と同じなら覚えを返す。Git の失敗は空配列 */
async function getMainCommitLog(mainRepoPath: string, limit: number): Promise<Array<{ hash: string; subject: string }>> {
    // git log -n <limit> の答えは HEAD のコミットだけで決まる（コミットは書き換えられない）。HEAD をファイルから読めたときだけ覚えを使う
    let head: string | undefined;
    try { head = readRef(resolveGitDir(mainRepoPath), 'HEAD'); } catch { /* 覚えなしで Git に聞く */ }
    const key = `${mainRepoPath}\u0000${limit}`;
    if (head && mainCommitLogCache?.key === key && mainCommitLogCache.head === head) {
        return mainCommitLogCache.value;
    }
    try {
        const stdout = await tryRunGitAsync(mainRepoPath, [
            'log',
            '-n',
            String(limit),
            '--pretty=format:%H%x01%s',
        ]);
        if (!stdout?.trim()) {
            return [];
        }
        const value = stdout.trim().split('\n').filter(Boolean).map((line) => {
            const [hash = '', subject = ''] = line.split('\x01');
            return { hash, subject };
        });
        if (head) { mainCommitLogCache = { key, head, value }; }
        return value;
    } catch {
        return [];
    }
}

/** 呼ぶ側が HEAD があること（記録が 1 つ以上あること）を確かめてから呼ぶ。rev-parse --verify HEAD の起動をやめた（#73） */
async function getMicroGraphData(shadowRepoPath: string): Promise<Array<{
    hash: string;
    parents: string[];
    tags: string[];
    subject: string;
    timestamp: string;
    time: number;
    mainHead?: string;
}>> {
    try {
        // body に改行がありうるのでレコード区切りは NUL、フィールドは SOH
        const stdout = await runGitAsync(shadowRepoPath, [
            'log',
            '--all',
            '--topo-order',
            '-z',
            '--pretty=format:%H%x01%P%x01%d%x01%s%x01%b%x01%ct',
        ]);
        const records = stdout.split('\0').filter(Boolean);
        return records.map((record) => {
            const parts = record.split('\x01');
            const hash = parts[0] || '';
            const parents = parts[1] ? parts[1].split(' ').filter(Boolean) : [];
            const decorations = parts[2] || '';
            const subject = parts[3] || '';
            const body = parts[4] || '';
            const timestampStr = parts[5] || '0';
            let tags: string[] = [];
            const tagMatch = decorations.match(/tag:\s*([a-zA-Z0-9_-]+)/g);
            if (tagMatch) {
                tags = tagMatch.map((t: string) => t.replace('tag: ', ''));
            }
            const mainHead = parseMainHeadFromMessage(subject, body);
            return {
                hash,
                parents,
                tags,
                subject,
                timestamp: new Date(parseInt(timestampStr, 10) * 1000).toLocaleString(),
                time: parseInt(timestampStr, 10) * 1000,
                mainHead,
            };
        });
    } catch {
        return [];
    }
}

/** 拡張機能が止まるときに呼ばれる。ジャーナルの確定、走っている共有の待ち（上限 PUBLISH_DEACTIVATE_WAIT_MS）、カーネル版の停止を行い、すべて終わると解決する Promise を返す */
export function deactivate(): Thenable<void> | undefined {
    // ジャーナルの分を確定させて消す（ADR-0014）。ここで止まっても、次の起動でジャーナルから作り直す
    for (const fc of fastCommitters.values()) {
        try { fc.checkpointSync(); } catch { /* 次の起動で作り直す */ }
    }
    // 親 refs への共有（#72）：まだ始まっていない自動の共有は捨て（前も、待っている setTimeout は終了で消えていた。
    // 次の起動の保存でまた共有される）、走っている git push だけ終わるのを待つ（上限あり）。
    // push の途中で拡張機能ホストごと止まると、親の refs に .lock が残って、次からの共有が失敗しうるため
    if (publishTimer) {
        clearTimeout(publishTimer);
        publishTimer = undefined;
    }
    pendingPublishJob = undefined;
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const publishDone = Promise.race([
        publishQueue.close(),
        new Promise<void>((resolve) => { waitTimer = setTimeout(resolve, PUBLISH_DEACTIVATE_WAIT_MS); }),
    ]).finally(() => { if (waitTimer) { clearTimeout(waitTimer); } });
    // カーネル版の仮想マシン（または VM なしの agent）を止める。Node.js 版は mount しないので片付け不要
    const selector = backendSelector;
    backendSelector = undefined;
    const disposed = selector?.dispose();
    return Promise.all([publishDone, disposed]).then(() => undefined);
}
