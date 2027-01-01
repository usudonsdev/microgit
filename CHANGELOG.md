# Change Log

All notable changes to the "verEve" extension (formerly "MicroGit") will be documented in this file.

> 5.2.0 以前の記述は、書いた時点の名称（MicroGit）・コマンド ID・設定キーのまま残している。
>
> 版の決まり（いつ・どれを上げるか、タグ）は [docs/versioning.md](docs/versioning.md)。各版にはタグ `v<版>` がある（4.0.0 以前と 5.1.3 は 2026-11-27 にさかのぼって付けた）。ゲストのサーバー（`microgit-agent`）の変更履歴は [guest/agent/CHANGELOG.md](guest/agent/CHANGELOG.md)。

## [6.0.0] - 未公開（2026-10-26 に実装。リリース作業と公開はまだ）

**名前を MicroGit から verEve（versioning everything の略）に改めた。** 拡張 ID は変更できないため新しい拡張（`usudonsdev.vereve`）として出し直す。破壊的変更を含むのでメジャー版。経緯・影響範囲・据え置いたもの・未決は [docs/rename-vereve.md](docs/rename-vereve.md)、判断の理由は [docs/design-policy.md](docs/design-policy.md) §2.5。

### Changed（破壊的）
- **拡張 ID** `usudonsdev.microgit` → `usudonsdev.vereve`、表示名 MicroGit → verEve。ビューコンテナ `vereve`、ビュー `vereve.sidebar`、アイコン `media/vereve.svg`
- **コマンド ID** `microgit.*` → `vereve.*`（10 個すべて。`vereve.publishMicroHistory` などの機能名は変えない）。`keybindings.json` に旧 ID があれば手で直す
- **設定キー** `microgit.*` → `vereve.*`（8 個。`vereve.kernel.qemuPath` など）。旧キーからは次の「Added」の引き継ぎで移る
- 画面の文言・通知・出力チャンネル（verEve Output）・ステータスバー（`verEve: ON / OFF`）の名称を verEve に
- 有効 / 無効の状態（workspaceState）は、拡張機能ごとの保存領域が別になるため引き継がれない。フォルダごとにもう一度オンにする

### Changed
- **履歴の図を、ブランチの図と差分を並べた画面に作り直した**（2026-12-29）。左は新しい順の保存（ブランチごとの列と色、ファイルの種類、要約、日ごとの区切り、ブランチでの絞り込み、ファイル名での検索）、右は選んだ保存の差分。**点を押しただけでは過去へ戻らなくなった**（戻すのは「この時点に戻す」ボタン）。サイドバーの「差分」ボタンもこの画面を開く
- **差分の見せ方を、そのファイルを使う人の見え方に寄せた**（2026-12-29）。Excel・CSV は行と列の見出しがある表、Word は紙面と表、PowerPoint は前後のスライドの絵、画像は前後を重ねてつまみで比べる、テキストは行の差分。「重ねて・前・後」を切り替えられる。番地つきの一覧は下に畳んだ
- **巻き戻し・ジャンプで、未保存の編集があるファイルを書き換えない**（診断 S-15 の続き。設計方針 §2.1.1 の B）。以前は、ディスクを書き換えたうえでエディタを読み直さないだけだったため、保存すると巻き戻しの結果が消えた。除外したファイルは通知と verEve Output で知らせる。保存すると、その内容が新しい記録になる
- **README・ストアの説明文・設定の説明の、プラットフォームごとの説明を書き直した**（Linux は `unshare -Urm` でホストのカーネルの OverlayFS を使い VM なし、Windows x64 は同梱の QEMU で Linux VM（WHPX が無ければ TCG）、Apple silicon Mac は Virtualization.framework で Linux VM、それ以外は Node.js 版。Node.js 版に切り替わる条件と理由、計測値の測り方、方式の確かめ方と選び方）。`package.json` の `description` を、何をする拡張かが一文で分かる文にした。動作は変えていない
- **`vereve.kernel.qemuPath` と `vereve.diff.ffmpegPath` は、利用者の設定でだけ決められるようにした**（`"scope": "machine"`）。開いたフォルダの `.vscode/settings.json` から任意の実行ファイルを指せないようにするため。ワークスペースの設定に書いていた場合は、利用者の設定（ユーザー設定）に書き直す
- 過去へ戻るとき、ほかのアプリが使用中で読めないファイルは書き換えず、そのまま残して知らせる。1 つ読めないだけで、ほかのファイルの記録の無い変更の確認をやめていたのも直した。サブモジュールのあるリポジトリで、無視の対象（`.env` など）を見分けられないことがあったのを直した
- **無視の対象のフォルダにある追跡中のファイル（`git add -f` した `dist/app.js` など）の、エディタを通らない変更が、過去へ戻ったときに失われることがあったのを直した**

