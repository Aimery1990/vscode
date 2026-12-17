#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) 2026 Urbay Inc. All rights reserved.
#---------------------------------------------------------------------------------------------
#
# CI-181: builds the macOS installer of Any Agent (Apple silicon / arm64 only).
#
#   npm run package-mac                 # build the app, sign it, make the .dmg
#   npm run package-mac -- --skip-build # reuse the app already built in ../VSCode-darwin-arm64
#
# Output (next to this repo folder, i.e. in its parent folder):
#   ../VSCode-darwin-arm64/Any Agent.app      the packaged app
#   ../AnyAgent-<version>-darwin-arm64.dmg    the installer (drag Any Agent to Applications)
#
# Signing (see build/darwin/anyagent-sign-notarize.sh for the details):
#   - default: ad-hoc signature ("codesign --sign -"). Runs on this Mac; other Macs show the
#     "cannot verify the developer" warning on first open (right-click > Open).
#   - ANYAGENT_CODESIGN_IDENTITY="Developer ID Application: <Name> (<TEAMID>)": real signature with the
#     hardened runtime; with ANYAGENT_NOTARIZE=1 the .dmg is also notarized and stapled.
#
# Sign-in config (CI-183): the app gets only the PUBLIC Google desktop client ID, never a client secret. It comes
# from ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID, else from providers.google.clientId of the local (git-ignored)
# resources/auth/auth_providers.json or ANYAGENT_AUTH_PROVIDERS_FILE=<path>. Token swaps go through the AnyAgent
# server (ANYAGENT_OAUTH_TOKEN_SERVER, default https://urbay.ai/anyagent), which adds the secret. The build fails if
# any client secret ends up inside the app.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
BUILD_ROOT="$(dirname "$REPO_DIR")"
ARCH="arm64"
SKIP_BUILD=0

for arg in "$@"; do
	case "$arg" in
		--skip-build) SKIP_BUILD=1 ;;
		-h|--help) sed -n '5,26p' "$0"; exit 0 ;;
		*) echo "Unknown option: $arg"; exit 2 ;;
	esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
	echo "This script builds the macOS installer and must run on a Mac."; exit 1
fi
if [[ "$(uname -m)" != "arm64" ]]; then
	echo "Only Apple silicon (arm64) builds are supported for now."; exit 1
fi

cd "$REPO_DIR"
APP_NAME="$(node -p "require('./product.json').nameLong")"
VERSION="$(node -p "require('./package.json').version")"
APP_DIR="$BUILD_ROOT/VSCode-darwin-$ARCH"
APP="$APP_DIR/$APP_NAME.app"
DMG="$BUILD_ROOT/AnyAgent-$VERSION-darwin-$ARCH.dmg"

echo "== Free disk space"
df -h "$BUILD_ROOT" | tail -1

if [[ "$SKIP_BUILD" == "0" ]]; then
	echo "== 1/4 Build the app (gulp vscode-darwin-$ARCH-min)"
	npm run gulp "vscode-darwin-$ARCH-min"
fi
if [[ ! -d "$APP" ]]; then
	echo "The app was not found at: $APP"; exit 1
fi

echo "== Check: no client secret inside the app (CI-183)"
node "$REPO_DIR/build/lib/anyagentSignInConfig.ts" check-app "$APP"

# Source maps are only useful for debugging the app itself (about 230 MB): not shipped
find "$APP/Contents/Resources/app" \( -name '*.js.map' -o -name '*.css.map' \) -type f -delete

echo "== 2/4 Info.plist texts (asked by macOS when the app wants the microphone etc.)"
PLIST="$APP/Contents/Info.plist"
set_plist() { plutil -replace "$1" -string "$2" "$PLIST"; }
set_plist NSMicrophoneUsageDescription "Any Agent uses the microphone for voice input and recordings."
set_plist NSCameraUsageDescription "Any Agent uses the camera only when a workflow asks for it."
set_plist NSAudioCaptureUsageDescription "Any Agent records audio only when you ask it to."
set_plist NSAppleEventsUsageDescription "Any Agent runs AppleScript only when a workflow asks for it."
set_plist NSLocalNetworkUsageDescription "Any Agent uses your local network to reach services you run on this computer."

echo "== 3/4 Sign the app"
"$SCRIPT_DIR/anyagent-sign-notarize.sh" sign-app "$APP"

echo "== 4/4 Make the .dmg"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/anyagent-dmg.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
# APFS clone (no extra disk space) of the app plus a link to /Applications to drag it onto
cp -c -R "$APP" "$STAGE/" 2>/dev/null || cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs APFS -format ULMO -ov "$DMG" >/dev/null
rm -rf "$STAGE"
trap - EXIT

"$SCRIPT_DIR/anyagent-sign-notarize.sh" sign-dmg "$DMG"
if [[ "${ANYAGENT_NOTARIZE:-0}" == "1" ]]; then
	"$SCRIPT_DIR/anyagent-sign-notarize.sh" notarize "$DMG"
fi

echo "== Done"
echo "App: $APP ($(du -sh "$APP" | cut -f1))"
echo "DMG: $DMG ($(du -h "$DMG" | cut -f1))"
