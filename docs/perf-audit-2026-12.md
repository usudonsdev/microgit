# verEve（VS Code 版）の性能監査：最適でない箇所の一覧（2026-12）

| 項目 | 内容 |
|---|---|
| 目的 | VS Code 版（拡張機能 `usudonsdev.vereve`）の、性能が最適でない箇所を漏れなく挙げ、直す順番を決められるようにする（運営者の依頼「vscode 版のパフォーマンス最適でない部分を全て指摘して」、2026-12） |
| 版 | 初版（2026-12-15） |
| 対象 | コミット `7db7756`（master）。`src/` の全部、`ui.ts` が作る Webview の HTML/JS、起動（`package.json` の `activationEvents`）、拡張機能の待ち時間に効く範囲の `guest/agent/*.go`。別に、開いている PR #85（ブランチ `ccr-2682083e-utk60w`、`ec91b78`）が持ち込む問題を §4 にまとめた |
| 行番号 | すべて `7db7756` の行番号（PR #85 の分は `ec91b78`）。作業ツリーで編集中の変更があると、ずれる |
| 前提にした文書 | [save-bottleneck-investigation.md](./save-bottleneck-investigation.md)（#61・#67・#72・#73）、[why-save-is-fast.md](./why-save-is-fast.md)、[perceptible-delay.md](./perceptible-delay.md)（予算：1 回の同期の処理は目標 16 ms・上限 50 ms）、[how-microgit-works.md](./how-microgit-works.md)、[kernel-backend.md](./kernel-backend.md)、[NodeOverlay.md](./NodeOverlay.md)、[research-status.md](./research-status.md) §4、ADR-0003・0014・0015 |
| 計測 | §6。Linux（コンテナ、Xeon 2.1 GHz、Node 22.23.5、Git 2.43.0）で測った。Windows の値は、文書に残っている「同期の Git の起動 1 回 約 50 ms」（#67、手元の Windows）から見積もったもので、**推定**と書く |

すでに直したもの（#32 の速い記録、#37 の層づくりの近道、#38 のジャーナル、#41 の保存のたびのビュー作り直し、#49 の書き出しの遅延、#68 の保存のたびの表示、#72 の共有の非同期化、#73 の画面の更新の非同期化と「見えないときは作らない」）は、ここでは挙げない。直ったあとに**残っている**ものと、既知で未着手のものは、追跡先を書いて挙げる。

---

## 0. 要約

- **いちばん大きいのは、利用者の Git の設定 `commit.gpgsign=true`（コミットに署名する設定。よく使われる）で、速い記録（#32）が使えず、保存のたびに Git を 16〜62 回起動する古い実装に落ちること**（S-01）。この環境で再現し、保存 1 回が 1.5 ms → 63〜290 ms（Linux、履歴 10〜1,000 回）になった。Windows なら 1 回 1 秒を超える見込み。隠しリポジトリの設定に `commit.gpgsign=false` を書けば直る
- **「同じ中身に戻した保存」（Ctrl+Z で前の中身に戻して保存。rewound）のたびに、ワークスペース全体の反映が走る**（J-02）。その中で履歴全体の `git log --name-only` を同期で起動する（履歴 1 万回で 255 ms、Linux）。中身が完全に一致する場合（reason=tree）は反映そのものが要らない
- **起動のたびとブランチを切り替えるたびに、親の refs からの取り込みを同期の Git 11 回で行う**（B-01。Linux 60 ms、Windows 推定 0.5 秒以上）。親と手元の先端が同じなら、ファイルを読むだけで済む
- **Publish / Fetch のコマンドが、ネットワークの `git push`・`git fetch` を同期で、時間制限なしに起動する**（C-01）。そのあいだ拡張機能ホスト全体（ほかの拡張機能の補完なども）が止まる
- **メモリ：速い記録が直近 128 コミット分の「全ファイルの一覧」を丸ごと持つ**（M-01）。記録したファイルが 500 なら 23.5 MB、5,000 なら 222 MB（ブランチごと）
- **履歴の長さ N に比例する処理が、保存のたび・画面の更新のたびに残っている**：画面の更新（U-01、全履歴を読み、全件を Webview に送り、グラフは全件を描き直す）、timeline.log（A-01）、Node.js 版の dag.json（N-03）、最初の保存の履歴の索引（S-02）
- **Node.js 版**は、過去に戻る操作が履歴の深さの数だけ Git を同期で起動する（J-01、1 段 3.5 ms・Linux。Windows は 1,000 段で約 50 秒の見込み）。一度戻ったあとは保存のたびに全ファイルの写しを作る（N-02、#43）
- **PR #85** は、保存のたびに「記録したことのある全ファイル」の stat（初回は全ファイルの読み込みとハッシュ）を足し、ワークスペースとの差を Git の CLI で記録するたびに、次の保存で履歴の索引を全部読み直させる（R-01・R-02）。マージ前に直したい

---

## 1. 指摘の一覧（重大度の順）

重大度：**高**＝ふつうの使い方で予算（16 ms / 50 ms）を大きく超える、または止まりが秒単位・メモリが 100 MB 単位になりうる。**中**＝条件つき（Windows・大きいリポジトリ・長い履歴・Node.js 版など）で予算を超える。**低**＝小さいか、まれ。
確度：**確定**＝コードの経路を読んで確かめた（多くは計測つき）。**推測**＝経路は確かめたが、大きさや外部の振る舞いを確かめていない。

