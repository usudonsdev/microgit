# MicroGit 5 の公開の手順と、同梱する部品の扱い

> 2026-10-26 に製品名を MicroGit から verEve に改めた（[rename-vereve.md](./rename-vereve.md)、[design-policy.md §2.5](./design-policy.md)）。本書は書いた時点の記録なので、名称・コマンド ID・設定キーは**旧称 MicroGit のまま**にしてある（`microgit.*` は今の `vereve.*`）。
> 6.0.0 以降の VSIX は `vereve-<版>-<target>.vsix`（`scripts/package-vsix.mjs`）、拡張 ID は `usudonsdev.vereve`。**新しい拡張として公開する**ので、公開の手順は新規公開のもの（旧 `usudonsdev.microgit` の更新ではない）。6.0.0 のリリース作業と公開は未実施。以下の手順と記録は 5.x 当時のもの。

| 項目 | 内容 |
|---|---|
| 関係する Issue | #19（verEve の内部機能として Marketplace に公開する） |
| 版 | 初版（2026-09-26）。公開はまだしていない |
| 仕組み | [.github/workflows/package.yml](../.github/workflows/package.yml)、[scripts/package-vsix.mjs](../scripts/package-vsix.mjs)、[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) |
| 学習用 | [learning/10-packaging-and-licenses.md](./learning/10-packaging-and-licenses.md) |
| 版の決まり | [versioning.md](./versioning.md)（いつ版を上げるか、タグ `v*`・`agent-v*`、`npm run check:versions`。2026-11-27） |

---

## 1. 配るもの

プラットフォーム別の VSIX（`vsce package --target`）を 5 つ作る。Marketplace は、VS Code を動かしている環境に合う VSIX を配り、合うものが無い環境には `--target` を付けずに作った VSIX（universal）を配る（vsce の文書「Platform-specific extensions」）。

| VSIX | 入っている部品 | 大きさ（5.0.0、CI の run 36250700521） | 配られる環境 |
|---|---|---|---|
| win32-x64 | 同梱の QEMU（#18）、x86_64 の最小ゲスト（カーネル＋agent） | 9,444,940 バイト | Windows x64 |
| linux-x64 | x86_64 の agent | 1,429,604 バイト | Linux x64 |
| linux-arm64 | arm64 の agent | 1,303,331 バイト | Linux arm64 |
| darwin-arm64 | `microgit-vm`、arm64 の最小ゲスト | 3,138,730 バイト（CI run 36690904344） | Apple silicon Mac |
| universal | 無し（Node.js 版だけ） | 82,916 バイト | Intel Mac、Windows on Arm、Linux armhf、Alpine など |

- **macOS**：Apple silicon実機（macOS 26.5.1）でVirtualization.framework、ad-hoc署名、12シナリオのゴールデンテスト、3 MiBと700ファイルを含む15シナリオ・126回の差分テスト、VS Code内の保存・復元まで確認した。配布するdarwin-arm64 VSIXそのものでのkernel経路の確認は、CIでは代わりにならないので実機で行う（§2 の公開条件）
- **Alpine（musl）**：agent は静的リンクなので動く見込みだが、確かめていない。今は universal が配られる
- 中身の確認：`package-vsix.mjs` は、できた VSIX の中身を「入ってよいものの一覧」と照らし、同梱の部品を除いた中身が 1.5 MB を超えたら止める（2027-01-01 に 1 MB から上げた。構造を理解した差分と履歴の図で、配る `out/` が約 1.07 MB になったため）。最初は「入っていてはいけないもの」の一覧で確かめていて、CI で成果物を落としたフォルダ（`artifacts/`、GCC のソース RPM など）が VSIX に入り、142〜150 MB になったのを見逃した
- 実行ビット：VSIX は Linux で作る（Windows で作ると実行ビットが落ちる）。拡張機能も、起動の前に実行ビットを確かめて無ければ付ける（`src/kernel/executable.ts`）

## 2. どう確かめているか

`package.yml` は、ゲスト（guest.yml）と QEMU（qemu-windows.yml）を同じ実行の中でビルド・テストし、VSIX を作ってから、次の 5 つの環境で **VS Code の CLI（`--install-extension`）で入れた拡張機能** に対して拡張機能テストを流す。

| 環境 | VSIX | 期待するバックエンド | 確かめること |
|---|---|---|---|
| windows-latest | win32-x64 | kernel | 同梱の QEMU とゲストで動く |
| ubuntu-22.04 | linux-x64 | kernel | 同梱の agent が実行ビット付きで入り、`unshare -Urm` で動く |
| ubuntu-24.04 | linux-x64 | nodejs | 非特権のユーザー名前空間が止められた環境で、公開版でも Node.js 版になる（NFR-5、補足 S-3） |
| ubuntu-24.04-arm | linux-arm64 | kernel | arm64 の agent（止めている設定を外して試す） |
| macos-15（2026-12-15 まで macos-14。GitHub が 2026-11-02 に廃止） | darwin-arm64 | nodejs | GitHub-hosted runner は Apple silicon でも Virtualization.framework を使えないため、同梱物・インストール・3 MiBの保存と復元・Node.js版への安全なフォールバックを確認 |

Macのkernel経路はCIでは代替できない。実際に `macos-14` runnerで起動すると
`Virtualization is not available on this hardware`（VZErrorDomain Code=2）になることを
run 36388874335（2026-09-28）で確認した。したがって、CIはdarwin-arm64 VSIXの
フォールバックまでを毎回確認し、kernel経路はApple silicon実機で同じVSIXを入れて
`active=kernel`、agent 1.1.0、成功した `lastCheckout` を確認する。CI run 36690904344 の
darwin-arm64 VSIX は2026-09-30に実機でこの条件を満たした（§2.1）。

**公開条件：設計で規定したすべての OS（FR-5 の Linux・Apple silicon macOS・Windows x64）で、OverlayFS の本実装（kernel）が成功すること。**
Node.js 版へのフォールバックが通っても、その OS の条件を満たしたことにはならない（ubuntu-24.04 と macos-15 の `expect: nodejs` は、フォールバックが壊れていないことの確認）。

