/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { failedAt } from '../failedCommand.js';

/*
 * AI-34: which commands build the program, what of the changes of a test is the output of its build or its own log, and
 * whether the build in it ran to its end.
 */

/** What a build is called in every kind of project: scripts and targets (`npm run compile`, `make`), compilers, bundlers. */
const BUILDS = /(?:^|[\s;&|(:/])(?:(?:re)?(?:build|compile|transpile|bundle)(?:[-:.\w]*)|make|cmake|ninja|tsc|webpack|rollup|esbuild|parcel|javac|kotlinc|swiftc|rustc|g?cc|g\+\+|clang(?:\+\+)?|xcodebuild|msbuild|mvnw?|gradlew?)(?=$|[\s;&|)])/i;
/** The same words where nothing is built: a check of the types, a look at the version, an installation. */
const ONLY_LOOKS = /--noEmit\b|--(?:version|help|dry-run)\b|(?:^|[\s;&|])-n\b/;
const CHECK_SCRIPT = /[-:](?:check|lint|test|watch|clean)\b/i;

/** The parts of a command and what stands between them. What stands in quotes or in a text it writes is no command. */
const partsOf = (command: string) => command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?^\s*\2\s*$/gm, '').replace(/'[^']*'|"[^"]*"/g, '\'\'').split(/(&&|\|\||[;|\n])/);

function isBuild(part: string): boolean {
	const word = BUILDS.exec(part)?.[0] ?? '';
	return !!word && !ONLY_LOOKS.test(part) && !CHECK_SCRIPT.test(word) && !/^\s*(?:echo|printf|cat|ls|grep|rg|find|cd|git|pip3?|which|rm|mkdir|head|tail)\b/.test(part);
}

/** `command`: as it was given. */
export const buildsProgram = (command: string): boolean => partsOf(command).some(isBuild);

/**
 * AI-34: whether the build in the command of a test surely ran to its end; undefined: there is no build in it. A build that
 * stops in the middle leaves a program that is part old, part new. When the command failed, only what stands behind "&&"
 * shows that the build before it was right.
 */
export function buildEnded(command: string, exitCode: number, output: string): 'done' | 'half' | undefined {
	const parts = partsOf(command);
	const build = parts.findLastIndex(isBuild);
	if (build < 0 || exitCode === 0) {
		return build < 0 ? undefined : 'done';
	}
	const between = parts.slice(build + 1).filter((_p, i) => i % 2 === 0);
	const at = failedAt(output);
	return at !== undefined && !buildsProgram(at) && between[0] === '&&' && between.every(b => b === '&&' || b === '|') ? 'done' : 'half';
}

const plain = (path: string) => path.replaceAll('\\', '/').replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, '').replace(/\/+$/, '');
/** The folder of the run a file lies in, and the rest of its path. */
export function inFolder(path: string, folders: readonly string[]): { readonly folder: string; readonly rest: string } | undefined {
	const file = plain(path);
	const folder = folders.map(plain).filter(f => f && file.startsWith(`${f}/`)).sort((a, b) => b.length - a.length)[0];
	return folder === undefined ? undefined : { folder, rest: file.slice(folder.length + 1) };
}

/** The temporary folder itself: a project in it is a project like every other. */
const TEMP_FOLDER = /^(?:\/(?:var\/)?tmp|\/var\/folders(?:\/[^/]+){0,3}|[a-z]:\/(?:users\/[^/]+\/appdata\/local|windows)\/temp)$/i;

/** AI-104: a card may open the whole temporary folder to its run. That is a place to try things, and not where the work is. */
export function isTemporaryFolder(folder: string): boolean {
	return TEMP_FOLDER.test(plain(folder));
}

/** Files that belong to no program: what is only there to try something. `folders`: those the run works in. */
export function isTemporary(path: string, folders: readonly string[] = []): boolean {
	const found = inFolder(path, folders);
	return /(?:^|\/)te?mp\/|^\/var\/folders\//i.test(found && !TEMP_FOLDER.test(found.folder) ? found.rest : plain(path));
}

/**
 * Where git has to be asked whether it knows a temporary file or a log of the project: where its folder "tmp" lies, or the
 * log itself. A repository can lie inside another one, and the outer one says about the files of the inner one only that it
 * does not list them. (What lies below "tmp" is not asked: a repository a test makes there is the test's.)
 */
export function askWhere(path: string, folders: readonly string[]): string | undefined {
	const found = inFolder(path, folders);
	if (!found || TEMP_FOLDER.test(found.folder)) {
		return undefined;
	}
	const file = path.replaceAll('\\', '/');
	const above = /^(.*?\/)??te?mp\//i.exec(found.rest);
	const inside = above ? (above[1] ?? '').length : found.rest.lastIndexOf('/') + 1;
	return file.slice(0, file.length - found.rest.length + inside).replace(/(?<=.)\/$/, '');
}

/** A log in the project. (`named`: the command writes it.) */
export const isOwnLog = (path: string, named: boolean, folders: readonly string[]) => named && /\.log$/i.test(path) && !!inFolder(path, folders);

/** Where builds put what they make. ("bin" and "lib" are often folders with code of their own.) */
const BUILD_FOLDER = /^(.*?\/)??(?:(?:out|dist|build)(?:-[\w-]+)?|target|obj|\.next|\.nuxt|\.output|\.svelte-kit)\//i;
/** What a build makes beside the code. (No data: a build writes some too, but so does the program that runs.) */
const BUILT_FILE = /\.(?:[cm]?js|css|map|d\.[cm]?ts|class|o|obj|a|so|dylib|dll|exe|wasm|jar)$/i;

/**
 * AI-34: whether a file may be one that the build in this command made, and the folder where git has to be asked whether it
 * ignores it. Undefined: surely not. `folder`: it lies in a folder of build output; `builds`: a build is in the command.
 */
export function maybeBuilt(path: string, command: string, folders: readonly string[]): { readonly cwd: string; readonly folder: boolean; readonly builds: boolean } | undefined {
	const found = inFolder(path, folders);
	if (!found) {
		return undefined;
	}
	const file = path.replaceAll('\\', '/');
	const above = BUILD_FOLDER.exec(found.rest);
	const builds = buildsProgram(command);
	if (!above && !(builds && BUILT_FILE.test(file))) {
		return undefined;
	}
	const cwd = above ? file.slice(0, file.length - found.rest.length + (above[1] ?? '').length) : file.slice(0, file.lastIndexOf('/'));
	return { cwd: cwd.replace(/(?<=.)\/$/, ''), folder: !!above, builds };
}