| ID | 重大度 | 箇所 | 何が最適でないか | 効く場面 | 確度 | 既知・追跡 |
|---|---|---|---|---|---|---|
| S-01 | 高 | `fastMicroCommit.ts:207`、`shadowStore.ts:82`〜 | 利用者のグローバル設定 `commit.gpgsign=true` で速い記録が使えず、保存のたびに Git を 16〜62 回起動する CLI 版に落ちる。CLI 版は過去の同じ中身の探索で履歴に比例して起動が増える | 保存のたび（署名を設定した利用者は全員） | 確定（計測） | 新規 |
| J-02 | 高 | `extension.ts:370`、`1417`〜`1426`、`1504` | 同じ中身に戻した保存（rewound）のたびにワークスペース全体を反映し、その中で `git log --all --name-only`（履歴全体）を同期で起動。reason=tree なら反映は要らない | Ctrl+Z で戻して保存するたび。履歴 N に比例 | 確定（計測） | 新規 |
| B-01 | 高 | `extension.ts:278`→`848`→`890`、`shadowStore.ts:418`〜 | 起動・ブランチ切替のたびに `importFromParentRefs` を同期の Git 約 11 回で実行（先端が同じでも fetch と `checkout -f` まで行う） | 起動のたび、ブランチ切替のたび | 確定（計測） | 切替時だけ既知（save-bottleneck §10.4） |
| C-01 | 高 | `shadowStore.ts:537`、`568`、`extension.ts:544`、`572` | Publish / Fetch が `git push origin`・`git fetch origin` を `execFileSync` で、時間制限なしに起動 | コマンドを使うたび（ネットワーク・認証待ちの間ずっと） | 確定 | 新規 |
| M-01 | 高 | `fastMicroCommit.ts:797`、`835` | 直近 128 コミット分の「パス → モード blob」の Map を丸ごと持つ（F 件 × 128）。保存のたびに F 件の Map を新しく作る | 記録したファイル数 F が大きいとき。ブランチごとに倍 | 確定（計測） | 新規 |
| N-01 | 高 | `extension.ts:1747`、`overlay.ts:940` | Node.js 版の層づくりが、保存のたびに `git diff-tree` と、変わったファイルごとの `git cat-file` を同期で起動し、遅らせた書き出しを強制する | Node.js 版の保存のたび（手元の Windows 157 ms） | 確定 | 既知（#66、research-status §4 P2） |
| N-02 | 高 | `overlay.ts:969` | Node.js 版で一度過去に戻ったあとは、保存のたびに親のビューを丸ごとコピーして新しいビューを作る（ファイル数に比例。ディスクも履歴×ファイル数で増える） | Node.js 版、戻ったあとの保存のたび | 確定（計測） | 既知（#43、NodeOverlay.md） |
| J-01 | 高 | `overlay.ts:291`、`975`〜`982`、`extension.ts:1482` | Node.js 版の過去に戻る操作が、根までの深さの数だけ `git rev-list -n 1` を同期で起動し、各層で dag.json を丸ごと読む（O(N) 回の起動と O(N²) の JSON 解析） | Node.js 版の過去に戻る操作・rewound | 確定（計測） | 一部既知（#41 の「戻る操作は 1.8〜3.3 秒」） |
| U-01 | 中 | `extension.ts:1886`〜、`ui.ts:169`〜`200`、Webview の `render` | 画面の更新のたびに全履歴を `git log` で読み、全件をサイドバーとグラフの両方へ送る（サイドバーは 30 件しか出さない）。グラフは全件の SVG を毎回作り直す | 画面が見えているときの保存のたび。N に比例（N=1 万で 2.5 MB） | 確定（計測） | 新規 |
| A-01 | 中 | `extension.ts:1304`〜 | timeline.log を、保存が落ち着くたびに `git log --graph --all` で全履歴から作り直して書く | 保存のたび（0.3 秒後）。N に比例 | 確定（計測） | 新規 |
| S-02 | 中 | `fastMicroCommit.ts:226`、`389` | 最初の保存と、ref が知らないコミットを指したときに、`git log --all --raw` で履歴の索引を全部作り直す（同期） | 起動後の最初の保存、外から ref が変わったあと。N に比例（1 万で 304 ms） | 確定（計測） | 設計上の前提（#32） |
| S-03 | 中 | `journal.ts:148`、`fsyncStats.ts` | ジャーナルの確定（`fdatasync`）を同期で呼ぶ | 遅いディスクの保存のたび（CI の Windows 5〜30 ms） | 確定 | 既知（save-bottleneck §9 案 A） |
| A-02 | 中 | `journal.ts:175`〜`203`、`extension.ts:756` | 保存が落ち着くたび（0.3 秒）にチェックポイント：保存 1 回あたり fsync が裏で 15 回、うち ref の 2 回は同期。毎回ジャーナルのファイルを作り直す | 保存のたび（0.3 秒後） | 確定（計測） | 一部既知（save-bottleneck §10.4） |
| S-04 | 中 | `fastMicroCommit.ts`（`applyTxn` の materialize）、`journal.ts:167` | 0.3 秒あけずに 64 回保存すると、64 回目の保存の中で書き出しをまとめて行う | 自動保存が短い間隔のとき（Windows 約 0.4 秒） | 確定 | 既知（research-status §4 P1、ADR-0015） |
| K-01 | 中 | `layerFeeder.ts:40`〜`41`、`221`、`64`〜`69`、`138` | 33 回に 1 回・VM の起動直後・層 256 枚ごとに「写しの層」を作る。そのとき `rev-list`・`ls-tree`・`cat-file --batch` を同期（`spawnSync`）で起動し、全ファイルを VM に送る。保存の列の中で行う | カーネル版の保存の 33 回に 1 回など。記録したファイルの総量に比例 | 確定 | 写しの層は ADR-0003 で引き受け済み。同期で列の中、は新規 |
| K-02 | 中 | `extension.ts:1426`、`kernelBackend.ts:190`、`boundaryGuard.ts:245`〜、`guest/agent/overlay.go:707`〜`733` | カーネル版の過去に戻る操作：全履歴の `git log --name-only`（同期）、ゲストが全ファイルの SHA-256 を毎回計算、ホストがファイルごと・段ごとに `realpath` | 過去に戻る操作・rewound。N とファイル数に比例 | 確定 | 新規 |
| N-03 | 中 | `overlay.ts:953`、`193`〜`195` | Node.js 版で保存のたびに dag.json（全コミットの節点つき、整形 JSON）を丸ごと読み書きする | Node.js 版の保存のたび。N=1 万で 2.7 MB・21 ms | 確定（計測） | 新規 |
| S-05 | 中 | `extension.ts:296`〜`360`、`848`〜`884`、`1030`、`1790`、`fastMicroCommit.ts:321`、`layout.ts:33`〜 | 保存 1 回で、ブランチの確認（`getCurrentBranch`）を約 8 回、全タグのファイルの読み込みを 2 回、タグごとの stat を 3 回、`workspaceState.update` を 2 回行うなど、同じ確認を繰り返す | 保存のたび。タグの数 T に比例（Windows で効く） | 確定（回数）／推測（Windows の時間） | 新規 |
| S-06 | 中 | `extension.ts:800`、`318`、`fastMicroCommit.ts:727`、`journal.ts:46`、`objects.ts:54`、`layerFeeder.ts`（`writeb64`） | 保存したファイルの中身を、読む 2 回・SHA-1 2 回・base64 2 回・JSON 化・SHA-256・deflate と何度も変換する | 大きいファイルの保存のたび（5 MiB で約 60 ms） | 確定（計測） | 新規 |
| B-02 | 中 | `extension.ts:944`〜`955` | ブランチ切替で `.microgit/` を退避・復元するとき、`rename` できない（別のドライブ）と、中身（隠しリポジトリの作業ツリー、Node.js 版の層とビュー）を丸ごとコピーする | ワークスペースと拡張機能の保存先が別のドライブのとき（Windows の D: など）のブランチ切替 | 確定（経路）／推測（頻度） | 新規 |
| X-01 | 中 | `package.json`（`configurationDefaults` が無い） | `.microgit/` と `.git/microgit/` への大量の書き込みが、VS Code のファイル監視・検索・組み込みの Git 拡張の更新を起こす。除外の既定を出していない | 保存のたび | 推測 | 新規 |
| K-03 | 低 | `extension.ts:1724`〜、`backendSelector.ts`、`launchers.ts:183` | VM は最初の保存で起動を始めるので、起動を待つあいだの保存は Node.js 版の経路（同期の Git）になる。起動後は使っていなくても 256 MB を持ち続ける | 起動直後の保存、常時のメモリ | 確定 | 新規 |
| J-03 | 低 | `extension.ts:1528`〜`1600` | 過去に戻る操作の前半で、`rev-parse`・`update-ref`・`symbolic-ref`・`tag --points-at` を同期で起動（4 回）。Overlay を切ったときは、ファイルごとに `git show` を同期で起動 | 過去に戻る操作 | 確定 | 新規 |
| U-02 | 低 | `extension.ts:1917`、`1923`、`mainHead.ts:32` | 履歴を画面用に整えるとき、コミットごとに正規表現を作り直し、`toLocaleString` を呼ぶ | 画面の更新のたび（N=1 万で各 11 ms） | 確定（計測） | 新規 |
| U-03 | 低 | `extension.ts:269`、`ui.ts:139` | サイドバーとグラフの Webview を `retainContextWhenHidden: true` で開き、隠れても保持する（#73 で見えたら作り直すようにしたので、保持の利点が小さい） | 常時のメモリ | 推測 | 新規 |
| U-04 | 低 | `ui.ts:169`〜`200` | 1 回の更新で `viewPayload()`（全件の絞り込み）を 2 回計算する | 画面の更新のたび | 確定 | 新規 |
| A-03 | 低 | `extension.ts:1841`〜 | 保存が落ち着くたびに、メモリのログ 2,000 件を整形 JSON（約 420 KB）にして同期で書く | 保存のたび（0.3 秒後、約 2 ms） | 確定（計測） | 新規 |
| B-03 | 低 | `journal.ts:422`、`506`〜 | ジャーナルの作り直しが、ジャーナルが空でも毎回 index の全エントリの `existsSync` を行い、pack にあるものがあれば Git を起動する。起動時に 2 回通る | 起動、最初の保存 | 確定 | 新規 |
| S-07 | 低 | `refs.ts:21`、`extension.ts:1263` | packed-refs を覚えずに毎回全部読む。メインのブランチの ref が pack にあると、保存のたびに読む | `git gc` 後のリポジトリの保存のたび | 確定 | 新規 |
| S-08 | 低 | `extension.ts:1030`〜`1046` | `git worktree` の作業ツリーでは、`getCurrentBranch` が呼ばれるたびに Git を同期で起動する（保存 1 回で約 8 回） | linked worktree で使うとき | 確定 | 新規（そもそも worktree では隠しリポジトリの置き場が作れない。§7） |
| S-09 | 低 | `extension.ts`（`useOverlayCheckout` など） | 保存 1 回で `vscode.workspace.getConfiguration()` を 5〜6 回呼ぶ | 保存のたび | 確定 | 新規 |
| B-04 | 低 | `extension.ts:296`〜`306`、`refreshUi` | 無効にしているときも、保存のたびにブランチの確認 3〜4 回と画面の更新の依頼をする | 無効のときの保存のたび | 確定 | 新規 |
| C-02 | 低 | `shadowStore.ts:287`〜`307` | 保存の 1.5 秒後の共有で、変わっていないタグも含めて全部を push する（親の refs の広告も毎回） | 保存のたび（1.5 秒後、非同期） | 確定 | 新規 |
| K-04 | 低 | `layerFeeder.ts`（`commitRequest`）、`kernelBackend.ts:134`、`167` | 要求の大きさを測るためだけに JSON を 2 回作る。Mac の読み出しは 24 KiB ずつの往復を直列に待つ。`readMany` の束も直列 | カーネル版の保存・戻る操作（Mac で効く） | 確定 | Mac の上限は既知（mac-kernel-measurement-instructions.md） |
| X-02 | 低 | `renameRetry.ts:37` | Windows の rename のやり直しを `Atomics.wait` で同期に待つ（最大 約 0.2 秒） | Windows でウイルス対策などがファイルを開いていたとき | 確定 | 設計どおり（コメントあり） |
| M-02 | 低 | `objects.ts`（`ObjectWriteCache.present`）、`extension.ts:1191`（`fastCommitters`）、`1060`〜`1070` | 書いたオブジェクトの覚え・ブランチごとの速い記録・Git 拡張のリポジトリごとのリスナーを、捨てずに持ち続ける | 長く開いたままのとき | 確定 | 新規 |

PR #85 の分は §4 の表（R-01〜R-08）。

---

## 2. 詳細

### 2.1 保存の処理（列の中。保存の時間に入る）

#### S-01（高）Git の署名の設定で、速い記録が使えなくなる

