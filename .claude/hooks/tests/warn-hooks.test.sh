#!/bin/bash
# 警告系 hook: ブロックせず(rc=0)、警告を JSON の additionalContext で返す
source "$(dirname "$0")/helpers.sh"

# expect_warning <hook> <イベント> <入力 JSON>
expect_warning() {
  local out rc=0 context
  out=$(printf '%s' "$3" | "$HOOKS_DIR/$1.sh" 2>/dev/null) || rc=$?
  context=$(printf '%s' "$out" | jq -r --arg event "$2" \
    'select(.hookSpecificOutput.hookEventName == $event) | .hookSpecificOutput.additionalContext' 2>/dev/null)
  if [ "$rc" -eq 0 ] && [ -n "$context" ]; then
    PASS=$((PASS + 1))
  else
    FAIL=$((FAIL + 1))
    printf 'FAIL: %s: 警告が JSON で返らない(rc=%s)\n' "$1" "$rc" >&2
  fi
}

BIG=$(mktemp)
trap 'rm -f "$BIG"' EXIT
yes x | head -n 900 >"$BIG"

expect_warning config-protection PreToolUse '{"tool_input":{"file_path":"web/package.json"}}'
expect_warning warn-console-log PreToolUse '{"tool_input":{"file_path":"a.ts","content":"console.log(1)"}}'
expect_warning warn-scope-creep PreToolUse '{"tool_input":{"file_path":"web/pnpm-lock.yaml"}}'
expect_warning require-plan-for-large-task PreToolUse '{"tool_input":{"command":"find . -exec ls {} ;"}}'
expect_warning post-edit-file-size PostToolUse "$(jq -n --arg f "$BIG" '{tool_input: {file_path: $f}}')"

finish
