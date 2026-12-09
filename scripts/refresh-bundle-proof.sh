#!/usr/bin/env bash
# Regenerate scripts/.proof-bundle.txt from the current `next build`
# output. Called by CI after the build step; called locally to refresh
# the bundle gate proof.
#
# Usage:
#   ./scripts/refresh-bundle-proof.sh
set -euo pipefail

OUT=scripts/.proof-bundle.txt
TMP=$(mktemp)

trap 'rm -f "$TMP"' EXIT

# Build the app. REDIS_HOST=disabled prevents BullMQ from trying to
# connect at build time (matches the workaround used everywhere else).
REDIS_HOST=disabled REDIS_PORT=0 npx next build 2>&1 > "$TMP"

# Extract the Route table lines only (same pattern the gate test documents).
# Write to a temp file FIRST: the previous version redirected straight into
# $OUT, so a grep miss (locale/pattern drift) truncated the proof to 0 bytes
# and aborted under `set -e` — leaving an empty proof that failed the gate.
grep -E '^[├└┌] [ƒ○λ] ' "$TMP" > "$TMP.proof" || true

LINE_COUNT=$(wc -l < "$TMP.proof" | tr -d ' ')
if [ "$LINE_COUNT" -lt 10 ]; then
  echo "❌ proof extraction got only $LINE_COUNT lines — build output format may have changed"
  cat "$TMP" | tail -20
  exit 1
fi

mv "$TMP.proof" "$OUT"
echo "✓ wrote $OUT ($LINE_COUNT routes)"
head -5 "$OUT"