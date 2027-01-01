/**
 * マイクロコミット（保存 1 回の記録）の Git の部分（#32）。
 *
 * extension.ts の runShadowCommit から、振る舞いを変えずに切り出した。VS Code に依存しないので、
 * ベンチ（scripts/bench-micro-commit.mjs）と、新しい実装との差分テストから直接呼べる。
 *
 * 前提：保存したファイルの中身は、呼ぶ前に shadow の作業ツリーに書いてある。
 *
 * この実装（Git の CLI を呼ぶ版）は、保存 1 回で Git のプロセスを 15 回前後起動し、
 * findPastCommitForSave は履歴全体を読む（#32 で測って置き換える対象）。
 */

/** Git を起動する関数の組。呼び出し側が差し込む（実装は同期。テストや差分比較で差し替えられる）。 */
export type GitRunner = {
    /** 失敗したら例外 */
    run(cwd: string, args: string[], options?: { env?: NodeJS.ProcessEnv }): string;
    /** 失敗したら undefined */
    tryRun(cwd: string, args: string[]): string | undefined;
};

/** 1 回の保存の記録に渡す入力。shadow の作業ツリーには、保存したファイルの中身が先に書いてあること。 */
export type MicroCommitInput = {
    shadowRepoPath: string;
    /** shadow の作業ツリーからの相対パス（/ 区切り） */
    relativeFilePath: string;
    /** いま記録しているマイクロブランチの先端のタグ（mb-N） */
    currentTag: string;
    /** 新しいコミットを作るときだけ呼ぶ（メインの HEAD を読むなど費用がかかるため） */
    message: () => string;
    /** commit-tree に渡す環境（作者・日時） */
    commitEnv: NodeJS.ProcessEnv;
};

/** 保存内容に一致した過去のコミット。見つかったときは新しいコミットを作らず、そこへ戻す。 */
export type PastCommitMatch = {
    commit: string;
    /** tree: ワークツリー全体が一致 / file: 保存ファイルの内容のみ過去と一致（Ctrl+Z・手編集戻し） */
    reason: 'tree' | 'file';
};

/**
 * 新しいコミットが親から何を変えたか（速い記録だけが付ける。#37）。層の作成で Git を起動せずに済ませるため。
 * 付けるのは「変わったのが保存したファイル 1 つだけで、消えたファイルが無い」ときだけ
 */
export type MicroCommitDelta = {
    parent: string;
    files: Array<{ path: string; mode: '100644' | '100755'; content: Buffer }>;
};

/**
 * 1 回の保存の記録の結果。
 * unchanged は先端と同じで何もしなかった、rewound は過去のコミットへ戻した（新しいコミットは作らない）、
 * created は新しいコミットを作った（delta は速い記録だけが付ける）。
 */
export type MicroCommitOutcome =
    | { kind: 'unchanged' }
    | { kind: 'rewound'; commit: string; reason: 'tree' | 'file'; tag: string }
    | { kind: 'created'; commit: string; parent?: string; tag: string; delta?: MicroCommitDelta };

/** コミットハッシュまたは mb-* タグのみ許可 */
export function isSafeGitRef(ref: string): boolean {
    return /^[0-9a-f]{4,40}$/i.test(ref) || /^mb-\d+$/.test(ref);
}

/**
 * 保存内容が過去コミットと一致するか調べる。
 * 1) 全体 tree 一致（完全な過去状態）
 * 2) 保存ファイルの blob 一致（1ファイルだけ Ctrl+Z / 手編集で戻した場合）
 */
