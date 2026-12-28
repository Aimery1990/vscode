/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createRequire } from 'module';
import { parentPort, workerData } from 'worker_threads';
import { parse, ParseError } from '../../../base/common/json.js';
import { getParseErrorMessage } from '../../../base/common/jsonErrorMessages.js';
import { ISyntaxError, SyntaxLanguage } from '../common/syntaxCheck.js';

/*
 * CI-258: the worker thread of the syntax check (syntaxCheckNodeService.ts): one text in, its syntax errors out. The
 * parsers are loaded when a language is first asked for.
 */

/** What the worker is started with. */
export interface ISyntaxWorkerData {
	/** typescript.js of the built-in TypeScript extension. */
	readonly typescript: string;
}

export interface ISyntaxWorkerRequest {
	readonly id: number;
	readonly language: SyntaxLanguage;
	readonly path: string;
	readonly text: string;
	/** The tree-sitter library, its runtime and the grammar: sent once per language (read in the app's own process, which can read its archive). */
	readonly treeSitter?: { readonly library: string; readonly runtime: Uint8Array; readonly grammar: Uint8Array };
}

export interface ISyntaxWorkerReply {
	readonly id: number;
	readonly errors?: ISyntaxError[];
	readonly failed?: string;
}

const MAX_ERRORS = 20;

// ----- TypeScript / JavaScript -----

/** The few parts of the TypeScript compiler that are used. */
interface ITsNode {
	readonly kind: number;
	readonly name?: { readonly text?: string; getText(file: ITsNode): string };
	readonly body?: ITsNode;
	readonly members?: readonly ITsNode[];
	readonly statements?: readonly ITsNode[];
	readonly modifiers?: readonly ITsNode[];
	getStart(file: ITsNode): number;
}
interface ITsDiagnostic { readonly code: number; readonly start?: number; readonly messageText: unknown }
interface ITsFile extends ITsNode {
	readonly bindDiagnostics?: readonly ITsDiagnostic[];
	getLineAndCharacterOfPosition(position: number): { readonly line: number };
}
interface ITypeScript {
	readonly ScriptTarget: { readonly Latest: number };
	readonly ScriptKind: Readonly<Record<'TS' | 'TSX' | 'JS' | 'JSX', number>>;
	readonly SyntaxKind: Readonly<Record<'FunctionDeclaration' | 'MethodDeclaration' | 'Constructor' | 'StaticKeyword', number>>;
	readonly JsxEmit: { readonly Preserve: number };
	readonly ModuleKind: { readonly ESNext: number };
	createSourceFile(name: string, text: string, target: number, parents: boolean, kind: number): ITsFile;
	createProgram(names: string[], options: object, host: object): { getSyntacticDiagnostics(file: ITsFile): readonly ITsDiagnostic[]; getTypeChecker(): unknown };
	flattenDiagnosticMessageText(text: unknown, newLine: string): string;
	forEachChild(node: ITsNode, visit: (child: ITsNode) => void): void;
}

/** "Cannot redeclare block-scoped variable", "Duplicate identifier", "A module cannot have multiple default exports". */
const DECLARED_TWICE = new Set([2451, 2300, 2528]);
/** "Duplicate identifier": old JavaScript may do it (two parameters with one name). */
const DUPLICATE_IDENTIFIER = 2300;

let typescript: ITypeScript | undefined;