### Performance
- **Node.js 版でファイルを写すとき、Linux でファイルシステムが対応していれば、中身を写さずにクローン（reflink）で済ませるよう明示した**（`fs.constants.COPYFILE_FICLONE`。新しい `cloneOrCopyFile`。過去のビューづくり・merge への層の重ね合わせ・ハードリンクできないときの複写・作業ツリーへの書き戻し）。実際の効果は小さい：btrfs では通常の複写（`copy_file_range`）がもともとクローンになっていた（実測）。macOS と Windows では libuv がこのフラグを使わないので変わらない。結果はどの環境でもふつうの複写と同じ。経緯は [docs/translayfs-evaluation.md](docs/translayfs-evaluation.md)

### Added
- **履歴の図の「この版のコピーを保存…」**（2026-12-29）：フォルダを戻さずに、選んだ保存（または 1 つ前の保存）の版のファイルだけを別の名前で取り出す
- **構造を理解した差分（試験的）**：コマンド `verEve: Show Structured Diff` とサイドバーの「差分」ボタン。保存とその 1 つ前の保存のあいだで、xlsx（セル・式・式の結果だけ・書式・行列の挿入削除・シート・結合セル・条件付き書式・入力規則・リンク・コメント・グラフ・名前の定義など）、CSV、docx（段落・語の単位・書式だけ・表のセルの場所・変更履歴の人）、pptx（スライド・図形・図形の書式・ノート・画像の差し替え）、画像（変わった範囲と差の画像）、動画（差し替え・追加・削除の区間と音声。ffmpeg が必要）の変更を表示する。計算は別プロセスで、時間とメモリの上限つき、結果は `.microgit/diff-cache/` にキャッシュ。サイドバーの履歴に差分の要約も出す（`vereve.diff.summaryInHistory`）。設定 `vereve.diff.ffmpegPath`・`vereve.diff.timeoutSeconds`（[docs/structured-diff-implementation.md](docs/structured-diff-implementation.md)）
- **VS Code の外で保存されたファイルの記録（試験的、既定はオフ）**：設定 `vereve.externalSaves.enabled` で、ワークスペースのファイルを監視し、Excel・画像や動画の編集ソフト・外部のツールが保存したファイルも記録する。書き終わり（大きさと更新時刻が 1 秒変わらない）を待ち、一時ファイル・ロックファイル、`.gitignore` で無視されるファイル、メインの HEAD と同じ中身（`git checkout` などの書き換え）、過去に戻る操作が書いたファイル、エディタの保存との二重は記録しない。`vereve.externalSaves.maxFileSizeMb`（既定 100）を超えるファイルも記録しない。xlsx のセル差分など構造を理解した差分の第 0 段階（[docs/external-saves.md](docs/external-saves.md)、[docs/structured-diff.md](docs/structured-diff.md)）
- **ストアのページ（Marketplace・Open VSX）向けの掲載情報**（2026-12-19）：ストア用のアイコン `media/vereve.png`（256×256。元は `assets/vereve-icon.svg`）、英語を先にした短い説明、検索用の `keywords`（`local history` など 12 個）、ストアの説明文（`README-marketplace.md`）の英語版（日本語の説明の前に置いた）。表示名を `verEve — Local History on every save` にした（検索語を後ろに足した。設定の見出しやコマンドの接頭辞は `verEve` のまま）。拡張機能の動きは変わらない。理由は [docs/release.md](docs/release.md) §10
- **旧設定の引き継ぎ**：初回の起動で、旧 `microgit.*` の設定（グローバル・ワークスペース）を、同じ範囲の未設定の `vereve.*` へコピーし、一度だけ知らせる。旧キーは消さず、新キーの既存の値は上書きしない
- **旧 MicroGit との共存対策**：旧 `usudonsdev.microgit` が有効だと、同じ shadow リポジトリへ二重に記録して競合するため、verEve は記録を始めず「旧 MicroGit が有効です。旧拡張を無効化またはアンインストールしてから再読み込みしてください」と警告する
- `package.json` の contributes と、コード中のコマンド・設定・ビューの文字列が一致することを確かめる単体テスト

