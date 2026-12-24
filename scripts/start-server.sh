#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

HOST="${FLOCK_HOST:-0.0.0.0}"
PORT="${FLOCK_PORT:-17420}"
WEB_DIR="${FLOCK_WEB_DIR:-$ROOT_DIR/apps/desktop/dist-web}"

if [[ ! -d "$WEB_DIR" || "${FLOCK_REBUILD:-0}" == "1" ]]; then
  echo "[flock-server] Building standalone Web UI..."
  pnpm --filter @flock/desktop build:web
fi

BIN="$ROOT_DIR/crates/flock-daemon/target/release/flock-daemon"
if [[ ! -x "$BIN" || "${FLOCK_REBUILD:-0}" == "1" ]]; then
  echo "[flock-server] Building flock-daemon (release)..."
  cargo build --release --manifest-path crates/flock-daemon/Cargo.toml
fi

if [[ -z "${FLOCK_AUTH_TOKEN:-}" ]]; then
  echo "[flock-server] WARNING: FLOCK_AUTH_TOKEN is not set. Set it before exposing port $PORT publicly."
fi

echo "[flock-server] Starting on http://$HOST:$PORT (web UI: $WEB_DIR)"
exec "$BIN" serve \
  --host "$HOST" \
  --port "$PORT" \
  --web-dir "$WEB_DIR"
