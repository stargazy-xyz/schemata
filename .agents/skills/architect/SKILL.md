---
name: architect
description: Plan a multi-step feature or cross-package change before implementation. Not for small fixes.
---

# Architect

コードは変更しない。

1. 依頼に関係するコード、仕様、直近の `PROGRESS.md` を読む。
2. `DONE.md` の形式で Outcome、受け入れ条件、Out of Scope を書く。
3. 変更するファイル、順序、リスク、実行する検証コマンドを短くまとめる。
4. 答えで実装が変わる不明点だけを質問する。

完了: builder が追加の設計判断なしで着手できる。
