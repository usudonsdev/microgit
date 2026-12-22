# TranslayFS を verEve に使えるか：評価

| 項目 | 内容 |
|---|---|
| 版 | 初版（2026-12-15） |
| 目的 | 運営者の依頼「TranslayFS の活用を検討して」に答える。TranslayFS が何をするかを一次資料で確かめ、verEve のどこでコピーアップ（copy-up）が起きているかをコードから特定し、使う価値・費用・代わりの手段・進め方を決める |
| 結論（先に） | **今の verEve（保存→記録、過去に戻る）には効かない。** コピーアップがほぼ起きない作りで、起きても測られた律速ではない。効く見込みがあるのは計画段階の **ビルド検証エンジン**（[build-verification-engine.md](./build-verification-engine.md)、[overlayfs-research-directions.md](./overlayfs-research-directions.md) 案 3）だけで、そこでも先に **reflink できる upper（XFS・btrfs）による上流のクローン・コピーアップ** を測るべき。TranslayFS は「関連研究として位置づける」＋「必要が測れたときだけゲストのカーネルで試作する」 |
| 関連 | [kernel-backend.md](./kernel-backend.md)、[NodeOverlay.md](./NodeOverlay.md)、[save-bottleneck-investigation.md](./save-bottleneck-investigation.md)、[research-status.md](./research-status.md)、ADR-0003・0004・0005、`guest/agent/overlay.go`、`guest/kernel/microgit.config` |

## 0. 信頼度の印

[non-engineer-history-storage-survey.md](./non-engineer-history-storage-survey.md) と同じ印を使う。

- 【本文】一次資料の本文を読んだ
- 【要旨】要旨か書誌だけを読んだ
- 【コード】verEve のリポジトリのコード・設定を読んで確かめた
- 【計測】verEve の既存の計測（docs に数値がある）
- 【推測】調査者の判断・記憶による。確かめていない
- 【未確認】確かめようとしたが確かめられなかった

---

## 1. TranslayFS とは

### 1.1 資料

| 資料 | 読んだ範囲 | 入手先 |
|---|---|---|
| 佐藤寛文「コンテナ型仮想化におけるディスクアクセス性能の改善」九州工業大学大学院 情報工学府 修士論文 概要（2019、光来研究室） | 【本文】（概要 1 枚） | 運営者の Drive（`webfetch-1791480299789-cm8tlw.pdf`）。公開元は `https://www.ksl.ci.kyutech.ac.jp/papers/2019/satou-master2019-abst.pdf`（検索結果で確認） |
| H. Satou, K. Kourai, "Prevention of a DoS Attack with Copy-on-write in the Overlay Filesystem," IEEE DASC/PiCom/CBDCom/CyberSciTech 2021, pp. 76–83, DOI 10.1109/DASC-PICom-CBDCom-CyberSciTech52372.2021.00026 | 【本文】（全 8 ページ） | 運営者の Drive（`Prevention_of_a_DoS_Attack_with_Copy-on-write_in_the_Overlay_Filesystem.pdf`）。オープンな写しが `core.ac.uk/download/520130582.pdf` にある（検索結果で確認。本文は Drive の版で読んだ） |
| 佐藤・光来、コンピュータセキュリティシンポジウム 2018（CSS2018）の予稿 `https://www.ksl.ci.kyutech.ac.jp/papers/2018/satou-css2018.pdf` | 【未確認】 | 運営者の研究活動ログ（Drive の `研究活動ログ.md`、2026-06-27「関連１」）に URL だけある。この調査では開いていない |
| 九工大リポジトリ `kyutech.repo.nii.ac.jp/record/6202`（RECN 2018-47） | 【未確認】 | 検索結果に出たが、この環境のネットワーク設定で `kyutech.repo.nii.ac.jp`・`core.ac.uk` に届かなかった |

運営者の研究活動ログ（2026-07-10）に「OverlayGit（関連２）を理解する → TranslayFS（関連１）を理解する → Multiverse filesystem について考える」とあり、TranslayFS は卒業研究の関連研究の系譜に既に入っている。

### 1.2 仕組み

