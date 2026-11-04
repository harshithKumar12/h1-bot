#!/usr/bin/env bash
# Run in WSL Ubuntu (needs network). Usage: bash vendor-opencode.sh [target-dir]
# Step 1 of S0: pull upstream OpenCode (MIT) into a pristine snapshot. Renaming is done by the S0 session.
set -euo pipefail
UPSTREAM="https://github.com/anomalyco/opencode.git"
BRANCH="dev"
TARGET="${1:-h1bot}"

rm -rf .upstream-opencode
git clone --depth 1 --branch "$BRANCH" "$UPSTREAM" .upstream-opencode
SHA=$(git -C .upstream-opencode rev-parse HEAD)

mkdir -p "$TARGET"
rsync -a --exclude '.git' --exclude 'node_modules' .upstream-opencode/ "$TARGET/"

mkdir -p "$TARGET/vendor"
cat > "$TARGET/vendor/UPSTREAM.md" <<MD
# Upstream
- Source: $UPSTREAM
- Branch: $BRANCH
- Commit: $SHA
- License: MIT (see LICENSE; keep the original copyright notice)
- Vendored on: $(date -u +%Y-%m-%d)
MD

cp .upstream-opencode/LICENSE "$TARGET/LICENSE"
echo "Vendored OpenCode @ $SHA into $TARGET. Pristine copy kept in .upstream-opencode for diffing."
echo "Next: run the S0 prompt from SESSION-PROMPTS.md inside $TARGET."