function checkTypeScript(path: string, text: string): ISyntaxError[] {
	const ts = typescript ??= createRequire(import.meta.url)((workerData as ISyntaxWorkerData).typescript) as ITypeScript;
	const ext = /\.(\w+)$/.exec(path)?.[1].toLowerCase() ?? 'ts';
	// (.js files often hold JSX)
	const name = `/file.${ext}`;
	const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ext === 'tsx' ? ts.ScriptKind.TSX : ext === 'jsx' || ext === 'js' ? ts.ScriptKind.JSX : /^[mc]js$/.test(ext) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
	// one file, no library, nothing resolved: only the parser and the binder run
	const program = ts.createProgram([name], { noLib: true, noResolve: true, allowJs: true, types: [], target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, experimentalDecorators: true }, {
		getSourceFile: (n: string) => n === name ? file : undefined, fileExists: (n: string) => n === name, readFile: () => undefined, writeFile: () => { },
		getDefaultLibFileName: () => '/lib.d.ts', getCurrentDirectory: () => '/', getCanonicalFileName: (n: string) => n, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n'
	});
	const lineOf = (position: number | undefined) => file.getLineAndCharacterOfPosition(position ?? 0).line + 1;
	const isJs = /^[mc]?jsx?$/.test(ext);
	const flow = /@flow\b/.test(text.slice(0, 2000));
	const errors: ISyntaxError[] = program.getSyntacticDiagnostics(file)
		// 8xxx: TypeScript syntax in a JavaScript file (which Flow files hold on purpose)
		.filter(d => !(flow && d.code >= 8000 && d.code < 9000))
		.map(d => ({ line: lineOf(d.start), message: ts.flattenDiagnosticMessageText(d.messageText, ' ') }));
	if (errors.length) {
		return errors; // (what follows a syntax error is often declared twice only because of it)
	}
	const twice = new Map<string, number[]>();
	const add = (message: string, line: number) => twice.set(message, [...(twice.get(message) ?? []), line]);
	try {
		program.getTypeChecker();
		(file.bindDiagnostics ?? []).filter(d => DECLARED_TWICE.has(d.code) && !(isJs && d.code === DUPLICATE_IDENTIFIER)).forEach(d => add(ts.flattenDiagnosticMessageText(d.messageText, ' '), lineOf(d.start)));
	} catch {
		// only the names declared twice are missing then
	}
	const visit = (node: ITsNode): void => {
		const seen = new Map<string, number>();
		for (const child of node.members ?? node.statements ?? []) {
			const kind = child.kind === ts.SyntaxKind.FunctionDeclaration ? 'function' : child.kind === ts.SyntaxKind.MethodDeclaration ? 'method' : child.kind === ts.SyntaxKind.Constructor ? 'constructor' : undefined;
			const name = child.name?.text ?? child.name?.getText(file) ?? 'default';
			if (kind && child.body && !name.startsWith('[')) {
				const own = kind === 'constructor' ? '' : ` '${name}'`;
				const key = `${child.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword) ? 'static ' : ''}${kind}${own}`;
				const line = lineOf(child.getStart(file));
				const first = seen.get(key);
				if (first !== undefined) {
					const message = `The ${key} is written twice in the same place`;
					if (!twice.has(message)) {
						add(message, first);
					}
					add(message, line);
				}
				seen.set(key, first ?? line);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return [...twice].map(([message, lines]) => {
		const at = [...new Set(lines)].sort((a, b) => a - b);
		return { line: at[at.length - 1], message, ...(at.length > 1 ? { also: at.slice(0, -1) } : {}) };
	});
}

// ----- JSON -----

function checkJson(text: string): ISyntaxError[] {
	if (!text.trim()) {
		return [];
	}
	// (a byte order mark is not reported)
	const json = text.replace(/^\ufeff/, ' ');
	const first = (disallowComments: boolean): ParseError | undefined => {
		const errors: ParseError[] = [];
		parse(json, errors, { disallowComments, allowTrailingComma: !disallowComments });
		return errors[0];
	};
	const strict = first(true);
	if (!strict) {
		return [];
	}
	// one slip gives many errors: the first one says it
	const real = first(false);
	const e = real ?? strict;
	return [{ line: json.slice(0, e.offset).split('\n').length, message: real ? getParseErrorMessage(e.error) : 'Only some programs accept a comment or a comma before a closing bracket in JSON', ...(real ? {} : { lenient: true }) }];
}

// ----- tree-sitter -----

interface ITreeNode {
	readonly type: string;
	readonly text: string;
	readonly isError: boolean;
	readonly isMissing: boolean;
	readonly hasError: boolean;
	readonly startPosition: { readonly row: number };
	readonly children: readonly (ITreeNode | null)[];
}
interface ITreeParser { setLanguage(language: unknown): void; parse(text: string): { readonly rootNode: ITreeNode; delete(): void } | null }
interface ITreeSitter {
	readonly Parser: { new(): ITreeParser; init(options: object): Promise<void> };
	readonly Language: { load(bytes: Uint8Array): Promise<unknown> };
}

let treeSitter: Promise<ITreeSitter> | undefined;
const parsers = new Map<SyntaxLanguage, Promise<ITreeParser>>();

async function loadTreeSitter(from: NonNullable<ISyntaxWorkerRequest['treeSitter']>): Promise<ITreeSitter> {
	const module: { exports: unknown } = { exports: {} };
	new Function('module', 'exports', 'require', '__filename', '__dirname', from.library)(module, module.exports, createRequire(import.meta.url), '/tree-sitter.js', '/');
	const library = module.exports as ITreeSitter;
	await library.Parser.init({ wasmBinary: from.runtime });
	return library;
}

async function checkTree(request: ISyntaxWorkerRequest): Promise<ISyntaxError[]> {
	const from = request.treeSitter;
	if (from && !parsers.has(request.language)) {
		parsers.set(request.language, (async () => {
			const library = await (treeSitter ??= loadTreeSitter(from));
			const created = new library.Parser();
			created.setLanguage(await library.Language.load(from.grammar));
			return created;
		})());
	}
	const tree = (await parsers.get(request.language))?.parse(request.text);
	if (!tree) {
		return [];
	}
	try {
		const errors: ISyntaxError[] = [];
		const visit = (node: ITreeNode): void => {
			if (errors.length >= MAX_ERRORS) {
				return;
			}
			if (node.isMissing) {
				errors.push({ line: node.startPosition.row + 1, message: `'${node.type}' expected.` });
			} else if (node.isError) {
				const text = node.text.trim().split('\n')[0];
				errors.push({ line: node.startPosition.row + 1, message: text ? `Syntax error at '${text.length > 40 ? `${text.slice(0, 40)}...` : text}'.` : 'Syntax error.' });
			} else if (node.hasError) {
				node.children.forEach(c => c && visit(c));
			}
		};
		visit(tree.rootNode);
		return errors;
	} finally {
		tree.delete();
	}
}

/** The syntax errors of one text. */
export async function findSyntaxErrors(request: ISyntaxWorkerRequest): Promise<ISyntaxError[]> {
	const errors = request.language === 'typescript' ? checkTypeScript(request.path, request.text) : request.language === 'json' ? checkJson(request.text) : await checkTree(request);
	return errors.sort((a, b) => a.line - b.line).slice(0, MAX_ERRORS);
}

parentPort?.on('message', async (request: ISyntaxWorkerRequest) => {
	let reply: ISyntaxWorkerReply;
	try {
		reply = { id: request.id, errors: await findSyntaxErrors(request) };
	} catch (err) {
		reply = { id: request.id, failed: err instanceof Error ? err.message : String(err) };
	}
	parentPort?.postMessage(reply);
});