export function findPastCommitForSave(
    git: GitRunner,
    shadowRepoPath: string,
    relativeFilePath: string,
    currentTreeHash: string,
): PastCommitMatch | undefined {
    const treeLog = git.run(shadowRepoPath, ['log', '--all', '--format=%H %T']).trim().split('\n').filter(Boolean);
    for (const line of treeLog) {
        const [cHash, tHash] = line.split(' ');
        if (tHash === currentTreeHash && isSafeGitRef(cHash)) {
            return { commit: cHash, reason: 'tree' };
        }
    }

    const currentBlob = git.tryRun(shadowRepoPath, ['hash-object', '--', relativeFilePath])?.trim();
    if (!currentBlob || !/^[0-9a-f]{40}$/i.test(currentBlob)) {
        return undefined;
    }

    const fileLog = git.run(shadowRepoPath, ['--literal-pathspecs', 'log', '--all', '--format=%H', '--', relativeFilePath])
        .trim()
        .split('\n')
        .filter(Boolean);
    for (const cHash of fileLog) {
        if (!isSafeGitRef(cHash)) { continue; }
        // パス区切りは toPosixRelative 済み。rev-parse の tree:path 形式で blob を取得する
        const blob = git.tryRun(shadowRepoPath, ['rev-parse', '--verify', `${cHash}:${relativeFilePath}`])?.trim();
        if (blob === currentBlob) {
            return { commit: cHash, reason: 'file' };
        }
    }
    return undefined;
}

/** 次の mb-<数字> を返す。既存の mb-<数字> の最大値に 1 を足す。タグが読めないとき（Git が失敗）は mb-1 を返し、例外にしない。 */
export function getNextTagCode(git: GitRunner, shadowRepoPath: string): string {
    try {
        const stdout = git.run(shadowRepoPath, ['tag', '-l', 'mb-*']);
        const tags = stdout.trim().split('\n').filter(Boolean);
        let maxNum = 0;
        for (const tag of tags) {
            const match = tag.match(/^mb-(\d+)$/);
            if (match) {
                const num = parseInt(match[1], 10);
                if (num > maxNum) { maxNum = num; }
            }
        }
        return `mb-${maxNum + 1}`;
    } catch {
        return 'mb-1';
    }
}

/**
 * index に足すときの引数。
 * -f：記録するかどうかは呼ぶ前に決めてある（ignorePolicy.ts）。付けないと、shadow にも写っている .gitignore に当たるファイル
 *   （追跡している dist/app.js など）で git add が失敗する。しかも index だけは新しい中身になるので、次の確認で「差は無い」と
 *   判断され、過去へ戻ったときに、どのコミットにも無い中身が消えた（2026-12-22 のレビュー）
 * --literal-pathspecs：r[1].txt のような名前を、パターン（r1.txt にも当たる）として読ませない
 */
const ADD_ARGS = ['--literal-pathspecs', 'add', '-f', '--'] as const;

/** Git の CLI で 1 回の保存を記録する（5.0.0 までの実装） */
export function recordMicroCommitViaGitCli(git: GitRunner, input: MicroCommitInput): MicroCommitOutcome {
    const { shadowRepoPath, relativeFilePath } = input;
    let tag = input.currentTag;

    // detached HEAD のままだと以降の記録が不安定なので、コミット前にブランチへ戻す
    const microHistoryRef = git.tryRun(shadowRepoPath, ['rev-parse', '--verify', 'refs/heads/micro-history']);
    const headSymbolic = git.tryRun(shadowRepoPath, ['symbolic-ref', '-q', 'HEAD']);
    if (microHistoryRef && !headSymbolic) {
        const headHash = git.tryRun(shadowRepoPath, ['rev-parse', 'HEAD'])?.trim();
        git.run(shadowRepoPath, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);
        if (headHash && isSafeGitRef(headHash)) {
            git.run(shadowRepoPath, ['update-ref', 'refs/heads/micro-history', headHash]);
        }
    }

    git.run(shadowRepoPath, [...ADD_ARGS, relativeFilePath]);
    const currentTreeHash = git.run(shadowRepoPath, ['write-tree']).trim();
    if (!/^[0-9a-f]{40}$/i.test(currentTreeHash)) {
        throw new Error('不正な tree ハッシュです');
    }

    const hasCommits = git.tryRun(shadowRepoPath, ['rev-parse', '--verify', 'HEAD']) !== undefined;

    let currentHead = '';
    if (hasCommits) {
        currentHead = git.run(shadowRepoPath, ['rev-parse', 'HEAD']).trim();
        const headTree = git.tryRun(shadowRepoPath, ['rev-parse', 'HEAD^{tree}'])?.trim() ?? '';
        // tip と同じ tree → 過去探索・commit-tree を省略
        if (headTree && headTree === currentTreeHash) {
            return { kind: 'unchanged' };
        }
    }

    // 以前と同じ変更（同一 tree / 同一ファイル内容）→ 新規コミットも新 mb-* も作らず HEAD だけ戻す
    const pastMatch = hasCommits
        ? findPastCommitForSave(git, shadowRepoPath, relativeFilePath, currentTreeHash)
        : undefined;

    if (pastMatch && currentHead !== pastMatch.commit) {
        git.run(shadowRepoPath, ['update-ref', 'refs/heads/micro-history', pastMatch.commit]);
        git.run(shadowRepoPath, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);

        // mb-* はブランチ先端にだけ付く。先端へ戻ったときだけアクティブブランチを切替。
        const attachedTag = git.tryRun(shadowRepoPath, ['tag', '--points-at', 'HEAD', '-l', 'mb-*'])?.trim();
        if (attachedTag) {
            tag = attachedTag.split('\n')[0];
        }
        return { kind: 'rewound', commit: pastMatch.commit, reason: pastMatch.reason, tag };
    }
    if (pastMatch && currentHead === pastMatch.commit) {
        return { kind: 'unchanged' };
    }

    return commitCurrentTree(git, input, currentTreeHash, currentHead, tag);
}

