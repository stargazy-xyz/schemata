# アーキテクチャ

## 技術スタック

### web/

| 領域 | 採用 |
|---|---|
| フレームワーク | SvelteKit 3 / Svelte 5（設定は `vite.config.ts` の `sveltekit()`。runes 強制: `dynamicCompileOptions`、`src/lib` は `#lib/*` で import） |
| 実行環境 | Cloudflare Workers（`@sveltejs/adapter-cloudflare`、`wrangler.jsonc`） |
| DB | Cloudflare D1（SQLite）+ Drizzle ORM |
| 認証 | Better Auth（D1 セッション、Google / Microsoft OAuth、magic link） |
| UI | Tailwind CSS 4 + shadcn（`components.json`）、`bits-ui`、`tailwind-variants` |
| エディタ / DBML | 共有パッケージ `@schemata/dbml-editor`（CodeMirror 6、`@dbml/core`） |
| i18n | Paraglide（`@inlang/paraglide-js`、`en` / `es` / `ja`） |
| テスト | Vitest（client/server/storybook の3プロジェクト）、Playwright、Storybook |

### dbml-studio/

| 領域 | 採用 |
|---|---|
| フレームワーク | SvelteKit 3 / Svelte 5、`@sveltejs/adapter-static`（SPA、`ssr = false`。設定は `vite.config.js`、`src/lib` は `#lib/*` で import） |
| デスクトップ | Tauri 2（Rust） |
| Tauri プラグイン | `dialog` / `fs` |
| UI | Tailwind CSS 4 + shadcn、`@lucide/svelte` |
| エディタ / DBML | 共有パッケージ `@schemata/dbml-editor`（CodeMirror 6、`@dbml/core`） |
| i18n | 自前実装（`src/lib/i18n.ts`） |
| テスト | Vitest（`pnpm run test`） |

### packages/dbml-editor/

`@schemata/dbml-editor`。web/ と dbml-studio/ が共有する DBML エディタ（コードエディタ、ER 図、分割レイアウト、保存状態表示、DBML の妥当性検証）。ビルドせずソースのまま配布し（`svelte` export 条件）、各アプリのバンドラーが取り込む。Tailwind のクラスはパッケージのソースにも書かれるため、各アプリの `src/routes/layout.css` に `@source` でパッケージを登録する。仕様は [dbml-editor.md](dbml-editor.md)。

パッケージマネージャは **pnpm に統一**し、リポジトリ直下の `pnpm-workspace.yaml`（`web` / `dbml-studio` / `packages/*`）で束ねる。ロックファイルは直下の `pnpm-lock.yaml` の1つ（`pnpm@12.28.0`）。

## web/ の層構造

| 層 | 場所 | 責務 |
|---|---|---|
| ルート/UI | `src/routes/**/+page.svelte`, `src/lib/components/` | 表示・入力のみ |
| サーバロード/アクション | `+page.server.ts` / `+server.ts` | 認可判定・データ取得・変換 |
| サーバ専用 | `src/lib/server/**` | DB クライアント、Better Auth、組織サービス |
| 純粋ドメイン | `src/lib/*.ts` | `members` / `file-system` / `keyboard` |

- 認可判定と DB アクセスはすべてサーバ側。クライアントコードは `#lib/server/**` を import しない
- `src/lib/members.ts` はロール判定の純粋関数のみで、サーバ・クライアント双方から参照される（権限の最終判定はサーバのアクション内で行う）
- 組織サービス（`src/lib/server/services/organization.ts`）は `OrganizationRepository` インタフェースを介してドメインロジックを DB から分離し、ユニットテスト可能にしている

## リクエストの流れ（web/）

1. `src/hooks.ts` の `reroute` が Paraglide の `deLocalizeUrl` でロケール接頭辞を除去
2. `src/hooks.server.ts` の `handleDatabase` がリクエストの D1 binding から Drizzle client を作成し、`event.locals.db` を設定
3. 続く `handleAuth` が Better Auth でセッション Cookie を検証して `event.locals.session` を設定し、Better Auth API のリクエストを処理する（不正・不在なら `null`）
4. `handleParaglide` がロケールを解決し、`%paraglide.lang%` / `%paraglide.dir%` を HTML へ差し込む
5. 各 `+page.server.ts` が `locals.session` を起点に認証・認可を判定し、`locals.db` でデータを取得・更新

`App.Locals.session` は Better Auth user ID、email、name、emailVerified を含む（`src/app.d.ts`）。業務認可には Better Auth user ID のみを使う。

## 環境変数の参照方法

認証用の環境変数は `src/env.ts` で宣言し（すべて任意）、サーバコードは `src/lib/server/runtime-environment.ts` の `getRuntimeEnvironment()` から読む。Worker の binding・変数・secret（`cloudflare:workers` の `env`）を、`$app/env/private` の値より優先して返す。D1 binding は `getDatabaseBinding()` で取得する。

## ビルド・デプロイ

| 対象 | コマンド | 出力 |
|---|---|---|
| web 開発 | `pnpm run dev`（`web/`） | Vite dev server |
| web ビルド | `pnpm run build` | `.svelte-kit/cloudflare/` |
| web プレビュー | `pnpm run build` のあと `pnpm run preview` | `wrangler dev`（port 4173。ビルドが生成する `.wrangler/deploy/config.json` の設定を使う） |
| studio 開発 | `pnpm run tauri:dev` | Tauri devUrl `http://localhost:1420` |
| studio ビルド | `pnpm run tauri:build`（`:mac` / `:windows` あり） | Tauri バンドル |

Cloudflare Workers 設定（`wrangler.jsonc`）: worker 名 `dblm`、`compatibility_date` `2026-03-19`、`compatibility_flags` に `nodejs_als`、静的アセットは `ASSETS` バインディング。

> Claude Code では `wrangler deploy` と `drizzle-kit push` / `migrate` は `permissions.allow` にあり、確認なしで実行される。本番・staging を指す DB 接続指定を含むコマンドは hook が拒否する（`.claude/rules/common/security.md`）。
