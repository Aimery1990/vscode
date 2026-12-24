/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

/*
 * CI-258 (ANYAG-1039): a quick syntax check of one source file after an AI changed it. It only parses (no types, no other
 * files), in a worker thread of the shared process, with parsers the app already ships:
 * - TypeScript / JavaScript: the TypeScript compiler of the built-in TypeScript extension (also names declared twice);
 * - JSON: the app's own JSON parser;
 * - Python, Go, Java: tree-sitter.
 * An error counts only when the file did not have it before the change. No answer (an unknown language, a very large file,
 * a missing parser, too slow) means nothing is said.
 */

export const ISyntaxCheckService = createDecorator<ISyntaxCheckService>('anyagentSyntaxCheckService');

/** The name of the channel the windows reach the service by. */
export const SYNTAX_CHECK_CHANNEL = 'anyagentSyntaxCheck';

/** A longer text is not checked. */
export const SYNTAX_CHECK_MAX_CHARS = 2 * 1024 * 1024;

export type SyntaxLanguage = 'typescript' | 'json' | 'python' | 'go' | 'java';

export interface ISyntaxError {
	/** 1-based. */
	readonly line: number;
	readonly message: string;
	/** Other lines of the same error (a name declared twice). */
	readonly also?: readonly number[];
	/** JSON: only a comment or a trailing comma, which some programs accept. */
	readonly lenient?: boolean;
}

export interface ISyntaxCheckRequest {
	/** Only its name is used (the language, tsx, tsconfig.json ...). */
	readonly path: string;
	/** The text before the change; undefined: a new file. */
	readonly before?: string;
	readonly after: string;
}

export interface ISyntaxCheckResult {
	/** The errors the change brought, in the order of their lines. */
	readonly errors: readonly ISyntaxError[];
	/** Errors the file already had. */
	readonly older: number;
	/** How long the check took (ms). */
	readonly ms: number;
}

export interface ISyntaxCheckService {
	readonly _serviceBrand: undefined;
	/** Never rejects; undefined: not checked. */
	check(request: ISyntaxCheckRequest): Promise<ISyntaxCheckResult | undefined>;
}

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, SyntaxLanguage>> = {
	ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'typescript', jsx: 'typescript', mjs: 'typescript', cjs: 'typescript',
	json: 'json', jsonc: 'json', 'code-workspace': 'json',
	py: 'python', pyi: 'python', go: 'go', java: 'java'
};

/** The language a file is checked as; undefined: it is not checked. */
export function syntaxLanguageOf(path: string): SyntaxLanguage | undefined {
	const ext = /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase();
	return ext && Object.hasOwn(LANGUAGE_BY_EXTENSION, ext) ? LANGUAGE_BY_EXTENSION[ext] : undefined;
}

/** JSON files whose programs accept comments and trailing commas. */
function allowsComments(path: string): boolean {
	return /\.(?:jsonc|code-workspace)$|(?:^|[\\/])(?:[tj]sconfig[^\\/]*|devcontainer|\.eslintrc|\.swcrc|language-configuration)\.json$|[\\/]\.vscode[\\/][^\\/]+\.json$/i.test(path);
}

/** The lines two texts share at their start and at their end. */
export function sharedEnds(a: readonly string[], b: readonly string[]): { readonly start: number; readonly end: number } {
	const max = Math.min(a.length, b.length);
	let start = 0;
	while (start < max && a[start] === b[start]) {
		start++;
	}
	let end = 0;
	while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) {
		end++;
	}
	return { start, end };
}

/**
 * The errors of `after` that `before` did not have. Outside the changed lines an error is an old one when the same
 * message was on the same line; inside them when the changed lines had the same message before.
 */
export function newSyntaxErrors(path: string, before: { readonly text: string; readonly errors: readonly ISyntaxError[] } | undefined, after: { readonly text: string; readonly errors: readonly ISyntaxError[] }): ISyntaxError[] {
	const lenient = allowsComments(path) || !!before?.errors.some(e => e.lenient);
	const errors = after.errors.filter(e => !(e.lenient && lenient));
	if (!before?.errors.length || !errors.length) {
		return errors;
	}
	const a = before.text.split('\n');
	const b = after.text.split('\n');
	const { start, end } = sharedEnds(a, b);
	const shift = b.length - a.length;
	const old = [...before.errors];
	return errors.filter(e => {
		const i = old.findIndex(o => o.message === e.message && (
			e.line <= start ? o.line === e.line
				: e.line > b.length - end ? o.line === e.line - shift
					: o.line > start && o.line <= a.length - end));
		if (i >= 0) {
			old.splice(i, 1);
		}
		return i < 0;
	});
}
