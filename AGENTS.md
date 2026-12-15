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
- **共有フォルダ版（Chrome 拡張「verEve フォルダ履歴」）は `drive-extension/`**（運営者の決定 2026-12-15。旧案の .exe は却下）。VS Code 拡張とは別の部品で、独自の `package.json`・ビルド・試験（`npm test`・`npm run e2e`）を持ち、ルートの `tsconfig.json`（`include: src/**/*`）と `.vscodeignore` からは外してある。設計 [docs/drive-extension-design.md](docs/drive-extension-design.md)、形式 [docs/drive-extension-format.md](docs/drive-extension-format.md)、ストアに出す手順と実機で確かめること [docs/drive-extension-release.md](docs/drive-extension-release.md)、開発者向け [drive-extension/README.md](drive-extension/README.md)
- **VS Code 拡張の公開は CI（`.github/workflows/release.yml`）で行う**（運営者の依頼 2026-12-15）。`v<版>` のタグの push で、VSIX を作って 5 つの環境で試し、GitHub Release の下書きを作り、Environment `marketplace`・`open-vsx` の人の承認のあとで Marketplace と Open VSX に公開し、配られる VSIX が CI のものと同じかを確かめてから Release を公開する。承認の前に Apple silicon 実機での確認が要る。準備（Environment・認証の変数）と手順は [docs/release.md](docs/release.md) §9
- **版（バージョン）は更新のたびに上げる**（運営者の依頼 2026-11-27）。版を持つのはアプリ（拡張機能：`package.json` の `version`、`CHANGELOG.md`、タグ `v<版>`）とサーバー（`microgit-agent`：`guest/agent/main.go` の `agentVersion`、`guest/agent/CHANGELOG.md`、タグ `agent-v<版>`）と共有フォルダ版の Chrome 拡張（`drive-extension/package.json` の `version` ＝ `drive-extension/static/manifest.json` の `version`、`drive-extension/CHANGELOG.md`、タグ `drive-v<版>`。2026-12-15 追加）。配るものを変えたら同じ変更セットで版と変更履歴を更新する（今の版が未公開＝タグが無いなら、その版の見出しに書き足す）。agent を変えたら拡張機能の版も上げる。作業の終わりに `npm run check:versions` を流す（CI でも `--strict` で流れる）。決まり・さかのぼって付けたタグの一覧は [docs/versioning.md](docs/versioning.md)

## Claude Code

Claude Code 利用者は同内容の [CLAUDE.md](CLAUDE.md) も読むこと（本ファイルと同期して保つ）。