- **箇所**：`src/fastMicroCommit.ts:207`（`loadConfig` が `commit.gpgsign` を見て `FastPathUnsupported`）、`src/shadowStore.ts:82`〜（`ensureShadowRepoForBranch` は `core.bare`・`core.worktree`・`core.autocrlf` だけを隠しリポジトリに書く）、`src/extension.ts:1230`〜（失敗したら `recordMicroCommitViaGitCli`）
- **していること**：`loadConfig` は `git config --list` の結果（グローバル設定も含む）を読み、`commit.gpgsign` が真なら速い記録を使わない。隠しリポジトリはその値を上書きしていないので、利用者が `~/.gitconfig` でコミットの署名を有効にしていると、毎回 CLI 版で記録する
- **なぜ最適でないか**：CLI 版は保存 1 回で Git を 16 回前後起動し（`microCommit.ts`）、「過去の同じ中身」の探索（`findPastCommitForSave`）で履歴全体を読み、さらにそのファイルを変えたコミットごとに `rev-parse` を起動する。しかも隠しリポジトリのマイクロコミットに利用者の鍵で署名しようとする（署名の仕組みによってはパスフレーズを聞かれる）。速い記録の利点（#32）が丸ごと消える
- **計測**（この環境のグローバル設定に `commit.gpgsign=true` が入っていて、そのまま再現した。`scripts/bench-micro-commit.mjs`、ファイル 200）：

  | 履歴の長さ | CLI 版 p50 / p95（ms） | Git の起動回数（平均） | 速い記録 p50（ms） |
  |---|---|---|---|
  | 10 | 63.1 / 65.5 | 16 | 1.2 |
  | 100 | 63.7 / 75.6 | 16.4 | 1.4 |
  | 300 | 120.7 / 149.8 | 20.9 | 0.9 |
  | 1,000 | 289.9 / 350.4 | 62.5 | 1.5 |

  CLI 版の値は `GIT_CONFIG_GLOBAL=/dev/null` で署名を外して測ったもの（署名の時間を含まない）。Windows は 1 回の起動が約 50 ms なので、履歴 1,000 で 1 回 3 秒程度（推定）
- **直し方**：`ensureShadowRepoForBranch` で隠しリポジトリのローカル設定に `commit.gpgsign=false`（念のため `tag.gpgsign=false` も）を書く。ローカルはグローバルより後に出るので `loadConfig` の Map で上書きされ、速い記録が使える。隠しリポジトリのコミットは利用者のコミットではないので、署名しないのが正しい。あわせて、`loadConfig` で速い記録を使えなかった理由を Overlay Status だけでなく 1 回だけ通知すると、ほかの設定（`i18n.commitEncoding`・`core.splitIndex` など）での同じ落ち方にも気づける。既存の隠しリポジトリは `ensured` の初回（起動後の最初）に設定を書き直すので、それで移行できる
- **確度**：確定（計測）

#### S-02（中）最初の保存で履歴の索引を全部作る

- **箇所**：`fastMicroCommit.ts:226`（`loadHistory`）、`389`（`ensureKnown`）
- **していること**：起動して最初の保存（ブランチごと）で `git config --list` と `git log --all --format=%H %T --raw` を同期で起動し、全コミットの tree と「パスごとの blob → コミット」の索引を作る。ref が知らないコミットを指したとき（取り込み・fetch・CLI 版での記録・PR #85 の差分の記録のあと）も作り直す
- **計測**：最初の記録が履歴 1,000 で 57 ms、1 万で 304 ms（うち `git log` 249 ms）。2 回目からは 1〜10 ms
- **なぜ最適でないか**：同期なので拡張機能ホストがその間止まり、保存の時間にも入る。外から 1 コミット増えただけでも全部を読み直す
- **直し方**：(1) 起動後の空き時間に非同期（`execFile`）で先に作っておく（`ensureLoaded` を保存の外で走らせ、保存はそれを待つ）。(2) 知らないコミットが現れたら `git log --raw <新しい先端> --not <知っている先端>` で差分だけ足す。(3) 索引をファイル（`.git/microgit/` の下）に書いておき、起動時は先端が同じなら読むだけにする
- **確度**：確定（計測）

#### S-03（中）ジャーナルの確定を同期で呼ぶ（既知）

- **箇所**：`journal.ts:148`（`append` → `timedFdatasync`）
- 既知の課題（save-bottleneck-investigation.md §9、案 A〜E）。CI の Windows で fsync の中央値 5.3 ms・p95 17 ms・最大 30 ms、その間ホストが止まる。手元の SSD では 0.7 ms
- **直し方**：§9 の案 A（`fs.fdatasync` を libuv のスレッドで。保存の列は確定を待つが、イベントループは止めない）。次の保存の追記は前の確定のあとに並べる。まだ未着手なので、ここでも残っているものとして挙げる
- **確度**：確定

#### S-04（中）64 回目の保存で書き出しをまとめて行う（既知）

- **箇所**：`fastMicroCommit.ts` の `applyTxn`（`shouldCheckpoint()` で `materialize()`）、`journal.ts:167`
- 既知（research-status.md §4 の P1、ADR-0015、手元の Windows で約 0.4 秒、CI の Linux で +11.7 ms）。0.3 秒の間をあけずに 64 回保存したときだけ起きる
- **直し方**：research-status.md の案どおり、オブジェクトを少しずつ（16 ms 以下ずつ、`setImmediate` で分けて）先に書き、ref を最後に 1 回。保存の列の外でやる
- **確度**：確定

#### S-05（中）保存 1 回で同じ確認を何度も繰り返す

- **箇所と回数**（有効で、記録できるブランチでの保存 1 回）：
  - `getCurrentBranch`（`extension.ts:1030`。`.git` の stat、`commondir` の有無、`HEAD` の読み込み）：保存のイベントで 3 回（`syncBranchPolicy` の中と `updateStatusBar`、`enqueuedBranch`）、列の中で 5 回（`syncBranchPolicy` 2 回、`runningBranch`、`ensureShadowRepo`、記録の後）。後片付けでさらに 2〜3 回
  - `syncBranchPolicy`（`848`）を 2 回。そのたびに `prepareShadowForBranch(…, false)` → `ensureShadowRepoForBranch`（存在の確認 2 回・stat・gitfile の読み込み）と `reloadMicroTagFromShadow` → `detectCurrentTag`（`1790`）。書き出し待ちが無いとき（0.3 秒以上あけた保存の最初）は `firstTagAtHead` → `listTags` で **全タグのファイルと packed-refs を読む**。これが 2 回
  - 速い記録の `refs()` と `restampRefs()`（`fastMicroCommit.ts:321`）で、**タグごとの stat** を 3 回（4 + T 回ずつ）
  - `shadowWorkTreePath` → `migrateLegacyMicrogitLayout`（`layout.ts:88`）の `existsSync` 3 回を、保存 1 回で 6〜8 回
  - `void setActiveMicroSpaceBranch(currentBranch)`（`884`）を 2 回。値が同じでも `workspaceState.update` を呼ぶ（拡張機能ホストからメインのプロセスへの通信と、保存の予約）
- **計測**：タグ 100 本の隠しリポジトリで `firstTagAtHead` 1 回 0.66 ms（Linux）。保存 1 回で Linux 2〜3 ms 程度。Windows はファイルを開くたびの費用（ウイルス対策の検査を含む）が大きいので、タグが数百あると 10〜40 ms 程度になる見込み（推測）
- **なぜ最適でないか**：保存の直後の同期の処理は `SaveTimer` の前で動くので計測にも出ない（save-bottleneck §8.5 の 5）。T（マイクロブランチの数）は使うほど増える
- **直し方**：保存 1 回の中では、ブランチ名・HEAD・タグを 1 回だけ読んで引き回す（保存のイベントで取った値を列の中で再確認するのは `.git/HEAD` の stat 1 回で足りる）。`currentMicroBranchTag` は速い記録の結果（`outcome.tag`）で更新されるので、記録できるブランチの上で同じブランチなら `reloadMicroTagFromShadow` を呼ばない。`refKey` はタグのフォルダの mtime と packed-refs だけを見る（タグの中身を書き換えるのは自分なので、自分の書き込みは `restampRefs` で足りる）。`migrateLegacyMicrogitLayout` はルートごとに 1 回だけにする。`setActiveMicroSpaceBranch` は値が変わったときだけ
- **確度**：回数は確定、Windows の時間は推測

#### S-06（中）保存した中身を何度も変換する

- **箇所**：`extension.ts:800`（`readFileSync`）、`318`（重複判定の SHA-1）、`1662`（隠しリポジトリへ書く）、`fastMicroCommit.ts:727`（もう一度 `readFileSync`）と blob の SHA-1、`journal.ts:46`（base64 にして JSON に入れ、SHA-256）、`objects.ts:54`（`deflateSync`、0.3 秒後）、`layerFeeder.ts` の `ensureFromDelta`（Mac 以外は base64 を JSON に入れて送る）
- **計測**（5 MiB のファイル、Linux）：読み込み 1・SHA-1 3.9・書き込み 1.6・読み込み 2.3・SHA-1 4.3・**ジャーナル 24.9**・deflate 11.1・**カーネルへの base64＋JSON 17.4**（ms）。合計 約 60 ms（deflate は 0.3 秒後）
- **なぜ最適でないか**：1 MiB を超えるファイル（生成物・データ・ロックファイル）を保存するたびに予算 16 ms を超える。どれも同期
- **直し方**：`runShadowCommit` が持っているスナップショットの `Buffer` を記録に渡す（2 回目の読み込みをやめる）。重複判定のハッシュに blob の SHA-1 を使い、記録で使い回す。ジャーナルの形式を「JSON の見出し＋生のバイト列」にして base64 と JSON の文字列化をやめ（形式の版を上げる。読む側は旧形式も読む）、チェックサムを SHA-256 から CRC32C などの安いものにする（壊れの検出だけが目的）。カーネルへは Mac と同じ `writeupload`（分割送信）の経路をほかでも使うか、フレームを 2 進にする。deflate は圧縮の水準 1 にする（Git も `core.looseCompression` で変えられる。5 MiB で 11 → 3 ms）
- **確度**：確定（計測）

#### S-07〜S-09（低）