| 設計で規定した OS | kernel の成功をどこで確かめるか |
|---|---|
| Windows x64 | package.yml の windows-latest（`expect: kernel`） |
| Linux x64 | package.yml の ubuntu-22.04（`expect: kernel`） |
| Linux arm64 | package.yml の ubuntu-24.04-arm（`expect: kernel`） |
| Apple silicon macOS | Apple silicon 実機に、公開する darwin-arm64 VSIX そのものを入れて `active=kernel` と成功した `lastCheckout` を確かめる |

どれか 1 つでも kernel で成功していなければ公開しない。

### 2.1 Apple silicon 実機での確認の記録

#### 2026-09-30：合格（4 / 4 通過）

| 項目 | 内容 |
|---|---|
| 機械 | Apple M5、macOS 26.5.1 |
| VSIX | CI run 36690904344 の成果物 `microgit-5.0.0-darwin-arm64.vsix`（3,138,730 バイト、sha256 `4e95023f2839e36867e29bb148b4e73ce27c58e9482e79537a60aed154676207`） |
| 手順 | `MICROGIT_TEST_VSIX=<VSIX> MICROGIT_TEST_EXPECT_BACKEND=kernel node out/test/runTest.js`（VS Code 1.139.1） |
| 結果 | 保存・過去に戻る、日本語の名前、3 MiB、Overlay Status の4テストがすべて通過 |
| Overlay Status | `active=kernel`、`backend=kernel (vz)`、`agent=1.1.0` protocol=1 kernel=6.18.53、boot=632ms、`commitsRecorded=3`、`layers(host view)=4`、成功した `lastCheckout` あり |

同日に不合格だった3,044,482バイトの手元候補は、9/26に作ったagent 1.0.0入りの
古い `Image` を使っていた。リポジトリからの開発テストだけは外付けinitramfsの
agent 1.1.0を使うため、この混在を見逃した。公開判定では手元で組み合わせた候補を
使わず、同じCI実行でゲストから作り直したVSIX成果物そのものを実機試験する。

#### 2026-10-02：5.0.0 の公開では、Mac 用の VSIX の実機での再確認を省いた（利用者の判断）

公開する Mac 用の VSIX（v5.0.0 のタグの package.yml の成果物）は、上の合格した VSIX（run 36690904344）のあとにコードが変わっているので、公開条件どおりなら実機で確かめ直す必要があった。この PC には Apple silicon の実機が無い。

同梱の部品（`extension/resources/` の 6 ファイル）を、合格した VSIX と run 36904193252 の VSIX で比べた。違ったのはゲストの `arm64/Image` だけで、違うバイトは 3 か所、合わせて 116 バイトだった。

| 場所 | バイト数 | 中身 |
|---|---|---|
| カーネルの GNU build-id | 20 | 中身から計算される値。下の 2 つが変わると変わる |
| initramfs の中の agent（2 か所） | 48 × 2 | Go が自動で埋め込むビルドの情報 `vcs.revision`（コミット番号）と `vcs.time`。agent のソース・Go の版・カーネルの設定は変わっていない |

つまり、Mac で仮想マシンを動かす部品は、実機で合格したものと実質同じ。変わったのは拡張機能の JavaScript（保存の記録・ジャーナルなど）で、これは CI の macos-14（Node.js 版）と、ほかの 3 つの OS のカーネル版で確かめている。利用者が「このまま公開する」を選んだ（2026-10-02）。

次の版からは、ビルドの情報の埋め込みを止める（`go build -buildvcs=false`）と、ソースが同じなら Image も同じバイト列になり、実機で確かめた VSIX との比較が簡単になる（#52 で検討）。

手元（Windows 11）でも、`MICROGIT_TEST_VSIX=<VSIX> MICROGIT_TEST_EXPECT_BACKEND=kernel node out/test/runTest.js` で同じことができる。

## 3. 公開の手順

> **2026-12-15 から、公開は CI（`.github/workflows/release.yml`）で行う。手順は §9。** 以下の手順と記録は、手で公開していたころ（5.x）のもの。

**公開の記録を書く前に、確かめること**（2026-10-14 に、ストアの今の版を確かめずに「5.1.2 は出さなかった」と書いた誤りがあった。[work-record-2026-10-09-to-14.md](./work-record-2026-10-09-to-14.md) §3.2）：

1. ストアの今の版：Marketplace（`https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery` に `filterType: 7`・`usudonsdev.microgit`・`flags: 51`）、Open VSX（`https://open-vsx.org/api/usudonsdev/microgit`）
2. GitHub Release の状態（`gh release view <タグ> --json isDraft,publishedAt`）
3. 利用者が別の機械（Mac など）で公開していないか。記録に書くのは、**観測できたこと**だけ。観測していないこと（公開のときの sha256 の確認など）は、「記録が無い」と書く

**公開（Marketplace への `vsce publish`）と、`feature/kernel-portability` から `master` へのマージは、元に戻せない（Marketplace の版は取り消しても同じ版番号を使い直せない）。利用者が §4 を決めてから行う。**

1. `feature/kernel-portability` を `master` にマージする（PR を作り、CI がすべて通ることを確かめる）
2. `master` で `v5.0.0` のタグを打って push する → `package.yml` が走り、VSIX の作成と 5 つの環境での確認のあと、GitHub Release の **下書き** を作る（VSIX、`vsix.json`、`third-party-sources-v5.0.0.tar`）
3. 下書きの VSIX を手元の VS Code に入れて、`verEve: Overlay Status` で `active=kernel` と `lastCheckout:` を確かめる（Windows・Linux・Apple silicon Mac）
4. Marketplace に公開する。プラットフォームごとに VSIX を渡す：
   ```
   npx vsce publish --packagePath microgit-5.0.0-win32-x64.vsix microgit-5.0.0-linux-x64.vsix microgit-5.0.0-linux-arm64.vsix microgit-5.0.0-darwin-arm64.vsix microgit-5.0.0-universal.vsix
   ```
   （発行者 `usudonsdev` の Personal Access Token が要る。CI からの自動公開は、トークンを Secrets に置く判断が要るので、今は手で行う）