| 点 | OverlayFS（上流） | TranslayFS |
|---|---|---|
| 下の層のファイルを書き込み可で open | その場でファイル全体を upper へコピー（コピーアップ）。書かずに閉じてもコピーする【本文】 | コピーしない。lower のファイルを、書き込み系のフラグ（`O_WRONLY`・`O_RDWR`・`O_APPEND`・`O_TRUNC`・`O_CREAT`）を外して開くだけ【本文】 |
| 最初の write | （open で済んでいる） | upper に、lower と同じ属性・同じ大きさの **スパースファイル**（全部ホール）を作る（大きさ 0 で作って伸ばす）。4 KiB ブロック単位で、書いた範囲だけを書く。ブロックの一部だけを書くときは、そのブロックの残りだけを lower から写す（1 回の write で先頭と末尾の最大 2 ブロック、各 4095 バイト未満）【本文】 |
| read | open 後は upper か lower の実ファイルを直接読む。余計な費用なし【本文】 | ブロックごとに、upper のスパースファイルのそのブロックがホールかを調べ、ホールなら lower、そうでなければ upper から読む【本文】 |
| ホールの判定 | — | カーネル内の `bmap`（FIBMAP 相当：論理ブロック番号→物理ブロック番号。0 ならホール）。FIEMAP・`SEEK_HOLE` も検討したが、ブロック番号を直接引ける bmap を選んだ【本文】 |
| 実装 | — | Linux 4.4 の OverlayFS を改造。評価は ext4 を upper・lower にして行った【本文】 |

### 1.3 数値

| 計測 | OverlayFS | TranslayFS | 出典 |
|---|---|---|---|
| 10 GB のファイルを open → 1 バイト write → close | 51.3 秒 | 4.1 ms | 修論概要【本文】 |
| 同上（論文版） | 51 秒 | 336〜339 µs（大きさに依らない） | 2021 論文 §5.2【本文】 |
| 書き込み可で open → close | 10 GB で約 50 秒（大きさに比例） | 125〜127 µs | 2021 論文 §5.1【本文】 |
| 2 回目の write（同じブロック） | — | +4〜9 µs | 同 §5.2【本文】 |
| 2 回目の write（別のブロック、部分コピーあり） | — | +75〜89 µs | 同 §5.2【本文】 |
| ランダム write（10 GB、合計 1%） | — | 1 バイトずつだと 95% 低下、41 バイトで 39% 低下。78 バイト以上で OverlayFS を上回り、4 KiB 単位で 12 倍 | 同 §5.3【本文】 |
| 両方の層にあるファイルの順次 read | — | 0.4〜3.8% 低下（概要では 3.9%） | 同 §5.4【本文】・概要【本文】 |
| 片方の層だけにあるファイルの read | — | 最大 0.5% 低下 | 同 §5.4【本文】 |

実験環境は Core i7-3770・メモリ 8 GB・SATA の HDD・Linux 4.4.0・Docker 1.13.1【本文】。HDD なので、コピーアップの 51 秒はディスクの帯域でほぼ決まっている【推測】。

### 1.4 論文に書かれていないこと・見つからなかったもの

| 項目 | 状態 |
|---|---|
| ソースコードの公開 | 【未確認】GitHub などを "TranslayFS" で検索して見つからなかった。論文にもリポジトリの記載は無い【本文】 |
| ライセンス | 【未確認】。Linux の OverlayFS を改造したカーネルのコードなので、配布するなら GPL-2.0 になる【推測】 |
| 上流への提案（LKML など） | 見つからなかった【未確認】 |
| 2 層を超える積み重ね | 論文は upper と lower の 2 層だけを説明している【本文】。「スパースファイルの upper が、さらに上の層の lower になる」場合（凍結した層を積む verEve の使い方）の扱いは書かれていない |
| `O_TRUNC`・`truncate`・`fallocate`・`mmap` の扱い | lower を開くときに `O_TRUNC` を外すことだけ書いてある【本文】。upper 側でどう切り詰めを表すか、mmap の書き込みをどう扱うかは書かれていない |
| 将来の課題 | 概要は「読み込み性能の向上」と「2 回目以降の書き込みの性能向上」【本文】。論文は「ある時点で全ブロックを upper へ写して OverlayFS に戻す（両者の統合）」【本文】 |
| 論文自身が挙げる代わり | reflink・重複排除ができる FS（ZFS・btrfs・APFS）を upper・lower に使えば、コピーアップの費用は下がる、と §6 で認めている【本文】。Linux 5.10 の `volatile` オプション（コピーアップの sync を省く）にも触れている【本文】 |

---

## 2. verEve のどこでコピーアップが起きるか

### 2.1 層の作りと mount の形（3 つのバックエンド共通の agent）

【コード】`guest/agent/overlay.go`

| 操作 | lower | upper | 書き込み | コピーアップ |
|---|---|---|---|---|
| `commit`（保存ごとの層づくり） | 親までの凍結した層（`l0`…）と空の `base` | 新しい空の `l<n>`（終わったら unmount して凍結し、子の lower になる） | あり | **ほぼ起きない**（下記） |
| `view`・`readMany`・`readChunk`（過去に戻る） | 自分までの凍結した層 | なし（`MS_RDONLY`、upperdir なし） | なし | **起きない** |
| mount オプション | `userxattr,redirect_dir=nofollow,index=off,metacopy=off,xino=off`（ADR-0005。ホストの Linux もゲストも同じ文字列） | | | |