### Security（5.2.0 のあとに入れて未公開だった分）
- Webview（サイドバーとグラフ）に Content-Security-Policy（nonce 方式）を付けた。
- 「Publish Micro History」は、origin へ送る前に確認ダイアログ（origin の URL と、全ブランチの `refs/microgit/*` を送ること）を出すようにした。

### Fixed（総合レビュー 2026-12 の 5.12。データが消える 3 件）
- 外の保存の記録が有効なとき、別のアプリが書き出している最中のファイルを、過去へ戻る操作が書き換えることがあったのを直した（2027-01-01。変更の通知が遅れる macOS・Windows の CI で見つかった）
- 差分の計算が、版の中身の書き出しで固まることがあったのを直した（2026-12-29。ファイルがプロセスより先に閉じると待ち続けていた。CI で見つかった）
- **エディタを通らない変更（ターミナルの AI エージェント・`git pull`・整形ツール）が消えないようにした**（Blocker）。以前は、そのあと別のファイルを以前と同じ中身に戻して保存すると、HEAD が過去へ戻り、ワークスペースの全ファイルが過去の中身で書き直されて、その変更が履歴のどこにも無いまま消えた。保存を記録する前と、過去へ戻る前に、記録と中身が違うファイルを先に 1 つの記録（`micro: recorded changes made outside the editor …`）として残す。記録できないときは、その保存の記録・ジャンプをやめて知らせる。設計方針 §2.1.2
- **過去へ戻ったあとの保存が、戻る前の他のファイルの中身を記録していた**のを直した（High）。戻るときに隠しリポジトリの index も戻った先に合わせる（同じ中身に戻した保存で、Overlay がワークスペースを書き直したときも）
- **同じ時点へ 2 回戻ると、そのあいだに同じバイト数で書き換えたファイルが戻らなかった**のを直した（High。Node.js 版の同期のキャッシュが、ワークスペース側の大きさしか見ていなかった）

### Fixed（総合レビュー 2026-12 の 5.12。git worktree・サブモジュール）
- **git worktree の作業ツリーとサブモジュールで、保存のたびに記録が失敗していたのを直した。** 隠しリポジトリの実体の置き場を `<フォルダ>/.git/microgit/repos/` と決め打ちしていたため、`.git` がファイル（gitfile）だと置き場が作れなかった。置き場は `git rev-parse --git-common-dir` と同じ場所（ふつうのリポジトリでは今までどおり `.git/microgit/repos/`、worktree では本体の `.git/microgit/repos/`、サブモジュールでは `.git/modules/<名前>/microgit/repos/`）にし、親への共有・取り込みもそこへ送るようにした。同じブランチの履歴は worktree の間で 1 つを共有し、worktree を消しても残る。理由は [docs/design-policy.md](docs/design-policy.md) §2.6
- 隠しリポジトリの作業ツリーの設定（`core.worktree`）が、もう無いフォルダ（消した worktree・移動したリポジトリの元の場所）を指していると、指し直せずに記録が止まっていたのを直した

