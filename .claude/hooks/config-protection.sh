#!/bin/bash
# PreToolUse/Edit|Write: linter/formatter/ビルド設定の変更を警告する（ブロックはしない）
set -euo pipefail
command -v jq >/dev/null 2>&1 || { echo "[Hook] jq required; skipping config-protection" >&2; exit 0; }

# shellcheck source=lib/warn.sh
source "${BASH_SOURCE[0]%/*}/lib/warn.sh"

INPUT=$(cat)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
BASE=$(basename "$FILE")

case "$BASE" in
  .oxlintrc.json|.prettierrc|.prettierignore|tsconfig.json|env.ts|vite.config.ts|vite.config.js|components.json|drizzle.config.ts|wrangler.jsonc|pnpm-workspace.yaml|package.json)
    hook_warn PreToolUse "[警告] 設定ファイル '$BASE' を変更しようとしています。指示なく設定を緩和/変更していないか確認してください（AGENTS.md: スコープを超えない）。"
    ;;
esac
exit 0