`commit` が当てる op は、ホスト側の `src/kernel/layerFeeder.ts` が作る【コード】。

- 消えたパス → `["rmdir", path]`（whiteout を作るだけ。データのコピーは無い）
- 追加・変更 → `["writeb64", path, base64, mode]` か `["writeupload", ...]`。agent の `writeFileReplacing` は Go の `os.WriteFile`（`O_WRONLY|O_CREAT|O_TRUNC`）でファイル全体を書き直す

つまり verEve は **ファイルを部分的に書き換えない**。保存されたファイルの新しい中身を Git の blob からまるごと書く。

- 新しいファイル：lower に無いので、コピーアップは無い
- 変更したファイル：lower にあるファイルを `O_TRUNC` 付きで書き込み可で開く。OverlayFS はここでコピーアップする。`O_TRUNC` のときにデータの複写を省くかは版によるかもしれない【推測：未確認。上流の `copy_up.c` を読んで確かめる】。省かない場合でも、写す量は **そのファイル 1 つ分** で、直後に全部上書きされる
- `mv`（`rename-file`・`rename-dir` のゴールデンのシナリオ）：lower のファイルの rename はコピーアップを伴い、ディレクトリは EXDEV → `copyTree`。ただし `layerFeeder.ts` は `mv` を出さない（rename は「消す＋足す」になる）ので、本番の経路では起きない【コード】

TranslayFS の利点は「大きいファイルの **一部** を書き換えるとき、写すのを書いた範囲だけにする」ことなので、**ファイル全体を書き直す verEve の commit では、利点が原理的に出ない**（全部書けば、スパースファイルも全部埋まる）。

### 2.2 ワークスペースはカーネルの overlay ではない

ワークスペース（VS Code が開いているフォルダ）は、ホストの普通のファイルシステムにある。エディタの書き込みは overlay を通らない。agent の overlay は、ホストが命令で中身を送り込み（commit）、命令で中身を読み出す（view・readMany）ための **アプリの中の道具** で、結果は Boundary Guard を通してワークスペースに写す（[kernel-backend.md](./kernel-backend.md) §6）【コード】。「ワークスペースそのものを overlay にする（保存＝凍結）」案は、Windows・macOS で成り立たず、Linux でも root か FUSE が要るので保留になっている（[research-status.md](./research-status.md) §2.4）。

したがって **利用者のエディタやビルドツールが、lower にある大きいファイルを書き換える経路は、今の verEve には無い。**

### 2.3 扱うファイルの大きさ

| 場面 | 大きさ | 出典 |
|---|---|---|
| 想定する中身 | ソースコード。保存 1 回で変わるのはふつう保存したファイル 1 つ | [kernel-backend.md](./kernel-backend.md) §5（delta は「保存したファイル 1 つだけ」のとき）【コード】 |
| ベンチ | 200 ファイル × 4 KiB（`scripts/bench-backends.mjs` の既定） | 【コード】 |
| E2E | 最大 3 MiB、700 ファイル（`scripts/test/kernel-backend-e2e.mjs`） | [kernel-backend.md](./kernel-backend.md) §8 |
| 1 回の commit の上限 | 90 MiB（超えると Node.js 版に切り替える。agent の 1 行の上限 128 MiB に base64 で収めるため） | 【コード】`maxUploadBytes`・`layerFeeder.ts` |
| 層の置き場 | ゲストは tmpfs（`/run/microgit`、既定メモリ 256 MB の半分）。ホストの Linux は `$XDG_RUNTIME_DIR/microgit`（tmpfs、カーネル 6.6 以降）か一時ディレクトリ | 【コード】`main.go`・`launchers.ts` |
| Boundary Guard の 1 ファイルの上限 | 512 MiB | 【コード】`boundaryGuard.ts` |

TranslayFS が効く「10 GB のファイルの 1 バイト」は、verEve のカーネル版ではそもそも運べない（90 MiB で Node.js 版に落ちる、tmpfs は数十〜百数十 MB）。大きいファイルで先に効いてくる費用は、コピーアップではなく **ホスト→ゲストの転送（base64、Windows の名前付きパイプ、Mac の 24 KiB ずつの stage）と、層を RAM に置くこと** である【推測：根拠は kernel-backend.md §4 の転送の表（16 MiB で 2.3 秒）】。

