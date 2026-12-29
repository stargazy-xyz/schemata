# データベーススキーマ

正本は `web/src/lib/server/db/schema.ts`（Drizzle）。Cloudflare D1（SQLite）を使用し、日時は Unix epoch ミリ秒の整数として保存する。アプリからはリクエストごとの D1 binding を使う。マイグレーションは `web/migrations/`。

`schemata-desktop/` は DB を持たない。

## テーブル

### `organization`

| カラム       | 型                      | 制約                                   |
| ------------ | ----------------------- | -------------------------------------- |
| `id`         | `integer AUTOINCREMENT` | PK                                     |
| `name`       | `text`                  | NOT NULL                               |
| `slug`       | `text`                  | NOT NULL                               |
| `created_at` | `integer`               | NOT NULL, DEFAULT `unixepoch() * 1000` |
| `deleted_at` | `integer`               | NULL 可（論理削除、epoch ミリ秒）      |

`slug` は `/^[a-z0-9-]+$/`（半角英数字とハイフン）のみを受け付ける（アプリ層の検証）。

- 一意性は論理削除されていない行だけに課す。`slug` は `deleted_at IS NULL` の行の中で一意（部分ユニークインデックス）。論理削除済みの組織と同じ `slug` で新しい組織を作れる
- `slug` で組織を引くクエリは `deleted_at IS NULL` を必ず付ける。付けないと同じ `slug` の削除済み組織に当たる
- 有効な組織と `slug` が重複する作成は、組織作成処理が null を返して失敗扱いにする

インデックス:

| 名前                              | 対象   | 種別                               |
| --------------------------------- | ------ | ---------------------------------- |
| `organization_slug_active_unique` | `slug` | UNIQUE、`WHERE deleted_at IS NULL` |

### `user`

| カラム             | 型                      | 制約                                          |
| ------------------ | ----------------------- | --------------------------------------------- |
| `id`               | `integer AUTOINCREMENT` | PK                                            |
| `name`             | `text`                  | NOT NULL                                      |
| `email`            | `text`                  | NOT NULL                                      |
| `user_type`        | `text`                  | NOT NULL                                      |
| `role`             | `text`                  | NOT NULL, DEFAULT `'member'`。旧列。アプリは使用しない |
| `organization_id`  | `integer`               | FK → `organization.id`、NULL 可。旧列。アプリは使用しない |
| `auth_provider`    | `text`                  | NULL 可、旧認証列。Better Auth では使用しない |
| `auth_provider_id` | `text`                  | NULL 可、旧認証列。Better Auth では使用しない |
| `auth_user_id`     | `text`                  | NULL 可、Better Auth `auth_user.id` 参照      |
| `created_at`       | `integer`               | NOT NULL, DEFAULT `unixepoch() * 1000`        |
| `deleted_at`       | `integer`               | NULL 可（論理削除、epoch ミリ秒）             |

制約と運用ルール:

- `email` は保存前に `trim().toLowerCase()` で正規化する。照合は `normalizedUserEmail`（`lower(trim(email))`）と正規化済みの値の一致で行う
- 一意性は論理削除されていない行だけに課す。`lower(trim(email))` と `auth_user_id` は、それぞれ `deleted_at IS NULL` の行の中で一意（部分ユニークインデックス）。論理削除済みの行と同じメールアドレス・Better Auth user ID で新しい行を作れる
- `user_type` の値は `'personal'`（個人利用）または `'corporate'`（法人利用）。DB 制約ではなくアプリ層の取り扱い
- 組織への所属とロールは `organization_member` が持つ。1ユーザーは複数の組織に所属できる。`user.role` / `user.organization_id` は旧列で、アプリは読み書きしない
- `auth_user_id` が NULL の業務ユーザーは未リンク。登録メール宛て magic link の検証が成功した場合だけ初回に Better Auth user ID を設定する。OAuth やメールアドレス一致だけでは設定しない
- 認可は `auth_user_id` と Better Auth user ID の一致で行い、メールアドレスを認可キーに使わない
- `deleted_at` が非 NULL の行は全クエリで除外する（`isNull(user.deletedAt)`）

インデックス:

| 名前                              | 対象                 | 種別                               |
| --------------------------------- | -------------------- | ---------------------------------- |
| `user_email_active_unique`        | `lower(trim(email))` | UNIQUE、`WHERE deleted_at IS NULL` |
| `user_auth_user_id_active_unique` | `auth_user_id`       | UNIQUE、`WHERE deleted_at IS NULL` |
| `user_organization_id_index`      | `organization_id`    | 通常（旧列用）                     |

