#!/usr/bin/env bash
set -euo pipefail

# Ensure npm is available, falling back to nvm for non-login shells.
if ! command -v npm >/dev/null 2>&1; then
    export NVM_DIR="${NVM_DIR:-"$HOME/.nvm"}"
    if [ -s "$NVM_DIR/nvm.sh" ]; then
        # shellcheck disable=SC1090
        . "$NVM_DIR/nvm.sh"
        nvm use --silent >/dev/null 2>&1 || nvm use >/dev/null 2>&1
    fi
fi

if ! command -v npm >/dev/null 2>&1; then
    echo "pre-commit: npm command not found. Install Node.js or ensure it is in PATH." >&2
    exit 127
fi

npm run test
npm run check
npm run build

# Keep the landing page's sample output and numbers in step with the code being committed.
npm run update-landing
git add docs/src/landing/captures.json docs/src/landing/facts.json
