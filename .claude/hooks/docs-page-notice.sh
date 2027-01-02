#!/bin/bash
# Hook: PostToolUse (Edit|Write) — docs-page-notice
# Names the public documentation pages that link to the file just edited ("In the code"), so that
# their text is read again. Only a notice, said once a day per file; it never blocks.

INPUT=$(cat)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
[ -f "$FILE" ] || exit 0
ROOT=$(git -C "$(dirname "$FILE")" rev-parse --show-toplevel 2>/dev/null) || exit 0
REL="${FILE#"$ROOT"/}"

PAGES=$(cd "$ROOT/docs" 2>/dev/null && grep -lF "](../../$REL)" use/*.md how/*.md dev/*.md own/*.md 2>/dev/null | tr '\n' ' ')
[ -z "$PAGES" ] && exit 0

SEEN="${XDG_RUNTIME_DIR:-/tmp}/openmates-docs-notice-$(id -u)"
MARK="$SEEN/$(printf '%s %s' "$(date +%F)" "$FILE" | sha256sum | cut -c1-32)"
[ -e "$MARK" ] && exit 0
mkdir -p "$SEEN" && : > "$MARK"

jq -nc --arg msg "Public documentation describes $REL: docs/{$PAGES}. If behaviour changed, correct the page and its \"Last checked\" day in the same commit (docs/contributing/guides/online-docs.md)." \
  '{hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:$msg}}'
exit 0
