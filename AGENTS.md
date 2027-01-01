# Agent instructions (Cursor / Claude Code)

このリポジトリでは **Cursor と Claude Code を併用**する。チャットはセッションをまたいで失われやすく、トークン限界後の再投入コストも高い。会話で生まれた成果物は、なるべく詳細に **リポジトリ内ドキュメントとして残す**。

設計の本体は [docs/design-policy.md](docs/design-policy.md)（§8 も参照）。卒業研究（ビルド検証エンジン）の設計は [docs/build-verification-engine.md](docs/build-verification-engine.md)。次期メジャー（Linux カーネル機能ポータブル化）は `docs/microgit-kernel-feature-portability-*.md` の 3 本と Issue #8（Epic、未決事項 O-1〜O-14 と Issue の対応表あり）。作業ブランチは `feature/kernel-portability`。

## 必須: 知見の永続化

作業中に次が生まれたら、チャット返答だけで終わらせず、**同じ変更セットでファイルに書く**。

| 成果物 | 書くこと | 置き場所 |
|--------|----------|----------|
| 設計判断 | 選択肢、採択理由、却下理由、前提・制約、既知の制限 | `docs/design-policy.md` または `docs/` の専用メモ |
| Agent Skills / 運用ルール | 繰り返し守る手順、スキル適用で固まった方針 | 本ファイル・`CLAUDE.md`・必要なら `.cursor/rules/` |
| 実装の不変条件・罠 | なぜこの順序／この API か、壊すと何が起きるか | 該当ソース近傍のコメント、または `docs/` |
| 調査・デバッグ結論 | 再現条件、原因、回避策（推測と確定を分けて） | `docs/` または関連モジュール付近 |

### 書き方の基準

- **詳細さ優先**: 「何をしたか」より「なぜそうしたか」を残す。後続の別エージェントがチャット無しで追える粒度にする
- **要約だけにしない**: トレードオフ表、採らなかった案、前方互換・移行メモまで含める
- **既存ドキュメントを更新**: 方針が変わったら古い記述を消し、日付または版の手がかりを残す
- **秘密は書かない**: API キー、PAT、請求・アカウント固有の情報はリポジトリに出さない

## 実装時の注意（要約）

