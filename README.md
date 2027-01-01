# verEve

**verEve = versioning everything**（すべてをバージョン管理する）の略です。表記は `verEve`、拡張 ID は小文字の `usudonsdev.vereve` です。**旧称 MicroGit**（〜5.2.0。拡張 ID `usudonsdev.microgit`）から 6.0.0 で改名しました。

保存と同時に裏で自動コミットを行う、タイムトラベル・超高頻度履歴管理ツールです。

## インストール

- **VS Code**：[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=usudonsdev.microgit)
- **Cursor・VSCodium など**：[Open VSX](https://open-vsx.org/extension/usudonsdev/microgit)

> 今ストアに出ているのは、旧称 **MicroGit**（5.1.2、拡張 ID `usudonsdev.microgit`）です。verEve（6.0.0、`usudonsdev.vereve`）を公開したら、リンクを新しい拡張に差し替えます。

## 現段階のスコープ

現時点では次のみをサポートします。

- **個人開発**: ローカルで保存のたびにマイクロ履歴を記録し、タイムトラベルする
- **メインの push / pull を通じた他デバイス共有**: 作業ツリーにネスト `.git` は置かず、親リポジトリの `refs/microgit/<branch>/*` に履歴を載せる。双方が verEve を入れている前提で、`verEve: Publish/Fetch Micro History` が companion 同期を行う（通常の専用リモート常時同期ではない）

チーム向けのライブ同期や PR 自動レビュー連携は **将来的な実装予定** です。

ストレージは既存 Git、checkout は Overlay（軽量）のままです。メインの各ブランチごとに専属のマイクロ空間を持ちます。記録はブランチ単位で一本、UI ではメインコミット区間ごとに絞り込めます。

## 主な機能

- **オン / オフ切り替え**: ステータスバーまたはコマンドパレットから有効化・無効化できます（ワークスペース単位）。
- **ブランチ専属のマイクロ空間**: メインブランチを切り替えると、そのブランチ専属の `.microgit/`（shadow・logs・overlay）へ載せ替えます（他ブランチの履歴は混ざりません）。
- **全自動シャドウコミット**: 有効かつ名前付きブランチ上でファイルを保存すると、マイクロ履歴に自動コミットされます。各コミットに当時のメイン `HEAD`（`Main-Head`）が付きます。
- **メインコミット区間フィルタ**: パネル／グラフで「コミット A → B のあいだ」のマイクロ履歴だけを表示できます。「すべて」でブランチ全体（PR / AI レビュー向け）も見られます。
- **直感的なタイムトラベル**: 過去の保存ポイントへ、ボタン一つでワークスペースのファイルを復元できます。
- **ブランチの図と差分**: 左に枝分かれした保存の履歴、右に選んだ保存の差分を並べて見られます。Excel は表、Word は紙面、PowerPoint はスライド、画像は前後の重ね合わせ、動画は時間の帯で出し、「重ねて・前・後」を切り替えられます。昔の版だけを別の名前で取り出すこともできます。
- **VS Code の外で保存したファイルも記録（試験的・既定はオフ）**: 設定 `vereve.externalSaves.enabled` を true にすると、Excel や画像・動画の編集ソフトなど、VS Code の外で保存したファイルも記録します。書き終わる（1 秒変わらなくなる）のを待ってから記録し、一時ファイル・ロックファイル（`~$book.xlsx` など）、`.gitignore` で無視されるファイル、`git checkout` などで書き換わっただけのファイル、`vereve.externalSaves.maxFileSizeMb`（既定 100 MB）を超えるファイルは記録しません。詳細は [docs/external-saves.md](docs/external-saves.md)
- **構造を理解した差分（試験的）**: サイドバーの履歴の「差分」ボタン、または `verEve: Show Structured Diff` で、その保存で何が変わったかを形式ごとに見られます。Excel（セルの値・式・式の結果だけ・書式、行・列の挿入、シート、条件付き書式・入力規則・コメント・グラフなど）、CSV、Word（段落と文字、表のセル）、PowerPoint（スライドと図形、図形の書式）、画像（変わった範囲）、動画（差し替え・追加・削除の区間。ffmpeg が必要）。テキストは VS Code の差分エディタで開きます。サイドバーの履歴には「売上：3 セル」のような要約も出ます（`vereve.diff.summaryInHistory` で止められます）。詳細は [docs/structured-diff-implementation.md](docs/structured-diff-implementation.md)
- **コントロールパネル**: Activity Bar の専用ビューから GUI 操作できます。保存やジャンプに合わせてリアルタイム更新されます。

## 使い方

1. **コントロールパネル**: 左の Activity Bar の verEve アイコン（時計）を開くか、コマンドパレットで `verEve: Open Control Panel` を実行します。オンオフ、ジャンプ、グラフ表示を GUI から操作できます。
2. **有効化**: パネルまたはステータスバーの `verEve: OFF` から有効化します。
3. **履歴の自動記録**: 名前付きブランチ上でファイルを保存（`Ctrl + S` / `Cmd + S`）すると履歴が蓄積され、パネルとグラフがリアルタイム更新されます。
4. **区間で確認**: 「メインコミット区間」ドロップダウンで、メインのコミット間に積まれたマイクロ履歴だけを絞り込めます。
5. **他デバイスと共有**: 保存のたびに親の `refs/microgit/<現在ブランチ>/` へ publish されます。送る側で `verEve: Publish Micro History`（origin へ `refs/microgit/*` も push）、受け側で通常の `git pull` のあと `verEve: Fetch Micro History`。
6. **グラフの表示**: パネルの「グラフを開く」、または `verEve: Show Graph` を実行します。点を選ぶと、その保存で何が変わったかが右に出ます（選んだだけではフォルダは変わりません）。過去へ戻すのは「この時点に戻す」です。開いたまま保存やジャンプ・区間フィルタに追従します。
7. **ブランチ切替**: メインブランチを切り替えると、そのブランチ専属のマイクロ空間へ載せ替わります。

## 記録するもの・しないもの（6.0.0〜）

- **親リポジトリの無視の対象（`.gitignore`・`.git/info/exclude` などに当たるファイル。`.env` など）は、既定で記録しません。** 過去へ戻るときも、そのファイルは書き換えも削除もしません。記録したいときは設定 `vereve.recordIgnoredFiles` を `true` にします。親リポジトリで追跡しているファイル（`git add -f` したもの）は、無視のパターンに当たっても記録します。
- **記録したものは、`verEve: Publish Micro History` で origin へ送られます。** 共有用の `refs/microgit/*` は、記録したファイルの中身を全部含みます（ファイルを選んで送ることはできません）。秘密を含むファイルを記録しないでください。`vereve.recordIgnoredFiles` を `true` にするときは特に注意してください。6.0.0 より前の版で既に記録・共有したものは、この変更では消えません（消すには、親リポジトリと origin の `refs/microgit/<ブランチ>/*` を消し、`.git/microgit/repos/` の隠しリポジトリを作り直す必要があります。他のパソコンの写しにも残ります）。
- **エディタを通らない変更（ターミナルの AI エージェント・`git pull`・整形ツールなど）は、次に保存したとき、または過去へ戻るときに、先に 1 つの記録（件名 `micro: recorded changes made outside the editor …`）として残します。** そのあとで保存を記録し、戻ります。戻って書き換わっても、その記録へ戻れば取り出せます。
- **ファイルの削除と改名は記録しません。** 過去へ戻ると、消したファイルが戻った時点の中身で復活することがあります。
- **1 つのファイルを以前と同じ中身に戻して保存すると、ほかのファイルもその時点へ戻ります**（Git の `checkout` と同じ全体の同期。設計方針 §2.1）。未保存の編集があるファイルは書き換えません。
- `.microgit/`（verEve の作業場所）は、親リポジトリの `.git/info/exclude` に自動で足します（`git add -A` で普段のコミットに混ざらないように）。

## MicroGit（旧称）からの移行

6.0.0 で名前を MicroGit から verEve に変えました。拡張 ID は変えられないため、**verEve は新しい拡張として配られます**（旧 MicroGit の更新ではありません）。履歴は引き継がれます（保存場所 `.microgit/` と、共有用の `refs/microgit/*` は、互換のため名前を変えていません）。

1. **旧 MicroGit をアンインストール**（または無効化）します。
2. **verEve をインストール**します。旧 MicroGit が有効なままだと、verEve は記録を始めず、「旧 MicroGit が有効です。旧拡張を無効化またはアンインストールしてから再読み込みしてください」と警告します（両方が同じ履歴へ書いて競合するのを防ぐため）。旧拡張を止めたら、ウィンドウを再読み込みしてください。
3. **設定は自動で引き継がれます。** 初めて起動したとき、旧 `microgit.*` の設定（グローバル・ワークスペース）が残っていて、同じ範囲の `vereve.*` が未設定なら、新しい設定へコピーして一度だけ知らせます。旧い設定は消しません。フォルダごとの設定（マルチルートのフォルダ設定）は引き継がないので、必要なら手で直してください。
4. **有効 / 無効（ステータスバーの ON / OFF）は引き継がれません**（拡張機能ごとの保存領域が別になるため）。フォルダごとに、`verEve: OFF` をクリックして有効にし直してください。
5. **`keybindings.json` に旧コマンド ID（`microgit.toggle` など）があれば、手で `vereve.toggle` などに直してください**（コマンドは `microgit.*` → `vereve.*`。一覧は `package.json` の `contributes.commands`）。自動では直りません。

## カーネル版の Overlay（5.0.0〜）

### 何をしているか

「過去に戻る」（タイムトラベル、ブランチの切り替え）は、選んだ記録の時点のファイルツリーを組み立てて、作業フォルダに反映する操作です。verEve は保存のたびに、親の記録から変わったファイルだけを 1 枚の **層**（layer）として持っています。ある時点のツリーは、その時点までの層を下から重ねれば作れます（Docker のイメージのレイヤーと同じ考え方）。この重ね合わせのやり方が 2 通りあります。

- **カーネル版**：Linux カーネルの **OverlayFS**（複数のディレクトリを重ねて 1 つに見せるファイルシステム）で層を mount して、ツリーを作ります。ファイルのコピーが起きないので速い
- **Node.js 版**：同じ重ね合わせを、拡張機能の JavaScript がファイルをコピーして再現します（展開済みのツリーを `.microgit/overlay/` にキャッシュ）。どの OS でも動きますが遅い

どちらでも、組み立てた過去のツリーは Git のツリーと一致します（15 シナリオ・126 回の過去に戻る操作でテストしています）。ただし、空のディレクトリの扱いなど、両者のあいだに既知の細かい差が 8 件あります（`test/golden/overlayfs/node-known-diffs.txt`）。履歴の正本はいつも隠しリポジトリ（`.microgit/shadow`、Git の形式）で、層は捨てても作り直せるキャッシュです。保存の記録（コミットを作ること）は、どちらの版でも VS Code の拡張機能（ホスト側）が行います。カーネル版が受け持つのは、層を作ることと、過去のツリーを組み立てることだけです。

### OS ごとの動き方

OverlayFS は Linux カーネルの機能なので、Linux 以外では、同梱の Linux の仮想マシン（VM）を裏で起動して使います。VM の中身は、Linux 6.18 のカーネルと、拡張機能からの命令を受けて mount や読み書きをする常駐プログラム **agent**（Go の静的バイナリ）だけです。agent はカーネルに埋め込んだ initramfs の `/init`（PID 1）として起動します。シェルもネットワークも入れていないので、VM の中で任意のプログラムは動かせません。ホストとは virtio のシリアル 1 本で 1 行 1 JSON をやりとりし、層は VM のメモリ（tmpfs）に置きます（Linux の VM なしの場合は、カーネル 6.6 以降で `$XDG_RUNTIME_DIR` があればそこの tmpfs、無ければ一時ディレクトリ）。

| ホスト | 方式 | OverlayFS を動かす場所 | 利用者が用意するもの | 過去に戻る操作 1 回（中央値、Node.js 版 → カーネル版） |
|---|---|---|---|---|
| Linux x64 / arm64 | カーネル版（VM なし） | ホスト自身のカーネル。同梱の agent を `unshare -Urm`（root 権限なしで、新しいユーザー名前空間と mount 名前空間を作るコマンド）の中で起動し、その中で OverlayFS を mount する | カーネル 5.11 以降、`unshare`（util-linux）、非特権のユーザー名前空間が使えること。root 権限は不要 | 127.4 ms → 21.6 ms（WSL2） |
| Windows x64 | カーネル版（VM） | 同梱の QEMU（`qemu-system-x86_64.exe`）で起動する、同梱の x86_64 の Linux VM（カーネルと agent で約 3.5 MB）。CPU の仮想化支援は、Windows の機能「Windows ハイパーバイザー プラットフォーム」（WHPX）が有効ならそれを使い、無効なら QEMU のソフトウェア CPU エミュレーション（TCG。遅いが仮想化支援なしで動く）を使う。ホストとの通信は名前付きパイプ | なし（管理者権限、WSL2、Hyper-V の有効化は不要） | 1,425.8 ms → 169.7 ms（Windows 11、WHPX） |
| macOS（Apple silicon） | カーネル版（VM） | macOS に標準で入っている Virtualization.framework（Apple の VM 用 API）で起動する、同梱の arm64 の Linux VM。起動役の小さなプログラム `microgit-vm`（Swift）を同梱 | なし | 685.4 ms → 22.3 ms（Apple M5） |
| Intel Mac、Windows on Arm、そのほか（32 ビット ARM の Linux など） | Node.js 版のみ | 使わない（この環境向けの VSIX には agent・QEMU・VM のイメージが入っていない） | なし | — |

- **数値の意味**：`scripts/bench-backends.mjs` で、ファイル 200 個・保存 40 回の履歴を作り、2 つの時点のあいだを 30 回行き来したときの 1 回あたりの中央値です。層の用意から作業フォルダへの反映までを含み、shadow の Git コミットを作る時間（両方に共通）は含みません。それぞれ手元の機械 1 台での値で、機械と履歴の大きさで変わります。詳細は [docs/kernel-backend.md](docs/kernel-backend.md) §7 と [docs/design-rationale.md](docs/design-rationale.md) §3.1
- **起動のタイミング**：カーネル版は、ワークスペースで最初に保存したときに裏で起動を始めます。起動にかかる時間は Linux で約 30 ms、VM では約 0.6 秒（Mac）〜1 秒（Windows、WHPX）〜1.8 秒（Windows、TCG）です。起動が終わるまでの保存は Node.js 版で処理するので、保存が待たされることはありません。過去に戻る操作が起動の途中に来たときは、起動を待ちます
- **VM が返したファイルの扱い**：VM から受け取ったツリーは、作業フォルダに書く前にホスト側で必ず検査します（作業フォルダの外や `.git` の中には書かない、など。[docs/boundary-guard.md](docs/boundary-guard.md)）

### Node.js 版に切り替わるとき

`vereve.overlayBackend` が `auto`（既定）なら、次のどれかに当たると、利用者の操作なしに Node.js 版で動きます。切り替えの判断は「起動できそうか」ではなく、実際に agent を起動して、小さな層を 1 枚作って捨てるところまで試して決めます。一度切り替わると、そのウィンドウを開いているあいだは Node.js 版のままです。

| 条件 | 理由 |
|---|---|
| Linux のカーネルが 5.11 より古い | root 権限なしで OverlayFS を mount できる（`userxattr`）のは 5.11 から |
| 非特権のユーザー名前空間が止められた Linux（Ubuntu 23.10 以降の既定、GitHub Actions の Ubuntu 24.04 など） | AppArmor の設定 `kernel.apparmor_restrict_unprivileged_userns = 1` によって、`unshare -Urm` が `unshare: write failed /proc/self/uid_map: Operation not permitted` で失敗する。この値を 0 にすれば使えるが、システム全体のセキュリティ設定を緩めることになるので、verEve のためだけに変えることは勧めない |
| コンテナの中（Dev Containers、Codespaces など） | 非特権のユーザー名前空間が使えなければ、上と同じ理由で切り替わる（実際に試してはいない） |
| `unshare` が `PATH` に無い、または同梱物の入っていない VSIX（universal）が入っている | 起動するものが無い |
| agent が 3 回落ちた | 起動し直しを 2 回まで試し、それでもだめなら諦める |

このほか、1 回の操作でカーネル版がエラーを返したとき（たとえば 1 回の保存で VM に送る中身が 90 MiB を超えたとき）は、その操作だけ Node.js 版で続けます。

### どちらで動いているかを確かめる・選ぶ

- コマンド `verEve: Overlay Status` を実行すると、状態がテキストで開きます。先頭の行が `active=kernel` ならカーネル版、`active=nodejs` なら Node.js 版です。最初の保存の前は、カーネル版を使える環境でも `active=nodejs`（`kernel backend not started yet`）と出ます。Node.js 版に切り替わった理由は `kernel backend unavailable: <理由>` の行に、Windows で WHPX が使えず TCG になったことなど QEMU の出力は `launcher stderr:` の行に出ます。同じ内容は出力パネルの `verEve Output` にも残ります
- 設定 `vereve.overlayBackend`：`auto`（既定。カーネル版を試し、だめなら黙って Node.js 版）、`kernel`（カーネル版を使う。だめなら Node.js 版にして、理由を通知する）、`nodejs`（Node.js 版だけ。agent も VM も起動しない）
- 設定 `vereve.kernel.accel`（Windows のみ）：`auto`（既定。WHPX を試し、だめなら TCG）、`whpx`、`tcg`
- 設定 `vereve.kernel.memoryMb`：VM のメモリ（既定 256 MB）。層は VM のメモリに置くので、大きなファイルを記録するなら増やす。足りなくなると層を捨てて作り直し、それでも足りなければ、その 1 回の操作だけ Node.js 版で行います（以後もカーネル版を使い続けます）
- 設定 `vereve.kernel.qemuPath`（Windows のみ）：同梱ではない QEMU を使うときの `qemu-system-x86_64.exe` の場所
- 設定 `vereve.showSaveStatus`（`false` が既定）。保存のたびに、ステータスバーへ「[verEve] 記録 …」（同じ中身に戻したときは「[verEve] 同一変更のため HEAD のみ復帰 …」）を 3 秒出したいときは `true` にしてください
- 同梱している第三者のソフトウェア（QEMU、Linux カーネルなど）とライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を見てください

## Drive 版（試作）

Google ドライブの画面で扱う Word・Excel・PowerPoint・動画・音声などのファイルを、名前に v1・v2 を付けずに版で残し、Git Graph のような図でブランチを見て、前の版にさかのぼるための Chrome 拡張「verEve ファイル履歴」を [drive-web/](drive-web/) で作っています（0.1.0・未公開。Chrome ウェブストアで公開する準備中。サーバーは持たず、処理はすべてブラウザの中）。この VS Code 拡張機能とは別の部品で、VSIX には入りません。

- 設計: [docs/drive-web-versioning-design.md](docs/drive-web-versioning-design.md)、公開の準備: [docs/drive-web-setup.md](docs/drive-web-setup.md)
- 開発者向け（試し方・試験）: [drive-web/README.md](drive-web/README.md)

## 免責事項

本拡張機能は研究・開発段階のプロトタイプです。重要なプロジェクトで利用する際は、事前に通常の Git でコミットを行ってからご使用ください。
