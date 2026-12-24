#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: Native macOS .dmg packaging must run on macOS (or via GitHub Actions workflow .github/workflows/build-mac.yml)."
  exit 1
fi

echo "[flock-mac] Building Rust Core Daemon (release)..."
cargo build --release --manifest-path crates/flock-daemon/Cargo.toml
mkdir -p apps/desktop/resources/bin
cp crates/flock-daemon/target/release/flock-daemon apps/desktop/resources/bin/flock-daemon
chmod +x apps/desktop/resources/bin/flock-daemon

echo "[flock-mac] Building Electron desktop app & DMG..."
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @flock/desktop package

echo "[flock-mac] Done! Artifacts written to apps/desktop/release/"
ls -lh apps/desktop/release/*.dmg apps/desktop/release/*.zip 2>/dev/null || ls -lh apps/desktop/release/