- ストレージは既存 Git、checkout は Overlay、共有は親の `refs/microgit/*`（詳細は design-policy）
- 通常 Git への自動コミットはしない。マイクロ履歴はブランチ専属
- AI 編集の `[AI]` 印は `.cursor/hooks` の観測で付ける。Agent Skill にはしない（`docs/design-policy.md` §2.3）
- **名称は verEve（versioning everything の略）に改めた**（運営者の決定 2026-10-26。旧称 MicroGit）。**6.0.0 として実装済み・未公開**（リリース作業・Marketplace/Open VSX への公開・旧拡張の非推奨化・GitHub リポジトリ名の変更は未実施）。拡張 ID `usudonsdev.vereve`、コマンド・設定は `vereve.*`。**履歴の `refs/microgit/*`、保存場所 `.microgit/`、同梱バイナリ名（`microgit-agent`・`microgit-vm`）は互換のため旧名のまま**（これらを改名しない。理由と却下案は `docs/design-policy.md` §2.5）。調査・進捗・未決・実機確認の項目は [docs/rename-vereve.md](docs/rename-vereve.md)
- 記録の入口は `enqueueRecordSave`（エディタの保存と、VS Code の外の保存の監視の共通）。外の保存の記録（`vereve.externalSaves.*`、既定は無効）の不変条件と罠は [docs/external-saves.md](docs/external-saves.md)。xlsx のセル差分などの構想は [docs/structured-diff.md](docs/structured-diff.md)、実装（`src/diff/` は VS Code に依存しない。計算は別プロセス）は [docs/structured-diff-implementation.md](docs/structured-diff-implementation.md)
- セキュリティ: `execFileSync` + 引数配列。シェル連結禁止
- **Drive 版（Google ドライブの画面から使う Chrome 拡張「verEve ファイル履歴」）は `drive-web/`**（運営者の決定 2026-12-18。同日、Web のページから Chrome 拡張・`drive` スコープ・置き場所無し・ウェブストアで誰でも、に変えた。段ごとに 0.x を上げて順に出す。2026-12-15 の Chrome 拡張「verEve フォルダ履歴」は要件違いで外し、ブランチ `claude/drive-extension-prototype` に残した）。VS Code 拡張とは別の部品で、独自の `package.json`・試験（`npm test`・`npm run e2e`）を持ち、ルートの `tsconfig.json` と `.vscodeignore` からは外してある。版は `drive-web/package.json`、変更履歴 `drive-web/CHANGELOG.md`、タグ `drive-web-v<版>`。設計と決定は [docs/drive-web-versioning-design.md](docs/drive-web-versioning-design.md)、公開の準備は [docs/drive-web-setup.md](docs/drive-web-setup.md)、公開の CI は `.github/workflows/drive-web-release.yml`（タグ `drive-web-v*`・Environment `chrome-web-store` の承認）、ストアの文は `drive-web/store/`、記事の材料は `docs/dev-log/binary-versioning/`
- **非エンジニア版のパソコン用アプリ（Windows 向け、Rust）と、その画面の Chrome 拡張は `desktop/`**（未公開）。同期した共有フォルダの保存ごとに版を残す。`drive-web/` とは別の部品で、こちらはアプリが要る（両方を残す。2027-01-01 に運営者がマージを承認）。版と変更履歴の決まり・CI はまだ無い。VSIX には入れない（`.vscodeignore`）。設計は [docs/non-engineer-drive-sharing-design.md](docs/non-engineer-drive-sharing-design.md)、実装・決定・残りは [docs/non-engineer-desktop-implementation.md](docs/non-engineer-desktop-implementation.md)
- **VS Code 拡張の公開は CI（`.github/workflows/release.yml`）で行う**（運営者の依頼 2026-12-15）。`v<版>` のタグの push で、VSIX を作って 5 つの環境で試し、GitHub Release の下書きを作り、Environment `marketplace`・`open-vsx` の人の承認のあとで Marketplace と Open VSX に公開し、配られる VSIX が CI のものと同じかを確かめてから Release を公開する。承認の前に Apple silicon 実機での確認が要る。準備（Environment・認証の変数）と手順は [docs/release.md](docs/release.md) §9
- **版（バージョン）は更新のたびに上げる**（運営者の依頼 2026-11-27）。版を持つのはアプリ（拡張機能：`package.json` の `version`、`CHANGELOG.md`、タグ `v<版>`）とサーバー（`microgit-agent`：`guest/agent/main.go` の `agentVersion`、`guest/agent/CHANGELOG.md`、タグ `agent-v<版>`）と Drive 版（`drive-web/package.json` の `version`、`drive-web/CHANGELOG.md`、タグ `drive-web-v<版>`。2026-12-18 追加）。配るものを変えたら同じ変更セットで版と変更履歴を更新する（今の版が未公開＝タグが無いなら、その版の見出しに書き足す）。agent を変えたら拡張機能の版も上げる。作業の終わりに `npm run check:versions` を流す（CI でも `--strict` で流れる）。決まり・さかのぼって付けたタグの一覧は [docs/versioning.md](docs/versioning.md)

## マージは「マージ待ちキュー」を通す（運営者の決定 2027-01-01）

並行して動くチャットどうしの衝突を減らすため、マージ先のブランチごとに 1 列に並び、**先頭の PR だけをマージする**。道具は `scripts/merge-queue.py`（Python 3.9 以上と `gh`。しくみはファイルの先頭）。