- **S-07**：`refs.ts:21` の `readPackedRefs` は覚えを持たず、loose の ref が無いたびに packed-refs を全部読む。`readMainHead`（保存のたび）と `getMainCommitLog`（画面の更新のたび）がメインのリポジトリの HEAD をたどるので、`git gc` でブランチの ref が pack に入ると、そのたびに packed-refs（大きなリポジトリでは数千行）を読む。packed-refs の stat（mtime・size）で覚えを持てば足りる
- **S-08**：`getCurrentBranch`（`1030`）は linked worktree（`commondir` があるとき）では毎回 `git rev-parse` を同期で起動する。保存 1 回で約 8 回。共通のディレクトリの `HEAD` は作業ツリーごとの gitdir にあるので、`commondir` があってもファイルから読める
- **S-09**：`useOverlayCheckout()` などで `vscode.workspace.getConfiguration()` を保存 1 回に 5〜6 回呼ぶ。設定の変更（`onDidChangeConfiguration`）のときだけ読み直す変数に持てばよい

### 2.2 保存のあと（0.3 秒後の後片付け・1.5 秒後の共有）

#### A-01（中）timeline.log を毎回全履歴から作る

- **箇所**：`extension.ts:1304`〜（`generateMicroGitFileLog`）、呼び出しは `757`
- **していること**：保存が落ち着くたびに `git log --graph --all --oneline --decorate` を起動して、出力全体を `.microgit/logs/timeline.log` に同期で書く
- **計測**：Git の部分が N=1,000 で 17 ms・N=1 万で 77 ms、出力 44 KB・442 KB
- **なぜ最適でないか**：Git の起動は非同期になった（#67）が、Git の CPU と出力の受け取り・書き込みは履歴に比例し、保存のたびに全部やり直す。#73 で画面は「見えないときは作らない」にしたが、ファイルは誰も見ていなくても作る
- **直し方**：timeline.log はコマンド（Export Logs など）のときだけ作る。保存のたびに要るなら、`--max-count`（直近 200 件など）で切る
- **確度**：確定（計測）

#### A-02（中）保存が落ち着くたびのチェックポイントが重い

- **箇所**：`extension.ts:756`（`checkpointFastCommitters`）、`journal.ts:175`〜`203`
- **していること**：保存の 0.3 秒後に、書き出し待ちを書き出し（`materialize`）、ジャーナルを新しいファイルに切り替え、書いたファイルとそのフォルダを全部確定させ、古いジャーナルを消す
- **計測**（保存 1 回のあとのチェックポイント 1 回、Linux）：同期の `fdatasync` 2 回（ref のファイル。拡張機能ホストで）、非同期の `datasync` 5 回（オブジェクト）、非同期のフォルダの `fsync` 8 回、計 10.6 ms。保存そのものの fsync 1 回と合わせて、**保存 1 回あたり fsync が 16 回**（ADR-0014 の「1 回」は保存の列の中だけの数）
- **なぜ最適でないか**：ジャーナルがあるので、Git のファイルの確定を急ぐ理由は無い（停電してもジャーナルから作り直せる）。それなのに保存が 0.3 秒途切れるたびに確定させ、ジャーナルのファイルも毎回作り直す（新しいファイルの名前の確定にもフォルダの fsync が要る）。ref の 2 回はホストで同期に待つ（CI の Windows で 1 回 5〜30 ms。save-bottleneck §10.4 の「チェックポイントの fsync を非同期にする案」は未着手）
- **直し方**：書き出し（`materialize`。Git から読めるようにするため）と、確定（チェックポイント。ジャーナルを消すため）を分ける。書き出しは今の 0.3 秒のまま、確定は「ジャーナルが 64 件・8 MiB に達したとき」か「1 分ほど保存が無いとき」と終了時だけにする。ref の確定を同期にした理由（Windows の EPERM、`journal.ts:198` のコメント）は残るので、ref は「確定の前に rename の対象になりうるか」を見て、空いている時間にまとめて行う
- **確度**：確定（計測）

#### A-03（低）log_latest.json を保存のたびに書く

- **箇所**：`extension.ts:1841`〜、`758`
- **していること**：メモリのログ（最大 2,000 件）を `JSON.stringify(…, null, 2)` で約 420 KB にして、保存が落ち着くたびに同期で書く
- **計測**：約 2 ms（Linux）
- **直し方**：コマンドと終了時だけにするか、追記の形（JSON Lines）にして新しい分だけ足す
- **確度**：確定（計測）

#### C-02（低）共有で毎回全部の ref を push する

- **箇所**：`shadowStore.ts:287`〜`307`
- **していること**：保存の 1.5 秒後に、`micro-history` と全タグを親へ push する（変わっていないタグも並べる）。親のリポジトリの ref の広告（全 ref の一覧）も毎回受け取る
- **計測**：タグ 20 本で 17 ms、100 本で 30 ms（非同期。Linux）
- **直し方**：最後に共有した値をメモリに持ち、変わった ref だけ送る（親の ref のファイルを直接読んで比べてもよい）。非同期なので優先は低い
- **確度**：確定（計測）

### 2.3 起動・ブランチの切り替え

#### B-01（高）起動のたびに親の refs から取り込む

- **箇所**：`extension.ts:278`（`activate` の `syncBranchPolicy`）→ `848`（`lastKnownBranch` が未設定なので「装着」の分岐）→ `890`（`prepareShadowForBranch(…, true)`）→ `shadowStore.ts:418`（`importFromParentRefs`）
- **していること**：`onStartupFinished` で、`checkpointShadowSync`、`ensureShadowRepoForBranch`（起動後の最初は `git config` 3 回と `rev-parse` を起動）、`recoverJournals`、そして取り込み（親で `rev-parse`、`git fetch`（親 → 隠しリポジトリ）、`for-each-ref`、隠しリポジトリで `rev-parse`、`update-ref -d`、`symbolic-ref`、`checkout -f micro-history`）を**すべて同期で**行う。ブランチを切り替えるたびにも同じ
- **計測**：同期の起動 11 回・60 ms（Linux、タグ 20 本でも 100 本でも同じ。先端は同じで `up-to-date`）。Windows は 1 回 約 50 ms なので約 0.55 秒以上（推定）。保存の 1.5 秒後の共有で親の refs は必ずあるので、2 回目以降の起動では毎回この経路を通る
- **なぜ最適でないか**：ほとんどの起動では、親の `refs/microgit/<ブランチ>/micro-history` と隠しリポジトリの `micro-history` は同じ値（自分が共有したもの）で、取り込むものが無い。それでも fetch と `checkout -f`（隠しリポジトリの作業ツリーを書き直しうる）まで行う。`checkout -f` は index も書くので、速い記録は次の保存で index を読み直す
- **直し方**：(1) まず親と隠しリポジトリの先端を、ファイル（`readRef`）で読んで比べ、同じなら何もしない（Git を起動しない）。(2) 違うときも、取り込みは非同期（`execFile`）にして、終わるまで保存の列を待たせる（`enqueueSave` に積む。save-bottleneck §10.4 の「切替時の取り込みが列を通らない」も同時に直る）。(3) `checkout -f` は先端が動いたときだけ
- **確度**：確定（計測）
- **ついでに見つけた不具合**（性能ではない）：§7 の「タグが取り込まれない」。直すとタグの数だけ `git fetch` と `rev-parse` が増えるので、直すときは refspec 1 本（`+<接頭辞>/tags/*:refs/microgit-remote/tags/*`）の fetch 1 回にまとめること

#### B-02（中）ブランチ切替で、別のドライブだと `.microgit/` を丸ごとコピーする

- **箇所**：`extension.ts:944`〜`955`（`moveDirectory`）、`stashMicroGitArtifacts`・`restoreMicroGitArtifacts`
- **していること**：ブランチを切り替えると、作業ツリーの `.microgit/` を拡張機能の保存先（`storageUri`、Windows では既定で `C:` の AppData の下）へ移し、行き先のブランチの分を戻す。`renameSync` が失敗すると `cpSync`＋`rmSync` で丸ごとコピーする（同期）
- **なぜ最適でないか**：ワークスペースが `D:` などにあると rename は必ず失敗し（別のボリューム）、切り替えのたびに `.microgit/`（隠しリポジトリの作業ツリー＝記録したファイルの写し全部、ログ、Node.js 版なら層とビュー＝履歴×ファイル数）を 2 回コピーする。その間ホストが止まる
- **直し方**：退避先を同じボリュームにする（たとえば `.git/microgit/stash/<ブランチ>`。親の通常のコミットには載らない）。または `.microgit/` の中をブランチごとのフォルダ（`.microgit/<ブランチ>/…`）にして、切り替えではリンクや名前だけを替える。Node.js 版の views はキャッシュなので、退避せず消してもよい（ADR-0001）
- **確度**：経路は確定、どれくらいの利用者が別ドライブかは推測

#### B-03（低）ジャーナルが空でも index の全エントリを確かめる

- **箇所**：`journal.ts:422`（`report.refsAdvanced > 0 || !indexUsable(gitDir)`）、`506`〜
- **していること**：ジャーナルのフォルダがあれば（チェックポイントのあとも、フォルダは残る）、記録が 0 件でも `indexUsable` を呼び、index の全エントリについて loose object の `existsSync`、pack にあるものがあれば `git cat-file --batch-check` を同期で起動する。起動時（`recoverShadowJournals`）と最初の保存（`ensureLoaded`）で 2 回
- **直し方**：記録が 1 件も無かったら（`report.entries === 0`）`indexUsable` を見ない。停電で index が壊れる経路はジャーナルに記録があるときだけ
- **確度**：確定

#### B-04（低）無効のときも保存のたびに確認と画面の更新をする

- **箇所**：`extension.ts:296`〜`306`
- **していること**：無効でも、保存のたびに `syncBranchPolicy`（ブランチの確認 2 回）と `refreshUi`（ステータスバーの更新でブランチの確認、画面が見えていれば内容の作り直し）を行う
- **直し方**：無効なら、ステータスバーの表示は有効・無効の切り替えとブランチの変化（Git 拡張の通知）でだけ更新する。保存のイベントでは何もしない
- **確度**：確定