5. GitHub Release の下書きを公開する（GPL・LGPL の部品のソースを誰でも取れるようにする。§5）
6. `CHANGELOG.md` の `[5.0.0]` に公開日を入れる

### 3.1 5.0.0 の公開の記録

| 日付 | できごと |
|---|---|
| 2026-10-02 | `master` に統合（#51、#53）。`v5.0.0` のタグで package.yml（run 36944669077）が 5 つの環境の確認を通り、リリースの下書きを作った |
| 2026-10-02 | **Open VSX に公開**（`ovsx publish`、5 つの VSIX）。Open VSX から配られる VSIX のハッシュが、`vsix.json` と一致することを確かめた。GitHub Release `v5.0.0` を公開した（GPL・LGPL の部品のソースを同時に取れるようにするため） |
| 2026-10-02 | VS Code Marketplace は、発行者のトークンの期限切れで未公開（新しいトークン待ち） |
| 2026-10-02 | 利用者が Azure DevOps で新しいトークン（組織は All accessible organizations、範囲は Marketplace の Manage だけ）を作り、`vsce login usudonsdev` で登録した。**VS Code Marketplace に公開**（`vsce publish --packagePath` に GitHub Release `v5.0.0` の 5 つの VSIX を渡した。公開の前に `vsix.json` の sha256 と一致することを確かめた）。Marketplace から配られる 5 つの VSIX（`vspackage?targetPlatform=…`）を展開し、公開したファイルとバイト単位で一致することを確かめた |

**次の版への宿題：Marketplace の認証を Microsoft Entra ID に移す。** Marketplace に公開できるトークン（「All accessible organizations」のグローバルなトークン）は、Azure DevOps で **2026-12-01 に廃止** される。それ以降は `vsce publish --azure-credential`（Microsoft Entra ID）で公開する必要がある（VS Code の文書「Publishing Extensions」）。今回のトークンの期限も 12 月 1 日までにした。次の版を出す前に、手元から `--azure-credential` で公開できるか（Azure CLI でのサインインと、そのアカウントが発行者 `usudonsdev` の一員であること）を確かめる。

途中の失敗も残す。最初のマージが GitHub のエラーで止まったのに気づかず、古い master（4.0.0）に `v5.0.0` のタグを打って push した。数十秒で消し、それによるビルドもリリースも作られていない。その後、Windows の公開前の確認で EPERM の競合（#53）が見つかったため、まだ公開していなかった `v5.0.0` のタグを、直したあとのコミットに付け直した。

### 3.2 5.1.0 の公開の記録

利用者の決定（2026-10-03）：#49 の内容で、マイナーアップデート（5.1.0）として、テストが通ったら公開する。

| 日付 | できごと |
|---|---|
| 2026-10-03 | PR #59 の確認がすべて通った。途中で 2 つ直した：停電の試験の deferred の場面が Linux で失敗（写しの更新時刻を保たなかった。試験の作り方の問題）、Zenn の記事の図（リポジトリ直下の `images/`）が VSIX に入っていた（`.vscodeignore` に足した。公開した 5.0.0 には入っていない） |
| 2026-10-03 | `master` に統合（#59、d32c525）。版が 5.1.0 であることを確かめてから `v5.1.0` のタグを打った |
| 2026-10-03 | タグの package.yml（run 37093632986）の `qemu / test` が、Windows の QEMU の中の Linux が 60 秒以内に起動せず失敗。同じコードは PR の確認で通っていたので、CI の機械の一時的な遅さと判断し、失敗した部分だけ走らせ直して通った。5 つの環境の確認とリリースの下書きの作成まで通過 |
| 2026-10-03 | Mac 用の VSIX の同梱の部品を、実機で合格した VSIX（run 36690904344）と比べた。5.0.0 と同じく、違いはゲストの `arm64/Image` の、Go が埋め込むビルドの情報（`vcs.revision`・`vcs.time`）と、それに伴うカーネルの build-id だけ。実機での確認し直しは、5.0.0 と同じ判断で省いた（#52） |
| 2026-10-03 | **Open VSX に公開**（5 つの VSIX）。Open VSX から配られる 5 つの VSIX が、`vsix.json` のハッシュと一致することを確かめた。GitHub Release `v5.1.0` を公開した |
| 2026-10-03 | VS Code Marketplace は、発行者のトークンの期限切れで未公開（新しいトークン待ち） |

### 3.3 5.1.1 の公開の記録

利用者の決定（2026-10-07）：生成物を `.microgit/` にまとめた変更を、パッチ 5.1.1 として公開する。

| 日付 | できごと |
|---|---|
| 2026-10-07 | `master` に `v5.1.1`（d249d52）のタグを打って push した。package.yml（run 37587464687）が 5 つの環境の確認を通り、GitHub Release の下書きを作った |
| 2026-10-07 | v5.1.0 からのソースの差分は、拡張機能の JavaScript（生成物の置き場所）と試験・文書だけ。`guest/`・`windows/`・`mac/` は変わっていない。darwin-arm64 VSIX の同梱部品を v5.1.0 の VSIX と比べると、違いは `arm64/Image` の 108 バイト（13 か所）だけで、内訳はカーネルの GNU build-id（20 バイト）と、Go が埋め込む `vcs.revision`（d249d52）・`vcs.time`（2 か所）だった。Mac の kernel の実機での確認し直しは、5.1.0 と同じ判断で省いた |
| 2026-10-07 | **VS Code Marketplace に公開**（`vsce publish --packagePath`、5 つの VSIX）。手元に残っていた `vsce login usudonsdev` のトークンで公開できた。5.1.0 は Marketplace に出ていないので、ストア上は 5.0.0 の次が 5.1.1 である（5.1.0 の内容は 5.1.1 に含まれる）。linux-arm64 の 1 回目はギャラリー API のタイムアウトで失敗したので、linux-arm64・darwin-arm64・universal を出し直して通った。公開の前に `vsix.json` の sha256 と一致することを確かめた。Marketplace から取った 5 つの VSIX は gzip されていたので展開し、中身の sha256 が `vsix.json` と一致することを確かめた |
| 2026-10-07 | GitHub Release `v5.1.1` を公開した（下書きをやめた） |
| 2026-10-07 | いったん Open VSX は未公開だった。この機械に名前空間 `usudonsdev` のトークンが無く、`ovsx verify-pat` が入力を求めた |
| 2026-10-07 | 利用者が `ovsx login usudonsdev` したあと、**Open VSX に公開**（同じ 5 つの VSIX を `ovsx publish --packagePath`）。公開直後はレジストリが版を有効にするまで公開 API から見えず、linux-x64 が最後だった。見えるようになってから取り直した 5 つの VSIX の sha256 が `vsix.json` と一致した。無効のまま残った版を消すと、その版番号は二度と使えない（`ovsx unpublish`）ので、消さずに有効化を待った |

