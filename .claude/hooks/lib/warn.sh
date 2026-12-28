# shellcheck shell=bash
# 警告系 hook 共通。exit 0 の hook の stderr は Claude に渡らないため、JSON で標準出力へ返す。
# 使い方: hook_warn <PreToolUse|PostToolUse> <メッセージ>
hook_warn() {
  jq -n --arg event "$1" --arg message "$2" \
    '{hookSpecificOutput: {hookEventName: $event, additionalContext: $message}}'
}