### 2.4 コピーアップは計測された律速か

いいえ【計測】。

- ゲストの中の処理（mount・書き込み・unmount を含む）は 1 ms 前後。VM の大きさ・起動・mount は保存の律速ではない（[save-bottleneck-investigation.md](./save-bottleneck-investigation.md) の結論 1）
- 2026-10-09 の CI：カーネル版の層づくりは Ubuntu 22.04 で 1.35 ms、Windows で 4.57 ms（うち VM との通信 2.78 ms）。mount・unmount はそれぞれ 0.3 ms 以下（[research-status.md](./research-status.md) §2.2）
- 今いちばん重いのは Node.js 版の層づくりと、Windows の記録の fsync（同上）。どちらにもカーネルのコピーアップは関わらない
- コピーアップの時間を単独で測った記録は無い【未確認】。ただし上の層づくり全体が 1〜5 ms なので、その一部であるコピーアップを消しても、利用者に分かる差にはならない

### 2.5 Node.js 版（OS mount なし）でのコピー

Node.js 版（[NodeOverlay.md](./NodeOverlay.md)）は「コピーアップ」という操作は持たないが、似たファイル全体の複写がある【コード】`src/overlay.ts`。

- `copyTreeBytes`（親のビュー → 子のビュー、`ensureExpandedView`・`expandViewAfterExport`）：`fs.copyFileSync(abs, to)` でツリー全体をバイトコピーする。一度過去に戻った後の保存では毎回走る（NodeOverlay.md の「残っているもの（#43）」）
- `linkOrCopyFile`：ハードリンクを試し、だめならコピー
- `applyLayerOntoMerge`：`fs.copyFileSync`

ここはファイル数・大きさに比例する費用で、**大きいファイルが入ったワークスペースでは TranslayFS の問題と同じ形（変わっていない中身の丸ごとの複写）が実際に出る**。ただし解決の手段はカーネルではなく、OS のファイルのクローン（§4.4）である。

---

## 3. verEve で効きうる場面

| # | 場面 | 今の状態 | TranslayFS で得るもの（見込み） | 根拠 |
|---|---|---|---|---|
| S-1 | 保存 → 層づくり（commit） | ファイル全体の書き直し。新規ファイルはコピーアップなし | **なし**。全部書くので、スパースファイルも全部埋まる。むしろ read が最大 3.8% 遅くなる側の費用だけが残りうる | §2.1【コード】、§1.3【本文】 |
| S-2 | 過去に戻る（view・readMany） | 読み取り専用 mount。コピーアップなし | **なし** | §2.1【コード】 |
| S-3 | 大きいアセット（画像・動画・学習済みモデル・データセット）を含むワークスペース | カーネル版は 90 MiB 超で Node.js 版に落ちる。Node.js 版はビューをバイトコピー | カーネル版では、転送の費用が先に効くので、TranslayFS の出番まで届かない。Node.js 版にはカーネルの FS は使えない | §2.3、§2.5【コード】 |
| S-4 | ビルド検証エンジン（計画中）：lane のキャッシュを凍結した lower に置き、ビルドツールが upper に書く | 未実装。[overlayfs-research-directions.md](./overlayfs-research-directions.md) §3 が OverlayFS 案を「見込み」で提案し、§3.3 で「SQLite 系・追記型のキャッシュは初めての書き換えでファイル全体をコピーする。reflink はブロック単位。ツールごとに測る」と既に書いている | **ここだけが本当の候補。** lower にある大きいキャッシュのファイルを一部だけ書き換えるツール（SQLite を使うもの、追記型のログ・パック、Gradle・ccache 類の索引など）で、初めての書き換えが O(ファイルの大きさ) → O(書いた量) になり、upper の使用量も書いた分だけになる | 同文書 §3.3【コード（文書）】、論文 §5【本文】 |
| S-5 | S-4 で「中身が変わったファイルだけ更新時刻を今にする」対策（同 §3.6 の 2） | 未実装 | 時刻だけの変更は、`metacopy=off` の今の設定では **データごとのコピーアップ** になる。TranslayFS でもこれは避けられない（属性の変更は write ではないので、別途 metacopy 相当が要る）【推測】。対象はソースファイルなので小さく、問題になりにくい | 【推測】 |
| S-6 | 研究の位置づけ（卒業研究の関連研究） | 研究活動ログに「関連１」として挙がっている | 実装しなくても、「OverlayFS のファイル単位の CoW の限界と、その対策の先行研究」として卒論の関連研究の節に入る。verEve の層は **ファイル全体の書き直し** なので影響を受けない、という整理自体が一つの主張になる | §1.1【本文】 |