### Changed（総合レビュー 2026-12 の 5.12）
- **親リポジトリの無視の対象（`.gitignore` など。`.env` など）を、既定で記録しない。** 以前は記録し、`Publish Micro History` で origin へ送っていた。過去へ戻るときも、そのファイルは書き換えない。新しい設定 `vereve.recordIgnoredFiles`（既定 false）を true にすると前と同じく記録する。README に、記録したものが Publish で origin に載ることを書いた。設計方針 §2.4.1
- **`.microgit/` を親リポジトリの `info/exclude` に自動で足す**（`git add -A` で普段のコミットに混ざらないように。git worktree では共通の Git ディレクトリの下の `info/exclude`）。設計方針 §2.4

### その他
- VSIX に `drive-web/`（Drive 版の Web のページ。別の部品で、版と変更履歴は [drive-web/CHANGELOG.md](drive-web/CHANGELOG.md)）を入れないよう `.vscodeignore` に足した

### 変えていないもの（互換のため旧名のまま）
- 履歴の ref の名前空間 `refs/microgit/*`（とその一時 ref `refs/microgit-remote/*`）、保存場所 `.microgit/`・`.git/microgit/repos/`・`microgit-journal`、同梱の部品のファイル名（`microgit-agent`、`microgit-vm`、ゲストイメージ）、コミットの作者名。既存の履歴を読めなくしないため、また Mac で実機のビルドと検証ができないため

## [5.2.0] - 2026-10-14

5.1.2（ストアの説明文の書き直し）は 2026-10-12 に公開済み。5.1.3（テストの修正。拡張機能の動きは変わらない）はストアに出さず、この版にまとめた。

### Changed
- **保存のあとで、拡張機能が止まる時間をなくした**（#72、#73）。保存のたびに、0.3 秒後の後片付け（画面の更新と履歴のログ）で約 260 ms、1.5 秒後の親のリポジトリへの共有で約 520 ms、拡張機能のプロセスが止まっていた（手元の Windows）。Git を非同期で起動するようにし、共有はタグをまとめて 1 回で送り、画面は見えているときだけ作るようにした。手元の Windows で止まりが 240 → 17 ms と 528 → 16 ms になった（50 ms を超えた保存は 20/20 → 0/20）。親にできる refs は前と同じ
- **保存のたびのステータスバーの一時メッセージ（「[MicroGit] 記録 …」）を、既定で出さないようにした。** 保存のときに記録されていることに気づかない、という基準のため。以前のように出したいときは、設定 `microgit.showSaveStatus` を `true` にする（#68）
- **ストアの説明文を、初めての人にも分かるように書き直した**（5.1.2 で公開済み）。 何ができるか、普段の Git とは別に残ること、始め方、戻り方、困ったときの対処だけにした。仕組みの説明は [MicroGit の仕組み](docs/how-microgit-works.md) に分けた。GitHub の README は、これまでどおり詳しい解説のまま（ストアの説明文は `README-marketplace.md` から作る）

### Fixed
- 拡張機能テストの保存の計測が、テスト自身の待ちを含んでいたのを直した（#61）。テストが保存の直後に Git を同期で起動していたので、そのあいだ MicroGit が止まり、層づくりが遅く測られていた。内部コマンド `microgit.internal.lastSave` を足し、テストは保存の最中に Git を起動しない

## [5.1.3] - 2026-10-10

