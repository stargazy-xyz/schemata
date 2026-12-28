# 既知の仕様差分・未整備

現状の実装で意図的に未対応、または実装とドキュメント・設計が乖離している箇所の一覧。修正するときはここの該当行も同一コミットで更新する。

## 未接続・未使用のコード

| 箇所 | 内容 |
|---|---|
| `web/src/routes/demo/` | `/demo/members` は権限判定のモックデータによる表示確認用で、実データを扱わない。`/demo/paraglide` と `/demo/playwright` は Paraglide と e2e の動作確認用 |

## 機能の未整備

| 項目 | 現状 |
|---|---|
| `web/` の UI 多言語化 | Paraglide は導入済み（`en` / `es` / `ja`、`reroute` と `%paraglide.lang%` も配線済み）だが、メッセージ定義は `hello_world` のみで、実際の UI 文言は日本語ハードコード。`/demo/paraglide` だけが `m` を使う。`dbml-studio/` は独自 i18n で3言語対応済み |
| プロジェクトの組織共有 | 共有は共通の組織に所属するメンバー個人宛のみ（`project_share`）。組織単位の共有や同時編集はできない（版が合わない保存は拒否する） |
| テーブル座標の永続化 | ダイアグラムでドラッグした座標はコンポーネント状態のみで、DBML にも DB にも保存されない。再読み込みで既定のグリッド配置に戻る |

## 構造上の重複

| 項目 | 内容 |
|---|---|
| 旧所属列 | `user.organization_id` / `user.role` / `user_organization_id_index` はアプリから使われていない。`organization_id` は FK を持つため、削除には `user` の作り直しなど D1 での検証が必要 |
| ロール判定の配置 | `web/src/lib/members.ts`（画面表示と `[slug]/members` アクション用）と `web/src/lib/server/services/organization.ts`（`canDeleteOrganization`）にロール判定が分かれている |

## 実装上の注意点

| 箇所 | 内容 |
|---|---|
| ダイアグラムの DBML 書き換え | 削除対象を `TableGroup` やインデックスが参照している場合など、書き換え後の DBML がパースできないときはダイアグラムから削除できない（[dbml-editor.md](dbml-editor.md) の「削除の書き換え規則」）。テーブルのヘッダーはスキーマ名を表示しないため、異なるスキーマの同名テーブルは見た目で区別できない |
| note の高さ概算 | ダイアグラムのレイアウトは note を「30文字超で2行」と概算するため、実際の折り返しとずれてテーブルが重なる可能性がある |
