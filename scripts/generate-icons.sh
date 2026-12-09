#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
EXT_DIR="$ROOT_DIR/extension"
SOURCE="$EXT_DIR/icon.svg"

MAGICK=""
if command -v magick &>/dev/null; then
  MAGICK="magick"
elif command -v convert &>/dev/null; then
  MAGICK="convert"
fi

if [ -n "$MAGICK" ] && [ -f "$SOURCE" ]; then
  $MAGICK "$SOURCE" -background none -resize 16x16 "$EXT_DIR/icon16.png"
  $MAGICK "$SOURCE" -background none -resize 48x48 "$EXT_DIR/icon48.png"
  $MAGICK "$SOURCE" -background none -resize 128x128 "$EXT_DIR/icon128.png"
  echo "Extension icons generated: icon16.png, icon48.png, icon128.png"
elif [ -f "$EXT_DIR/icon16.png" ] && [ -f "$EXT_DIR/icon48.png" ] && [ -f "$EXT_DIR/icon128.png" ]; then
  echo "ImageMagick not detected; using pre-existing extension PNG icons."
else
  echo "Error: Extension icons missing and ImageMagick not found to generate them." >&2
  exit 1
fi