S-4 の効果の大きさは、**ビルドツールが lower のキャッシュのファイルを「一部だけ」書き換えるか** で決まる。多くのビルドの成果物（`.tsbuildinfo`、cargo の `target/` の多く、webpack のパック）は、書き換えのたびに新しいファイルを作るか全部書き直す【推測】。その場合は TranslayFS も上流の OverlayFS も同じ費用になる。どのツールが部分書き換えをするかは、[overlayfs-research-directions.md](./overlayfs-research-directions.md) §3.4 の 3 つ目の計測（「ファイル単位の複製が効いてしまうツールで、初めての書き換えの費用を測る」）で決める。

---

## 4. 費用とリスク

### 4.1 どこで動かせるか

| バックエンド | カーネル | TranslayFS を入れられるか |
|---|---|---|
| Linux（VM なし、`unshare -Urm`） | **利用者のカーネル**（5.11 以降） | **入れられない。** 非特権の名前空間の中ではモジュールを読めず、利用者のカーネルを差し替えることもできない。ビルド検証エンジンの主評価環境はここ（Linux のホスト）なので、S-4 で効かせたい場所と入れられる場所がずれる |
| Windows（QEMU）・macOS（Virtualization.framework） | verEve が同梱する 6.18.53（`guest/kernel/version.env`） | 入れられる。ただし `CONFIG_MODULES` は無効（「モジュールなし」）なので、カーネルに組み込む（`fs/overlayfs` への patch か、別の FS として `=y`） |
| ゲスト（同上）でのビルド検証 | — | ビルドツールはホストで動くので、ゲストの中の mount は使えない（[overlayfs-research-directions.md](./overlayfs-research-directions.md) §3.3、[research-status.md](./research-status.md) §2.3 の 2）。**ゲストで速くしても、S-4 の利用者には届かない** |

研究用の試作として「ゲストの中でビルドを動かす」構成（ゲストにツールチェーンを入れる）は可能だが、今の最小ゲスト（ネットワークなし・シェルなし・agent が PID 1）の方針から大きく外れる。

### 4.2 移植の手間

| 点 | 内容 |
|---|---|
| カーネルの版の差 | TranslayFS は 4.4 の OverlayFS を改造したもの【本文】。6.18 の OverlayFS は、その後に read/write を自前で中継する作り（`ovl_read_iter`・`ovl_write_iter`）、metacopy・index・redirect・xino・`userxattr`・複数 lower の data-only 層、backing file の共通化などが入り、ほぼ別物【推測：上流の変更履歴の記憶。版ごとの差分は確かめていない】。ソースが手に入っても、移植は書き直しに近い |
| 層を積む verEve の使い方 | verEve は凍結した upper を次の lower にし、最大 32 層（ADR-0003）を積む。スパースファイルが **lower の途中の層** にあると、ホールのブロックはさらに下の層へ落ちて読む必要がある。論文は 2 層しか扱っていない【本文】。「この層のこのファイルは部分ファイルである」という印（xattr など）と、ブロックごとに N 層をたどる read が要る。新規の設計になる |
| upper が tmpfs | 論文はホールの判定に `bmap` を使う【本文】。tmpfs（shmem）は `bmap` を持たない【推測】ので、そのままでは動かない。`SEEK_DATA`/`SEEK_HOLE`（tmpfs も対応）に替えるか、upper を ext4 などのブロック FS にする（virtio-blk のディスクを足す。今の「層は RAM」の設計（ADR-0004）と、デバイスを最小にする方針から外れる） |
| 書き込みの意味 | `O_TRUNC`・`ftruncate`・`fallocate`・`mmap` の書き込み・`copy_file_range` など、論文が扱っていない経路の意味を決めて試す必要がある（§1.4） |
| ゴールデンテスト | `scripts/golden/` の 12 シナリオはファイル単位の意味（whiteout・opaque・rename）を確かめるもので、部分書き換えのシナリオが無い。足す必要がある |

### 4.3 性能の副作用

- 読み込みが 0.4〜3.8% 遅くなる（部分ファイルのとき）【本文】。verEve の「過去に戻る」は読むだけの操作なので、部分ファイルが層にあれば直接この費用を払う
- 小さい単位のランダム書き込み（1 バイトずつ）は 95% 遅くなる【本文】。データベース系のキャッシュはこの形に近い可能性がある【推測】
- 4.2 の「N 層をたどる read」を足すと、層が深いほど read が遅くなる【推測】

### 4.4 ライセンス・保守

