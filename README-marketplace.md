# verEve

**Local history on every save.** verEve automatically keeps a snapshot of your workspace each time you save a file, so you can jump back to any earlier state with one click. Works in VS Code and Cursor.

*日本語の説明は、英語の説明のあとにあります（「日本語」の見出し）。*

## Why

- You pressed `Ctrl+Z` a few times, typed something new, and the code you had before is gone
- "The version from 20 minutes ago was better" — but you don't know how far back that is
- You want to try a risky refactor without being afraid of breaking things

verEve records the state at every save (`Ctrl+S` / `Cmd+S`). There is nothing else to do.

## Separate from your Git history

Snapshots are **not** commits. They are stored apart from your normal Git history and never show up in `git log`. Keep committing whenever you like, as you always do.

Snapshots live in a `.microgit/` folder inside your workspace. verEve adds `.microgit/` to `.git/info/exclude` automatically so it stays out of your normal Git (your `.gitignore` is not changed).

## Getting started

1. Install the extension
2. Open a folder that is a Git repository (if it isn't, run `git init` and make a first commit)
3. Click `verEve: OFF` in the status bar to turn it on
4. Edit and save as usual — every save is recorded

The on/off state is remembered per folder (workspace).

## Going back in time

1. Open the verEve view (the clock icon in the Activity Bar), or run `verEve: Open Control Panel` from the Command Palette
2. Pick the point you want to return to
3. Your files are restored to that state

If you edit and save after going back, recording continues as a new branch. **Nothing you went back from is lost** — you can return to it later. To see the history as a graph, use `verEve: Show Graph`.

## Good to know

- **One history per branch.** When you switch Git branches, verEve switches to that branch's history. Nothing is recorded on a detached HEAD
- **Look only "between commits".** The control panel can narrow the list to the snapshots taken between two of your normal commits
- **Share with another machine** (advanced): run `verEve: Publish Micro History` on one side, and `verEve: Fetch Micro History` after `git pull` on the other. Both machines need verEve. **Publishing uploads the contents of every recorded file to your origin (GitHub, etc.)**
- **Files matched by `.gitignore` (such as `.env`) are not recorded**, and are not touched when you go back. To record them, set `vereve.recordIgnoredFiles` to `true` (not recommended if they contain secrets — sharing uploads them to origin)
- **Changes made outside the editor are kept too** (terminal, AI agents, `git pull`, …): they are recorded first, on your next save or before going back
- **Deletions and renames are not recorded.** Going back may bring a deleted file back with its content at that point
- **Fast.** On most machines, recording finishes within 0.01 s of saving, in the background. To go back quickly, verEve stacks the per-save layers with the Linux kernel's OverlayFS (the *kernel* backend): on Linux it uses your own kernel without a VM, on Windows (x64) and Apple silicon Macs it runs a small bundled Linux VM. Nothing extra needs to be installed. Elsewhere, or when that isn't available, it automatically uses the *Node.js* backend, which gives the same result more slowly. `verEve: Overlay Status` shows which one is active; set `vereve.overlayBackend` to `nodejs` to never use the kernel backend

## Moving from MicroGit (former name)

verEve was previously called MicroGit and is published as a new extension. Your existing history keeps working. Uninstall (or disable) MicroGit first — verEve will not start recording while MicroGit is enabled. Settings (`microgit.*`) are copied to `vereve.*` on first launch; turn verEve on again from the status bar, and update any `microgit.*` command IDs in your `keybindings.json`.

## Note

verEve is a research prototype. Before using it on an important project, commit your work with Git as usual. Bundled third-party software and its licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

# 日本語

**verEve = versioning everything**（すべてをバージョン管理する）の略です。旧称は MicroGit です。

**ファイルを保存するたびに、そのときの状態を自動で残しておく拡張機能です。** あとから、好きな時点の状態にボタン 1 つで戻せます。

VS Code と Cursor で使えます。

## こんなときに

- `Ctrl + Z` で少し前に戻して書き直したら、戻る前に書いていたコードが消えてしまった
- 「さっきの書き方のほうがよかったかも」と思っても、どこまで戻ればいいか分からない
- 試しに書き換えてみたいけれど、壊すのが怖い

verEve は、保存（`Ctrl + S`、Mac は `Cmd + S`）のたびに、その時点の状態を記録します。記録するのに、操作は何も要りません。

## 普段の Git とは別に残ります

Git を使っている人は、「保存のたびにコミットが増えたら困る」と思うかもしれません。verEve の記録は、**普段の Git の履歴とは別の場所** に残ります。`git log` を見ても、verEve の記録は出てきません。普段のコミットは、これまでどおり自分のタイミングで行ってください。

verEve の記録は、作業フォルダの中の `.microgit/` というフォルダに入ります。普段の Git に入らないように、verEve が `.git/info/exclude` に `.microgit/` を自動で足します（`.gitignore` は書き換えません）。

## 始め方

1. 拡張機能をインストールします
2. Git で管理しているフォルダを開きます（まだなら、ターミナルで `git init` して、最初のコミットをしておきます）
3. 画面の下のステータスバーにある `verEve: OFF` をクリックして、オンにします
4. いつもどおりファイルを編集して、保存します。それだけで記録されます

オン・オフは、フォルダ（ワークスペース）ごとに覚えています。

## 過去に戻る

1. 画面の左端に縦に並んだアイコンの中から、verEve のアイコン（時計）を開きます。または、コマンドパレット（`Ctrl + Shift + P`、Mac は `Cmd + Shift + P`）で `verEve: Open Control Panel` を実行します
2. 記録の一覧から、戻りたい時点を選びます
3. 作業フォルダのファイルが、その時点の状態に戻ります

戻ったあとに編集して保存すると、そこから新しい枝として記録が続きます。**戻る前の記録は消えません。** あとから、そちらにも戻れます。

記録の流れを図で見たいときは、パネルの「グラフを開く」か、コマンド `verEve: Show Graph` を使います。

## 知っておくと便利なこと

- **ブランチごとに別々に記録します。** 普段の Git でブランチを切り替えると、verEve の記録もそのブランチ用のものに切り替わります。ブランチ名の付いていない状態（detached HEAD）では記録しません
- **「コミットのあいだ」だけ見られます。** パネルの「メインコミット区間」で、普段の Git のコミット A と B のあいだに残った記録だけに絞れます
- **ほかのパソコンと共有できます**（慣れてきた人向け）。送る側で `verEve: Publish Micro History`、受け取る側で `git pull` のあとに `verEve: Fetch Micro History` を実行します。両方のパソコンに verEve が入っている必要があります。**送ると、記録したファイルの中身はすべて origin（GitHub など）に載ります**
- **`.gitignore` に書いたファイル（`.env` など）は記録しません。** 過去に戻るときも書き換えません。記録したいときは設定 `vereve.recordIgnoredFiles` を `true` にします（秘密を含むファイルがあるときはおすすめしません。共有すると origin に載ります）
- **ターミナルや AI エージェント、`git pull` などで変わったファイルも失われません。** エディタを通らない変更は、次に保存したときか過去に戻るときに、先に記録します
- **ファイルの削除と改名は記録しません。** 過去に戻ると、消したファイルがその時点の中身で戻ることがあります

## 速さについて

保存してから記録が終わるまでは、多くのパソコンで 0.01 秒以下です。記録は裏で行うので、保存のあとに待たされることはありません。

「過去に戻る」ときは、保存ごとの変更（層）を重ねて、その時点のファイルを組み立てます。この重ね合わせに、Linux カーネルの OverlayFS（複数のフォルダを重ねて 1 つに見せる機能。Docker も使っています）を使うのが **カーネル版**、拡張機能の JavaScript でファイルをコピーして同じことをするのが **Node.js 版** です。結果は同じで、カーネル版のほうが速く戻れます。

| パソコン | 使うやり方 | 裏で動くもの | 自分で入れるもの |
|---|---|---|---|
| Linux（x64・arm64、カーネル 5.11 以降） | カーネル版 | 仮想マシンは使わない。同梱の小さなプログラムを、管理者権限なしの隔離環境（`unshare -Urm`）で動かし、パソコン自身のカーネルの OverlayFS を使う | なし |
| Windows（x64） | カーネル版 | 同梱の QEMU（仮想マシンのソフト）で、同梱の Linux 仮想マシン（Linux カーネルと、命令を受けるプログラム 1 つだけ。約 3 MB）を動かす。Windows の「Windows ハイパーバイザー プラットフォーム」が有効なら速く、無効でも CPU のエミュレーションで動く | なし（管理者権限も WSL も不要） |
| Mac（Apple のチップ） | カーネル版 | macOS 標準の Virtualization.framework で、同梱の Linux 仮想マシン（Windows と同じ中身の Apple チップ版）を動かす | なし |
| Intel の Mac、Arm の Windows など | Node.js 版 | なし | なし |

カーネル版が使えないときは、何もしなくても Node.js 版で動きます。たとえば、Linux のカーネルが 5.11 より古いとき、Ubuntu 23.10 以降の既定のように管理者権限なしの隔離環境（非特権のユーザー名前空間）が止められているとき、などです。

どんな仕組みで速くしているかは、[verEve の仕組み](docs/how-microgit-works.md) に、OS ごとの詳しい条件と計測の値は [README](README.md) の「カーネル版の Overlay」にまとめています。

## 困ったとき

| こんなとき | すること |
|---|---|
| 記録されない | ステータスバーが `verEve: ON` になっているか、Git のブランチの上にいるかを確かめます |
| どちらのやり方で動いているか知りたい | コマンド `verEve: Overlay Status` を実行します。先頭が `active=kernel` ならカーネル版、`active=nodejs` なら Node.js 版です（カーネル版は最初の保存のあとに起動するので、その前は `active=nodejs` と出ます）。Node.js 版になった理由は `kernel backend unavailable:` の行に出ます |
| 保存したときに、記録されたかどうか画面に出してほしい | 設定 `vereve.showSaveStatus` を `true` にします。保存のたびに、画面の下に短い知らせが出ます |
| カーネル版（仮想マシンなど）を使いたくない | 設定 `vereve.overlayBackend` を `nodejs` にします。カーネル版が使えないときに理由を知らせてほしい場合は `kernel` にします |

## MicroGit（旧称）から乗り換える人へ

名前を MicroGit から verEve に変えたため、verEve は新しい拡張として配られます。記録（履歴）はそのまま使えます。

1. 旧 MicroGit をアンインストールします（無効化でも構いません）。旧 MicroGit が有効なままだと、verEve は記録を始めず、警告を出します
2. verEve をインストールします
3. 設定（`microgit.*`）は、初めての起動のときに自動で `vereve.*` に引き継がれます
4. ON / OFF は引き継がれないので、ステータスバーの `verEve: OFF` をクリックして、もう一度オンにします
5. `keybindings.json` に `microgit.toggle` などの旧コマンド ID があれば、`vereve.toggle` などに手で直します

## ご注意

verEve は、研究・開発の段階の試作品です。大事なプロジェクトで使うときは、先に普段どおり Git でコミットしておいてください。

同梱している他のソフトウェアとそのライセンスは、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にあります。
