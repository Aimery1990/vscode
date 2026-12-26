#!/usr/bin/env bash
set -e

if [[ "$OSTYPE" == "darwin"* ]]; then
	realpath() { [[ $1 = /* ]] && echo "$1" || echo "$PWD/${1#./}"; }
	ROOT=$(dirname $(dirname $(realpath "$0")))
else
	ROOT=$(dirname $(dirname $(readlink -f $0)))
fi

cd $ROOT

if [[ "$OSTYPE" == "darwin"* ]]; then
	NAME=`node -p "require('./product.json').nameLong"`
	EXE_NAME=`node -p "require('./product.json').nameShort"`
	CODE="./.build/electron/$NAME.app/Contents/MacOS/$EXE_NAME"
else
	NAME=`node -p "require('./product.json').applicationName"`
	CODE=".build/electron/$NAME"
fi

VSCODECRASHDIR=$ROOT/.build/crashes

# Node modules
test -d node_modules || npm i

# Get electron
if [[ -z "${VSCODE_SKIP_PRELAUNCH}" ]]; then
	# A re-download replaces the app bundle and drops the Dock start-up link launch.sh made (Contents/Resources/app);
	# put it back if it was there, so clicking the AnyAgent icon does not open the default Electron page.
	DOCK_LINK_WAS_SET=""
	if [[ "$OSTYPE" == "darwin"* ]] && [ -L "./.build/electron/$NAME.app/Contents/Resources/app" ]; then
		DOCK_LINK_WAS_SET=1
	fi
	npm run electron
	if [ -n "$DOCK_LINK_WAS_SET" ] && [ ! -e "./.build/electron/$NAME.app/Contents/Resources/app" ] && [ -f "$ROOT/launch.sh" ]; then
		bash "$ROOT/launch.sh" --dock-setup || true
	fi
fi

# Inside the limit of an AI run of AnyAgent, Electron cannot start a sandbox of its own (it would crash); that limit holds it.
if [[ "$ANYAGENT_INSIDE_LIMIT" == "1" ]]; then
	set -- --no-sandbox "$@"
fi

# Unit Tests
if [[ "$OSTYPE" == "darwin"* ]]; then
	cd $ROOT ; ulimit -n 4096 ; \
		ELECTRON_ENABLE_LOGGING=1 \
		"$CODE" \
		test/unit/electron/index.js --crash-reporter-directory=$VSCODECRASHDIR "$@"
else
	cd $ROOT ; \
		ELECTRON_ENABLE_LOGGING=1 \
		"$CODE" \
		test/unit/electron/index.js --crash-reporter-directory=$VSCODECRASHDIR "$@"
fi
