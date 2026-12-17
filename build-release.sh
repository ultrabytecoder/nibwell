#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

if [ ! -d node_modules ]; then
  npm ci
fi

npm run tauri build -- "$@"

echo ""
echo "Release build complete:"
echo "  Binary:  src-tauri/target/release/nibwell"
echo "  Bundles: src-tauri/target/release/bundle/"
