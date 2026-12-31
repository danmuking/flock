#!/usr/bin/env bash
set -euo pipefail

# Wraps the compiled flock-daemon Mach-O binary inside a minimal LSUIElement .app bundle
# whose CFBundleName / CFBundleDisplayName is "Flock", so macOS TCC permission dialogs
# display "Flock" instead of the bare executable name "flock-daemon".

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DAEMON_SRC="${1:-$ROOT_DIR/crates/flock-daemon/target/release/flock-daemon}"
OUT_DIR="${2:-$ROOT_DIR/apps/desktop/resources/bin}"
BUNDLE_DIR="$OUT_DIR/Flock.app"
CONTENTS_DIR="$BUNDLE_DIR/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"

if [[ ! -f "$DAEMON_SRC" ]]; then
  echo "Error: daemon binary not found at $DAEMON_SRC" >&2
  exit 1
fi

rm -rf "$BUNDLE_DIR"
mkdir -p "$MACOS_DIR"

cp "$DAEMON_SRC" "$MACOS_DIR/flock-daemon"
chmod +x "$MACOS_DIR/flock-daemon"

# Keep a flat copy? No — avoid duplicate binary bloat; resolveDaemonBinary() checks
# Contents/Resources/bin/Flock.app/Contents/MacOS/flock-daemon first.
rm -f "$OUT_DIR/flock-daemon"

cat > "$CONTENTS_DIR/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Flock</string>
  <key>CFBundleName</key>
  <string>Flock</string>
  <key>CFBundleExecutable</key>
  <string>flock-daemon</string>
  <key>CFBundleIdentifier</key>
  <string>dev.flock.desktop.daemon</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSBackgroundOnly</key>
  <true/>
  <key>LSUIElement</key>
  <true/>
  <key>NSDesktopFolderUsageDescription</key>
  <string>Flock needs access to files on your Desktop when you open or work on a project stored there.</string>
  <key>NSDocumentsFolderUsageDescription</key>
  <string>Flock needs access to files in your Documents folder when you open or work on a project stored there.</string>
  <key>NSDownloadsFolderUsageDescription</key>
  <string>Flock needs access to files in your Downloads folder when you open, attach, or work on files stored there.</string>
  <key>NSRemovableVolumesUsageDescription</key>
  <string>Flock needs access to removable volumes when you open a project stored on an external drive.</string>
  <key>NSLocalNetworkUsageDescription</key>
  <string>Flock uses the local network to communicate with your local daemon and connected devices.</string>
</dict>
</plist>
PLIST

echo "[flock-mac] Packaged daemon helper bundle at $BUNDLE_DIR"
