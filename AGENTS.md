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
- セキュリティ: `execFileSync` + 引数配列。シェル連結禁止
- **Drive 版（Google ドライブの画面から使う Chrome 拡張「verEve ファイル履歴」）は `drive-web/`**（運営者の決定 2026-12-18。同日、Web のページから Chrome 拡張・`drive` スコープ・置き場所無し・ウェブストアで誰でも、に変えた。段ごとに 0.x を上げて順に出す。2026-12-15 の Chrome 拡張「verEve フォルダ履歴」は要件違いで外し、ブランチ `claude/drive-extension-prototype` に残した）。VS Code 拡張とは別の部品で、独自の `package.json`・試験（`npm test`・`npm run e2e`）を持ち、ルートの `tsconfig.json` と `.vscodeignore` からは外してある。版は `drive-web/package.json`、変更履歴 `drive-web/CHANGELOG.md`、タグ `drive-web-v<版>`。設計と決定は [docs/drive-web-versioning-design.md](docs/drive-web-versioning-design.md)、公開の準備は [docs/drive-web-setup.md](docs/drive-web-setup.md)、公開の CI は `.github/workflows/drive-web-release.yml`（タグ `drive-web-v*`・Environment `chrome-web-store` の承認）、ストアの文は `drive-web/store/`、記事の材料は `docs/dev-log/binary-versioning/`
- **VS Code 拡張の公開は CI（`.github/workflows/release.yml`）で行う**（運営者の依頼 2026-12-15）。`v<版>` のタグの push で、VSIX を作って 5 つの環境で試し、GitHub Release の下書きを作り、Environment `marketplace`・`open-vsx` の人の承認のあとで Marketplace と Open VSX に公開し、配られる VSIX が CI のものと同じかを確かめてから Release を公開する。承認の前に Apple silicon 実機での確認が要る。準備（Environment・認証の変数）と手順は [docs/release.md](docs/release.md) §9
- **版（バージョン）は更新のたびに上げる**（運営者の依頼 2026-11-27）。版を持つのはアプリ（拡張機能：`package.json` の `version`、`CHANGELOG.md`、タグ `v<版>`）とサーバー（`microgit-agent`：`guest/agent/main.go` の `agentVersion`、`guest/agent/CHANGELOG.md`、タグ `agent-v<版>`）と Drive 版（`drive-web/package.json` の `version`、`drive-web/CHANGELOG.md`、タグ `drive-web-v<版>`。2026-12-18 追加）。配るものを変えたら同じ変更セットで版と変更履歴を更新する（今の版が未公開＝タグが無いなら、その版の見出しに書き足す）。agent を変えたら拡張機能の版も上げる。作業の終わりに `npm run check:versions` を流す（CI でも `--strict` で流れる）。決まり・さかのぼって付けたタグの一覧は [docs/versioning.md](docs/versioning.md)

## マージは「マージ待ちキュー」を通す（運営者の決定 2027-01-01）

並行して動くチャットどうしの衝突を減らすため、マージ先のブランチごとに 1 列に並び、**先頭の PR だけをマージする**。道具は `scripts/merge-queue.py`（Python 3.9 以上と `gh`。しくみはファイルの先頭）。

1. PR ができて下書きを外したら `python scripts/merge-queue.py join <PR>` で並ぶ。**1 チャットにつき 1 つ**。並ぶのに運営者の許可は要らない
2. 先頭になるまで、マージ先を取り込まない・マージしない。順番は `status` で見る。**待つために繰り返し実行しない**（先頭になると PR にコメントが付く）
3. 先頭になったら `update <PR>` で最新を取り込む。衝突したら手元で解いて push する。**版と変更履歴は、ここで最新の上に付け直す**
4. CI が通り、**運営者がマージを頼んでいたら** `merge <PR>`。頼まれていなければ、先頭で準備ができたことを運営者に伝えて待つ（並んだことはマージの許可ではない）
5. すぐ進められなくなったら `leave <PR>` で抜けて、後ろを通す。ほかのチャットの PR を外すのは、運営者が頼んだときだけ

`gh api .../merge` や画面のボタンで直接マージしない（列を飛ばすと、先頭の PR が確かめ直しになる）。

考え方・採らなかった案・限界は [docs/merge-queue.md](docs/merge-queue.md)。この道具の正本はこのリポジトリにある。

## Claude Code

Claude Code 利用者は同内容の [CLAUDE.md](CLAUDE.md) も読むこと（本ファイルと同期して保つ）。