- 改造したカーネルのコードは GPL-2.0【推測】。verEve 本体は MIT（`LICENCE.md`）。同梱のカーネルは既に GPL-2.0 で、ソースと設定を配る決まり（要件定義書 C-3・NFR-7）がある。patch を足すなら、その patch も同じ経路で配ればよく、新しい種類の義務は増えない【推測】
- ただし、**作者のコードを使うなら作者の許諾と、ライセンスの明示が要る**（公開されていないため）
- カーネルを上げるたびに patch を当て直す保守が続く（`version.env` は LTS を固定し、上げるときにゴールデンテストを流し直す運用）。上流にない FS の改造は、verEve の保守の中でいちばん重い部品になりうる
- 安全性：agent は「間違えうるが敵ではない」ゲスト（ADR-0013）。カーネルの FS の不具合は、層の中身を壊す方向に出る。層はキャッシュで Git から作り直せる（ADR-0001）ので、被害は「Node.js 版に落ちる」までに抑えられる

---

## 5. 代わりの手段

| 手段 | 何をするか | verEve で使えるか | 備考 |
|---|---|---|---|
| A. OverlayFS `metacopy=on` | 属性の変更（chmod・chown・時刻）ではデータを写さず、メタデータだけを upper へ。データは書き込みで open したときに全部写す | **ホストの Linux（非特権）では使えない**：`userxattr` と同時に受け付けない（`overlay.go` の注記、2026-09-26 に 6.6 で確認）【コード】。ゲストでは agent が本物の root（PID 1）なので `userxattr` を外して `trusted.*` で使える見込み【推測】。ただし ADR-0005 の「全バックエンドで同じオプション」（要件 FR の「挙動が同一」）を崩す。S-5（時刻だけの変更）には効くが、S-4 の部分書き換えには効かない |
| B. reflink できる upper でのクローン・コピーアップ | 上流の OverlayFS は、upper と lower が同じ FS で、FS がクローンに対応していれば、コピーアップで `vfs_clone_file_range`（reflink）を先に試す【推測：上流のコードの記憶。版は未確認】。写すのはエクステントの参照だけで、以後の書き換えはブロック単位の CoW。**TranslayFS とほぼ同じ効果を上流のコードだけで得る** | **S-4 の主評価環境（reflink できる Linux、build-verification-engine のレビュー R-05）と合う。** ホストの Linux なら、層とキャッシュの置き場を XFS（`reflink=1`）か btrfs のボリュームにすれば、非特権でもそのまま効く見込み【推測：非特権 mount でクローンが使われるかは要確認】。ゲストでは upper が tmpfs なのでクローンは無い（tmpfs は reflink 非対応）。ゲストで使うなら virtio-blk に XFS を置く構成が要る |
| C. `volatile` mount オプション（5.10 以降） | コピーアップの sync を省く。論文も挙げている【本文】 | 層はキャッシュで、落ちたら作り直すので、意味の上では合う。ただしコピーアップ自体が律速でないので、得は小さい【推測】 |
| D. FUSE（fuse-overlayfs など） | ユーザー空間の overlay | [OverlayFS-1b.md](./OverlayFS-1b.md) で不採用（OS・権限ごとに挙動が分かれる）。部分コピーを自前で書くことはできるが、すべての操作に FUSE の費用が乗る |
| E. Node.js 版でのブロック単位の CoW | Node.js 版の層を「ファイルの差分ブロック」で持つ | 保存は常にファイル全体の新しい中身で、Git の blob も全体なので、ブロック単位にしても保存の費用は減らない。ビューの複写を減らしたいなら、F のクローンのほうが簡単 |
| F. OS のファイルのクローン（Node.js 版のビューの複写） | Linux の `FICLONE`（btrfs・XFS）、macOS APFS の `clonefile`、Windows ReFS のブロックのクローン（`FSCTL_DUPLICATE_EXTENTS_TO_FILE`。Dev Drive は ReFS） | **§2.5 の `copyTreeBytes`・`applyLayerOntoMerge` の `fs.copyFileSync` に `fs.constants.COPYFILE_FICLONE` を渡すだけで、対応する FS では写さずに済み、対応しない FS では今と同じコピーになる**【推測：Node/libuv の挙動の記憶。Windows では libuv が FICLONE を無視して普通の `CopyFileW` になると思われる（Windows 11 24H2 以降は ReFS 上で `CopyFile` 自体がブロックのクローンを使うとされる）。いずれも未確認】。Mac（Intel Mac は Node.js 版だけ）と、Apple silicon でもカーネル版が使えないときに効く。TranslayFS とは別の話だが、**「変わっていない中身の丸ごとの複写」を消すという同じ目的に、いちばん安く届く手段** |

---

## 6. 推奨と段階的な計画