### Fixed
- **拡張機能テストの保存の計測が、テスト自身の待ちを含んでいたのを直した**（#61）。テストは拡張機能と同じプロセスで動くのに、保存の直後に Git を同期で起動して記録を確かめていたので、そのあいだ（Windows で 30〜40 ms）MicroGit が止まり、層づくりが遅く測られていた。テストは保存の最中に Git を起動せず、内部コマンド `microgit.internal.lastSave`（処理を終えた保存の数と最後のコミット）で待つ
- 拡張機能の動きは変えていない（内部コマンドを 1 つ足しただけ）

## [5.1.2] - 2026-10-09

### Changed
- **ストアの説明文を、初めての人にも分かるように書き直した**（5.1.2 で公開済み）。 何ができるか、普段の Git とは別に残ること、始め方、戻り方、困ったときの対処だけにした。仕組みの説明は [MicroGit の仕組み](docs/how-microgit-works.md) に分けた。GitHub の README は、これまでどおり詳しい解説のまま（ストアの説明文は `README-marketplace.md` から作る）
- 拡張機能の動きは変えていない

## [5.1.1] - 2026-10-07

### Changed
- ワークスペースに出る生成物を `.microgit/` の1フォルダにまとめた。中は `shadow`・`logs`・`overlay`。以前の `.microgit_shadow`・`.microgit_logs`・`.microgit_overlay` は、起動時に新しい場所へ移す

## [5.1.0] - 2026-10-03

### Changed
- **保存の記録で、Git の形式のファイルを保存が落ち着いてから書き出すようにした**（#49、ADR-0015）。保存のときはジャーナルに書いて確定させるだけにし、オブジェクト・index・ref は、保存が 0.3 秒落ち着いたときか、隠しリポジトリを読む処理の直前にまとめて書く。手元の Windows で、保存 1 回の記録が普通の Git の `git add` → `git commit` の 0.090 秒に対して 0.010 秒（停電対策の設定をそろえて比較）
- 同じ中身に戻した保存の次の記録で、戻った先のコミットの中身を Git に読ませないようにした（最近作ったコミット 128 個の中身を覚えておく）
- `MicroGit: Overlay Status` に、書き出しの回数（`materialized=<回数>/<保存の数>saves`）と、ほかの処理の書き換えを残した回数（`externalWins`）を表示

## [5.0.0] - 2026-10-02

### Added
- **プラットフォーム別の VSIX**（#19）。Windows x64 用には同梱の QEMU と最小の Linux、Linux x64 / arm64 用には agent、Apple silicon Mac 用には `microgit-vm` と arm64 の最小 Linux が入る。それ以外（Intel Mac、Windows on Arm など）には Node.js 版だけの universal が配られる
- `THIRD_PARTY_NOTICES.md`：同梱している第三者のソフトウェア（Linux カーネル、QEMU、SeaBIOS、GLib などの DLL、Go のランタイム）とライセンス、ソースの置き場所
- 同梱の agent に実行ビットが無ければ、起動の前に付ける（付けられなければ Node.js 版で動く）
- **保存の記録を、Git のコマンドを起動せずに拡張機能の中で書く**（#32、設定 `microgit.fastMicroCommit`、既定で有効）。Git の保存形式はそのままで、ふつうの Git で履歴を読める。使えない設定のリポジトリ（sha256、reftable、コミットの署名など）では自動で Git のコマンドを使う
- `MicroGit: Overlay Status` に、保存 1 回の処理の段階ごとの時間（直近 200 回の p50・p95）と、記録に使ったもの（fast / git）を表示（#32、#37）

