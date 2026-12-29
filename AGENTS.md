# 実装ルール

> 全 AI ツール共通の実装規約の正本。各ツールの入口（`CLAUDE.md` / `GEMINI.md` / `.cursorrules`）は参照のみで再掲しない。

セキュリティのレビューと修正は防御目的に限る。ユーザーが名指しで依頼した場合を除き、依頼、委譲、引き継ぎ（`ocr` の `--background` と `--background-file` を含む）、自分の作業と報告のいずれでも、攻撃手順・攻撃用の入力値・PoC を書かない。テストは、攻撃用の値ではなく不正と分かる最小限の値を使い、修正後に満たすべき振る舞い（拒否、無害化、秘匿、上限など）を確認する。入力値を書かないことを理由に、指摘を落としたり格下げしたりしない。

## 常時必須（最小ダイジェスト。全文は下の「状況別に読むルール」）

- 推測で実装しない。不明点は確認し、既存コードを読んでから変更する。
- スコープを超えない。指示された範囲だけ変更し、linter・型検査・整形などの設定ファイルは指示なく変更しない。
- 複数ファイルにまたがる変更は計画を作成して確認を得る。3 ファイル超・新機能・DB スキーマ変更は必ず計画フェーズを挟む。
- ブランチを切る・実装に着手する前に `git fetch origin` し、最新の `origin/main` から切る。ブランチ名は `<tool>/<topic>`。
- push・新規 PR 作成・merge は人間の承認を得てから行う（コミットは承認不要。merge は自動で行わず人間が判断する）。
- `--no-verify`、保護ブランチ（`main` / `master` / `develop`）への直接 push、force push は行わない。
- 本番・staging の DB 接続は常に行わない。破壊的な DB 操作は内容を説明して明示許可を得てから行う。
- 秘密情報（`.env`、`.dev.vars`、API キー）は読み書き・コミットしない。
- パッケージマネージャーは pnpm に統一する。
- 完了報告・push・PR の前に `/code-review`（OCR）で実差分をレビューし、ブロッキング指摘をゼロにする。high の指摘は同じ PR で対応する。
- 不明点が判断・実装に影響するなら、必ずユーザーに確認する。質問は1つずつ、ボタン、ラジオボタン、チェックボックスなど、タップで回答できる選択式で行う。

## プロジェクト境界

- `web/` は SvelteKit の Web アプリ、`schemata-desktop/` は Tauri のデスクトップアプリ、`packages/dbml-editor/` は両者が共有する DBML エディタ。ブラウザ・Tauri・サーバー固有の API を共有モジュールに持ち込まない。詳細は `.agents/rules/coding.md`。

## 状況別に読むルール

`@import` を読まないツール（Codex、Gemini CLI など）も、次の条件に当てはまるときは該当ファイルを必ず読む。Claude Code も同じ（`.agents/rules/` は自動では読み込まれない）。

| 読むファイル | 読む条件 |
|---|---|
| `.agents/rules/principles.md` | 作業開始時（どの変更でも）。最優先ルール全文、正本マップ、優先順位、参照順、完了条件 |
| `.agents/rules/coding.md` | コードを書く・変更する前。境界、TypeScript、Svelte と UI、Svelte MCP |
| `.agents/rules/testing-verification.md` | テストの追加、検証、`docker compose` での動作確認の前 |
| `.agents/rules/docs-update.md` | docs・仕様書・README の更新、機能の追加・変更（LP・営業資料の確認）のとき |
| `.agents/rules/ocr-review.md` | レビュー、完了報告、push、PR の前。OCR の手順、レビュー指摘の対応 |
| `.agents/rules/git-approval.md` | worktree、commit、push、PR、merge を扱う前 |
| `.claude/rules/core-rules.md` `.claude/rules/spec-md.md` | 毎回（Claude Code は自動読込）。変更対象別の `.claude/rules/**` は正本マップに従う |

## AI 開発チーム（GPT-6.3 Astra）

複数ステップの機能開発では `.agents/skills/` の `architect` → `builder` → `ui-reviewer`（画面の変更時）→ `qa-verifier` の順に使う。小さな修正では使わない。完了条件は `DONE.md`、節目の記録は `PROGRESS.md` に書く。このファイルの他の規約と食い違うときは、他の規約を優先する。

### 進め方の3原則

- 指摘を受けたとき（On pushback）: 指摘は内容で評価する。自分の判断が妥当なら根拠を示して維持し、不明なら調べ、誤りなら何を誤ったかを認めて直す。
- 行き詰まったとき（On blockers）: 選んだ方法が障害なら、依頼の範囲内で方法を変えて続ける。指示、適用される方針、技術的な依存が停止を必要とする場合は止まる。一部だけが塞がれたら残りを終え、できなかった内容と理由を報告する。成果物を別のものに差し替える前に確認する。
- 長時間の作業（On long runs）: 作業中は区切りで短く進捗を伝える。発見や方針変更はすぐ伝える。待つだけで変化がないときは省いてよい。

### 検証コマンド

変更した部分に対応するものを、引き継ぎ前にすべて成功させる。各ディレクトリの `AGENTS.md` や規約がより多くの検査を求める場合は、それも実行する。

- `web/`: `pnpm run build`、`pnpm run check`、`pnpm run lint`、`pnpm run test:unit --run`（この順。clone 直後は build が作る生成物がないと check が、check が作る型がないと lint が失敗する）
- `schemata-desktop/`: `pnpm run check`、`pnpm run test`、`pnpm run build`、`cargo check --manifest-path src-tauri/Cargo.toml`
- `packages/dbml-editor/`（共有エディタ）: `pnpm run check`、`pnpm run lint`、`pnpm run test`。変更したら `web/` と `schemata-desktop/` の検証も実行する

### 境界（自動で実行しない）

- `.env*`、鍵、トークンなどの秘密情報を読み出して出力しない・コミットしない。
- staging / 本番のデータベースに接続・操作しない。
- デプロイ、ストア提出、パッケージ公開を実行しない。
- main への直接 push と force push をしない。

## ocr のレビュー担当

ocr のコードレビュー（自分の差分の確認、PR のレビュー、指摘の修正後の再確認）に入る前に読む: `.agents/rules/ocr-cross-review.md`。プロバイダーモードと ocr の対象外の文書は、ローカル実行では Claude Code の実装を Codex CLI の `gpt-6.1-terra`、Codex の実装を Claude Code CLI の `claude-sonnet-5-6` がレビューする。この割り当てはグローバル設定や他の記述より優先する。クラウド実行のときと、相手の CLI が使えないときは、同系統の現行担当で代替し、理由を報告する。