旧 `auth_provider` / `auth_provider_id` 列は既存スキーマとの互換性のため保持し、新しい認証や認可には使用しない。

### `organization_member`

| カラム            | 型                      | 制約                                   |
| ----------------- | ----------------------- | -------------------------------------- |
| `id`              | `integer AUTOINCREMENT` | PK                                     |
| `organization_id` | `integer`               | NOT NULL, FK → `organization.id`       |
| `user_id`         | `integer`               | NOT NULL, FK → `user.id`               |
| `role`            | `text`                  | NOT NULL, DEFAULT `'member'`           |
| `created_at`      | `integer`               | NOT NULL, DEFAULT `unixepoch() * 1000` |
| `deleted_at`      | `integer`               | NULL 可（論理削除、epoch ミリ秒）      |

- 組織ごとの所属とロール。`role` の値は `'owner'` / `'admin'` / `'member'`。DB 制約ではなくアプリ層で検証する（[organizations-and-members.md](organizations-and-members.md)）
- 組織の権限判定は、対象組織の `deleted_at IS NULL` の行だけで行う。他組織のロールは権限に影響しない
- 再参加は新しい行を作る（論理削除済みの行は再利用しない）

インデックス:

| 名前                                          | 対象                       | 種別                               |
| --------------------------------------------- | -------------------------- | ---------------------------------- |
| `organization_member_active_unique`           | `organization_id`, `user_id` | UNIQUE、`WHERE deleted_at IS NULL` |
| `organization_member_user_id_index`           | `user_id`                  | 通常                               |
| `organization_member_organization_role_index` | `organization_id`, `role`  | 通常                               |

### `organization_invitation`

| カラム | 型 | 制約 |
| --- | --- | --- |
| `id` | `integer AUTOINCREMENT` | PK |
| `organization_id` | `integer` | NOT NULL, FK → `organization.id` |
| `email` | `text` | NOT NULL（`trim().toLowerCase()` で正規化） |
| `role` | `text` | NOT NULL（`'member'` / `'admin'`） |
| `invited_by_user_id` | `integer` | NOT NULL, FK → `user.id` |
| `status` | `text` | NOT NULL, DEFAULT `'pending'` |
| `expires_at` | `integer` | NOT NULL（作成から7日、epoch ミリ秒） |
| `created_at` | `integer` | NOT NULL, DEFAULT `unixepoch() * 1000` |
| `responded_at` | `integer` | NULL 可（承諾・辞退・取消の日時） |

- `status` の値は `'pending'` / `'accepted'` / `'declined'` / `'revoked'` / `'expired'`。DB 制約ではなくアプリ層の取り扱い（[organizations-and-members.md](organizations-and-members.md)）
- `email` への書き込みは招待作成処理だけで、必ず正規化した値を保存する。照合は正規化済みの値との一致で行い、下記のインデックスをそのまま使う
- 期限切れの判定は `expires_at` で行う。期限切れの `pending` 行は、同じ宛先へ再招待するときに `'expired'` に更新する

インデックス:

| 名前 | 対象 | 種別 |
| --- | --- | --- |
| `organization_invitation_pending_unique` | `organization_id`, `email` | UNIQUE、`WHERE status = 'pending'` |
| `organization_invitation_email_status_index` | `email`, `status` | 通常 |

### `organization_invitation_attempt`

招待とメンバー追加の回数制限に使う、試行1回につき1行の記録。

| カラム | 型 | 制約 |
| --- | --- | --- |
| `id` | `integer AUTOINCREMENT` | PK |
| `organization_id` | `integer` | NOT NULL（FK なし） |
| `inviter_auth_user_id` | `text` | NOT NULL（操作した利用者の Better Auth user ID、FK なし） |
| `created_at` | `integer` | NOT NULL（epoch ミリ秒） |

- 宛先などの招待先の情報は保存しない
- 組織削除では行を消さない。24時間を過ぎた行は、次にいずれかの招待かメンバー追加が試行されたときにまとめて削除する（[organizations-and-members.md](organizations-and-members.md)）

インデックス:

| 名前 | 対象 | 種別 |
| --- | --- | --- |
| `organization_invitation_attempt_organization_index` | `organization_id`, `created_at` | 通常 |
| `organization_invitation_attempt_inviter_index` | `inviter_auth_user_id`, `created_at` | 通常 |

### Better Auth テーブル