1. **PR が完成してから**（作業が全部終わり、下書きを外し、CI が通ったら）`python scripts/merge-queue.py join <PR>` で並ぶ。チャットを始めたときや、作業の途中では並ばない（運営者の決定 2027-01-01）。マージ先と衝突していて CI が走らないときは、手元の検査が通ったら並ぶ。**1 チャットにつき 1 つ**。並ぶのに運営者の許可は要らない。並んだら、先頭の知らせで起きられるように、その PR を見張る（`subscribe_pr_activity`）。先頭でなければ、知らせが届かないときの備えに `send_later` で 1 時間後の確認も 1 つ予約する（まだなら 2・4・8 時間と間をあけ、5 回で止めて運営者に伝える）。どちらも使える環境だけ
2. 先頭になるまで、マージ先を取り込まない・マージしない。順番は `status` で見る。**待つために繰り返し実行しない**（先頭になると PR にコメントが付く。見張れない環境では、次に話しかけられたときに `status` を見る）
3. 先頭になったら（並んだ時点で先頭のときも）、**運営者に聞かずに** `update <PR>` で最新を取り込み、衝突したら下の「衝突の解き方」で自分で解いて push し、CI が落ちたら直す。**版と変更履歴は、ここで最新の上に付け直す**
4. CI が通り、**運営者がマージを頼んでいたら** `merge <PR>`。頼まれていなければ、先頭で準備ができたことを運営者に伝えて待つ（並んだことはマージの許可ではない）
5. `merge` か `leave` のあと、次の担当のチャットの番号（`session_…`）が出たら、`send_message` で「#<PR> が先頭になりました」とだけ送って起こす
6. すぐ進められなくなったら `leave <PR>` で抜けて、後ろを通す。ほかのチャットの PR を外すのは、運営者が頼んだときだけ

`gh api .../merge` や画面のボタンで直接マージしない（列を飛ばすと、先頭の PR が確かめ直しになる）。

### 衝突の解き方（先頭のチャットが自分でやる。運営者の決定 2027-01-01）

起きるきっかけは、PR の「先頭になりました」のコメントか、前のチャットからの知らせか、自分で予約した確認。どれも合図としてだけ使い、本当に先頭かは `status` で確かめる。

- `update` が衝突で止まったら（終了コード 4）、出てきた手順のとおり、マージ先を自分のブランチに **merge** して解く。rebase・force push はしない
- **両方の変更を残す**。相手の変更は、そのコミットと PR を読んで意図をつかんでから合わせる。片方を丸ごと採る（`--ours`・`--theirs`）のは、作り直せるファイルだけ
- 版: マージ先の版を採り、そこから自分の変更の分を上げ直す。変更履歴: 相手の節をそのまま残し、自分の節を新しい版で上に置く。**`update` が衝突なしで通っても版を見る**（2 人が同じ番号に上げていると、git は衝突にせず、版が上がっていない状態になる）
- 自動で作るファイル（lock・基準の数・写し）: 手で混ぜず、マージ先のものを採ってから作るコマンドを回し直す
- push の前に、衝突の印が残っていないこと、関わる検査が通ること、`git diff origin/<マージ先>...HEAD` に自分の変更だけが出ることを見る
- **解かずに運営者に聞くのは、次のときだけ**: 同じ動きを両者が違う仕様に変えていて、どちらが正しいか文書からも分からない／認証・課金・権限・データの形で、合わせた結果に確信が持てない。そのときは `git merge --abort` で戻し、`leave` で後ろを通してから、食い違いを 1 つの質問にして聞く
- 解いたら、どのファイルをどう合わせたかを PR の本文に 1〜2 行で書く。**マージは、これまでどおり運営者が頼んだときだけ**

考え方・採らなかった案・限界は [docs/merge-queue.md](docs/merge-queue.md)。この道具の正本はこのリポジトリにある。

## Claude Code

Claude Code 利用者は同内容の [CLAUDE.md](CLAUDE.md) も読むこと（本ファイルと同期して保つ）。