### 2.4 過去に戻る操作と、同じ中身に戻した保存（rewound）

#### J-02（高）rewound のたびにワークスペース全体を反映する

- **箇所**：`extension.ts:370`〜`376`（`result === 'rewound'` → `applyOverlayCheckout(…, { syncWorkspace: true })`）、カーネル版は `1417`〜`1426`（`collectShadowTrackedFiles` → `kernel.checkout`）、Node.js 版は `1482`〜`1504`
- **していること**：保存した中身が過去のコミットと同じだったとき（Ctrl+Z で戻して保存、手で元に戻したとき）、HEAD をそのコミットへ戻し、ワークスペース全体をそのコミットの姿に合わせる。その中で
  - `collectShadowTrackedFiles`（`overlay.ts:1024`）＝ `git log --all -z --name-only` を**同期で**起動（履歴全体）
  - カーネル版：ゲストの `view` が全ファイルの SHA-256 を計算し（K-02）、ホストはファイルごとに stat・`realpath`・必要なら SHA-256
  - Node.js 版：J-01 の全部
- **計測**：`collectShadowTrackedFiles` だけで N=1,000 で 36 ms、N=1 万で 255 ms（Linux、同期）
- **なぜ最適でないか**：
  - reason=`tree`（保存した結果の tree が過去のコミットの tree と完全に同じ）のときは、記録しているファイルのワークスペースの中身は**すでにそのコミットと同じ**（index＝ワークスペースの記録したファイル）。反映は何も変えない
  - reason=`file`（そのファイルだけが過去の中身と同じ）のときに変わりうるのは、「今の tree」と「戻った先の tree」で違うパスだけ。速い記録はどちらの「パス → blob」も持っている（`flatIndex`・`flatOfCommit`）ので、差分は Git を起動せずに分かる
  - 「記録したことのある全パス」は、速い記録の `fileIndex` のキー（履歴のすべての変更を読んだ索引）にすでにある。毎回 `git log` で集め直す必要が無い
- **直し方**：(1) rewound の結果に reason と「変わるパスの一覧」を載せ、reason=tree なら反映を飛ばす。(2) reason=file なら、差分のパスだけを書く（Node.js 版は層を使わず blob を直接書けばよい。カーネル版も、そのパスの中身は記録が知っている）。(3) `collectShadowTrackedFiles` を速い記録の `fileIndex.keys()`（と index のパス）で置き換える。過去に戻る操作（J-01・K-02）にも効く
- **確度**：確定（計測）。reason=tree で反映が要らないことは、index と作業ツリーの関係から確かめた（未保存の編集は反映の対象外なので影響しない）

#### J-01（高）Node.js 版の過去に戻る操作が、深さの数だけ Git を起動する

- **箇所**：`overlay.ts:291`（`computePath`）、`975`〜`982`（`ensureLayerExists`）、`extension.ts:1482`〜`1484`
- **していること**：目的のコミットから根まで、親を 1 つずつ `git rev-list --parents -n 1 <コミット>` で同期に聞く。そのあと、並びのコミットごとに `ensureLayerExists` が dag.json を丸ごと読む（`readDag`）
- **計測**：`rev-list` 1 段 3.5 ms（Linux。200 段で 0.66〜0.73 秒）。Windows は 1 段 約 50 ms なので、深さ 100 で約 5 秒（文書の「Node.js 版の戻る操作 5.3 秒・履歴 100 回」と合う）、深さ 1,000 で約 50 秒（推定）。dag.json は N=1 万で 2.7 MB・読み書き 21 ms なので、深さ N 回読むと O(N²)
- **直し方**：`git rev-list --first-parent --parents <コミット>` の 1 回で並び全体を取る（非同期で）。速い記録が親を覚えていればそれを使う。`ensureLayerExists` には一度読んだ dag を渡す（N-03 の分割とあわせて）。そもそも、いちばん近い展開済みのビューより先の層だけを確かめればよい
- **確度**：確定（計測）

#### J-03（低）過去に戻る操作の前半の同期の Git

- **箇所**：`extension.ts:1528`〜（`sharedTimeTravel`）
- **していること**：`rev-parse`・`update-ref`・`symbolic-ref`・`tag --points-at` を同期で起動（Windows で約 0.2 秒、推定）。設定で Overlay を切ったときは、変わったファイル（無ければ全ファイル）ごとに `git show` を同期で起動
- **直し方**：ref の読み書きは `fastGit/refs.ts`（速い記録と同じ）で、タグは `firstTagAtHead` で。Overlay なしの経路は `git cat-file --batch` 1 回にまとめる
- **確度**：確定

### 2.5 画面（サイドバー・グラフの Webview）

#### U-01（中）画面の更新のたびに全履歴を読み、全部送り、全部描き直す

- **箇所**：`extension.ts:1886`〜（`getMicroGraphData`）、`ui.ts:169`〜`200`（`viewPayload`・`postToSidebar`・`postToGraph`）、Webview の `render`（`ui.ts:561`、`799`〜`890`）
- **していること**：見えているとき、保存が落ち着くたびに `git log --all --topo-order`（全履歴、本文つき）を起動し、全コミットを解析して、**全件**をサイドバーとグラフの両方に `postMessage` で送る。サイドバーは先頭 30 件しか表示しない。グラフは SVG の子要素を全部消して、コミットごとに 4 要素（線・円・案内線・文字）を作り直す
- **計測**：`git log` が N=1,000 で 11 ms・1 万で 85 ms（非同期）、ホストでの解析 34〜40 ms（同期）、送る量 247 KB・2.5 MB（×2 画面）
- **なぜ最適でないか**：1 回の保存で増えるのは 1 コミットなのに、毎回全部を作り直す。N=1 万でグラフは 4 万要素を毎回作り直し、Webview（画面のプロセス）が固まりうる
- **直し方**：(1) サイドバーへは表示する 30 件だけ送る（区間の絞り込みは拡張機能側で済ませ、件数だけ添える）。(2) 履歴の覚えを持ち、HEAD とタグが変わったら新しいコミットだけ `git log <新しい先端> --not <前の先端たち>` で足す（コミットは書き換わらない）。速い記録が作ったコミットは、記録の結果からそのまま足せる。(3) グラフは見えている範囲だけ描く（仮想スクロール）か、差分だけ足す。最初は直近 500 件などに絞り「もっと見る」を付ける
- **確度**：確定（計測）

#### U-02〜U-04（低）

- **U-02**：`getMicroGraphData` がコミットごとに `toLocaleString`（`extension.ts:1923`）と `parseMainHeadFromMessage`（`mainHead.ts:32`、呼ぶたびに `new RegExp`）を呼ぶ。N=1 万でそれぞれ約 11 ms。正規表現はモジュールの定数に、日付は `Intl.DateTimeFormat` を 1 つ作って使い回すか、Webview 側で表示する分だけ整える
- **U-03**：`retainContextWhenHidden: true`（`extension.ts:269`、`ui.ts:139`）。VS Code の文書は、この指定はメモリを多く使うので、状態を自分で戻せるなら使わないよう勧めている。#73 で「見えたら最新を作り直す」ようにしたので、Webview は `ready` のたびに送り直せば足りる（`ready` の処理はすでにある）
- **U-04**：`update` で `postToSidebar` と `postToGraph` がそれぞれ `viewPayload()`（全件の絞り込み）を計算する。1 回にまとめる

### 2.6 カーネル版（層・VM・agent）

#### K-01（中）写しの層を、同期で、保存の列の中で作る

- **箇所**：`layerFeeder.ts:40`〜`41`（`maxDepth: 32`、`maxLayers: 256`）、`221`（`ensureFromDelta` が深さ 32 で諦める）、`138`（`firstParent` が `rev-list` を同期で）、`64`〜`69`（`catFileBatch` が `spawnSync`）、`extension.ts:1724`〜（`recordCommit` を `await`）
- **していること**：深さが 32 に達した保存（33 回に 1 回）、VM の起動直後の最初の保存（層を 1 枚も知らない）、層が 256 枚を超えたとき（全部捨てる）に、`rev-list`・`ls-tree -r`・`cat-file --batch` を**同期で**起動して全ファイルを読み、VM に送る。保存の列の中なので、その保存の記録の完了（列の次の保存）も待たせる
- **なぜ最適でないか**：写しの層そのものは ADR-0003 で「引き受けること」としている。しかし同期で起動するので、その間ホストが止まる（記録したファイルの総量に比例）。中身は、速い記録が index（パス → blob）として持っていて、隠しリポジトリの作業ツリーにもファイルとしてある
- **直し方**：(1) `tryRunGit`（同期）を非同期の版に替え、`catFileBatch` は `spawn` でストリームで読む。(2) 写しの層の中身は、隠しリポジトリの作業ツリーのファイル（記録した中身そのもの。ADR-0012）から読めば Git を起動しなくてよい。(3) 写しの層は保存の列の外で作り、その保存は Node.js 版に頼らず「層の準備中」として扱う（戻る操作が来たら待つ）。(4) 深さ 32 に達する前に、空き時間に次の写しを用意しておく
- **確度**：確定

#### K-02（中）カーネル版の戻る操作で全部を確かめる

