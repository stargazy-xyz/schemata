# テストと検証

テストの追加、検証、Docker での動作確認の前に読む。

- 挙動を変更する実装は、先に失敗するテストを追加または更新してから実装する。
- バグ修正には再発テストを付ける。認可、入力検証、データ更新には正常系と拒否・失敗系を含める。
- パッケージマネージャーは pnpm に統一する。`npm`、`bun`、`yarn` のコマンド、ロックファイル、設定を新たに追加しない。
- コード変更後は対象テスト、（`web/` のみ先に `pnpm run build`）、`pnpm run check`、`pnpm run lint`（`web/` と `packages/dbml-editor/`。`schemata-desktop/` には lint スクリプトがない）、全テストを実行する。
- `web/` を変更した場合は `web/` で `docker compose -p schemata-web-<worktree名> up --build` を実行し（`-p` を省くとプロジェクト名が worktree 間で共通になる。ポート 5173 が使用中なら `WEB_PORT` を指定する）、コンテナ内で検証する。UI を変更した場合は、日本語フォントを確認したうえで Playwright のスクリーンショットを撮影する。
- 動作確認・テストのために自分が起動した Docker コンテナは、使い終わったら必ず停止し、Volume も削除する（`docker compose -p <起動時の名前> down -v`。`-f` 指定で起動したときは同じ引数を付ける）。対象はこのタスクで自分が起動した compose プロジェクトだけ。ユーザーが先に起動していたコンテナ・Volume や他プロジェクトのものは停止・削除せず、`docker system prune` / `docker volume prune` は使わない。
