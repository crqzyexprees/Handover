#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TAURI_DIR="$ROOT_DIR/src-tauri"
# Cursor/sandbox may set CARGO_TARGET_DIR to a cache outside the repo.
# Backend sidecar lookup expects handover_rust/target; Tauri artifacts stay under src-tauri/target.
unset CARGO_TARGET_DIR
BACKEND_TARGET_DIR="$(cd "$ROOT_DIR/.." && pwd)/handover_rust/target"
export APPIMAGE_EXTRACT_AND_RUN=1
APPDIR="$TAURI_DIR/target/release/bundle/appimage/Handover.AppDir"
BUNDLE_DIR="$TAURI_DIR/target/release/bundle/appimage"
ICON_DIR="$TAURI_DIR/icons"
VERSION="$(node -p "require('./package.json').version")"
APPIMAGE_NAME="Handover_${VERSION}_amd64.AppImage"
APPIMAGE_PATH="$BUNDLE_DIR/$APPIMAGE_NAME"
RUNTIME_FILE="$TAURI_DIR/target/appimage-runtime-x86_64"
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64"
# Signs the AppImage for in-app updates (tauri.conf.json holds the public
# key). Keep it out of the repo and backed up: without it, installed copies
# can't verify (so won't install) later releases.
UPDATER_KEY="${HANDOVER_UPDATER_KEY:-$HOME/.config/handover-release/updater.key}"
RELEASE_URL="https://github.com/crqzyexprees/Handover/releases/download/v${VERSION}/${APPIMAGE_NAME}"

sync_appdir_icons() {
  [[ -d "$APPDIR" ]] || return 0
  cp "$ICON_DIR/icon.png" "$APPDIR/Handover.png"
  cp "$ICON_DIR/icon.png" "$APPDIR/handover-desktop.png"
  cp "$ICON_DIR/icon.png" "$APPDIR/com.crqzyexprees.handover.png"
  mkdir -p \
    "$APPDIR/usr/share/icons/hicolor/32x32/apps" \
    "$APPDIR/usr/share/icons/hicolor/128x128/apps" \
    "$APPDIR/usr/share/icons/hicolor/256x256@2/apps" \
    "$APPDIR/usr/share/icons/hicolor/512x512/apps"
  for icon_name in handover-desktop com.crqzyexprees.handover; do
    cp "$ICON_DIR/32x32.png" "$APPDIR/usr/share/icons/hicolor/32x32/apps/${icon_name}.png"
    cp "$ICON_DIR/128x128.png" "$APPDIR/usr/share/icons/hicolor/128x128/apps/${icon_name}.png"
    cp "$ICON_DIR/128x128@2x.png" "$APPDIR/usr/share/icons/hicolor/256x256@2/apps/${icon_name}.png"
    cp "$ICON_DIR/icon.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/${icon_name}.png"
  done
  ln -sf Handover.png "$APPDIR/.DirIcon"

  # The window's app id is the binary name (handover-desktop) on Wayland and
  # X11; taskbars match it to StartupWMClass / the .desktop file's name.
  for df in "$APPDIR/Handover.desktop" "$APPDIR/usr/share/applications/Handover.desktop"; do
    if [[ -f "$df" ]]; then
      sed -i \
        -e 's/^StartupWMClass=.*/StartupWMClass=handover-desktop/' \
        -e 's/^Icon=.*/Icon=handover-desktop/' \
        "$df"
    fi
  done
  rm -f "$APPDIR/usr/share/applications/com.crqzyexprees.handover.desktop"
  if [[ -f "$APPDIR/Handover.desktop" ]]; then
    cp "$APPDIR/Handover.desktop" "$APPDIR/usr/share/applications/handover-desktop.desktop"
  fi
}

npm run icons
CARGO_TARGET_DIR="$BACKEND_TARGET_DIR" npm run build:backend
node scripts/prepare-backend-sidecar.js release

# Force re-link so embedded window icons match icon-source.png
CARGO_TARGET_DIR="$TAURI_DIR/target" cargo build --release --manifest-path "$TAURI_DIR/Cargo.toml"
export CARGO_TARGET_DIR="$TAURI_DIR/target"