- **箇所**：`extension.ts:1426`、`kernelBackend.ts:190`（`view`）、`guest/agent/overlay.go:707`〜`733`（`dump` が通常ファイルごとに SHA-256）、`boundaryGuard.ts:245`〜（`isInsideWorkspace`）、`391`
- **していること**：(1) `collectShadowTrackedFiles`（J-02）。(2) ゲストが目的の時点のツリーを mount して、全ファイルの SHA-256 を毎回計算して返す。(3) ホストは、記録したことのある全パスと view の全ファイルについて、`isInsideWorkspace` で `realpathSync.native(workspaceRoot)` を毎回、さらに途中の段ごとに `lstat` と `realpath` を行う。stat が覚えと違えばワークスペースのファイルの SHA-256 を計算
- **なぜ最適でないか**：層は凍結されていて変わらないので、ファイルのハッシュは層を作ったときに一度計算すれば足りる。ホストの `realpath` は、同じフォルダについて何度も同じ答えを計算する
- **直し方**：agent が層ごとに「パス → SHA-256」を覚え（commit のときに計算）、view はそれを重ねるだけにする（agent の版を上げる）。ホストは `realRoot` を 1 回だけ求め、途中のフォルダの判定をフォルダごとに覚える。Mac の `readChunk` の直列の往復（K-04）も、戻る操作で効く
- **確度**：確定

#### K-03（低）VM の起動の時機と、起動しっぱなしのメモリ

- **箇所**：`extension.ts:1724`〜（最初の保存で `ensureKernel()` を裏で始め、その保存は Node.js 版の経路）、`launchers.ts:183`（`-m 256`）
- **していること**：VM の起動を待つ間（Windows の QEMU で数秒）の保存は、Node.js 版の層づくり（N-01：同期の Git と、遅らせた書き出しの強制）になる。起動した VM は、使わなくても拡張機能が止まるまで 256 MB（設定 `vereve.kernel.memoryMb`）を持つ
- **直し方**：有効なワークスペースでは、起動後の空き時間に VM を先に起動しておく（最初の保存から使える）。起動を待つ間の保存は Node.js 版の層を作らず、VM が使えるようになってから「写しの層」1 枚で追いつく（記録は Git にある。ADR-0001）。長く保存も戻る操作も無ければ VM を止める（次に要るときに起動）
- **確度**：確定

#### K-04（低）細かい無駄

- `layerFeeder.ts` の `commitRequest` は、送る要求の大きさを測るためだけに `JSON.stringify` し、送るときにもう一度作る
- `kernelBackend.ts:134` の Mac の読み出しは、ファイルごと・24 KiB ごとの往復を直列に待つ。`167` の `readMany` の束（256 件）も直列。往復を重ねる（同時に数件まで投げる）と、Mac で戻る操作が速くなる見込み（agent は 1 本の流れで順に処理するので、ID で対応づければ投げておける）

### 2.7 Node.js 版

Node.js 版は「別のブランチで開発する方針」（save-bottleneck §10.3）だが、Intel Mac・Windows on Arm・名前空間が止められた Linux では今も既定の経路で、カーネル版の起動待ちや失敗のときにも通るので挙げる。

#### N-01（高）保存のたびの層づくりで Git を同期で起動する（既知）

- **箇所**：`extension.ts:1747`（`exportCommitLayer`）、`overlay.ts:940`（ファイルごとの `git cat-file blob` を `execFileSync`）、`flushPendingGitWrites`
- 既知（#66、research-status.md §4 の P2「カーネル版の `ensureFromDelta` と同じ『親からの変化』を使う」、手元の Windows で層づくり 157 ms）。未着手
- **直し方**：記録の結果の `delta`（変わったファイルとその中身）をそのまま層に書く。`delta` が無いとき（rewound のあとなど）も、速い記録の「親の flat と今の flat の差」で変わったパスが分かり、中身は隠しリポジトリの作業ツリーにある。Git を起動せず、遅らせた書き出しも強制しない
- **確度**：確定

#### N-02（高）一度戻ったあとは、保存のたびにビューを丸ごとコピーする（既知）

- **箇所**：`overlay.ts:969`（`exportCommitLayer` → `expandViewAfterExport`）
- 既知（#43。NodeOverlay.md「保存のときにビューを作らない」の「残っているもの」）。過去に戻るとそのコミットのビューができ、次の保存は「親のビューがある」ので親のビューを `copyTreeBytes` で丸ごとコピーして新しいビューを作る。その次の保存も同じで、以後ずっと続く
- **計測**：記録したファイル 500 個のコピーで 31 ms（Linux）。ディスクは「戻ったあとの保存の数 × 全ファイル」で増える
- **直し方**：#41 と同じ考えで、保存のときはビューを作らない（`expandViewAfterExport` を呼ばない）。ビューは戻るときに、いちばん近いビューから層を当てて作る
- **確度**：確定（計測）

#### N-03（中）dag.json を保存のたびに丸ごと読み書きする

- **箇所**：`overlay.ts:953`〜`967`（`exportCommitLayer` の `readDag`・`writeDag`）、`193`〜`195`（整形した JSON）
- **計測**：N=1,000 で 284 KB・2.3 ms、N=1 万で 2.7 MB・20.9 ms（Linux）。保存のたびに増える
- **なぜ最適でないか**：保存で変わるのは節点 1 つと `managedFiles` の数件なのに、全体を読み、解析し、整形して書く。`managedFiles` も毎回並べ替える
- **直し方**：節点は層ごとのメタデータ（すでにある `layers/<hash>.json`）に持たせ、dag.json には `managedFiles` と `current` だけを残す。`managedFiles` は追記のファイルにするか、メモリに持って変わったときだけ書く。整形（`null, 2`）をやめる
- **確度**：確定（計測）

### 2.8 メモリ

#### M-01（高）直近 128 コミット分の全ファイルの一覧を持つ

- **箇所**：`fastMicroCommit.ts:797`（`const flat = this.flatIndex()`）、`835`（`recentFlats.set`）、`363`（`flatIndex`）
- **していること**：新しいコミットを作るたびに、index の全エントリから「パス → `モード blob`」の Map を新しい文字列で作り、`headFlat` と `recentFlats`（最大 128 個）に入れる。目的は、rewound のあとの記録で、戻った先のコミットの中身を Git に聞かずに知るため
- **計測**（Node 22、`--expose-gc` で保持量）：記録したファイル F=500 で 23.5 MB、F=5,000 で 221.9 MB。保存 1 回の Map づくりは F=5,000 で 1.4 ms
- **なぜ最適でないか**：中身はほとんど同じ（1 回の保存で変わるのは 1 パス）なのに、毎回全部を別の文字列で持つ。速い記録はブランチ（隠しリポジトリ）ごとに作られ、捨てられないので、切り替えたブランチの数だけ増える。拡張機能ホストのメモリは、ほかのすべての拡張機能と共有
- **直し方**：変わったパスを「Dir の木」どうしの比較で求める（tree のハッシュが同じフォルダは降りない。`treeHash` の覚えがすでにある）。これで `flatIndex` の O(F) も消える。戻った先の中身は「コミット → tree のハッシュ」だけを覚え、tree のオブジェクト（書き出し待ちならメモリ、なければ loose object）から読む。どうしても flat を持つなら、親との差分だけ持つか、件数を 8 程度にする
- **確度**：確定（計測）

#### M-02（低）捨てない覚え

- `ObjectWriteCache.present`（書いた・あると分かったオブジェクトのハッシュ）は保存のたびに 3〜5 個増え、捨てない（1 万回で数 MB）
- `fastCommitters`（`extension.ts:1191`）は一度触れたブランチの速い記録（index・履歴の索引・M-01）を全部持ち続ける。今のブランチ以外はチェックポイントのあとで捨ててよい
- `watchGitBranchChanges`（`extension.ts:1060`〜`1070`）は、開かれたリポジトリごとにリスナーを `context.subscriptions` に足し、リポジトリが閉じても外さない
- **確度**：確定

### 2.9 利用者のコマンド

#### C-01（高）Publish / Fetch がネットワークの Git を同期で起動する

- **箇所**：`shadowStore.ts:537`（`pushMicrogitRefsToOrigin` の `git push origin refs/microgit/*`）、`568`（`fetchMicrogitRefsFromOrigin` の `git fetch origin …`）、`tryRunParent`（`git config --get remote.origin.url`・`git remote get-url --push origin`）、呼び出しは `extension.ts:520`〜`590`
- **していること**：`execFileSync` で、時間制限（`timeout`）なしに起動する。Fetch はそのあと `importFromParentRefs`（B-01 の同期の Git の列）も続ける
- **なぜ最適でないか**：ネットワークの往復・認証（資格情報の入力待ちを含む）の間、拡張機能ホストが止まり、ほかの拡張機能（補完・診断・保存時の整形など）も止まる。応答が無ければ止まりっぱなしになり、VS Code の「拡張機能ホストが応答しない」になる。全ブランチの `refs/microgit/*` を毎回送る
- **直し方**：`execGitAsync`（`shadowStore.ts` に既にある非同期版、5 分の打ち切りつき）を使い、`vscode.window.withProgress` で進み具合と取り消しを出す。`GIT_TERMINAL_PROMPT=0` を付けて入力待ちで止まらないようにする（VS Code の Git 拡張の資格情報の仕組みを使うなら `askpass` を渡す）。送るのは今のブランチの `refs/microgit/<ブランチ>/*` だけにする
- **確度**：確定

### 2.10 VS Code との関わり

#### X-01（中）作業場所への書き込みが、VS Code のファイル監視と Git 拡張を起こす