認証情報は業務 `user` と分離して保存する。テーブル名は `auth_user`、`auth_session`、`auth_account`、`auth_verification`、`auth_rate_limit`、`auth_email_lock`。Better Auth 由来の列と制約は Better Auth 1.7 の Drizzle スキーマに合わせ、`session_epoch` 列と `auth_email_lock` はこのアプリで追加する。

| テーブル            | カラムと制約                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth_user`         | `id`（PK）、`name`、`email`（UNIQUE）、`email_verified`、`image`、`session_epoch`、`created_at`、`updated_at`                                                                                                                 |
| `auth_session`      | `id`（PK）、`expires_at`、`token`（UNIQUE）、`created_at`、`updated_at`、`ip_address`、`user_agent`、`user_id`（FK）、`session_epoch`                                                                                         |
| `auth_account`      | `id`（PK）、`account_id`、`provider_id`、`user_id`（FK）、`access_token`、`refresh_token`、`id_token`、token有効期限、`scope`、`password`、`session_epoch`、`created_at`、`updated_at`。`(provider_id, account_id)` は UNIQUE |
| `auth_verification` | `id`（PK）、`identifier`、`value`、`expires_at`、`created_at`、`updated_at`                                                                                                                                                   |
| `auth_rate_limit`   | `id`（PK）、`key`（UNIQUE）、`count`、`last_request`。Better Auth のレート制限カウンタ                                                                                                                                        |
| `auth_email_lock`   | `email`（PK、小文字化・trim 済み）、`owner`、`expires_at`。同じメールアドレスへの認証処理を直列化する有効期限付きロック                                                                                                       |

Better Auth の日時列は Unix epoch ミリ秒の整数で保存する。`auth_session.user_id` と `auth_account.user_id` は `auth_user.id` を参照し、`auth_user` 削除時にカスケードする。

`session_epoch` は整数（NOT NULL、DEFAULT `0`）で、セッションと OAuth account の世代を表す。`auth_session` と `auth_account` の行は、参照先 `auth_user` と同じ `session_epoch` でなければ挿入・更新できない。`auth_user.session_epoch` は減らせない。これらは次の SQLite トリガで強制する。

| トリガ                            | 対象                                | 拒否する操作                                      |
| --------------------------------- | ----------------------------------- | ------------------------------------------------- |
| `auth_session_epoch_insert_guard` | `auth_session` の INSERT            | `session_epoch` が参照先 `auth_user` と一致しない |
| `auth_session_epoch_update_guard` | `auth_session` の UPDATE            | 同上                                              |
| `auth_account_epoch_insert_guard` | `auth_account` の INSERT            | 同上                                              |
| `auth_account_epoch_update_guard` | `auth_account` の UPDATE            | 同上                                              |
| `auth_user_epoch_monotonic_guard` | `auth_user.session_epoch` の UPDATE | 値の減少                                          |

Drizzle のスナップショットはトリガを追跡しない。`drizzle-kit generate` が `auth_user`・`auth_session`・`auth_account` を再作成するマイグレーションを出力した場合は、同じマイグレーションでこれらのトリガを作り直す。

### `project`

| カラム         | 型                      | 制約                                   |
| -------------- | ----------------------- | -------------------------------------- |
| `id`           | `integer AUTOINCREMENT` | PK                                     |
| `name`         | `text`                  | NOT NULL                               |
| `dbml_content` | `text`                  | NOT NULL, DEFAULT `''`                 |
| `user_id`      | `integer`               | NOT NULL, FK → `user.id`               |
| `created_at`   | `integer`               | NOT NULL, DEFAULT `unixepoch() * 1000` |
| `updated_at`   | `integer`               | NOT NULL, DEFAULT `unixepoch() * 1000` |
| `deleted_at`   | `integer`               | NULL 可（論理削除、epoch ミリ秒）      |

- `dbml_content` は DBML テキストそのもの。DB 層は DBML の妥当性を検証しない。プロジェクトの保存アクションがサーバ層で検証する（[projects.md](projects.md)）
- `updated_at` は保存アクションで明示的に更新する（DB トリガはない）
- 所有はユーザー単位。共有は `project_share` で個人宛に持つ
- `user_id` に通常インデックス `project_user_id_index` を持つ

### `project_share`

| カラム                | 型                      | 制約                                   |
| --------------------- | ----------------------- | -------------------------------------- |
| `id`                  | `integer AUTOINCREMENT` | PK                                     |
| `project_id`          | `integer`               | NOT NULL, FK → `project.id`            |
| `shared_with_user_id` | `integer`               | NOT NULL, FK → `user.id`               |
| `permission`          | `text`                  | NOT NULL。`view` または `edit`         |
| `created_at`          | `integer`               | NOT NULL, DEFAULT `unixepoch() * 1000` |

- `(project_id, shared_with_user_id)` に UNIQUE インデックス `project_share_project_user_unique`、`shared_with_user_id` に通常インデックスを持つ
- 所有者（`project.user_id`）の行は持たない

## 外部キー

| 参照元                 | 参照先            | ON DELETE / ON UPDATE |
| ---------------------- | ----------------- | --------------------- |
| `project.user_id`      | `user.id`         | NO ACTION / NO ACTION |
| `project_share.project_id` | `project.id` | NO ACTION / NO ACTION |
| `project_share.shared_with_user_id` | `user.id` | NO ACTION / NO ACTION |
| `user.organization_id` | `organization.id` | NO ACTION / NO ACTION |
| `organization_member.organization_id` | `organization.id` | NO ACTION / NO ACTION |
| `organization_member.user_id` | `user.id` | NO ACTION / NO ACTION |
| `user.auth_user_id`    | `auth_user.id`    | NO ACTION / NO ACTION |
| `organization_invitation.organization_id` | `organization.id` | NO ACTION / NO ACTION |
| `organization_invitation.invited_by_user_id` | `user.id` | NO ACTION / NO ACTION |
| `auth_session.user_id` | `auth_user.id`    | CASCADE / NO ACTION   |
| `auth_account.user_id` | `auth_user.id`    | CASCADE / NO ACTION   |

業務データの外部キーはカスケードせず、業務データは論理削除する。認証セッションと OAuth account は Better Auth user 削除時にカスケード削除する。

## 論理削除の伝播

| 操作         | 影響範囲                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| メンバー削除 | 対象組織の `organization_member` の `deleted_at` のみ。他組織の所属とプロジェクトは残る。一度もログインしておらず他の所属もない `user` 行は、メールアドレスを再利用できるよう `deleted_at` も設定する                                                                                                                                    |
| 組織削除     | 1つの D1 batch で、組織の `organization_member` を論理削除し、組織の `pending` の `organization_invitation` を `'revoked'` にし、`organization` を論理削除する。`project` と `user` 行は残る |

## マイグレーション

- 設定: `web/drizzle.config.ts`（`dialect: sqlite`、生成先 `web/migrations/`）
- `0000_cute_xavin.sql`: 業務4テーブルと2つの外部キーを作成
- `0001_exotic_the_watchers.sql`: Better Auth テーブルと業務ユーザーへの認証 ID 列を作成
- `0002_real_blue_blade.sql`: `auth_email_lock`・`auth_rate_limit` と `auth_account(provider_id, account_id)` の UNIQUE インデックスを作成
- `0003_common_sugar_man.sql`: `session_epoch` 列と epoch 整合を強制するトリガを作成
- `0004_thin_victor_mancha.sql`: `user.email` と `user.auth_user_id` の UNIQUE を論理削除行を除く部分ユニークインデックスへ置き換え、`user.organization_id` と `project.user_id` にインデックスを作成
- `0005_fast_clint_barton.sql`: `organization_invitation` テーブルと、承諾待ち招待の部分ユニークインデックス、宛先と状態のインデックスを作成
- `0006_new_skrulls.sql`: `organization.slug` の UNIQUE を論理削除行を除く部分ユニークインデックスへ置き換え
- `0007_robust_raza.sql`: `organization_invitation_attempt` テーブルと、組織別・招待者別の件数確認用インデックスを作成
- `0008_glamorous_sister_grimm.sql`: `task` テーブルを削除
- `0009_organization_member.sql`: `organization_member` テーブルとインデックスを作成し、`user.organization_id` を持つ生存ユーザー・生存組織の所属を移す
- `0010_project_share.sql`: `project_share` と2つのインデックスを作成
- 生成: `pnpm run db:generate`（`drizzle-kit generate`）
- ローカル適用: `pnpm run db:migrate`（`wrangler d1 migrations apply DB --local`）
- スキーマを変更したら **同一コミットで** このドキュメントとマイグレーションを更新する（`.claude/rules/common/doc-sync.md`）

ローカル D1 のデータは `web/.wrangler/` に保存される。ローカル DB binding は `web/wrangler.jsonc`、デプロイ用 binding のひな形は `web/wrangler.production.jsonc.example` を参照する。デプロイ用設定には、Cloudflare で作成した D1 の実 ID を設定する。