### Fixed
- ファイルを同じ名前のディレクトリに置き換えた時点（またはその逆）へ過去に戻ると、ワークスペースへの反映が例外で止まる不具合を修正（N-7。反映の順番を「消す → 書く」にした）
- 日本語など ASCII 以外の名前のファイルが、Git の既定設定（`core.quotepath=true`）の環境で Overlay のレイヤに入らず、過去に戻っても中身が復元されない不具合を修正（#21 の N-6）
- ファイルを同じ名前のディレクトリに置き換えて保存すると、レイヤの書き出しが例外で止まり、壊れたファイルが残る不具合を修正（N-3）
- ディレクトリを同じ名前のファイルに置き換えると、保存時・過去に戻る時に例外になる不具合を修正（N-4）
- `.wh.` で始まる名前のファイルが Overlay のビューから消える不具合を修正（N-5）
- 1 MiB を超えるファイルが Overlay のレイヤに入らない不具合を修正（`git show` の出力が execFileSync の既定の上限を超えていた）
- **Windows で過去に戻ると、CRLF のファイルが LF に変わる不具合を修正**（ADR-0012）。Windows 版 Git の既定（`core.autocrlf=true`）でマイクロ履歴に LF で記録されていた。マイクロ履歴は保存した中身をそのまま記録するようにした。この変更より前の記録は LF のまま
- **保存の記録が、履歴が長くなるほど遅くなる不具合を修正**（#32）。保存のたびに履歴全体を読み、過去のコミットごとに Git を起動していた（Windows で履歴 1,000 回のとき 1 回 2.4 秒）

### Added
- **カーネルの OverlayFS を使う Overlay バックエンド**（#14、docs/kernel-backend.md）。Linux は仮想マシンなし（`unshare -Urm`、カーネル 5.11 以降）、Windows は同梱の QEMU と最小の Linux、Apple silicon Mac は Virtualization.framework。使えない環境では自動で Node.js 版に切り替わる。過去に戻る操作が Linux で約 6 倍、Windows で約 8 倍速い（中央値、ファイル 200 の合成の履歴）
- macOS の virtio-console で約64 KiBを超えるJSON 1行が停止する実機挙動に対応。中身は24 KiBずつ `stage` / `readChunk`、多数のパスは`stageOp`に分け、3 MiBと700ファイルを含む15シナリオ・126回の過去移動、VS Code内の保存・復元を確認
- 設定 `microgit.overlayBackend`（`auto` が既定 / `kernel` / `nodejs`）、`microgit.kernel.qemuPath`・`microgit.kernel.accel`・`microgit.kernel.memoryMb`
- `MicroGit: Overlay Status` に、使っているバックエンド、起動にかかった時間、層の数、最後に戻ったときの時間の内訳を表示
- 設定 `microgit.durability`（`power` が既定）。マイクロ履歴の Git のオブジェクトと ref を fsync し、電源断や OS の異常終了でも記録済みの履歴を失わないようにする。`process` で従来どおり（Git の既定）に戻せる（#11、docs/adr/0002-durability.md）

### Changed
- **既定の永続性（`microgit.durability=power`）での記録を、fsync 1 回で確定させる**（#38、ADR-0014）。保存 1 回の記録をジャーナル（`<shadow の Git のディレクトリ>/microgit-journal/`）に追記して fsync し、Git のファイルは確定を待たずに書く。停電などのあとは、次に shadow を開いたときにジャーナルから作り直す。保存 1 回の fsync は 7 → 1 回。記録は CI の Windows で 70.4 → 20.6 ms、macOS で 19.0 → 12.3 ms、Ubuntu で約半分
- **保存 1 回の処理を短くした**（#37、#41）。画面の更新とログは保存が落ち着いてから 1 回だけ行う。カーネル版の層は、記録で分かっている変化から Git を起動せずに作る。Node.js 版は、保存のたびに過去の姿のビューを作り直さない。保存 1 回の処理全体は、手元の Windows（カーネル版）で 405 → 57 ms、Linux（カーネル版）で 12〜17 ms、Node.js 版で 512 → 18 ms（Ubuntu）
- Overlay のレイヤ形式を v2 にした。whiteout を層の中の `.wh.*` ファイルではなく、層の外のメタデータ（`layers/<hash>.json`）に持つ。古い形式のキャッシュ（`.microgit_overlay/layers`・`views`・`write`）は初回に自動で捨てて作り直す。履歴（shadow の Git）は変わらない