### 3.4 5.1.2 の公開の記録（2026-10-12 に利用者が Mac から公開した）

> 2026-10-14 の訂正：このとき私（Windows 側のエージェント）は、Windows の機械で公開に失敗したまま止まっていると思い込み、「5.1.2 は出さずに 5.2.0 にまとめた」と書いたが、**利用者が 2026-10-12 に Mac から公開していた**（ストアの今の版を確かめずに書いた誤り）。観測できたこと：GitHub Release `v5.1.2` が 2026-10-12 07:15 UTC に公開（下書きでない）、VS Code Marketplace の `usudonsdev.microgit` に 5.1.2 が 5 つのプラットフォームで 07:16 UTC、Open VSX に 5.1.2 が 07:23 UTC。公開のときの sha256 の確認など、Mac 側で何をしたかは、このリポジトリには記録が無い。5.1.3（テストの修正）だけは出さず、5.2.0 にまとめた（§3.5）。下の表の最後の行（Windows の機械での公開の失敗）は、その前の出来事。

利用者の決定（2026-10-09）：ストアの説明文を初めての人向けに書き直した（`README-marketplace.md`）ので、パッチ 5.1.2 として公開する。公開先は、まず VS Code Marketplace だけ（Open VSX は後で）。公開の作業は利用者が Mac から行う（[mac-handoff.md](./mac-handoff.md) §2）。

| 日付 | できごと |
|---|---|
| 2026-10-09 | PR #63 を `master` にマージ（d0c5106）。PR の package.yml（run 37879013607）で 5 つの VSIX の作成と 5 つの環境の確認が通った |
| 2026-10-09 | `master` の d0c5106 に `v5.1.2` のタグを打って push した。package.yml（run 37880129730）が 5 つの環境の確認を通り、GitHub Release の下書きを作った |
| 2026-10-09 | 下書きの 5 つの VSIX の sha256 が `vsix.json` と一致した。VSIX の `extension/readme.md` が `README-marketplace.md` の文（初めての人向け）であることを確かめた |
| 2026-10-09 | v5.1.1 からのソースの差分に `guest/`・`mac/`・`windows/`・`src/` は無い。darwin-arm64 VSIX を v5.1.1 と比べると、違いは `readme.md`・`changelog.md`・`package.json`・`extension.vsixmanifest`（版と説明文）と、`arm64/Image` の 98 バイト（Go が埋め込む `vcs.revision`（d249d52 → d0c5106）・`vcs.time` と、それに伴う値）だけ。`out/` の JavaScript と `microgit-vm` は同じ。Mac の kernel の実機での確認し直しは、5.1.1 と同じ判断で省ける |
| 2026-10-09 | **VS Code Marketplace への公開は失敗した**（Windows の機械から `vsce publish --packagePath`）。「Access Denied: The Personal Access Token used has expired」。1 つ目（win32-x64）で止まったので、何も公開されていない（公開 API の版は 5.1.1 のまま）。GitHub Release は下書きのまま |
| — | **残り**：新しいトークンで Marketplace に公開 → 配られた VSIX の確認 → GitHub Release の公開 → この表と CHANGELOG の日付の更新。Open VSX は後で |


### 3.5 5.2.0 の公開の記録（途中）

利用者の決定（2026-10-14）：保存のあとの止まりをなくす変更（#72・#73）、保存のたびの表示をやめる変更（#68）、ストアの説明文の書き直し、テストの修正を、マイナー版 5.2.0 としてまとめて出す（新しい設定が増え、既定の見え方が変わるため。5.1.0 で保存の速さの改善（#49）をマイナー版にしたのと同じ）。5.1.2 は 2026-10-12 に公開済み（§3.4）。5.1.3（テストの修正）はストアに出さず、5.2.0 にまとめる。公開先は、まず VS Code Marketplace だけ（Open VSX は後で）。公開の作業は利用者が Mac から行う（[mac-handoff.md](./mac-handoff.md) §2）。

| 日付 | できごと |
|---|---|
| 2026-10-14 | #69（#68）・#75（#73）・#74（#72）を master にマージ。それぞれ Opus・Sonnet のレビューを通した（#72 は Opus の独立レビューと Sonnet の敵対的レビュー、#73 は Sonnet のクロスレビュー。指摘は直した） |
| 2026-10-14 | 効果：保存のあとの止まり（拡張機能ホストのイベントループ）の中央値が、手元の Windows で 0.3 秒後の後片付け 240 → 17 ms、1.5 秒後の共有 528 → 16 ms。CI の 5 環境（2 回）でも、Linux・Windows とも 4〜17 ms になった（[save-bottleneck-investigation.md](./save-bottleneck-investigation.md) §10） |
| 2026-10-14 | 版を 5.2.0 にする PR #76 を master にマージ（8beabbf）。PR の package.yml（run 38438657469）で、master に入れた #68・#72・#73 が合わさった状態が、Windows・Linux・macOS の 5 つの環境（カーネル版と Node.js 版）で通った |
| 2026-10-14 | 版が 5.2.0、タグを打つコミットが master の先頭（8beabbf）であることを確かめてから、`v5.2.0` のタグを打って push（5.0.0 のときの、古い master にタグを打った失敗の再発防止）。package.yml（run 38440832448）が 5 つの環境の確認を通り、GitHub Release の **下書き**（VSIX 5 つと `vsix.json`）を作った |
| 2026-10-14 | 下書きの 5 つの VSIX の sha256 が `vsix.json` と一致した。VSIX の版が 5.2.0、`extension/readme.md` が `README-marketplace.md` の文（初めての人向け）であることを確かめた |
| 2026-10-14 | v5.1.1 の darwin-arm64 VSIX と比べた：`guest/`・`mac/`・`windows/` のソースは変わっていない。`microgit-vm` は同じ。違うのは拡張機能の JavaScript（`extension.js`・`fastMicroCommit.js`・`shadowStore.js`・`ui.js` と、新しい `publishQueue.js`・`refreshGate.js`・`saveStatus.js`）、版と説明文、`arm64/Image` の 110 バイト（Go が埋め込む `vcs.revision`（d249d52 → 8beabbf）・`vcs.time` と、それに伴う値）だけ。Mac の kernel の実機での確認し直しは、5.1.1 と同じ判断で省ける（`src/kernel/` は変わっていない）。ただし拡張機能の動きは変わったので、公開の前に、下書きの VSIX を手元で確かめること |
| — | **残り**：利用者が Mac で、新しいトークンを登録して VS Code Marketplace に公開（[mac-handoff.md](./mac-handoff.md) §2）→ 配られた VSIX の確認 → GitHub Release の公開 → この表の更新。Open VSX は後で |