/**
 * shadow の index から作った tree（currentTreeHash）を、currentHead を親にした新しいコミットにし、micro-history と mb-* タグを進める。
 * recordMicroCommitViaGitCli と recordPathsViaGitCli の共通の後半（5.0.0 までの実装から切り出しただけで、動きは同じ）
 */
function commitCurrentTree(
    git: GitRunner,
    input: { shadowRepoPath: string; message: () => string; commitEnv: NodeJS.ProcessEnv },
    currentTreeHash: string,
    currentHead: string,
    tagIn: string,
): MicroCommitOutcome {
    const { shadowRepoPath } = input;
    let tag = tagIn;
    const commitTreeArgs = ['commit-tree', currentTreeHash];
    if (currentHead) {
        if (!isSafeGitRef(currentHead)) {
            throw new Error('不正な parent ハッシュです');
        }
        commitTreeArgs.push('-p', currentHead);
    }
    commitTreeArgs.push('-m', input.message());

    const commitHash = git.run(shadowRepoPath, commitTreeArgs, { env: input.commitEnv }).trim();
    if (!isSafeGitRef(commitHash)) {
        throw new Error('不正な commit ハッシュです');
    }

    git.run(shadowRepoPath, ['update-ref', 'refs/heads/micro-history', commitHash]);
    git.run(shadowRepoPath, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);

    // mb-* は各マイクロブランチの先端にだけ付ける（タグ数 = ブランチ数）。
    // 同一ブランチ上の前進 → 先端タグを -f で移動。先端以外から保存 → 新ブランチ mb-N。
    if (!isSafeGitRef(tag)) {
        tag = 'mb-1';
    }
    const tipOfCurrentTag = git.tryRun(shadowRepoPath, ['rev-parse', tag])?.trim();
    if (currentHead && tipOfCurrentTag && currentHead !== tipOfCurrentTag) {
        const nextTag = getNextTagCode(git, shadowRepoPath);
        git.run(shadowRepoPath, ['tag', nextTag, commitHash]);
        tag = nextTag;
    } else {
        git.run(shadowRepoPath, ['tag', '-f', tag, commitHash]);
    }
    return { kind: 'created', commit: commitHash, parent: currentHead || undefined, tag };
}

/** recordPathsViaGitCli に渡す入力。shadow の作業ツリーには、記録するパスの中身が先に書いてあること */
export type PathsCommitInput = {
    shadowRepoPath: string;
    /** shadow の作業ツリーからの相対パス（/ 区切り）。1 つ以上 */
    relativeFilePaths: readonly string[];
    currentTag: string;
    message: () => string;
    commitEnv: NodeJS.ProcessEnv;
};

