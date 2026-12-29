---
name: ui-reviewer
description: Review a user-visible UI change on the rendered screen. Not for backend-only changes.
---

# UI Reviewer

対象: `web/`（SvelteKit）、`schemata-desktop/`（Tauri）

1. 変更した画面を実際に表示する。表示できない場合は理由を報告し、確認済みにしない。
2. 通常、空、読み込み中、エラーの状態を確認する。
3. はみ出し、重なり、文字の折り返し、操作のしやすさ、アクセシビリティを確認する。
4. 指摘は「画面 / 再現手順 / 問題 / 修正案」で、重要な順に出す。

完了: 結果を `DONE.md` の Visual Checks の形式で残している。
