#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) 2026 Urbay Inc. All rights reserved.
#---------------------------------------------------------------------------------------------
#
# CI-181: signs and (optionally) notarizes the macOS build of Any Agent. Nothing secret is stored in the
# repo: the identity and the Apple account come from environment variables.
#
#   anyagent-sign-notarize.sh sign-app  "<path>/Any Agent.app"
#   anyagent-sign-notarize.sh sign-dmg  "<path>/AnyAgent-...dmg"
#   anyagent-sign-notarize.sh notarize  "<path>/AnyAgent-...dmg"
#
# Environment:
#   ANYAGENT_CODESIGN_IDENTITY  "-" (default) = ad-hoc signature, runs on this Mac only without warnings.
#                               "Developer ID Application: <Name> (<TEAMID>)" = real release signature
#                               (hardened runtime + the entitlements in build/azure-pipelines/darwin/).
#   Notarization (only with a Developer ID), either a saved notarytool profile:
#     ANYAGENT_NOTARY_PROFILE   name given to `xcrun notarytool store-credentials <name> ...`
#   or the account itself:
#     ANYAGENT_APPLE_ID         Apple ID e-mail
#     ANYAGENT_APPLE_TEAM_ID    10-character team ID
#     ANYAGENT_APPLE_APP_PASSWORD  app-specific password (appleid.apple.com > Sign-In and Security)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
IDENTITY="${ANYAGENT_CODESIGN_IDENTITY:--}"
ENT_DIR="$REPO_DIR/build/azure-pipelines/darwin"

cmd="${1:-}"
target="${2:-}"
if [[ -z "$cmd" || -z "$target" || ! -e "$target" ]]; then
	sed -n '5,22p' "$0"; exit 2
fi

sign_app_adhoc() {
	local app="$1"
	# Ad-hoc: one signature for the whole bundle, no hardened runtime (library validation would reject the
	# ad-hoc signed frameworks). Good for this Mac and for testers who accept the first-open warning.
	codesign --force --deep --sign - --timestamp=none "$app"
}

sign_app_developer_id() {
	local app="$1"
	# Inside-out with the hardened runtime: every helper app gets its own entitlements, then the main app.
	local opts=(--force --options runtime --timestamp --sign "$IDENTITY")
	while IFS= read -r -d '' f; do
		if file -b "$f" | grep -q 'Mach-O'; then
			codesign "${opts[@]}" "$f"
		fi
	done < <(find "$app/Contents" -type f \( -name '*.node' -o -name '*.dylib' -o -perm -u+x \) ! -path '*/MacOS/*' -print0)
	for fw in "$app/Contents/Frameworks/"*.framework; do
		codesign "${opts[@]}" "$fw"
	done
	for helper in "$app/Contents/Frameworks/"*.app; do
		local ent="$ENT_DIR/helper-entitlements.plist"
		case "$helper" in
			*"(GPU)"*) ent="$ENT_DIR/helper-gpu-entitlements.plist" ;;
			*"(Renderer)"*) ent="$ENT_DIR/helper-renderer-entitlements.plist" ;;
			*"(Plugin)"*) ent="$ENT_DIR/helper-plugin-entitlements.plist" ;;
		esac
		codesign "${opts[@]}" --entitlements "$ent" "$helper"
	done
	codesign "${opts[@]}" --entitlements "$ENT_DIR/app-entitlements.plist" "$app"
}

case "$cmd" in
	sign-app)
		if [[ "$IDENTITY" == "-" ]]; then
			echo "Signing ad-hoc (no Developer ID): $target"
			sign_app_adhoc "$target"
		else
			echo "Signing with the Developer ID from ANYAGENT_CODESIGN_IDENTITY: $target"
			sign_app_developer_id "$target"
		fi
		codesign --verify --deep --strict "$target"
		echo "Signature OK"
		;;
	sign-dmg)
		if [[ "$IDENTITY" == "-" ]]; then
			echo "The .dmg itself is not signed (ad-hoc build)."
		else
			codesign --force --timestamp --sign "$IDENTITY" "$target"
		fi
		;;
	notarize)
		if [[ "$IDENTITY" == "-" ]]; then
			echo "Notarization needs a Developer ID signature (set ANYAGENT_CODESIGN_IDENTITY)."; exit 1
		fi
		if [[ -n "${ANYAGENT_NOTARY_PROFILE:-}" ]]; then
			xcrun notarytool submit "$target" --keychain-profile "$ANYAGENT_NOTARY_PROFILE" --wait
		elif [[ -n "${ANYAGENT_APPLE_ID:-}" && -n "${ANYAGENT_APPLE_TEAM_ID:-}" && -n "${ANYAGENT_APPLE_APP_PASSWORD:-}" ]]; then
			xcrun notarytool submit "$target" --apple-id "$ANYAGENT_APPLE_ID" --team-id "$ANYAGENT_APPLE_TEAM_ID" --password "$ANYAGENT_APPLE_APP_PASSWORD" --wait
		else
			echo "Set ANYAGENT_NOTARY_PROFILE, or ANYAGENT_APPLE_ID + ANYAGENT_APPLE_TEAM_ID + ANYAGENT_APPLE_APP_PASSWORD."; exit 1
		fi
		xcrun stapler staple "$target"
		xcrun stapler validate "$target"
		spctl --assess --type open --context context:primary-signature -v "$target"
		;;
	*)
		sed -n '5,22p' "$0"; exit 2
		;;
esac