/** 1 回の git add に渡すパスの数（Windows のコマンドラインの長さの上限 32767 文字を超えないように） */
const ADD_CHUNK = 100;

/**
 * 複数のパスを 1 つのコミットとして記録する（5.12 の Blocker の対策。ワークスペースと記録の差を、過去へ戻る・巻き戻る前に残す）。
 * 保存 1 回の記録（recordMicroCommitViaGitCli）と違い、過去の同じ中身を探して HEAD を戻すこと（rewound）はしない：
 * ここで記録したいのは「いまのワークスペースの姿」そのもので、戻してしまうと、残したい中身が先端から外れる。
 * 先端と同じ tree なら unchanged。Git の CLI だけで書くので、速い記録（fastMicroCommit）は次の記録で ref・index の変化に気づいて読み直す
 */
export function recordPathsViaGitCli(git: GitRunner, input: PathsCommitInput): MicroCommitOutcome {
    const { shadowRepoPath } = input;
    if (input.relativeFilePaths.length === 0) { return { kind: 'unchanged' }; }

    // detached HEAD のままだと以降の記録が不安定なので、コミット前にブランチへ戻す（recordMicroCommitViaGitCli と同じ）
    const microHistoryRef = git.tryRun(shadowRepoPath, ['rev-parse', '--verify', 'refs/heads/micro-history']);
    const headSymbolic = git.tryRun(shadowRepoPath, ['symbolic-ref', '-q', 'HEAD']);
    if (microHistoryRef && !headSymbolic) {
        const headHash = git.tryRun(shadowRepoPath, ['rev-parse', 'HEAD'])?.trim();
        git.run(shadowRepoPath, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);
        if (headHash && isSafeGitRef(headHash)) {
            git.run(shadowRepoPath, ['update-ref', 'refs/heads/micro-history', headHash]);
        }
    }

    for (let i = 0; i < input.relativeFilePaths.length; i += ADD_CHUNK) {
        git.run(shadowRepoPath, [...ADD_ARGS, ...input.relativeFilePaths.slice(i, i + ADD_CHUNK)]);
    }
    const currentTreeHash = git.run(shadowRepoPath, ['write-tree']).trim();
    if (!/^[0-9a-f]{40}$/i.test(currentTreeHash)) {
        throw new Error('不正な tree ハッシュです');
    }
    let currentHead = '';
    if (git.tryRun(shadowRepoPath, ['rev-parse', '--verify', 'HEAD']) !== undefined) {
        currentHead = git.run(shadowRepoPath, ['rev-parse', 'HEAD']).trim();
        const headTree = git.tryRun(shadowRepoPath, ['rev-parse', 'HEAD^{tree}'])?.trim() ?? '';
        if (headTree && headTree === currentTreeHash) {
            return { kind: 'unchanged' };
        }
    }
    return commitCurrentTree(git, input, currentTreeHash, currentHead, input.currentTag);
}

/**
 * shadow の index を、commit の tree に合わせる（git read-tree）。5.12 の High（過去へ戻ったあとの保存が、戻る前の他ファイルの中身を記録する）の対策。
 * 記録は「index に保存したファイルを足して write-tree」なので、HEAD だけ動かして index を残すと、次の記録に戻る前の他ファイルの中身が混ざる。
 * ワークスペースを commit の姿に合わせたとき（過去へ戻る・同じ中身に戻した保存で Overlay がワークスペースを書き換えたとき）だけ呼ぶ。
 * shadow の作業ツリーのファイルには触らない（記録は保存のたびに保存したファイルを書いてから add するので、ほかのファイルは読まない）
 */
export function resetShadowIndex(git: GitRunner, shadowRepoPath: string, commit: string): void {
    if (!isSafeGitRef(commit)) { throw new Error('不正なコミット参照です'); }
    git.run(shadowRepoPath, ['read-tree', commit]);
}