- `MicroGit: Fetch Micro History` が、ローカルの未 publish なマイクロ履歴を警告なしに上書き消去しうる欠陥を修正
- `importFromParentRefs` は incoming を一時 ref で受けてから祖先判定し、fast-forward のときだけ tip を前進。発散時は tip に触れず新規 `mb-N` タグとして分岐追加するのみ（マージはしない方針、`docs/design-policy.md` §4.1）

## [4.0.0] - 2026-07-26

### Added
- マイクロコミットに `Main-Head: <sha>` trailer（保存時点のメイン HEAD）
- コントロールパネル／グラフの **メインコミット区間フィルタ**（例: `A → B` / `B → いまの作業`）
- フィルタなし（すべて）でブランチ全体を表示（AI / PR レビュー向けの一本表示と両立）

### Changed
- グラフ log 取得を body 対応（NUL 区切り）にし、Main-Head を UI に渡す

### Notes
- 既存マイクロコミットに trailer が無いものは「未分類」区間に表示
- メインの amend / rebase で sha が変わると区間ラベルがずれる場合あり（既知の制限）

## [3.7.0] - 2026-07-26

### Added
- メインブランチごとに専属のマイクロ空間（切替時に退避／復元）
- 共有形式 α: `.git/microgit/repos/<branch>.git`（bare）+ gitfile。親の `refs/microgit/<branch>/*` へ publish
- コマンド `MicroGit: Publish Micro History` / `MicroGit: Fetch Micro History`
- 設計方針 `docs/design-policy.md`（A+Overlay+α、Cherry-pick / PR レビューは将来）
- 速度ベンチ `npm run bench`（`scripts/speed-bench.mjs`）

### Changed
- 単一「対象ブランチ」ロックを廃止。有効化はワークスペース単位、記録は現在ブランチの空間へ
- 作業ツリーへのネスト `.git` をやめ、通常の `git add` で gitlink 化しない

### Fixed
- 保存ジョブ実行時にブランチ／有効状態を再確認し、切替後の誤記録を防止

## [3.6.1] - 2026-07-26

### Fixed
- 保存ジョブ発行時にファイル内容をスナップショットし、実行時のディスク変化・ジャンプ後状態の影響を受けないようにした

### Changed
- 同一パス・同一内容の連続保存ジョブを省略し、連続保存時のキュー膨張を抑制

## [3.6.0] - 2026-07-26

> 3.5.0 と 3.6.0 は、package.json の版としては一度も出ていない（3.4.1 の次のコミット 4bd8431 で 3.6.1 にした）。そのためタグは無く、中身は `v3.6.1` に入っている。

### Added
- OverlayGit 型「空間で時間を買う」: `views/<hash>/` に完全展開ビューを永続化
- 保存時に親ビュー + 差分レイヤで O(変更) 展開、再訪問・分岐切替はキャッシュヒット
- workspace 同期で内容同一ファイルをスキップ

### Changed
- checkout がフル再マージではなく展開ビュー利用を既定に

## [3.5.0] - 2026-07-26

### Added
- Node.js ユーザー空間 Overlay エンジン（OverlayFS 意味論: レイヤ上書き + `.wh.*` whiteout）
- コマンド `MicroGit: Overlay Status`
- スモーク `scripts/overlay-smoke.sh`（OS mount / Docker 不要）
- ドキュメント `docs/NodeOverlay.md`

### Changed
- checkout を OS 非依存の Node 経路に一本化（kernel OverlayFS / fuse-overlayfs は使わない）
- 設定 `microgit.overlayBackend` を廃止

## [3.4.1] - 2026-07-26

### Changed
- `mb-*` は各マイクロブランチの**先端のみ**に付与（タグ数 = ブランチ数）。同一ブランチ上の前進は tip を移動
- 同一内容の再保存は新規コミットせず HEAD のみ復帰
- 通常 git への Agent 自動コミット hook を廃止（記録はマイクロ履歴のみ）