- **箇所**：`package.json`（`contributes.configurationDefaults` が無い）
- **していること**：保存のたびに、`.microgit/shadow/…`（記録したファイルの写し）、`.microgit/logs/`（timeline.log・log_latest.json）、Node.js 版は `.microgit/overlay/…`、そして `.git/microgit/repos/<ブランチ>.git/`（オブジェクト・ref・ジャーナル・一時ファイル・ロックファイル）と `.git/refs/microgit/…`（1.5 秒後の共有）に書く
- **なぜ最適でないか（推測を含む）**：VS Code の `files.watcherExclude` の既定は `**/.git/objects/**` などで、`.git/microgit/repos/x.git/objects/**` は `.git` の直下ではないので除外に当たらない（段の名前が `x.git`）。`.microgit/` も除外されない。書き込みのたびにファイル監視のイベントが出て、組み込みの Git 拡張は `.git` の下の変化で状態の取り直し（`git status` の起動）を予約しうる。保存そのものと、1.5 秒後の共有で、1 回の保存につき 2 回取り直させる可能性がある。検索（`search.exclude`）や、ほかの拡張機能のファイル監視も `.microgit/` を見る
- **直し方**：`contributes.configurationDefaults` で `files.watcherExclude` と `search.exclude` に `**/.microgit/**` と `**/.git/microgit/**` を足す（利用者が上書きできる）。効果は、拡張機能ホストのプロファイル（`Developer: Show Running Extensions` と、Git 拡張の出力）で前後を比べて確かめる
- **確度**：推測（除外のパターンに当たらないことは確定、Git 拡張の取り直しの回数は未確認）

#### X-02（低）Windows の rename のやり直しを同期で待つ

- `renameReplaceSync`（`renameRetry.ts:37`）は、Windows で EPERM などのときに `Atomics.wait` で最大 約 0.2 秒、イベントループごと待つ。コメントのとおり意図した設計で、まれ。index・ref の書き込みでしか通らない

---

## 3. 予算との照らし合わせ（保存 1 回、拡張機能ホストを止める時間）

[perceptible-delay.md](./perceptible-delay.md) の予算（目標 16 ms・上限 50 ms）で見ると、残っているものは次のとおり。

| 条件 | 止める時間（Linux の計測 → Windows の見込み） | 予算 | 主な ID |
|---|---|---|---|
| 署名の設定がある利用者の保存 | 63〜290 ms → 0.8〜3 秒 | 上限を超える | S-01 |
| rewound の保存（N=1 万） | 255 ms 以上 → 1 秒以上 | 上限を超える | J-02、K-02 |
| 起動・ブランチ切替 | 60 ms → 0.5 秒以上 | 上限を超える | B-01 |
| Publish / Fetch | ネットワークしだい（秒〜無期限） | 上限を超える | C-01 |
| 起動後の最初の保存（N=1 万） | 304 ms → 同程度 | 上限を超える | S-02 |
| 5 MiB のファイルの保存 | 約 60 ms | 上限を超える | S-06 |
| カーネル版の 33 回に 1 回 | 記録したファイルの総量しだい | 超えうる | K-01 |
| ふつうの保存（カーネル版） | 2〜3 ms → 10〜40 ms（タグが多いとき） | 目標の境目 | S-03、S-05、A-02 |

---

## 4. PR #85（`ccr-2682083e-utk60w`）が持ち込む性能の問題

PR #85 は、エディタを通らない変更（ターミナルの AI・`git pull`・整形ツール）を、保存や戻る操作の前に「ワークスペースとの差」として記録し（`workspaceDrift.ts`）、`.gitignore` の対象を記録しない（`ignorePolicy.ts`）。正しさの直しとして必要だが、次の費用を足す。行番号は `ec91b78`。

| ID | 重大度 | 箇所 | 何が最適でないか | 効く場面 | 確度 |
|---|---|---|---|---|---|
| R-01 | 高 | `extension.ts:385`→`1781`〜`1810`、`workspaceDrift.ts:54`〜`70`、`114`、`fastMicroCommit.ts:672` | 保存のたび（列の中、記録の前）に、記録したことのある全パスを `lstat` し、覚えに無ければ読み込んで SHA-1。index から新しい Map を作り（O(F)）、Overlay を使うときは dag.json を丸ごと読む（Node.js 版は O(N)）。起動後の最初の保存は全ファイルを読んでハッシュする | 保存のたび。F（と N）に比例 | 確定（計測は部品のみ） |
| R-02 | 高 | `extension.ts:1815`、`workspaceDrift.ts:150`、`microCommit.ts:245` | 差を見つけたら Git の CLI（`recordPathsViaGitCli`）で記録する：同期の起動 11〜13 回。そのあと速い記録は知らないコミットを見て、次の保存で履歴の索引を全部作り直し（S-02）、index も読み直す | 差が出るたび（ターミナルの AI を使っていると頻繁） | 確定 |
| R-03 | 中 | `ignorePolicy.ts:21`、`extension.ts:377` | 初めて保存するパスごとに、列の中で `git check-ignore` を同期で起動。`.gitignore` がどこかで変わると覚えを全部捨てる | 新しいファイルの最初の保存（Windows で 1 回 約 50 ms） | 確定 |
| R-04 | 中 | `extension.ts:410`、`1598`、`1854`、`microCommit.ts:284` | rewound と過去に戻るたびに、`checkpointShadowSync`（同期の確定）と `git read-tree` を同期で起動。次の保存で速い記録が index を読み直す | rewound・戻る操作のたび | 確定 |
| R-05 | 中 | `extension.ts:1593`、`collectSyncSkipPaths` | 戻る操作の前に R-01 の確認を全パスで行い、さらに管理している全パスの `check-ignore` を問う。J-02・K-02 の費用に足される | 戻る操作のたび | 確定 |
| R-06 | 低 | `shadowStore.ts`（`ensureMicrogitExcluded`）、`extension.ts:1886` | 起動後の最初の保存で `git rev-parse --git-path` を 1 回同期で起動 | 1 回だけ | 確定 |
| R-07 | 低 | `overlay.ts`（`syncMergeToWorkspace` の覚え、`SYNC_CACHE_RACY_MS = 2000`） | 同期の覚えに「2 秒の猶予」が入り、2 秒以内に続けて戻ると全ファイルの中身を比べ直す（両方を読む） | 戻る操作を素早く繰り返すとき | 確定 |
| R-08 | 低 | `extension.ts:265` | `**/.gitignore` のファイル監視。変化のたびに覚えを全部捨てる | まれ | 確定 |

### 4.1 計測（部品）

- `lstat` 5,000 回：9.0 ms（Linux）。Windows はファイルの属性の取得が遅く、数倍〜10 倍の見込み（推測）。F=5,000 の利用者では保存のたびに予算 16 ms を超えうる
- 500 ファイルの読み込み＋SHA-1：4.0 ms（小さいファイル）。起動後の最初の保存は「記録したことのある全ファイルの総量」に比例
- 速い記録の履歴の索引の作り直し（R-02 の後）：N=1,000 で 57 ms、N=1 万で 304 ms
- CLI の記録 1 回の起動回数：`rev-parse` 2〜3、`symbolic-ref` 1〜2、`add`（100 件ごと）、`write-tree`、`rev-parse HEAD^{tree}`、`commit-tree`、`update-ref`、`symbolic-ref`、`rev-parse <タグ>`、`tag` で 11〜13 回（Linux 約 40 ms、Windows 約 0.6 秒の見込み）

### 4.2 直し方（マージ前に入れたいもの）

1. **R-01**：保存のたびの全走査をやめ、「変わったかもしれないパス」を知らせてもらう形にする。`vscode.workspace.createFileSystemWatcher` で記録したことのあるパスの変更・作成を受けて「汚れた」印を付け（ターミナルの AI・`git pull`・整形ツールの書き込みもファイル監視には届く）、保存と戻る操作の前は印の付いたパスだけを確かめる。起動時と、監視が取りこぼしうるとき（監視の上限・ネットワークドライブ）だけ全走査し、それも空き時間に非同期で分けて行う。dag.json は N-03 のとおり分け、`managedFiles` だけを読む
2. **R-02**：差の記録を速い記録で行う。`FastMicroCommitter` に「複数のパスを 1 コミットで記録し、rewound はしない」入口を足す（index・tree・commit の計算はすでにある）。CLI を使う場合でも、記録のあとで新しいコミットを索引に足す（`commitTree`・`fileIndex`）よう速い記録に知らせ、全部の作り直しを避ける
3. **R-04**：index を戻すのは速い記録の中（メモリの index を目的のコミットの tree から作る）で行い、Git を起動しない。rewound の reason=tree なら index はもう一致しているので何もしない（J-02 と同じ理由）
4. **R-03**：`check-ignore` の起動は列の外で先に（ファイルを開いたとき・起動時にまとめて）。`.gitignore` の変更では、そのフォルダの下の覚えだけを捨てる

---

## 5. 優先して直す順

費用（直す手間）が小さく、効く範囲が広いものから。