### 6.1 推奨

1. **今の verEve（6.x）には TranslayFS を入れない。** 保存・過去に戻るのどちらでも、コピーアップは律速でなく（§2.4）、ファイル全体を書き直す作りなので原理的に効かない（§2.1）。入れられるのもゲストのカーネルだけで、保守の費用が大きい（§4）
2. **卒業研究（ビルド検証エンジン）では、関連研究として位置づけ、まず上流の B（reflink できる upper でのクローン・コピーアップ）を測る。** これは TranslayFS の効果（初めての書き換えが O(書いた量)、upper の使用量が書いた分だけ）を上流のコードで得る手段で、エンジンの主評価環境と合う
3. **B で足りない、または B が使えない環境（ext4 だけのホストなど）で、部分書き換えのコピーアップが測って律速だと分かったときだけ、TranslayFS 相当の試作をゲストのカーネルで行う**（研究の成果としての試作。配布物には入れない）
4. 本題とは別に、Node.js 版のビューの複写に `COPYFILE_FICLONE` を渡す（F）。**【2026-12-15 実施】** 運営者の依頼で入れた（`src/overlay.ts` の `cloneOrCopyFile`、`src/extension.ts`・`src/layout.ts` の `cpSync`、単体テスト `src/test/unit/cloneOrCopyFile.test.ts`。6.0.0 の CHANGELOG の Performance）。確かめたこと【実験】: この環境（Node v22.23.5、libuv 1.51.0）で 300 MB の btrfs をループデバイスで作り、200 MiB のファイルを写した。`cloneOrCopyFile` は 0.1 ms で、`btrfs filesystem du` で元とデータを共有していた（Exclusive 0）。元に追記しても写しは変わらなかった。**ただし、FICLONE を付けない通常の `fs.copyFileSync` も 0.2 ms で同じく共有になった**。libuv の通常の複写が `copy_file_range` を使い、btrfs ではそれがクローンになるためとみられる。つまり Linux の btrfs（と、おそらく XFS）では、もともと効いていた。**【訂正 2026-12-15、同日のレビューで】** 当初「macOS（APFS）では `copyfile` に `COPYFILE_CLONE` が付いてクローンになる」と書いたが誤りだった。libuv v1.51.0 の `src/unix/fs.c` の `uv__fs_copyfile` を読むと、macOS 専用の `copyfile(3)` の経路は無く（v1.28.0 で削除）、`COPYFILE_FICLONE` は `#ifdef FICLONE`（Linux だけ）の `ioctl(FICLONE)` にしか使われない【本文】。Windows の `src/win/fs.c` は `CopyFileW` を呼び、このフラグを使わない【要旨：レビューの報告】。したがって、この変更が効くのは「Linux で、通常の `copy_file_range` がクローンにならず、`FICLONE` なら成功する」場合だけで、効果は小さい。コードは無害なので残した。`cpSync` に付けた `mode` は、Node の `cpSync` がディレクトリの複写で使わず、通る経路もボリュームをまたぐとき（クローンできない）だけなので外した。ext4（この環境の既定）では、通常の複写に落ちて今までと同じ（単体テストと golden の Node 版、overlay-smoke が通った）

### 6.2 段階

| 段階 | やること | 道具 | 成功の基準 | 失敗したら |
|---|---|---|---|---|
| 0（済み・この文書） | 一次資料の確認と、verEve のコピーアップの場所の特定 | — | — | — |
| 1：測る（数日） | [overlayfs-research-directions.md](./overlayfs-research-directions.md) §3.7 の最初の実験に、**部分書き換えをするツール**（SQLite のキャッシュを持つもの、追記型のもの）を 1〜2 個加える。`unshare -Urm` で、lower に置いたキャッシュに対してビルドを 1 回走らせ、(a) コピーアップしたファイルの数と合計バイト数（upper の `du` と、`find upper -type f` の大きさ）、(b) ビルドの時間、を ext4 の上と XFS（`reflink=1`）の上で比べる | シェルスクリプト、`du --apparent-size` と `du` の差、`filefrag`（共有エクステントの確認） | ext4 の上で、コピーアップの量がビルドで書いた量の 10 倍以上、かつコピーアップの時間がビルド時間の 10% 以上なら「問題がある」。XFS の上でそれが消えれば B で足りる | 問題が無ければ、TranslayFS の検討はここで終わり（関連研究として書くだけ） |
| 2：B を組み込む | エンジンの層の置き場を reflink できる FS に置けるようにし、使えないときは今の OverlayFS（ファイル単位）に落とす | `guest/agent/overlay.go` の store を土台にしたエンジン側の実装（overlayfs-research-directions §3.5） | 段階 1 の XFS の数値が、エンジンの中でも再現する | — |
| 3（任意・研究）：TranslayFS 相当の試作 | 作者からソースを入手できれば、6.18 の OverlayFS への移植を、**2 層（upper 1 枚＋lower 1 枚）・upper は ext4（virtio-blk）・ホールの判定は `SEEK_DATA`** に絞って試す。verEve の多層の積み重ねには使わない | 同梱のゲストのカーネル（`guest/build.sh`、`CONFIG_MODULES` なしなので組み込み）。`scripts/golden/check-guest.mjs`（Linux の CI）、`mac/run-golden.sh`、`windows/run-golden.ps1` で既存の 12 シナリオが変わらないこと。部分書き換えのシナリオを足す | 既存のゴールデンテストが全部通り、10 MiB〜1 GiB のファイルの 1 バイト書き換えが、上流の OverlayFS（ゲスト内）に比べて大きさに依らない時間になる。read の低下が 5% 以内 | ゴールデンテストが壊れる、read の低下が 5% を超える、ソースが入手できない → 試作を止め、論文の数値を引用するだけにする |
| 4（やらない） | 配布する verEve のゲストに TranslayFS を入れる | — | — | §4 の理由で、段階 3 で研究上の意義が示され、かつ保守を引き受ける判断が運営者から出るまでやらない |