### Fixed
- 非ホバー表示: 先端は `mb-N (…)`, 途中ノードは短縮ハッシュ

## [3.4.0] - 2026-07-26

### Added
- Cursor Agent / Tab 編集を検知し、マイクロ履歴に `[AI]` 付きで記録
- サイドバー・グラフの非ホバー表示: `[AI] (更新内容)` / `mb-N (更新内容)`
- Agent 編集検知用の afterFileEdit hook（`.cursor/hooks`）

## [3.3.0] - 2026-07-25

### Added
- Stage 1a Overlay checkout（ユーザー空間マージ）: `.microgit_overlay` にレイヤを書き出し、分岐パスだけを materialize して兄弟ブランチのファイル干渉を防ぐ
- 設定 `microgit.useOverlayCheckout`（デフォルト on）。オフで従来の git show 同期に戻せる
- 過去状態検知を拡張: 全体 tree 一致に加え、保存ファイルの blob 一致でも HEAD を巻き戻す（Ctrl+Z / 手編集戻し）

### Changed
- タイムライングラフ: レーン間隔を広げ、ラベルを右外側の共通列に配置して文字被りを解消
- サイドバー / グラフの表示をコンパクト化し、ホバーで詳細を表示

## [3.2.0] - 2026-07-04

### Added
- Activity Bar の専用コントロールパネル（オンオフ、ジャンプ、履歴一覧）
- サイドバー / グラフのリアルタイム更新
- 対象ブランチ以外への切替時にシャドウを退避し、復帰時に復元する仕組み
- オン / オフ切り替えと対象ブランチ管理

### Changed
- 現段階のスコープを個人開発と、メインリポジトリのコミット経由でのマイクロ履歴共有に限定
- チーム間の直接同期（Pull / Push）は将来予定とし、現行機能から削除
- Cursor 互換のため `engines.vscode` を緩和し、起動時にステータスバーを表示

### Fixed
- シャドウリポジトリ未初期化時に記録できない問題
- タイムトラベル後の detached HEAD による記録不安定を解消
- 記録成功 / 失敗のフィードバックを追加

## [3.1.0] - 2026-07-04

- オンオフ切替とブランチ単位のシャドウ管理を追加
- Git の起動を、引数の配列で渡す形にして、コマンドの差し込みを防いだ。shadow の履歴をリモートへ push しないことを文書にした

## [3.0.0] - 2026-06-29

- 分岐ロジックの正式実装（過去に戻ってから保存すると、枝分かれとして記録する）
- 初期の公開ライン向け機能一式

> ここから下（2.0.1 以前）は、当時 CHANGELOG を書いていなかったので、2026-11-27 にコミットの記録から書き起こした。

## [2.0.1] - 2026-06-29

### Fixed
- ブランチが表示されない問題と、ログを出すときのエラー

## [2.0.0] - 2026-06-29

### Changed
- ブランチの扱い（バックエンド）を作り直し、グラフ（フロントエンド）も分岐を表示するようにした

### Fixed
- 初めてのコミットのときのエラー、ログを作るときの不具合

## [1.0.1] - 2026-06-23

### Fixed
- テスト用のファイルが拡張機能に混ざっていたのを取り除いた

## [1.0.0] - 2026-06-23

最初の公開版。

### Added
- 保存のたびに shadow リポジトリ（`.microgit_shadow`）へ自動でコミットする
- ブランチへの対応、GUI（コマンド `MicroGit: Export Logs`・`Jump to Commit or Tag`・`Show Graph`・`Pull Shared History`）
- ファイルを開いていなくても動く、push のときに履歴がついていく
- GitHub Actions の自動テスト

## [0.0.1] - 2026-06-22

- 最初のひな形（保存で記録し、ログを残せるところまで）