| 順 | ID | 何をする | 手間 | 効果 |
|---|---|---|---|---|
| 1 | S-01 | 隠しリポジトリに `commit.gpgsign=false`（と `tag.gpgsign=false`）を書く | 数行 | 署名を設定した利用者の保存が 60〜290 ms → 1〜2 ms（Windows は秒 → ms） |
| 2 | B-01 | 起動・切替の取り込みで、先端が同じならファイルを読むだけで終える。違うときは非同期で列に積む | 小 | 起動・切替の止まり 0.5 秒以上（Windows）→ ほぼ 0 |
| 3 | J-02 | rewound の reason=tree では反映しない。reason=file は差分のパスだけ。`collectShadowTrackedFiles` を速い記録の索引で置き換える | 中 | Ctrl+Z で戻した保存の O(N+F) がほぼ 0。戻る操作（J-01・K-02）も軽くなる |
| 4 | C-01 | Publish / Fetch を非同期・打ち切りつき・進み具合つきにする | 小 | コマンドで VS Code 全体が固まらない |
| 5 | R-01・R-02・R-04 | PR #85 をマージする前に、全走査をファイル監視に、CLI の記録を速い記録に置き換える | 中 | PR #85 の保存のたびの O(F) と、差の記録のたびの O(N) を防ぐ |
| 6 | M-01 | `recentFlats` をやめ、変わったパスを Dir の木の比較で求める | 中 | メモリ 23〜222 MB（ブランチごと）を数 KB に。保存の O(F) も消える |
| 7 | U-01・U-02・U-04 | サイドバーへは 30 件だけ送る。履歴は差分で足す。グラフは範囲を絞る | 小〜中 | 画面が見えているときの O(N) を O(1) に |
| 8 | A-01・A-03 | timeline.log と log_latest.json はコマンドのときだけ作る（または件数で切る） | 小 | 保存のたびの O(N) の Git と書き込みが消える |
| 9 | A-02・S-03 | 確定（チェックポイント）を書き出しから分けて間隔を延ばす。ジャーナルの確定を非同期に（save-bottleneck §9 案 A） | 中 | 保存 1 回の fsync 16 回 → 数回、遅いディスクでの止まりが消える |
| 10 | S-02 | 履歴の索引を起動後の空き時間に非同期で作る。差分で足す | 中 | 最初の保存の 0.3 秒（N=1 万）が消える |
| 11 | N-02・J-01・N-01・N-03 | Node.js 版：保存でビューを作らない、`rev-list` を 1 回に、層を記録の差から作る、dag.json を分ける | 中 | Node.js 版の保存 157 ms（Windows）と戻る操作 5 秒以上を大きく削る |
| 12 | K-01・K-02 | 写しの層を非同期・列の外で、作業ツリーから作る。agent が層ごとにハッシュを覚える（agent の版を上げる） | 中〜大 | カーネル版の 33 回に 1 回の止まりと、戻る操作の全ハッシュを削る |
| 13 | S-05・S-06 | 保存 1 回の確認を 1 回に。中身の変換を減らす（ジャーナルの 2 進化は形式の版を上げる） | 中 | Windows・タグの多い利用者・大きいファイルで効く |
| 14 | X-01 | `configurationDefaults` で `files.watcherExclude`・`search.exclude` に作業場所を足す | 数行 | ファイル監視・Git 拡張の取り直しを減らす（要計測） |
| 15 | B-02 | 退避先を同じボリュームにする | 小 | 別ドライブのワークスペースでのブランチ切替のコピーが消える |
| 16 | 残りの低 | K-03・K-04・J-03・B-03・B-04・S-07〜S-09・C-02・M-02・U-03 | 小 | 細かい |

1〜4 はどれも小さな変更で、ふつうの使い方の「気づく」止まりを消せる。5 は PR #85 のレビューの指摘として出すのがよい。

---

## 6. 計測の方法

### 6.1 環境

- Linux のコンテナ（x64、Intel Xeon 2.1 GHz）、Node.js 22.23.5、Git 2.43.0、ディスクはコンテナの overlay（fsync は速い）
- `npm ci` と `tsc` は、リポジトリの作業ツリーとは別の写し（`git archive HEAD` を展開したもの）で行った（同じ時間に別の作業が作業ツリーで `npm ci` を走らせていたため）
- 既定では `GIT_CONFIG_GLOBAL=/dev/null` で利用者の Git の設定を外した。S-01 だけは、この環境のグローバル設定（`commit.gpgsign=true`）のままで再現を確かめた
- Windows の値は測っていない。「同期の Git の起動 1 回 約 50 ms」（#67、save-bottleneck §10.1）を掛けた見積もりで、本文では「推定」「見込み」と書いた

### 6.2 使ったもの

| 計測 | 方法 |
|---|---|
| S-01 の CLI 版と速い記録 | 既存の `node scripts/bench-micro-commit.mjs --impls cli,fast --saves 1000 --checkpoints 10,100,300,1000 --files 200`（`GIT_CONFIG_GLOBAL=/dev/null`）。グローバル設定のままでは `fast` が `FastPathUnsupported: commit.gpgSign` で止まることも確かめた |
| 合成の隠しリポジトリ | `git fast-import` で、ファイル 500・コミット 1,000 と 1 万・タグ 20 と 100 のリポジトリを作った（初回に全ファイル、以後 1 コミット 1 ファイル、本文に `Main-Head:` の行） |
| U-01・U-02・A-01・J-02・S-02 | 合成のリポジトリで、拡張機能と同じ引数の `git log` を起動して時間を測り、`getMicroGraphData` と同じ解析をした。最初の記録は `FastMicroCommitter.record` を新しいプロセスで 1 回 |
| J-01 | `git rev-list --parents -n 1` を 200 段たどる時間 |
| N-03 | 節点 N 個の dag.json を `writeDag` で作り、`readDag`＋節点 1 つ＋`writeDag` の中央値 |
| N-02 | `copyTreeBytes` でファイル 500 個のフォルダをコピーする時間 |
| B-01・C-02 | 親のリポジトリに `ensureShadowRepoForBranch` で隠しリポジトリを作り、合成の履歴を入れて `publishToParentRefs` で共有したあと、新しいプロセス（`ensured` が空＝起動と同じ）で `importFromParentRefs` を測った。`child_process.execFileSync` の呼び出しを数えた |
| A-02 | 速い記録で 1 回保存したあとの `checkpoint()` 1 回について、`fs.fdatasyncSync`・`fs.fsyncSync` と `FileHandle` の `sync`・`datasync` の呼び出しを数えた |
| S-06 | 5 MiB のファイルで、保存の流れと同じ順に各処理の時間を測った（`serializeEntry` は `out/fastGit/journal.js` のもの） |
| M-01 | `--expose-gc` で、パス 500 と 5,000 件の Map を 128 個持ったときの `heapUsed` の増え |
| S-05 | タグ 100 本の隠しリポジトリで `firstTagAtHead` の中央値 |
| PR #85 | 部品だけ：`lstat` 5,000 回、500 ファイルの読み込み＋SHA-1。拡張機能の中での通し計測はしていない |

計測のスクリプトはリポジトリに入れていない（使い捨て）。上の表の手順で作り直せる。

### 6.3 主な値（Linux）

| 項目 | N=1,000 | N=1 万 |
|---|---|---|
| 同期の Git の起動 1 回 | 3.2 ms | ― |
| 画面の `git log`（非同期）／解析（同期）／送る量 | 11 ms／40 ms／247 KB | 85 ms／34 ms／2.5 MB |
| `toLocaleString` ／ `parseMainHeadFromMessage`（全件） | 1.2 ms／1.7 ms | 11.2 ms／11.0 ms |
| timeline.log の `git log --graph` ／出力 | 17 ms／44 KB | 77 ms／442 KB |
| `collectShadowTrackedFiles`（同期） | 36 ms | 255 ms |
| 履歴の索引の `git log --raw`（同期）／最初の記録 | 32 ms／57 ms | 249 ms／304 ms |
| `rev-list -n 1` を 200 段 | 730 ms | 664 ms |
| dag.json の読み書き／大きさ | 2.3 ms／284 KB | 20.9 ms／2.7 MB |

| 項目 | 値 |
|---|---|
| 起動時の `importFromParentRefs`（タグ 20・100） | 同期の起動 11 回、60〜63 ms |
| 共有（タグ 20・100、非同期） | 17〜30 ms |
| チェックポイント 1 回（保存 1 回分） | 10.6 ms、fsync：同期 2・非同期 13（保存の中の 1 回と合わせて 16） |
| log_latest.json の書き出し（2,000 件） | 2.05 ms、419 KB |
| `firstTagAtHead`（タグ 100） | 0.66 ms |
| `recentFlats` 128 個 | F=500：23.5 MB、F=5,000：221.9 MB |
| ファイル 500 個のビューのコピー | 31 ms |
| 5 MiB の保存の各処理 | ジャーナル 24.9・カーネルの base64＋JSON 17.4・deflate 11.1・SHA-1 3.9＋4.3・読み込み 1.0＋2.3・書き込み 1.6（ms） |

---

## 7. 範囲の外で見つけたこと（性能ではない）

- **親の refs からの取り込みで、タグが取り込まれない**（`shadowStore.ts:443`）。`for-each-ref --format=%(refname:strip=3) refs/microgit/<ブランチ>/tags` の出力は `tags/mb-1` の形（`refs`・`microgit`・`<ブランチ>` の 3 段を落とすので `tags/` が残る）で、次の行の `/^mb-\d+$/` に一致しない。そのため `incomingTags` は常に空で、ほかの PC の `mb-*` タグ（分岐）は取り込まれない。合成のリポジトリで出力を確かめた（確定）。`strip=4` にすれば一致するが、B-01 の注意のとおり、タグごとの `fetch` と `rev-parse` を 1 回の fetch にまとめてから直すこと
- **linked worktree（`git worktree`）では隠しリポジトリの置き場が作れない見込み**：`bareGitDirPath` は `<作業ツリー>/.git/microgit/repos/…` で、worktree の `.git` はファイルなので `mkdirSync` が失敗する（経路を読んだだけ。推測）。S-08 の性能の問題はこのため実害が小さい

## 8. 確かめていないこと

- Windows・macOS での値（すべて推定）。特に S-05 のタグのファイルの読み込み、R-01 の `lstat`、X-01 のファイル監視と Git 拡張の取り直しは、Windows で測る必要がある
- 拡張機能ホストの中での通し計測（VS Code を起動した計測。`MICROGIT_TEST_SAVE_BENCH`）はしていない。research-status.md §4 の P1「保存 1 回のあいだに拡張機能ホストが止まった最長の時間を測るテスト」があれば、S-05・S-06・R-01 を合否で見られる
- カーネル版（VM・agent）は動かしていない。K-01・K-02 はコードを読んだもの
- Webview の描画の時間（U-01 のグラフの 4 万要素）は測っていない
- PR #85 は部品だけ測った。通しの値は、PR のブランチで save bench を回して確かめる