測るときは、既存の計測の作法（[save-bottleneck-investigation.md](./save-bottleneck-investigation.md)：測る道具が測られる側と同じプロセスで動かないようにする、中央値で比べる）に従う。verEve 本体の回帰の確認には `npm run bench`（`scripts/speed-bench.mjs`）・`scripts/bench-backends.mjs`・`scripts/test/kernel-backend-e2e.mjs` を使う。

---

## 7. 運営者に決めてほしいこと・聞きたいこと

| # | 質問 | 背景 |
|---|---|---|
| Q-1 | TranslayFS を「実装の候補」ではなく「卒業研究の関連研究」として扱う、で良いか | §6.1 の 1・2。研究活動ログでは「理解する」対象として挙がっている |
| Q-2 | 作者（佐藤寛文さん、または光来健一先生の研究室）にソースコードの有無とライセンスを問い合わせるか。問い合わせるなら、研究室（指導教員）経由が良いか | §1.4。公開されたソースは見つからなかった。段階 3 をやるなら必須 |
| Q-3 | CSS2018 の予稿（`satou-css2018.pdf`）と、九工大リポジトリの RECN 2018-47 を Drive に入れてもらえるか | この環境からは届かなかった（§1.1）。2 層を超える積み重ねや truncate の扱いが書かれているかを確かめたい |
| Q-4 | ビルド検証エンジンの段階 1 で、部分書き換えをするツールとして何を選ぶか（例：SQLite のキャッシュを持つツール、ccache、Gradle など、運営者が普段使うもの） | §3 の S-4。効果はツールの書き方で決まる |
| Q-5 | ~~Node.js 版のビューの複写に OS のクローン（`COPYFILE_FICLONE`）を使う小さな改善を、別の Issue として起こしてよいか~~ **解決（2026-12-15）**：運営者の依頼で実施した（§6.1 の 4） | §5 の F |
| Q-6 | ゲストで `metacopy=on` を使うなど、バックエンドごとに mount オプションを変えることを許すか | §5 の A。今は ADR-0005 で全バックエンド同じに固定している。許さないなら A は検討から外す |

---

## 8. 参考

- H. Satou, K. Kourai, "Prevention of a DoS Attack with Copy-on-write in the Overlay Filesystem," IEEE DASC/PiCom/CBDCom/CyberSciTech 2021, pp. 76–83. DOI 10.1109/DASC-PICom-CBDCom-CyberSciTech52372.2021.00026
- 佐藤寛文「コンテナ型仮想化におけるディスクアクセス性能の改善」九州工業大学 修士論文 概要, 2019. https://www.ksl.ci.kyutech.ac.jp/papers/2019/satou-master2019-abst.pdf
- 佐藤・光来, CSS2018 予稿. https://www.ksl.ci.kyutech.ac.jp/papers/2018/satou-css2018.pdf（未読）
- Linux カーネル文書 "Overlay Filesystem"（copy up・metacopy・volatile の節）. https://docs.kernel.org/filesystems/overlayfs.html
- N. Mizusawa et al., "Performance Improvement of File Operations on OverlayFS for Containers," IEEE SMARTCOMP 2018（論文 §6 が引用。コピーアップのキャッシュ同期が性能低下の原因と指摘）