set +e
tauri build
TAURI_STATUS=$?
set -e

# Repack the AppImage either way: Tauri packs it before the icon and
# .desktop fixes below, and its own packing step sometimes fails.
if [[ ! -x "$APPDIR/usr/bin/handover-desktop" ]]; then
  echo "Tauri build (exit $TAURI_STATUS) did not create a usable AppDir." >&2
  exit 1
fi

PLUGIN="${HOME}/.cache/tauri/linuxdeploy-plugin-appimage.AppImage"
if [[ ! -x "$PLUGIN" ]]; then
  echo "AppImage plugin not found at $PLUGIN." >&2
  exit 1
fi
APPIMAGETOOL="$(find /tmp -path '*/usr/bin/appimagetool' -type f -executable 2>/dev/null | head -n 1 || true)"
if [[ -z "$APPIMAGETOOL" ]]; then
  EXTRACT_DIR="$TAURI_DIR/target/appimage-plugin-extract"
  rm -rf "$EXTRACT_DIR"
  mkdir -p "$EXTRACT_DIR"
  (
    cd "$EXTRACT_DIR"
    "$PLUGIN" --appimage-extract >/dev/null
  )
  APPIMAGETOOL="$EXTRACT_DIR/squashfs-root/usr/bin/appimagetool"
fi
if [[ ! -x "$APPIMAGETOOL" ]]; then
  echo "appimagetool not found in extracted plugin." >&2
  exit 1
fi

sync_appdir_icons
if [[ ! -s "$RUNTIME_FILE" ]]; then
  curl -L --fail --output "$RUNTIME_FILE" "$RUNTIME_URL"
fi
mkdir -p "$APPDIR/usr/bin"
cp "$TAURI_DIR/target/release/handover-desktop" "$APPDIR/usr/bin/handover-desktop"
chmod +x "$APPDIR/usr/bin/handover-desktop"
# Mark the binary as an AppImage, as Tauri's bundler does for its own
# bundles (same-length string), so the updater installs an AppImage.
perl -pi -e 's/__TAURI_BUNDLE_TYPE_VAR_UNK/__TAURI_BUNDLE_TYPE_VAR_APP/g' "$APPDIR/usr/bin/handover-desktop"
mkdir -p "$BUNDLE_DIR"
ARCH=x86_64 "$APPIMAGETOOL" --runtime-file "$RUNTIME_FILE" "$APPDIR" "$APPIMAGE_PATH"

echo "AppImage ready: $APPIMAGE_PATH"

# In-app updates: the signature and latest.json go on the GitHub release
# next to the AppImage; the app reads releases/latest/download/latest.json.
rm -f "$APPIMAGE_PATH.sig" "$BUNDLE_DIR/latest.json"
if [[ -f "$UPDATER_KEY" ]]; then
  npx tauri signer sign -f "$UPDATER_KEY" -p "${HANDOVER_UPDATER_KEY_PASSWORD:-}" "$APPIMAGE_PATH" >/dev/null
  SIG_PATH="$APPIMAGE_PATH.sig" VERSION="$VERSION" URL="$RELEASE_URL" OUT="$BUNDLE_DIR/latest.json" node -e '
    const fs = require("fs")
    const entry = { signature: fs.readFileSync(process.env.SIG_PATH, "utf8").trim(), url: process.env.URL }
    const manifest = {
      version: process.env.VERSION,
      notes: `Handover ${process.env.VERSION}`,
      pub_date: new Date().toISOString(),
      platforms: { "linux-x86_64": entry, "linux-x86_64-appimage": entry },
    }
    fs.writeFileSync(process.env.OUT, JSON.stringify(manifest, null, 2) + "\n")
  '
  echo "Signed; upload with the AppImage: $BUNDLE_DIR/latest.json and $APPIMAGE_PATH.sig"
else
  echo "WARNING: no updater key at $UPDATER_KEY; this AppImage is unsigned and" >&2
  echo "installed copies won't offer it as an update." >&2
fi