## 4. 公開方針（2026-09-28 確定）

| # | 事項 | 決定 |
|---|---|---|
| 1 | Marketplace のリポジトリURL | `https://github.com/usudonsdev/microgit`（2026-10-02、利用者の決定でリポジトリの名前を microgit-test から microgit に変えた。古い URL は GitHub が転送する）。Go の agent のモジュール名（`guest/agent/go.mod`）は、ゲストの部品を作り直さないように古い名前のまま |
| 2 | 著作権者 | `usudonsdev` |
| 3 | O-5：自作のOverlayFS部品 | verEve本体と同じMIT。別リポジトリへ分離する時点で再検討 |
| 4 | GPL / LGPLのソース | 各GitHub Releaseに、対応する実行物と同時にソース一式を置く。書面による申し出方式は採らない |
| 5 | Windows / macOS のコード署名 | Windowsは未署名、Macはad-hoc署名。Developer ID / notarizationは行わず、OSに止められた場合はNode.js版へフォールバック |
| 6 | OverlayFS部品の置き場所 | 5.xではverEve本体に同梱。Phase 4で分離の必要性を再評価 |

## 5. ライセンスとソース（NFR-7）

- 同梱する部品とライセンスは [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。ライセンスの文書は VSIX の `resources/kernel/licenses/` と `resources/kernel/win32-x64/qemu/licenses/` に入る
- DLL（GLib など）は Fedora 44 の MinGW のパッケージのもの。どの DLL がどのパッケージから来たか、その版・ライセンス・ソース RPM は、ビルドのときに `rpm` に聞いて `packages.tsv` に書く（`windows/qemu/build.sh`）。ソース RPM も同じコンテナで取る（あとで取り直すと版がずれる）
- ソース一式（カーネルと QEMU の tarball、DLL のソース RPM、ビルドの設定と手順、`SHA256SUMS`）は `package.yml` の成果物 `third-party-sources` と、タグのときは GitHub Release の `third-party-sources-<tag>.tar`
- GPLv2 の第 3 節は、実行形式を配るときに、ソースを一緒に渡すか、書面で申し出るかを求める。ダウンロードの場所で配るなら「同じ場所から」ソースを取れるようにすることでもよい。Marketplace（VSIX の置き場所）と GitHub Release（ソースの置き場所）は別の場所なので、厳密さを求めるなら §4 の 4 で書面による申し出を足す
- **GitHub Release を削除しない（運用ルール、診断 L-11・2026-10-26）**：Marketplace と Open VSX で配る VSIX には GPL・LGPL の部品（カーネル、QEMU など）の実行形式が入るが、対応するソース（`third-party-sources-<tag>.tar`）を置いているのは GitHub Release だけである。上の GPLv2 第 3 節の「同じ場所から取れる」「実行形式を配る限り」という前提は、この Release が残っていることに依存する。したがって：
  - 公開済みの版（Marketplace か Open VSX に出した版）の GitHub Release、その `third-party-sources-<tag>.tar` と `SHA256SUMS` は、**消さない・下書きに戻さない・アセットを差し替えない**。誤って公開した版でも、先に Marketplace と Open VSX から取り下げ（unpublish）、ストアに出ていない状態を確かめてから消す（Marketplace の取り下げでも、すでに入れた利用者の手元には VSIX が残る点に注意）
  - リポジトリの名前変更・移転・可視性の変更（private 化）・アーカイブ・削除も、Release の URL に影響しうるので、行う前にこのルールを確かめる（名前の変更は GitHub が転送するが、新しい同名のリポジトリを作ると転送が切れる）
  - 古い版の Release を整理したくなったときも、ストアにその版が残っている間は消さない。ストアから取り下げたあとに消してよいか（取り下げた後も、配った VSIX を持つ人にソースを渡す義務がどれだけ続くか）は運営者の判断【要確認】
  - 将来 Release 以外の場所（別リポジトリ、Releases 以外の保管先）に移す場合は、先に移し先から取れることを確かめ、このファイルと THIRD_PARTY_NOTICES.md の「Source code」の記述を同じ変更で直す

## 6. Windows のセキュリティ機能と、同梱の QEMU

- **SmartScreen**：インターネットから取ってきた印（Mark of the Web）の付いたファイルを、エクスプローラーなどから開くときに確かめる。verEve は VS Code が自分で展開した VSIX の中の QEMU を子プロセスとして起動するので、ふつうは出ない（手元の Windows 11 で、VSIX を VS Code の CLI で入れて起動し、警告は出なかった）
- **Smart App Control**（Windows 11）：有効にしていると、クラウドでの評判が無く、有効な署名も無い実行ファイルと DLL を、子プロセスとして起動しても止める。自前でビルドした QEMU は評判が無いので、止められる見込みが高い。verEve は QEMU を起動したあと agent の「準備完了」の応答を待つので、止められれば起動の失敗として扱い、Node.js 版に切り替わる（機能は失われない）。避けるには Authenticode のコード署名が要る（§4 の 5）。Smart App Control が有効な PC での確認はしていない
- **ウイルス対策ソフト**：QEMU そのものは広く使われているが、見慣れない場所から仮想マシンを起動する動きを止める製品がありうる。その場合も Node.js 版に切り替わる
- **仮想化機能の有無**：WHPX（Windows ハイパーバイザー プラットフォーム）が無効なら TCG（CPU のエミュレーション）で動く。管理者権限は要らない

## 7. セキュリティの境界（TCG）

QEMU のセキュリティの方針では、TCG（CPU のエミュレーション）で動かす使い方は「仮想化の使い方ではない」とされ、TCG の不具合はセキュリティの不具合として扱われない（ゲストの隔離を当てにしてはいけない）。仮想化の使い方として挙がっているのは KVM や HVF のようなハードウェアの仮想化で、マシンの種類では x86_64 の `q35` がその対象に入っている。

verEve では：

- ゲストに入るのは verEve が作ったカーネルと agent だけで、外から届くのは **利用者のワークスペースのファイルの名前と中身** だけ。ゲストの OverlayFS はファイルの中身を解釈しない（バイト列として置くだけ）
- ゲストから返ってくるものは、ホストの Boundary Guard が検証してから反映する（ADR-0009）。ゲストが乗っ取られても、ワークスペースに書かれるのは検証を通ったものだけ
- ただし、WHPX が無効で TCG で動いている PC では、「ゲストのカーネルが乗っ取られても QEMU の外には出られない」とは言えない。要件定義書 §7.3 が「ゲストカーネルの更新頻度」を緩められる理由に挙げた「侵害されても VM 内に閉じる」は、TCG では弱まる（要件定義書 §7.5）。心配な利用者は `microgit.kernel.accel` を `whpx` にする（WHPX が使えなければ Node.js 版になる）か、`microgit.overlayBackend` を `nodejs` にする

## 8. 同梱する部品の更新方針（O-6）

| 部品 | 追う系列 | 定期の更新 | 臨時の更新 | 更新の確かめ方 |
|---|---|---|---|---|
| Linux カーネル | kernel.org の長期サポート版（今は 6.18.y） | verEve のマイナー版を出すたびに、その系列の最新に上げる | 有効にしている機能（OverlayFS、tmpfs、virtio-console・virtio-pci、agent が使うシステムコール）に関わる脆弱性が出たとき。`CONFIG_NET` を無効にしているので、ネットワークの脆弱性は関係ない | `guest/kernel/version.env` を kernel.org の `sha256sums.asc` の値で更新 → guest.yml（ゴールデンテスト、差分テスト、再現可能なビルド）→ package.yml |
| QEMU | 安定版の最新のパッチ版 | 同上 | `q35`、virtio-serial、WHPX に関わるセキュリティの勧告が出たとき（TCG はセキュリティの対象外、§7） | `windows/qemu/version.env` → qemu-windows.yml → package.yml |
| DLL（GLib など） | Fedora の MinGW のパッケージ | QEMU を作り直すたびに、そのときの最新が入る | GLib などに脆弱性が出たとき、QEMU を作り直す | `packages.tsv` の版を前の版と比べる |
| Go（agent） | Go のサポート中の版（新しい 2 つ） | 同上 | agent が使う標準ライブラリ（os、syscall、encoding/json、bufio など）に関わるセキュリティのリリースが出たとき | `guest/kernel/version.env` の `GO_VERSION` → guest.yml |

- 系列を変えるとき（6.18 から次の長期サポート版へ、など）は、ゴールデンテストをそのカーネルで取り直して、期待値が変わらないことを確かめる（変われば ADR を書く）
- 新しい版が出たかを自動で知らせる仕組み（kernel.org の `releases.json` などを定期的に見て Issue を立てるワークフロー）はまだ無い

## 9. CI での公開（release.yml、2026-12-15〜）

運営者の依頼（2026-12-15）「CI/CD でマーケットプレイスに出すまでできるパイプライン。対象は VS Code（Marketplace）と VSIX（Open VSX）」。

### 9.0 流れ

`v<版>` のタグを push すると、`.github/workflows/release.yml` が次の順に動く。

| 段 | ジョブ | すること |
|---|---|---|
| 1 | preflight | タグと `package.json` の版が同じか、`CHANGELOG.md` に `## [<版>]` があるか、`check-versions --strict`、認証の設定（§9.2）、2 つの Environment に承認者が付いているか（§9.1）。承認の前に人が確かめること（§9.3）を、実行の Summary に出す |
| 2 | build | `package.yml` を呼ぶ（ゲスト・QEMU・Mac の部品を作り、5 つの VSIX を作り、5 つの環境で入れて試す。§1・§2） |
| 3 | draft-release | GitHub Release の**下書き**を作る（VSIX、`vsix.json`、GPL・LGPL の部品のソース）。やり直しのときは下書きの中身を差し替える。公開済みの Release は差し替えない |
| 4 | publish-marketplace | **Environment `marketplace` の承認を待つ。** 承認されたら、`vsix.json` の sha256 を確かめ、`vsce publish --packagePath <5 つ>` で公開する。そのあと、Marketplace から配られる 5 つの VSIX が CI のものとバイト単位で同じになるまで待って確かめる（最大 45 分。`scripts/verify-published.mjs`） |
| 4 | publish-openvsx | **Environment `open-vsx` の承認を待つ。** `ovsx publish --packagePath <5 つ>` のあと、同じ確かめ（最大 20 分） |
| 5 | finalize | 両方が通ったら、GitHub Release の下書きを公開する |

- 公開に使う道具の版は、`release.yml` の `VSCE_VERSION`（@vscode/vsce 4.1.1）と `OVSX_VERSION`（ovsx 1.5.0）で固定した。どちらも 2026-12-15 に npm で `--help` を見て、`--oidc`・`--azure-credential`・`--trusted-publishing`・`--skip-duplicate` があることを確かめた。
- **やり直し**：公開の途中で失敗したら（例：Marketplace は通り、Open VSX が落ちた）、Actions の画面で失敗したジョブだけを再実行するか、タグを選んで `workflow_dispatch`（`dry_run` を外す）で流し直す。`--skip-duplicate` なので、公開済みの方は飛ばす。**タグを付け直したり、同じ版で別の VSIX を作り直したりしない**（Marketplace は同じ版番号を使い直せず、ストアと GitHub Release の VSIX が食い違う）。
- **練習**：ブランチの上で `workflow_dispatch` を流すと、公開しない（作る・試す・認証の設定の確認・道具が使えることの確認まで）。初めての公開の前に一度流す。
- 公開のあとに人がすること：`CHANGELOG.md` の見出しに公開日を入れる。この文書の §3 に公開の記録を書く。

#### 決めたことと、採らなかった案

| 決めたこと | 理由 | 採らなかった案 |
|---|---|---|
| 公開の前に人の承認を挟む（Environment の Required reviewers） | Mac の kernel 経路は CI で確かめられず、実機での確認が公開の条件（§2）。Marketplace の版は取り消せない | タグを打ったら全自動で公開する（Mac の確認を飛ばせてしまう） |
| 承認者が付いていなければ preflight で止める | Environment を作らずにジョブが参照すると、GitHub が保護なしの Environment を自動で作り、承認なしで公開されてしまう | 運用の注意として書くだけ |
| ストアから配られる VSIX を落として sha256 を照らす | 5.x では手でしていた（§3.1）。「公開したもの＝確かめたもの」を毎回保証する | 公開のコマンドが成功したことだけを見る |
| 認証を変数で選べるようにする（§9.2） | Marketplace の鍵の仕組みが移り変わりの最中で、どれが使えるか確かめきれていない | 1 つに決め打ちする |
| `package.yml` からタグの起動と Release の作成を外し、`release.yml` から呼ぶ | タグで 2 回作らないため。作る・試すと公開を分け、PR では公開に触れない | `package.yml` に公開まで足す |
| `mac-helper` と Mac の確認を `macos-14` から `macos-15` に | GitHub が macOS 14 の runner を 2026-11-02 に廃止し、11-28 から `mac-helper` が毎回取り消されて VSIX が作れなかった | — |

### 9.1 一度だけの準備：Environment

GitHub のリポジトリの Settings → Environments で、次の 2 つを作る。

| Environment | 設定 |
|---|---|
| `marketplace` | Required reviewers に運営者を入れる。Deployment branches and tags を「Selected」にして、タグ `v*` だけを許す。認証に PAT を使うなら、Secret `VSCE_PAT` をここに置く |
| `open-vsx` | 同じ。PAT を使うなら Secret `OVSX_PAT` をここに置く |

承認者が付いていないと、preflight が止まる。どうしても承認なしで流すときだけ、リポジトリの変数 `ALLOW_UNPROTECTED_PUBLISH=true` を置く（勧めない）。

### 9.2 一度だけの準備：認証の選び方

リポジトリの Settings → Secrets and variables → Actions → **Variables** に置く。

| 変数 | 値 | 要るもの |
|---|---|---|
| `MARKETPLACE_AUTH` | `oidc` | Marketplace の発行者 `usudonsdev` の管理画面で、このリポジトリとワークフロー `release.yml`（Environment `marketplace`）の trusted publishing を登録する。鍵は要らない |
| | `azure` | Microsoft Entra ID のアプリかマネージド ID に、GitHub Actions の federated credential（リポジトリ `usudonsdev/microgit`、Environment `marketplace`）を付ける。その ID を Marketplace の発行者のメンバー（Creator 以上）に加える。変数 `AZURE_CLIENT_ID`・`AZURE_TENANT_ID` を置く |
| | `pat` | Environment `marketplace` の Secret `VSCE_PAT` |
| `OPENVSX_AUTH` | `oidc` | Open VSX の名前空間 `usudonsdev` の設定で、このリポジトリを trusted publisher として登録する（非公開のリポジトリなら登録コードが要るが、このリポジトリは公開） |
| | `pat` | Environment `open-vsx` の Secret `OVSX_PAT`（open-vsx.org のアクセストークン。5.x の公開に使ったもの） |

**確かめられていないこと（2026-12-15。この環境から code.visualstudio.com・open-vsx.org の文書に届かなかった）：**

- 【未確認】Marketplace の trusted publishing（`--oidc`）を、Marketplace 側がもう受け付けるか。vsce の README は「Marketplace に trusted publishing の方針を設定する」と書くが、その画面の場所と入れる項目は書いていない。`microsoft/vsmarketplace` の Issue #1422 は開いたままで、2026-10 に「Marketplace の裏側がまだ完全には対応していない（TrustedPublishingNotSupportedException）」という報告がある。**最初は `oidc` で練習ではなく本番を流し、失敗したら `azure` に切り替える**のが早い（失敗しても何も公開されない）。
- 【未確認】`azure` の手順は、Microsoft の文書ではなく Issue #1422 の利用者の手引きによる（マネージド ID の「Marketplace の ID」を `az rest -u https://app.vssps.visualstudio.com/_apis/profile/profiles/me` で調べ、発行者の Members に Creator として加える）。Azure のサブスクリプションが要る。
- 【未確認】Marketplace の「All accessible organizations」の PAT は 2026-12-01 に廃止と書いた（§3.1 の宿題）。`pat` は、まだ使える PAT があるときの逃げ道として残した。
- 【未確認】Open VSX の trusted publishing の登録の画面。ovsx 1.5.0 の `--trusted-publishing` と `--registrationCode` は確かめた。迷ったら、5.x と同じ `pat` が確実。

### 9.3 承認の前に人が確かめること

preflight が実行の Summary にも出す。

1. 下書きの GitHub Release の darwin-arm64 VSIX を Apple silicon 実機に入れ、`verEve: Overlay Status` が `active=kernel` で、成功した `lastCheckout` がある（§2 の公開条件。CI では代われない）
2. build の verify の 5 つの環境が、期待どおりのバックエンドで通っている
3. `CHANGELOG.md` の内容が正しい
4. Marketplace の版は取り消しても同じ版番号を使い直せない（§3）

## 10. ストアのページ（掲載情報）と、ダウンロード数の読み方

### 10.1 2 つのストアの数字は別のものを数えている（2026-12-19 に公開 API で確かめた）

| | Open VSX（`/api/usudonsdev/microgit`） | VS Code Marketplace（`extensionquery`、`flags: 914`） |
|---|---|---|
| ページに出る数字 | `downloadCount` 5499 | `install` 7 |
| 同じストアの別の数字 | —（版ごと・プラットフォームごとに問い合わせても同じ合計が返る） | `downloadCount` 749、`updateCount` 16 |
| 出ている版 | 11（3.3.0〜、2026-07-25 から） | 5.1.2 だけ |

- Marketplace のページの数字は **インストール数**、Open VSX の数字は **VSIX の取得回数**。同じ物差しなら 5499 対 749 で、運営者が見て「差が 800 倍に開いた」と感じたのは物差しの違いが大きい。
- Open VSX の取得回数には、ミラー・スキャナ・クローラの取得、版の更新、Cursor・VSCodium など Open VSX を取得元にするエディタ（運営者自身の Cursor を含む）が入る（推測。Open VSX は内訳を公開しない）。新しい版を出さなくても増え続ける。
- **Cursor の利用者は Marketplace の数字にならない**（Cursor は Open VSX から取る、と理解している。未確認）。Marketplace の数字を伸ばせるのは VS Code の利用者だけ。人の関心は、Marketplace の発行者ページ（Publisher Hub）の Reports → Acquisition（閲覧・インストールの日ごと）で見る。

### 10.2 掲載情報を直した（6.0.0 に入れた。未公開）

2026-12-19 時点の Marketplace のページは 5.1.2 のままで、表示名 MicroGit、短い説明が専門用語（「ブランチ専属マイクロ履歴・メインコミット区間 UI・Overlay checkout・refs/microgit 共有」）、アイコン無し（灰色の既定）、`keywords` 無し、説明文は日本語だけだった。同じことをする拡張を探す人は「local history」で検索する（Marketplace で 1 位の「Local History」はインストール約 106 万）。そこで：

| 項目 | 変更 | 理由・却下した案 |
|---|---|---|
| アイコン | `media/vereve.png`（256×256 の PNG。`package.json` の `icon`）。元は `assets/vereve-icon.svg`（VSIX に入れない） | Marketplace のアイコンは PNG が要る（SVG 不可）。アクティビティバー用の `media/vereve.svg`（灰色の線だけ）をそのまま書き出すと白いページで見えないので、青い角丸の地に時計・戻る矢印・保存ごとの点を描いた別の絵にした。48 px でも形が分かることを確かめた。書き出しは Playwright の Chromium で SVG を表示して撮った |
| 短い説明（`description`） | 英語を先、日本語をあと（`/` で区切る） | 検索と一覧は英語の利用者が大半。日本語だけだと英語の検索に引っかからない。英語だけにする案は、日本語の記事から来る人のために却下 |
| `keywords` | `local history`・`history`・`snapshot`・`auto save`・`undo`・`restore`・`backup`・`time machine`・`version control`・`git`・`ローカル履歴`・`履歴` | 探す人の言葉。vsce の上限（30 個）より十分少なくした |
| 説明文（`README-marketplace.md`） | 冒頭に英語版を足し、その後に「日本語」の見出しで従来の日本語の説明 | 英語の内容は日本語の説明の要約（「困ったとき」の表などは省いた）。日本語の説明を直したら英語版も合わせる |
| VSIX の確認（`scripts/package-vsix.mjs`） | 入ってよいものの一覧に `extension/media/*.png` を足した | 足さないと PNG が「一覧に無い」として止まる |

**まだしていないこと（次の候補）**：6.0.0 を公開する（CI での公開の準備は §9）。

### 10.3 表示名に検索語を足した（2026-12-19、運営者の決定）

`displayName` を `verEve` → `verEve — Local History on every save` にした。表示名は Marketplace の検索の順位と一覧の見出しに強く効き、「verEve」だけでは何をするものか伝わらないため。

- 変えたのは `displayName` だけ。設定の見出し（`contributes.configuration.title`）、コマンドの接頭辞（`verEve: `）、ステータスバー、アクティビティバーの名前は `verEve` のまま（エディタの中では短い名前のほうが読みやすい）。拡張機能の一覧（サイドバー）では長い表示名が出る。
- 単体テスト `src/test/unit/manifestConsistency.test.ts` の期待値も合わせた。
- 却下した案：`verEve (Local History)`（検索語として「on every save」が既存の「Local History」との違いを言えない）、表示名を変えず `keywords` だけに頼る（`keywords` は表示名ほど順位に効かない、と理解している。未確認）。

### 10.4 ストアへのリンク（2026-12-20）

- **訂正**：§10.2 の初版（2026-12-19）に「README・記事のどこにも Marketplace へのリンクが無い」と書いたが、誤り（`docs/` だけを検索して `articles/` を見ていなかった）。Zenn の記事 5 本（`articles/523b53216ae3b7.md`・`release2_0_0_branch.md`・`article-zenn-microgit-overlaygit.md`・`microgit-v5-kernel-overlay.md`・`microgit-save-bottleneck-was-the-test.md`）は、末尾ですでに Marketplace（`usudonsdev.microgit`）にリンクしている。うち 3 本は Open VSX にもリンクしている。記事は変えていない。Qiita に反映している記事（`qiita/items.json`）に verEve の記事は無い
- 無かったのは `README.md` だけ。冒頭に「インストール」の節を足し、VS Code は Marketplace、Cursor・VSCodium などは Open VSX と分けて置いた
- リンク先は、**今公開中の旧 ID `usudonsdev.microgit`** にした。`usudonsdev.vereve` はまだ公開していないので、リンクしてもページが無い。却下した案：新しい ID に先にリンクする（6.0.0 を公開するまで README のリンクが切れる）
- **6.0.0 を公開したら**：README のリンクを `usudonsdev.vereve` に差し替え、節の注記を消す。記事のリンクは旧 ID のままでよい（旧拡張を非推奨にすると、Marketplace のページが移行先を案内するので切れない）
