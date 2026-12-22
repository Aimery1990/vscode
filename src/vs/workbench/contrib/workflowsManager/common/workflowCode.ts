/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-219 (ANYAG-0933): a workflow written as code. A small, strict subset of Python that is READ here (never run):
 *
 *   workflow("Release Flow")
 *   inputs(project="Demo Site")
 *
 *   @state("Write Spec")
 *   def write_spec():
 *       """Write the requirement spec."""
 *       spec = prompt("Write Spec Text", defaultContent="Write the spec of {project}")
 *       ticket = create_tickets("Create Spec Ticket", wfTicketType="v-requirement-spec", wfTicketParams={"content": "{spec}"})
 *       goto("review")
 *
 * - a state is a node; its body holds the node's cards (components) in run order, then its transitions;
 * - a card call is the card type (the component registry's type id) with the card title first and its settings as
 *   keyword arguments (the registry's setting names, as the canvas stores them); `name = card(...)` sets its Variable
 *   Name, used elsewhere as {name};
 * - `goto("state")` is a link; inside `if cond:` / `elif cond:` the condition is the link condition (a Python
 *   expression of the run, or the keyword fail); `else:` and a goto outside an if are the link taken when no condition
 *   holds. `goto("end")` ends at an End node (made when no state is named end).
 *
 * `parseWorkflowCode` checks the code (line-numbered errors in plain words); `compileWorkflowCode` turns it into the
 * operations of anyagent_edit_workflow (applyWorkflowEdits: the same checks, defaults, permissions and auto layout) on an
 * empty canvas, and `finish` puts back what the code does not carry for nodes, cards and links that already existed
 * (ids, positions, colours, run results, settings sent back unchanged, unknown settings). `workflowToCode` reads a
 * canvas back as code: every setting a card has is written as a keyword argument (none is hidden).
 */

import { getAiConfigProps, getComponentProps, getComponentSpec, IComponentConfigProp } from '../../customModules/common/componentRegistry.js';
import { generateSmartPythonVarName } from '../../entityPersistence/common/entityPersistence.js';
import { maskCardValueObjectForAi } from '../../workspacesExplorer/common/aiSecretMask.js';
import { aiWorkflowCardTypes, isEndNode, isStartNode, IWorkflowEditResult, normalizeCanvasFile, syncWorkflowCardStep } from './workflowAiCanvas.js';
import { ALWAYS_LINK_CONDITIONS, FAILED_LINK_CONDITIONS } from './workflowLinkCondition.js';

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(o: object, k: string): boolean {
	return Object.prototype.hasOwnProperty.call(o, k);
}

function clone<T>(v: T): T {
	return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

/** Same JSON value (object keys in any order). */
function stable(v: unknown): string {
	if (Array.isArray(v)) {
		return `[${v.map(stable).join(',')}]`;
	}
	if (isRecord(v)) {
		return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
	}
	return JSON.stringify(v ?? null);
}

function same(a: unknown, b: unknown): boolean {
	return stable(a) === stable(b);
}

export interface IWorkflowCodeProblem {
	readonly line: number;
	readonly message: string;
}

export function problemText(p: IWorkflowCodeProblem): string {
	return `Line ${p.line}: ${p.message}`;
}

class CodeError extends Error {
	constructor(readonly line: number, message: string) {
		super(message);
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------------------------

type TokKind = 'name' | 'number' | 'string' | 'op' | 'newline' | 'indent' | 'dedent' | 'eof';

interface IToken {
	readonly kind: TokKind;
	readonly text: string;
	readonly value?: string | number;
	readonly line: number;
	readonly start: number;
	readonly end: number;
}

const OPS2 = ['==', '!=', '<=', '>=', '**', '//', '->', '+=', '-=', ':='];
const OPS1 = '()[]{},:=.@+-*/%<>~&|^;!';
const NAME_START = /[A-Za-z_\u00C0-\uFFFF]/;
const NAME_CHAR = /[\w\u00C0-\uFFFF]/;
const NUMBER = /^(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d+)?|\.\d[\d_]*(?:[eE][+-]?\d+)?)/;

function escapeChar(src: string, j: number): { text: string; len: number; newline?: boolean } {
	const e = src[j + 1];
	switch (e) {
		case 'n': return { text: '\n', len: 2 };
		case 't': return { text: '\t', len: 2 };
		case 'r': return { text: '\r', len: 2 };
		case '0': return { text: '\0', len: 2 };
		case 'a': return { text: '\x07', len: 2 };
		case 'b': return { text: '\b', len: 2 };
		case 'f': return { text: '\f', len: 2 };
		case 'v': return { text: '\v', len: 2 };
		case '\\': case '\'': case '"': return { text: e, len: 2 };
		case '\n': return { text: '', len: 2, newline: true };
		case 'x': case 'u': case 'U': {
			const size = e === 'x' ? 2 : e === 'u' ? 4 : 8;
			const hex = src.slice(j + 2, j + 2 + size);
			if (hex.length === size && /^[0-9a-fA-F]+$/.test(hex)) {
				return { text: String.fromCodePoint(parseInt(hex, 16)), len: 2 + size };
			}
			return { text: `\\${e}`, len: 2 };
		}
		default: return { text: e === undefined ? '\\' : `\\${e}`, len: e === undefined ? 1 : 2 };
	}
}

function tokenize(src: string): IToken[] {
	const toks: IToken[] = [];
	const indents = [0];
	const brackets: { ch: string; line: number }[] = [];
	const n = src.length;
	let i = 0;
	let line = 1;
	let lineStart = true;
	const push = (kind: TokKind, text: string, start: number, end: number, value?: string | number, tokLine = line) => toks.push({ kind, text, value, line: tokLine, start, end });
	while (i < n) {
		if (lineStart && brackets.length === 0) {
			let col = 0;
			let j = i;
			while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\f')) {
				col = src[j] === '\t' ? col + 8 - (col % 8) : col + 1;
				j++;
			}
			if (j >= n) {
				i = j;
				break;
			}
			if (src[j] === '\n' || src[j] === '\r' || src[j] === '#') {
				// a blank or comment-only line
				while (j < n && src[j] !== '\n') {
					j++;
				}
				i = j + 1;
				line++;
				continue;
			}
			if (col > indents[indents.length - 1]) {
				indents.push(col);
				push('indent', '', j, j);
			} else {
				while (col < indents[indents.length - 1]) {
					indents.pop();
					push('dedent', '', j, j);
				}
				if (col !== indents[indents.length - 1]) {
					throw new CodeError(line, 'this line is indented differently from the lines above it; indent each block by the same number of spaces (4 is usual).');
				}
			}
			i = j;
			lineStart = false;
			continue;
		}
		const c = src[i];
		if (c === '\n') {
			if (brackets.length === 0) {
				if (toks.length && toks[toks.length - 1].kind !== 'newline') {
					push('newline', '', i, i);
				}
				lineStart = true;
			}
			line++;
			i++;
			continue;
		}
		if (c === ' ' || c === '\t' || c === '\r' || c === '\f') {
			i++;
			continue;
		}
		if (c === '#') {
			while (i < n && src[i] !== '\n') {
				i++;
			}
			continue;
		}
		if (c === '\\' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
			i += src[i + 1] === '\r' ? 3 : 2;
			line++;
			continue;
		}
		const sm = /^([rRbBuUfF]{0,2})("""|'''|"|')/.exec(src.slice(i, i + 5));
		if (sm) {
			const prefix = sm[1].toLowerCase();
			const quote = sm[2];
			const startLine = line;
			if (prefix.includes('f')) {
				throw new CodeError(line, 'f-strings (f"...") are not read here: write a plain string. {name} inside a plain string already uses the result of the card whose variable is name.');
			}
			if (prefix.includes('b')) {
				throw new CodeError(line, 'bytes (b"...") are not settings: write a plain string.');
			}
			const raw = prefix.includes('r');
			const triple = quote.length === 3;
			let j = i + sm[0].length;
			let out = '';
			for (; ;) {
				if (j >= n) {
					throw new CodeError(startLine, `the text that starts on this line is not closed: add the closing ${quote}.`);
				}
				if (src.startsWith(quote, j)) {
					j += quote.length;
					break;
				}
				const ch = src[j];
				if (ch === '\n') {
					if (!triple) {
						throw new CodeError(startLine, `the text is not closed on its line: add the closing ${quote} (write """...""" for text over several lines).`);
					}
					line++;
				}
				if (ch === '\\') {
					if (raw) {
						out += ch + (src[j + 1] ?? '');
						if (src[j + 1] === '\n') {
							line++;
						}
						j += 2;
						continue;
					}
					const e = escapeChar(src, j);
					if (e.newline) {
						line++;
					}
					out += e.text;
					j += e.len;
					continue;
				}
				out += ch;
				j++;
			}
			push('string', src.slice(i, j), i, j, out, startLine);
			i = j;
			continue;
		}
		const num = NUMBER.exec(src.slice(i, i + 64));
		if (num && (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? '')))) {
			const text = num[0];
			const value = /^0[xX]/.test(text) ? parseInt(text.replace(/_/g, ''), 16) : Number(text.replace(/_/g, ''));
			push('number', text, i, i + text.length, value);
			i += text.length;
			continue;
		}
		if (NAME_START.test(c)) {
			let j = i + 1;
			while (j < n && NAME_CHAR.test(src[j])) {
				j++;
			}
			push('name', src.slice(i, j), i, j);
			i = j;
			continue;
		}
		const two = src.slice(i, i + 2);
		if (OPS2.includes(two)) {
			push('op', two, i, i + 2);
			i += 2;
			continue;
		}
		if (OPS1.includes(c)) {
			if (c === '(' || c === '[' || c === '{') {
				brackets.push({ ch: c, line });
			} else if (c === ')' || c === ']' || c === '}') {
				const open = brackets.pop();
				const want = c === ')' ? '(' : c === ']' ? '[' : '{';
				if (!open) {
					throw new CodeError(line, `"${c}" closes a bracket that was never opened.`);
				}
				if (open.ch !== want) {
					throw new CodeError(line, `"${c}" does not match the "${open.ch}" opened on line ${open.line}.`);
				}
			}
			push('op', c, i, i + 1);
			i++;
			continue;
		}
		throw new CodeError(line, `the character "${c}" cannot be read here.`);
	}
	if (brackets.length) {
		const open = brackets[brackets.length - 1];
		throw new CodeError(open.line, `the "${open.ch}" opened on this line is never closed.`);
	}
	if (toks.length && toks[toks.length - 1].kind !== 'newline') {
		push('newline', '', n, n);
	}
	while (indents.length > 1) {
		indents.pop();
		push('dedent', '', n, n);
	}
	push('eof', '', n, n);
	return toks;
}

// ---------------------------------------------------------------------------------------------------------------------
// The program
// ---------------------------------------------------------------------------------------------------------------------

/** A name written without quotes where a state name is expected (goto(review), next=review). */
class BareName {
	constructor(readonly name: string) { }
}

interface IKwarg {
	readonly name: string;
	readonly value: unknown;
	readonly line: number;
}

interface ICall {
	readonly name: string;
	readonly line: number;
	readonly positional: { readonly value: unknown; readonly line: number }[];
	readonly kwargs: IKwarg[];
}

export interface IWorkflowCodeCard {
	readonly kind: 'card';
	readonly line: number;
	readonly type: string;
	readonly title: string;
	readonly variable?: string;
	readonly settings: readonly IKwarg[];
	readonly ignoreError?: boolean;
	readonly disabled?: boolean;
	readonly userSaid?: string;
	readonly limitsReason?: string;
}

export interface IWorkflowCodeRawStep {
	readonly kind: 'raw';
	readonly line: number;
	readonly step: Json;
}

export interface IWorkflowCodeTransition {
	readonly line: number;
	readonly target: string;
	/** The link condition; undefined: the link taken when no condition holds (else, or a goto outside an if). */
	readonly condition?: string;
}

export interface IWorkflowCodeState {
	readonly line: number;
	readonly name: string;
	readonly title: string;
	readonly id?: string;
	shape: string;
	description?: string;
	readonly items: (IWorkflowCodeCard | IWorkflowCodeRawStep)[];
	readonly variables: { readonly name: string; readonly initial_value?: string; readonly expression?: string; readonly line: number }[];
	readonly transitions: IWorkflowCodeTransition[];
}

export interface IWorkflowProgram {
	name?: string;
	readonly inputs: { readonly name: string; readonly value: string; readonly line: number }[];
	inputsLine?: number;
	start?: { readonly line: number; readonly transitions: IWorkflowCodeTransition[] };
	readonly states: IWorkflowCodeState[];
}

const SHAPES = ['step', 'decision', 'rect', 'end', 'circle'];
const STATE_KWARGS = ['title', 'shape', 'id', 'next', 'description'];
const PY_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NODE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const RESERVED = new Set(['start', 'workflow', 'inputs', 'state', 'goto', 'variable', 'legacy_step', 'pass', 'if', 'elif', 'else', 'def', 'and', 'or', 'not', 'in', 'is', 'None', 'True', 'False', 'return', 'for', 'while', 'class', 'import', 'from', 'lambda', 'with', 'try', 'except', 'finally', 'raise', 'global', 'del', 'yield', 'assert', 'break', 'continue', 'async', 'await', 'nonlocal']);
/** Op-level card keywords (not settings): the snake_case names of the edit tool, and the canvas names of two of them. */
const CARD_OP_KWARGS = new Set(['title', 'variable', 'ignore_error', 'ignoreError', 'disabled', 'user_said', 'limits_reason']);

function closest(word: string, options: readonly string[]): string | undefined {
	const w = word.toLowerCase();
	let best: string | undefined;
	let bestD = Infinity;
	for (const o of options) {
		const d = editDistance(w, o.toLowerCase());
		if (d < bestD) {
			bestD = d;
			best = o;
		}
	}
	return best !== undefined && bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : undefined;
}

function editDistance(a: string, b: string): number {
	const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let prev = dp[0];
		dp[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j];
			dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = tmp;
		}
	}
	return dp[b.length];
}

function describeTok(t: IToken): string {
	switch (t.kind) {
		case 'newline': return 'the end of the line';
		case 'eof': return 'the end of the code';
		case 'indent': return 'an indented line';
		case 'dedent': return 'the end of the block';
		default: return `"${t.text}"`;
	}
}

class Parser {
	private p = 0;
	readonly problems: IWorkflowCodeProblem[] = [];

	constructor(private readonly toks: IToken[], private readonly src: string, private readonly cardTypes: readonly string[]) { }

	private peek(k = 0): IToken {
		return this.toks[Math.min(this.p + k, this.toks.length - 1)];
	}

	private next(): IToken {
		const t = this.peek();
		if (this.p < this.toks.length - 1) {
			this.p++;
		}
		return t;
	}

	private isOp(t: IToken, text: string): boolean {
		return t.kind === 'op' && t.text === text;
	}

	private isName(t: IToken, text?: string): boolean {
		return t.kind === 'name' && (text === undefined || t.text === text);
	}

	private expectOp(text: string, where: string): IToken {
		const t = this.next();
		if (!this.isOp(t, text)) {
			throw new CodeError(t.line, `expected "${text}" ${where}, found ${describeTok(t)}.`);
		}
		return t;
	}

	private endOfStatement(): void {
		const t = this.peek();
		if (t.kind === 'newline') {
			this.next();
			return;
		}
		if (t.kind === 'eof' || t.kind === 'dedent') {
			return;
		}
		throw new CodeError(t.line, `one statement per line: found ${describeTok(t)} after the end of the statement.`);
	}

	private fail(err: unknown): void {
		if (err instanceof CodeError) {
			this.problems.push({ line: err.line, message: err.message });
		} else {
			throw err;
		}
	}

	/** After an error: skips the rest of the line, and the indented block under it. */
	private skipStatement(): void {
		while (this.peek().kind !== 'newline' && this.peek().kind !== 'eof' && this.peek().kind !== 'dedent' && this.peek().kind !== 'indent') {
			this.next();
		}
		if (this.peek().kind === 'newline') {
			this.next();
		}
		if (this.peek().kind === 'indent') {
			let depth = 0;
			do {
				const t = this.next();
				if (t.kind === 'indent') {
					depth++;
				} else if (t.kind === 'dedent') {
					depth--;
				} else if (t.kind === 'eof') {
					return;
				}
			} while (depth > 0);
		}
	}

	parseProgram(): IWorkflowProgram {
		const prog: IWorkflowProgram = { inputs: [], states: [] };
		while (this.peek().kind !== 'eof' && this.problems.length < 25) {
			const t = this.peek();
			try {
				if (t.kind === 'newline' || t.kind === 'dedent') {
					this.next();
					continue;
				}
				if (t.kind === 'indent') {
					throw new CodeError(t.line, 'this line is indented but is not inside a state: lines at the top level start at the left edge.');
				}
				if (this.isOp(t, '@') || this.isName(t, 'def')) {
					this.parseState(prog);
					continue;
				}
				if (t.kind === 'name' && this.isOp(this.peek(1), '(')) {
					const call = this.parseCall();
					this.endOfStatement();
					this.topLevelCall(prog, call);
					continue;
				}
				throw new CodeError(t.line, 'at the top level only workflow("..."), inputs(...) and states (@state("Title") then def name():) may stand.');
			} catch (err) {
				this.fail(err);
				this.skipStatement();
			}
		}
		return prog;
	}

	private topLevelCall(prog: IWorkflowProgram, call: ICall): void {
		if (call.name === 'workflow') {
			const v = call.positional[0]?.value ?? call.kwargs.find(k => k.name === 'name')?.value;
			if (typeof v !== 'string' || !v.trim()) {
				throw new CodeError(call.line, 'workflow("...") takes the name of the flow as text.');
			}
			prog.name = v.trim();
			return;
		}
		if (call.name === 'inputs') {
			if (prog.inputsLine !== undefined) {
				throw new CodeError(call.line, `inputs(...) is already given on line ${prog.inputsLine}; list all inputs in one inputs(...).`);
			}
			if (call.positional.length) {
				throw new CodeError(call.line, 'inputs(...) takes name="default value" pairs, e.g. inputs(project="Demo Site", owner="").');
			}
			prog.inputsLine = call.line;
			for (const k of call.kwargs) {
				if (!PY_IDENT.test(k.name)) {
					throw new CodeError(k.line, `input "${k.name}" must be a Python name (letters, digits, _).`);
				}
				if (k.value !== null && typeof k.value === 'object') {
					throw new CodeError(k.line, `the default of input "${k.name}" must be text or a number.`);
				}
				prog.inputs.push({ name: k.name, value: k.value === null || k.value === undefined ? '' : String(k.value), line: k.line });
			}
			return;
		}
		if (call.name === 'goto') {
			throw new CodeError(call.line, 'goto(...) goes inside a state. The first state in the code is where the run starts; to start elsewhere, write def start(): with goto(...) in it.');
		}
		throw new CodeError(call.line, `${call.name}(...) cannot stand at the top level: cards go inside a state, e.g.\n@state("Write Spec")\ndef write_spec():\n    spec = prompt("Write Spec", defaultContent="...")`);
	}

	private parseState(prog: IWorkflowProgram): void {
		let deco: ICall | undefined;
		if (this.isOp(this.peek(), '@')) {
			const at = this.next();
			const nameTok = this.peek();
			if (!this.isName(nameTok, 'state')) {
				throw new CodeError(at.line, 'the only decorator is @state("Title", shape="decision").');
			}
			deco = this.parseCall();
			if (this.peek().kind !== 'newline') {
				throw new CodeError(at.line, '@state(...) stands on its own line, with "def name():" on the next line.');
			}
			this.next();
		}
		const d = this.next();
		if (!this.isName(d, 'def')) {
			throw new CodeError(d.line, 'after @state(...) comes "def name():" on the next line.');
		}
		const nameTok = this.next();
		if (nameTok.kind !== 'name') {
			throw new CodeError(nameTok.line, 'def needs the state name, e.g. def write_spec():');
		}
		this.expectOp('(', `after def ${nameTok.text}`);
		if (!this.isOp(this.peek(), ')')) {
			throw new CodeError(nameTok.line, `a state takes no parameters: def ${nameTok.text}():`);
		}
		this.next();
		this.expectOp(':', `after def ${nameTok.text}()`);
		const name = nameTok.text;
		if (name === 'start') {
			if (deco) {
				throw new CodeError(d.line, 'def start(): is the Start node: it takes no @state(...).');
			}
			if (prog.start) {
				throw new CodeError(d.line, `def start(): is already given on line ${prog.start.line}.`);
			}
			const st: IWorkflowCodeState = { line: d.line, name, title: 'Start', shape: 'start', items: [], variables: [], transitions: [] };
			this.parseBody(st, true);
			prog.start = { line: d.line, transitions: st.transitions };
			return;
		}
		if (!PY_IDENT.test(name) || RESERVED.has(name)) {
			throw new CodeError(nameTok.line, `"${name}" cannot be a state name: use letters, digits and _ (not a Python word or ${['workflow', 'inputs', 'state', 'goto', 'variable'].join(', ')}).`);
		}
		let title: string | undefined;
		let shape = 'step';
		let id: string | undefined;
		let nextTarget: { target: string; line: number } | undefined;
		let description: string | undefined;
		if (deco) {
			if (deco.positional.length > 1) {
				throw new CodeError(deco.line, '@state(...) takes the title first, then shape=, id=, next=, description=.');
			}
			const t0 = deco.positional[0]?.value;
			if (t0 !== undefined) {
				if (typeof t0 !== 'string') {
					throw new CodeError(deco.line, '@state("Title"): the title is text in quotes.');
				}
				title = t0;
			}
			for (const k of deco.kwargs) {
				if (!STATE_KWARGS.includes(k.name)) {
					throw new CodeError(k.line, `@state(...) has no "${k.name}"; it takes: ${STATE_KWARGS.join(', ')}.`);
				}
				const v = k.value instanceof BareName && k.name === 'next' ? k.value.name : k.value;
				if (typeof v !== 'string') {
					throw new CodeError(k.line, `@state(${k.name}=...) is text in quotes.`);
				}
				switch (k.name) {
					case 'title': title = v; break;
					case 'shape':
						if (!SHAPES.includes(v)) {
							throw new CodeError(k.line, `shape "${v}" is not known; use one of: ${SHAPES.join(', ')} (default step).`);
						}
						shape = v;
						break;
					case 'id':
						if (!NODE_ID.test(v)) {
							throw new CodeError(k.line, `id "${v}" may only use letters, digits, _, - and . (at most 64).`);
						}
						id = v;
						break;
					case 'next': nextTarget = { target: v, line: k.line }; break;
					case 'description': description = v; break;
				}
			}
		}
		const st: IWorkflowCodeState = {
			line: d.line,
			name,
			title: (title ?? '').trim() || name.split('_').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' '),
			...(id ? { id } : {}),
			shape,
			...(description ? { description } : {}),
			items: [],
			variables: [],
			transitions: []
		};
		this.parseBody(st, false);
		if (!deco?.kwargs.some(k => k.name === 'shape') && name === 'end' && !st.items.length && !st.transitions.length && !st.variables.length) {
			st.shape = 'end'; // def end(): pass  is the End node
		}
		if (nextTarget) {
			st.transitions.push({ line: nextTarget.line, target: nextTarget.target });
		}
		prog.states.push(st);
	}

	private parseBody(st: IWorkflowCodeState, isStart: boolean): void {
		if (this.peek().kind !== 'newline') {
			// def name(): pass   (one statement on the same line)
			this.parseStatement(st, true, isStart);
			return;
		}
		this.next();
		const ind = this.next();
		if (ind.kind !== 'indent') {
			throw new CodeError(ind.line, `the body of def ${st.name}() must be indented under it (write pass for an empty state).`);
		}
		let first = true;
		while (this.peek().kind !== 'dedent' && this.peek().kind !== 'eof' && this.problems.length < 25) {
			try {
				this.parseStatement(st, first, isStart);
			} catch (err) {
				this.fail(err);
				this.skipStatement();
			}
			first = false;
		}
		if (this.peek().kind === 'dedent') {
			this.next();
		}
	}

	private parseStatement(st: IWorkflowCodeState, first: boolean, isStart: boolean): void {
		const t = this.peek();
		if (t.kind === 'newline') {
			this.next();
			return;
		}
		if (t.kind === 'indent') {
			throw new CodeError(t.line, 'this line is indented more than the line above it; only the lines under if / elif / else go one step further in.');
		}
		if (t.kind === 'string') {
			let text = '';
			while (this.peek().kind === 'string') {
				text += String(this.next().value);
			}
			this.endOfStatement();
			if (!first || isStart) {
				throw new CodeError(t.line, 'a text on its own line does nothing here: only the first line of a state may be a text (the state\'s description).');
			}
			st.description = text.trim();
			return;
		}
		if (this.isName(t, 'pass')) {
			this.next();
			this.endOfStatement();
			return;
		}
		if (this.isName(t, 'if')) {
			this.parseIf(st);
			return;
		}
		if (this.isName(t, 'elif') || this.isName(t, 'else')) {
			throw new CodeError(t.line, `${t.text} needs an if just before it (at the same indentation).`);
		}
		if (t.kind === 'name' && this.isOp(this.peek(1), '=')) {
			this.next();
			this.next();
			if (this.peek().kind !== 'name' || !this.isOp(this.peek(1), '(')) {
				throw new CodeError(t.line, `${t.text} = ... must be a card call, e.g. ${t.text} = prompt("Title", defaultContent="..."), or ${t.text} = variable(initial_value="0").`);
			}
			const call = this.parseCall();
			this.endOfStatement();
			this.stateCall(st, call, { name: t.text, line: t.line }, isStart);
			return;
		}
		if (t.kind === 'name' && this.isOp(this.peek(1), '(')) {
			const call = this.parseCall();
			this.endOfStatement();
			this.stateCall(st, call, undefined, isStart);
			return;
		}
		if (t.kind === 'name' && this.isOp(this.peek(1), '.')) {
			throw new CodeError(t.line, `"${t.text}.${this.peek(2).text}" is not read here: write card calls like prompt("Title", ...), goto("state") and if ...: blocks.`);
		}
		throw new CodeError(t.line, `expected a card call, goto("state"), if ...: or pass, found ${describeTok(t)}.`);
	}

	private parseIf(st: IWorkflowCodeState): void {
		this.next();
		let cond = this.conditionText();
		for (; ;) {
			this.parseGotoBlock(st, cond.text, cond.line);
			if (this.isName(this.peek(), 'elif')) {
				this.next();
				cond = this.conditionText();
				continue;
			}
			break;
		}
		if (this.isName(this.peek(), 'else')) {
			const e = this.next();
			this.expectOp(':', 'after else');
			this.parseGotoBlock(st, undefined, e.line);
		}
	}

	private conditionText(): { text: string; line: number } {
		const first = this.peek();
		let depth = 0;
		for (; ;) {
			const t = this.peek();
			if (t.kind === 'newline' || t.kind === 'eof' || t.kind === 'indent' || t.kind === 'dedent') {
				throw new CodeError(first.line, 'the if / elif line must end with ":".');
			}
			if (t.kind === 'op') {
				if (t.text === '(' || t.text === '[' || t.text === '{') {
					depth++;
				} else if (t.text === ')' || t.text === ']' || t.text === '}') {
					depth--;
				} else if (depth === 0 && t.text === ':') {
					break;
				} else if (depth === 0 && t.text === '=') {
					throw new CodeError(t.line, 'use == to compare in a condition, not =.');
				}
			}
			this.next();
		}
		const colon = this.next();
		const text = this.src.slice(first.start, colon.start).replace(/\s+/g, ' ').trim();
		if (!text) {
			throw new CodeError(first.line, 'the condition after if / elif is empty.');
		}
		return { text, line: first.line };
	}

	private parseGotoBlock(st: IWorkflowCodeState, condition: string | undefined, line: number): void {
		const one = () => {
			const t = this.peek();
			if (this.isName(t, 'pass')) {
				this.next();
				this.endOfStatement();
				return;
			}
			if (this.isName(t, 'goto') && this.isOp(this.peek(1), '(')) {
				const call = this.parseCall();
				this.endOfStatement();
				st.transitions.push({ line: call.line, target: this.gotoTarget(call), ...(condition !== undefined ? { condition } : {}) });
				return;
			}
			throw new CodeError(t.line, 'inside if / elif / else only goto("state") may stand: cards go before the if (a state runs its cards, then picks where to go).');
		};
		if (this.peek().kind !== 'newline') {
			one();
			return;
		}
		this.next();
		const ind = this.next();
		if (ind.kind !== 'indent') {
			throw new CodeError(line, 'the goto(...) under if / elif / else must be indented.');
		}
		while (this.peek().kind !== 'dedent' && this.peek().kind !== 'eof') {
			try {
				one();
			} catch (err) {
				this.fail(err);
				this.skipStatement();
			}
		}
		if (this.peek().kind === 'dedent') {
			this.next();
		}
	}

	private gotoTarget(call: ICall): string {
		const v = call.positional[0]?.value ?? call.kwargs.find(k => k.name === 'state')?.value;
		const target = v instanceof BareName ? v.name : v;
		if (typeof target !== 'string' || !target.trim() || call.positional.length > 1 || call.kwargs.some(k => k.name !== 'state')) {
			throw new CodeError(call.line, 'goto takes one state name, e.g. goto("review") or goto("end").');
		}
		return target.trim();
	}

	private stateCall(st: IWorkflowCodeState, call: ICall, target: { name: string; line: number } | undefined, isStart: boolean): void {
		if (call.name === 'goto') {
			if (target) {
				throw new CodeError(call.line, 'goto(...) gives no value: write it on its own line.');
			}
			st.transitions.push({ line: call.line, target: this.gotoTarget(call) });
			return;
		}
		if (isStart) {
			throw new CodeError(call.line, 'def start(): holds only goto(...) and if ...: goto(...) (the Start node has no cards).');
		}
		if (st.transitions.length) {
			throw new CodeError(call.line, `cards come before goto / if: a state runs all its cards, then goes on (goto on line ${st.transitions[0].line}).`);
		}
		if (call.name === 'variable') {
			if (!target) {
				throw new CodeError(call.line, 'variable(...) needs a name: attempt = variable(initial_value="0", expression="attempt + 1").');
			}
			if (call.positional.length) {
				throw new CodeError(call.line, 'variable(...) takes initial_value= and expression= only.');
			}
			const v: { name: string; initial_value?: string; expression?: string; line: number } = { name: target.name, line: call.line };
			for (const k of call.kwargs) {
				if (k.name !== 'initial_value' && k.name !== 'expression') {
					throw new CodeError(k.line, `variable(...) has no "${k.name}"; it takes initial_value= and expression= (Python text).`);
				}
				if (k.value !== null && typeof k.value === 'object') {
					throw new CodeError(k.line, `variable(${k.name}=...) is Python text in quotes, e.g. "0" or "attempt + 1".`);
				}
				if (k.name === 'initial_value') {
					v.initial_value = String(k.value);
				} else {
					v.expression = String(k.value);
				}
			}
			st.variables.push(v);
			return;
		}
		if (call.name === 'legacy_step') {
			const step = call.positional[0]?.value;
			if (target || call.positional.length !== 1 || call.kwargs.length || !isRecord(step)) {
				throw new CodeError(call.line, 'legacy_step({...}) keeps an older pipeline step as it is: one dict, no name.');
			}
			st.items.push({ kind: 'raw', line: call.line, step });
			return;
		}
		if (!this.cardTypes.includes(call.name)) {
			const near = closest(call.name, this.cardTypes);
			throw new CodeError(call.line, `"${call.name}" is not a card type${near ? ` (did you mean ${near}?)` : ''}. Card types: ${this.cardTypes.join(', ')}; plus goto, variable, legacy_step.`);
		}
		if (call.positional.length > 1) {
			throw new CodeError(call.line, `${call.name}(...) takes the card title first, then settings as name=value.`);
		}
		const title0 = call.positional[0]?.value;
		if (title0 !== undefined && typeof title0 !== 'string') {
			throw new CodeError(call.line, `${call.name}("Title", ...): the card title is text in quotes.`);
		}
		let title = typeof title0 === 'string' ? title0.trim() : '';
		let variable = target?.name;
		let ignoreError: boolean | undefined;
		let disabled: boolean | undefined;
		let userSaid: string | undefined;
		let limitsReason: string | undefined;
		const settings: IKwarg[] = [];
		for (const k of call.kwargs) {
			if (!CARD_OP_KWARGS.has(k.name)) {
				if (k.value instanceof BareName) {
					throw new CodeError(k.line, `${k.value.name} is a name, not a value: write "{${k.value.name}}" inside text to use the result of the card with that variable.`);
				}
				settings.push(k);
				continue;
			}
			switch (k.name) {
				case 'title':
					if (typeof k.value !== 'string' || title) {
						throw new CodeError(k.line, 'give the card title once, as the first value: card("Title", ...).');
					}
					title = k.value.trim();
					break;
				case 'variable':
					if (typeof k.value !== 'string' || variable) {
						throw new CodeError(k.line, 'give the variable once: name = card("Title", ...).');
					}
					variable = k.value;
					break;
				case 'ignore_error': case 'ignoreError': case 'disabled':
					if (typeof k.value !== 'boolean') {
						throw new CodeError(k.line, `${k.name} is True or False.`);
					}
					if (k.name === 'disabled') {
						disabled = k.value;
					} else {
						ignoreError = k.value;
					}
					break;
				case 'user_said': case 'limits_reason':
					if (typeof k.value !== 'string') {
						throw new CodeError(k.line, `${k.name} is text in quotes.`);
					}
					if (k.name === 'user_said') {
						userSaid = k.value;
					} else {
						limitsReason = k.value;
					}
					break;
			}
		}
		if (variable !== undefined && !PY_IDENT.test(variable)) {
			throw new CodeError(target?.line ?? call.line, `the variable "${variable}" must be a Python name (letters, digits, _).`);
		}
		st.items.push({
			kind: 'card', line: call.line, type: call.name, title: title || (getComponentSpec(call.name)?.displayName ?? call.name),
			...(variable ? { variable } : {}), settings,
			...(ignoreError !== undefined ? { ignoreError } : {}), ...(disabled !== undefined ? { disabled } : {}),
			...(userSaid !== undefined ? { userSaid } : {}), ...(limitsReason !== undefined ? { limitsReason } : {})
		});
	}

	private parseCall(): ICall {
		const nameTok = this.next();
		this.expectOp('(', `after ${nameTok.text}`);
		const call: ICall = { name: nameTok.text, line: nameTok.line, positional: [], kwargs: [] };
		const allowName = nameTok.text === 'goto' || nameTok.text === 'state';
		while (!this.isOp(this.peek(), ')')) {
			const t = this.peek();
			if (this.isOp(t, '**')) {
				this.next();
				const v = this.parseValue(false);
				if (!isRecord(v)) {
					throw new CodeError(t.line, '**{...} needs a dict of setting names and values.');
				}
				for (const [k, val] of Object.entries(v)) {
					if (call.kwargs.some(x => x.name === k)) {
						throw new CodeError(t.line, `setting "${k}" is given twice.`);
					}
					call.kwargs.push({ name: k, value: val, line: t.line });
				}
			} else if (t.kind === 'name' && this.isOp(this.peek(1), '=')) {
				this.next();
				this.next();
				const v = this.parseValue(allowName || t.text === 'next');
				if (call.kwargs.some(x => x.name === t.text)) {
					throw new CodeError(t.line, `setting "${t.text}" is given twice.`);
				}
				call.kwargs.push({ name: t.text, value: v, line: t.line });
			} else {
				if (call.kwargs.length) {
					throw new CodeError(t.line, `in ${nameTok.text}(...) a value without a name cannot come after name=value settings.`);
				}
				call.positional.push({ value: this.parseValue(allowName), line: t.line });
			}
			const after = this.peek();
			if (this.isOp(after, ',')) {
				this.next();
			} else if (!this.isOp(after, ')')) {
				throw new CodeError(after.line, `expected "," or ")" in ${nameTok.text}(...), found ${describeTok(after)}. Settings are plain values: text, numbers, True / False / None, lists and dicts (no + or other operators).`);
			}
		}
		this.next();
		return call;
	}

	private parseValue(allowName: boolean): unknown {
		const t = this.next();
		if (t.kind === 'string') {
			let s = String(t.value);
			while (this.peek().kind === 'string') {
				s += String(this.next().value);
			}
			return s;
		}
		if (t.kind === 'number') {
			return t.value;
		}
		if (this.isOp(t, '-') || this.isOp(t, '+')) {
			const num = this.next();
			if (num.kind !== 'number') {
				throw new CodeError(t.line, `expected a number after "${t.text}".`);
			}
			return t.text === '-' ? -Number(num.value) : num.value;
		}
		if (t.kind === 'name') {
			if (t.text === 'True') {
				return true;
			}
			if (t.text === 'False') {
				return false;
			}
			if (t.text === 'None') {
				return null;
			}
			if (allowName) {
				return new BareName(t.text);
			}
			throw new CodeError(t.line, `${t.text} is a name, not a value. Settings are plain values: text, numbers, True / False / None, lists and dicts; to use a card's result write "{${t.text}}" inside text.`);
		}
		if (this.isOp(t, '[') || this.isOp(t, '(')) {
			const close = t.text === '[' ? ']' : ')';
			const out: unknown[] = [];
			while (!this.isOp(this.peek(), close)) {
				out.push(this.parseValue(false));
				if (this.isOp(this.peek(), ',')) {
					this.next();
				} else if (!this.isOp(this.peek(), close)) {
					throw new CodeError(this.peek().line, `expected "," or "${close}" in the list, found ${describeTok(this.peek())}.`);
				}
			}
			this.next();
			return out;
		}
		if (this.isOp(t, '{')) {
			const out: Json = {};
			while (!this.isOp(this.peek(), '}')) {
				const kt = this.peek();
				const key = this.parseValue(false);
				if (typeof key !== 'string' && typeof key !== 'number') {
					throw new CodeError(kt.line, 'dict keys are text in quotes (or numbers).');
				}
				this.expectOp(':', 'after a dict key');
				out[String(key)] = this.parseValue(false);
				if (this.isOp(this.peek(), ',')) {
					this.next();
				} else if (!this.isOp(this.peek(), '}')) {
					throw new CodeError(this.peek().line, `expected "," or "}" in the dict, found ${describeTok(this.peek())}.`);
				}
			}
			this.next();
			return out;
		}
		throw new CodeError(t.line, `expected a value, found ${describeTok(t)}.`);
	}
}

/** Reads the code (nothing is run): the program, or the problems with their line numbers. */
export function parseWorkflowCode(code: string, cardTypes: readonly string[] = aiWorkflowCardTypes()): { program?: IWorkflowProgram; errors: IWorkflowCodeProblem[] } {
	let toks: IToken[];
	try {
		toks = tokenize(String(code ?? '').replace(/\r\n/g, '\n'));
	} catch (err) {
		if (err instanceof CodeError) {
			return { errors: [{ line: err.line, message: err.message }] };
		}
		throw err;
	}
	const parser = new Parser(toks, String(code ?? '').replace(/\r\n/g, '\n'), cardTypes);
	const program = parser.parseProgram();
	if (parser.problems.length) {
		return { errors: parser.problems };
	}
	if (!program.states.some(s => s.shape !== 'end')) {
		return { errors: [{ line: 1, message: 'the code has no state: write at least one @state("Title") + def name(): with its cards.' }] };
	}
	return { program, errors: [] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Card settings as keyword arguments
// ---------------------------------------------------------------------------------------------------------------------

/** Card keys the code carries elsewhere (title, Variable Name, ignore_error, disabled) or never (id, type). */
const MANAGED_CARD_KEYS = new Set(['id', 'label', 'type', 'outputVariableName', 'disabled', 'ignoreError']);
/** What the edit operations record on a card about the AI's own choices (kept from before unless set again). */
const OP_BOOKKEEPING = new Set(['limitsSetBy', 'agentToolsGrantedBy', 'agentToolsVersion']);
/** The structured settings anyagent_edit_workflow takes in plain form, by card type. */
const PLAIN_STRUCTURED: Readonly<Record<string, string>> = { parameters: 'parameters', output: 'outputSpecs', button_group: 'buttons' };

function isEmptyValue(v: unknown): boolean {
	return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.keys(v).length === 0);
}

/** parameters / outputSpecs / buttons in the plain form the edit tool takes, when that form keeps everything that matters. */
function plainStructured(type: string, key: string, v: unknown): unknown {
	if (PLAIN_STRUCTURED[type] !== key || !Array.isArray(v)) {
		return v;
	}
	if (key === 'parameters' && v.every(p => isRecord(p) && Object.keys(p).every(k => ['id', 'name', 'defaultValue', 'description', 'label'].includes(k)) && (p.label === undefined || p.label === p.name))) {
		return v.map(p => ({ name: (p as Json).name, default_value: (p as Json).defaultValue ?? '', ...((p as Json).description ? { description: (p as Json).description } : {}) }));
	}
	if (key === 'outputSpecs' && v.every(s => isRecord(s) && s.enabled !== false && (s.defaultFormat === undefined || s.defaultFormat === 'text'))) {
		return v.map(s => ({ name: (s as Json).varName ?? (s as Json).fieldKey ?? (s as Json).label, value: (s as Json).sourceExpression ?? `{${String((s as Json).varName ?? (s as Json).fieldKey)}}` }));
	}
	if (key === 'buttons' && v.every(b => isRecord(b) && Object.keys(b).every(k => ['id', 'label', 'color'].includes(k)))) {
		return v.map(b => ({ label: (b as Json).label, ...((b as Json).color ? { color: (b as Json).color } : {}) }));
	}
	return v;
}

/**
 * The settings of a card as the code writes them (keyword name -> value), in the registry's order then the others by
 * name: every setting that has a value except run results (state), secrets masked; empty values and defaults left out.
 */
export function cardCodeSettings(comp: Json): Map<string, unknown> {
	const type = String(comp.type || '');
	const props = getComponentProps(type);
	const byName = new Map<string, IComponentConfigProp>(props.map(p => [String(p.name), p]));
	const masked = maskCardValueObjectForAi(comp) as Json;
	const out = new Map<string, unknown>();
	const order = [...new Set([...props.map(p => String(p.name)), ...Object.keys(comp).filter(k => !byName.has(k)).sort()])];
	for (const k of order) {
		if (!hasOwn(comp, k) || MANAGED_CARD_KEYS.has(k) || OP_BOOKKEEPING.has(k) || k === 'outputVariableManual') {
			continue;
		}
		const prop = byName.get(k);
		if (prop?.role === 'state') {
			continue;
		}
		const v = masked[k];
		if (isEmptyValue(v) || (prop?.default !== undefined && same(v, prop.default)) || (prop?.kind === 'boolean' && v === false && prop.default === undefined)) {
			continue;
		}
		out.set(k, plainStructured(type, k, clone(v)));
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Compiling
// ---------------------------------------------------------------------------------------------------------------------

/** Node keys the code sets (everything else of a node that already existed is kept: colour, text style, imports ...). */
const MANAGED_NODE_KEYS = new Set(['id', 'type', 'label', 'description', 'pipeline', 'outputVariables', 'outputVariable', 'x', 'y', 'width', 'height']);
const LINK_KEYWORDS = new Set([...ALWAYS_LINK_CONDITIONS, ...FAILED_LINK_CONDITIONS]);
const CONDITION_WORDS = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'None', 'True', 'False', 'lambda', 'for',
	'len', 'str', 'int', 'float', 'bool', 'list', 'dict', 'any', 'all', 'min', 'max', 'sum', 'abs', 'round', 'sorted', 'isinstance', 'TICKET_CONTEXT']);

interface IPlannedCard {
	readonly card: IWorkflowCodeCard;
	readonly old?: { readonly step: Json; readonly comp: Json };
	/** Settings sent back unchanged: the card keeps its stored value (secrets, ids, exact form). */
	readonly heldBack: Set<string>;
	/** Settings set as they are (not the edit tool's AI settings): other registry settings, unknown ones the card had. */
	readonly passthrough: Map<string, unknown>;
	/** Every setting the code gives. */
	readonly given: Set<string>;
}

interface IPlannedNode {
	readonly nodeId: string;
	readonly old?: Json;
	readonly items: ({ kind: 'card'; title: string; plan: IPlannedCard } | { kind: 'raw'; step: Json })[];
}

export interface IWorkflowCodeCompiled {
	/** The anyagent_edit_workflow operations that build the flow on an empty canvas. */
	readonly operations: Json[];
	/** The code line of each operation (errors of an operation name its line). */
	readonly opLines: readonly number[];
	readonly warnings: IWorkflowCodeProblem[];
	readonly counts: { readonly states: number; readonly cards: number; readonly transitions: number };
	/** After the operations: what the code does not carry is put back for nodes, cards and links that already existed. */
	finish(result: IWorkflowEditResult): IWorkflowEditResult;
	/** "Operation 7 (add_card): ..." -> "Line 12: ...". */
	editErrorText(error: string): string;
}

function slugName(title: string): string {
	const s = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
	return !s ? 'state' : /^\d/.test(s) ? `s_${s}` : s;
}

function conditionNames(cond: string): string[] {
	const noStrings = cond.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
	const out: string[] = [];
	const re = /(\.?)\s*([A-Za-z_][A-Za-z0-9_]*)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(noStrings))) {
		if (!m[1]) {
			out.push(m[2]);
		}
	}
	return out;
}

/**
 * Compiles a program for the canvas `oldCanvas` (the one it replaces): operations on an empty canvas plus `finish`.
 * Nodes that already existed are found by the state's id=, else its name as the node id, else its title; cards by their
 * title in that node (same type). Errors are line-numbered.
 */
export function compileWorkflowCode(code: string, oldCanvas: unknown, cardTypes: readonly string[] = aiWorkflowCardTypes()): { compiled?: IWorkflowCodeCompiled; errors: IWorkflowCodeProblem[] } {
	const parsed = parseWorkflowCode(code, cardTypes);
	if (!parsed.program) {
		return { errors: parsed.errors };
	}
	const prog = parsed.program;
	const errors: IWorkflowCodeProblem[] = [];
	const warnings: IWorkflowCodeProblem[] = [];
	const err = (line: number, message: string) => errors.push({ line, message });

	// --- states and names
	const byName = new Map<string, IWorkflowCodeState>();
	for (const st of prog.states) {
		const prev = byName.get(st.name);
		if (prev) {
			err(st.line, `state ${st.name} is already defined on line ${prev.line}; give each state its own name.`);
		}
		byName.set(st.name, st);
		if (st.shape === 'end' && (st.items.length || st.transitions.length || st.variables.length)) {
			err(st.line, `${st.name} has shape="end": an End node holds no cards and goes nowhere (write pass).`);
		}
		if (st.shape === 'circle' && st.items.length) {
			err(st.line, `${st.name} has shape="circle": a circle holds no cards; use the default shape (step) for a state with cards.`);
		}
	}
	const steps = prog.states.filter(s => s.shape !== 'end');
	const firstState = steps[0];
	const allTransitions = [...(prog.start?.transitions ?? []), ...prog.states.flatMap(s => s.transitions)];
	const implicitEnd = !byName.has('end') && allTransitions.some(t => t.target === 'end');
	for (const t of allTransitions) {
		if (t.target === 'start') {
			err(t.line, 'goto("start") is not possible: the Start node only begins the run. Go to the first state by its name.');
		} else if (t.target !== 'end' && !byName.has(t.target)) {
			const near = closest(t.target, [...byName.keys(), 'end']);
			err(t.line, `goto("${t.target}"): there is no state named ${t.target}${near ? ` (did you mean ${near}?)` : ''}. States: ${[...byName.keys()].join(', ')}; goto("end") ends the run.`);
		}
	}
	for (const st of [...prog.states, ...(prog.start ? [{ name: 'start', transitions: prog.start.transitions }] : [])]) {
		const seen = new Map<string, number>();
		for (const t of st.transitions) {
			const key = `${t.target}\u0000${t.condition ?? ''}`;
			if (seen.has(key)) {
				err(t.line, `${st.name} already goes to ${t.target}${t.condition ? ` if ${t.condition}` : ''} (line ${seen.get(key)}).`);
			}
			seen.set(key, t.line);
		}
	}

	// --- variables of the flow: inputs, card variables, node variables
	const varLines = new Map<string, { line: number; what: string }>();
	const addVar = (name: string, line: number, what: string) => {
		const prev = varLines.get(name);
		if (prev) {
			err(line, `the name ${name} is already ${prev.what} (line ${prev.line}); each card, input and variable needs its own name.`);
		} else {
			varLines.set(name, { line, what });
		}
	};
	prog.inputs.forEach(i => addVar(i.name, i.line, 'an input'));
	const NO_VARIABLE = new Set(['parameters', 'output', 'display']);
	for (const st of prog.states) {
		const titles = new Map<string, number>();
		if (st === firstState && prog.inputs.length) {
			titles.set('Inputs', prog.inputsLine ?? 1);
		}
		for (const it of st.items) {
			if (it.kind !== 'card') {
				continue;
			}
			const prevT = titles.get(it.title);
			if (prevT !== undefined) {
				err(it.line, `${st.name} already has a card titled "${it.title}" (line ${prevT})${it.title === 'Inputs' ? ', made by inputs(...)' : ''}; card titles in a state must differ.`);
			}
			titles.set(it.title, it.line);
			if (NO_VARIABLE.has(it.type)) {
				if (it.variable) {
					err(it.line, `a ${it.type} card gives no variable: write ${it.type}("${it.title}", ...) without "${it.variable} =".`);
				}
			} else {
				addVar(it.variable ?? generateSmartPythonVarName(it.title, it.type), it.line, `the variable of card "${it.title}"`);
			}
		}
		for (const v of st.variables) {
			addVar(v.name, v.line, `a variable of state ${st.name}`);
		}
	}
	for (const st of [...prog.states, ...(prog.start ? [{ transitions: prog.start.transitions }] : [])]) {
		for (const t of st.transitions) {
			if (t.condition === undefined || LINK_KEYWORDS.has(t.condition.toLowerCase())) {
				continue;
			}
			const unknown = [...new Set(conditionNames(t.condition).filter(n => !CONDITION_WORDS.has(n) && !varLines.has(n)))];
			if (unknown.length) {
				warnings.push({ line: t.line, message: `the condition "${t.condition}" uses ${unknown.join(', ')}, which is no input, card variable or variable of this flow (a run stops with NameError unless a Python card sets it).` });
			}
		}
	}
	if (!firstState) {
		err(1, 'the code has no state with cards to start at.');
	}

	// --- the canvas it replaces: match nodes and cards
	const old = normalizeCanvasFile(oldCanvas);
	const oldStart = old.nodes.find(n => isStartNode(n, old.links, old.nodes.length));
	const usedOld = new Set<Json>(oldStart ? [oldStart] : []);
	const oldById = new Map(old.nodes.map(n => [String(n.id), n]));
	const matched = new Map<string, Json>();
	const named: { name: string; id?: string; title: string; end: boolean }[] = [
		...prog.states.map(s => ({ name: s.name, id: s.id, title: s.title, end: s.shape === 'end' })),
		...(implicitEnd ? [{ name: 'end', id: undefined, title: 'End', end: true }] : [])
	];
	const tryMatch = (pick: (s: typeof named[number]) => Json | undefined) => {
		for (const s of named) {
			if (matched.has(s.name)) {
				continue;
			}
			const n = pick(s);
			if (n && !usedOld.has(n) && (s.end ? n.type === 'circle' : true)) {
				matched.set(s.name, n);
				usedOld.add(n);
			}
		}
	};
	tryMatch(s => s.id ? oldById.get(s.id) : undefined);
	tryMatch(s => oldById.get(s.name));
	tryMatch(s => {
		const hits = old.nodes.filter(n => String(n.label).trim() === s.title.trim() && !usedOld.has(n));
		return hits.length === 1 ? hits[0] : undefined;
	});
	const startId = oldStart ? String(oldStart.id) : 'start';
	const ids = new Map<string, string>();
	const taken = new Set<string>([startId]);
	for (const s of named) {
		const m = matched.get(s.name);
		if (m) {
			ids.set(s.name, String(m.id));
			taken.add(String(m.id));
		}
	}
	for (const s of named) {
		if (ids.has(s.name)) {
			continue;
		}
		let id = s.id ?? s.name;
		for (let k = 2; taken.has(id); k++) {
			id = `${s.id ?? s.name}_${k}`;
		}
		ids.set(s.name, id);
		taken.add(id);
	}
	const oldCards = new Map<string, { step: Json; comp: Json }>();
	for (const n of old.nodes) {
		for (const step of Array.isArray(n.pipeline) ? n.pipeline.filter(isRecord) : []) {
			const comp = isRecord(step.component) ? step.component : undefined;
			if (comp) {
				oldCards.set(`${String(n.id)}\u0000${String(comp.label ?? step.label ?? '')}`, { step, comp });
			}
		}
	}

	// --- operations
	const operations: Json[] = [];
	const opLines: number[] = [];
	const op = (line: number, o: Json) => {
		operations.push(o);
		opLines.push(line);
	};
	const planned: IPlannedNode[] = [];
	op(prog.start?.line ?? 1, { op: 'add_node', id: startId, title: oldStart ? String(oldStart.label) : 'Start', shape: 'start', position: oldStart ? { x: Number(oldStart.x), y: Number(oldStart.y) } : { x: 200, y: 40 } });
	planned.push({ nodeId: startId, old: oldStart, items: [] });
	for (const s of named) {
		const st = byName.get(s.name);
		const m = matched.get(s.name);
		const id = ids.get(s.name)!;
		const shape = s.end ? 'end' : st?.shape ?? 'step';
		op(st?.line ?? 1, {
			op: 'add_node', id, title: s.title, shape,
			...(st?.description ? { description: st.description } : {}),
			...(st?.variables.length ? { variables: st.variables.map(v => ({ name: v.name, ...(v.initial_value !== undefined ? { initial_value: v.initial_value } : {}), ...(v.expression !== undefined ? { expression: v.expression } : {}) })) } : {}),
			...(m ? { position: { x: Number(m.x), y: Number(m.y) } } : {})
		});
		const plannedNode: IPlannedNode = { nodeId: id, old: m, items: [] };
		planned.push(plannedNode);
		if (!st) {
			continue;
		}
		const cards: IWorkflowCodeCard[] = [];
		if (st === firstState && prog.inputs.length) {
			cards.push({ kind: 'card', line: prog.inputsLine ?? 1, type: 'parameters', title: 'Inputs', settings: [{ name: 'parameters', value: prog.inputs.map(i => ({ name: i.name, default_value: i.value })), line: prog.inputsLine ?? 1 }] });
		}
		const ordered: (IWorkflowCodeCard | IWorkflowCodeRawStep)[] = [...cards, ...st.items];
		for (const it of ordered) {
			if (it.kind === 'raw') {
				plannedNode.items.push({ kind: 'raw', step: it.step });
				continue;
			}
			const oldHit = m ? oldCards.get(`${String(m.id)}\u0000${it.title}`) : undefined;
			const oldCard = oldHit && String(oldHit.comp.type) === it.type ? oldHit : undefined;
			const oldForm = oldCard ? cardCodeSettings(oldCard.comp) : new Map<string, unknown>();
			const props = new Map(getComponentProps(it.type).map(p => [String(p.name), p]));
			const aiNames = new Set(getAiConfigProps(it.type).map(p => String(p.name)));
			const plan: IPlannedCard = { card: it, old: oldCard, heldBack: new Set(), passthrough: new Map(), given: new Set() };
			const settings: Json = {};
			for (const k of it.settings) {
				const prop = props.get(k.name);
				if (k.name === 'outputVariableName') {
					err(k.line, `set the card's variable with name = ${it.type}("${it.title}", ...), not outputVariableName=.`);
					continue;
				}
				if (prop?.role === 'state') {
					err(k.line, `"${k.name}" is what a run writes (${prop.description.replace(/\.$/, '')}), not a setting: leave it out.`);
					continue;
				}
				plan.given.add(k.name);
				if (oldCard && oldForm.has(k.name) && same(oldForm.get(k.name), k.value)) {
					plan.heldBack.add(k.name);
					continue;
				}
				if (aiNames.has(k.name) || PLAIN_STRUCTURED[it.type] === k.name) {
					settings[k.name] = k.value;
				} else if (prop || (oldCard && hasOwn(oldCard.comp, k.name))) {
					plan.passthrough.set(k.name, k.value);
				} else {
					const names = [...aiNames, ...(PLAIN_STRUCTURED[it.type] ? [PLAIN_STRUCTURED[it.type]] : [])];
					const near = closest(k.name, names);
					err(k.line, `${it.type} has no setting "${k.name}"${near ? ` (did you mean ${near}?)` : ''}. Its settings: ${names.join(', ') || '(none)'}.`);
				}
			}
			op(it.line, {
				op: 'add_card', node: id, type: it.type, title: it.title,
				...(it.variable ? { variable: it.variable } : {}),
				...(Object.keys(settings).length ? { settings } : {}),
				...(it.ignoreError !== undefined ? { ignore_error: it.ignoreError } : {}),
				...(it.disabled !== undefined ? { disabled: it.disabled } : {}),
				...(it.userSaid !== undefined ? { user_said: it.userSaid } : {}),
				...(it.limitsReason !== undefined ? { limits_reason: it.limitsReason } : {})
			});
			plannedNode.items.push({ kind: 'card', title: it.title, plan });
		}
	}
	const target = (name: string) => ids.get(name) ?? name;
	const linkOps: { from: string; to: string; condition?: string; line: number }[] = [];
	const startLinks = prog.start?.transitions ?? (firstState ? [{ line: firstState.line, target: firstState.name }] : []);
	for (const t of startLinks) {
		linkOps.push({ from: startId, to: target(t.target), ...(t.condition !== undefined ? { condition: t.condition } : {}), line: t.line });
	}
	for (const st of prog.states) {
		for (const t of st.transitions) {
			linkOps.push({ from: ids.get(st.name)!, to: target(t.target), ...(t.condition !== undefined ? { condition: t.condition } : {}), line: t.line });
		}
	}
	for (const l of linkOps) {
		op(l.line, { op: 'add_link', from: l.from, to: l.to, ...(l.condition !== undefined ? { condition: l.condition } : {}) });
	}
	if (errors.length) {
		return { errors: errors.sort((a, b) => a.line - b.line) };
	}

	const counts = {
		states: steps.length,
		cards: planned.reduce((s, n) => s + n.items.filter(i => i.kind === 'card').length, 0),
		transitions: linkOps.length
	};
	const oldLinks = old.links.map(l => ({ l, used: false }));
	const finish = (result: IWorkflowEditResult): IWorkflowEditResult => {
		if (!result.ok || !result.data) {
			return result;
		}
		const data = result.data;
		const nodeById = new Map(data.nodes.map(n => [String(n.id), n]));
		const keptTools = new Map<string, unknown>();
		for (const pn of planned) {
			const node = nodeById.get(pn.nodeId);
			if (!node) {
				continue;
			}
			if (pn.old) {
				for (const [k, v] of Object.entries(pn.old)) {
					if (!MANAGED_NODE_KEYS.has(k)) {
						node[k] = clone(v);
					}
				}
				if (pn.old.type === node.type && typeof pn.old.width === 'number' && typeof pn.old.height === 'number') {
					node.width = pn.old.width;
					node.height = Math.max(pn.old.height, Number(node.height) || 0);
				}
			}
			if (!pn.items.length) {
				continue;
			}
			const pipeline = (Array.isArray(node.pipeline) ? node.pipeline : []).filter(isRecord);
			const byTitle = new Map(pipeline.map(s => [String((isRecord(s.component) ? s.component.label : undefined) ?? s.label), s]));
			const next: Json[] = [];
			for (const item of pn.items) {
				if (item.kind === 'raw') {
					next.push(clone(item.step));
					continue;
				}
				const step = byTitle.get(item.title);
				if (!step || !isRecord(step.component)) {
					continue;
				}
				const comp = step.component;
				const { plan } = item;
				if (plan.old) {
					const oldComp = plan.old.comp;
					comp.id = oldComp.id ?? comp.id;
					if (plan.old.step.id !== undefined) {
						step.id = plan.old.step.id;
					}
					const emitted = cardCodeSettings(oldComp);
					for (const [k, v] of Object.entries(oldComp)) {
						if (MANAGED_CARD_KEYS.has(k) || (k === 'outputVariableManual' && comp.outputVariableName !== oldComp.outputVariableName) || plan.given.has(k) || emitted.has(k) || (OP_BOOKKEEPING.has(k) && comp[k] !== undefined)) {
							continue;
						}
						comp[k] = clone(v);
					}
					for (const k of plan.heldBack) {
						comp[k] = clone(oldComp[k]);
					}
					if (plan.heldBack.has('agentTools')) {
						keptTools.set(`${pn.nodeId}\u0000${String(comp.label)}`, comp.agentTools);
					}
				}
				for (const [k, v] of plan.passthrough) {
					comp[k] = clone(v);
				}
				syncWorkflowCardStep(step);
				next.push(step);
			}
			node.pipeline = next;
		}
		for (const l of data.links) {
			const hit = oldLinks.find(o => !o.used && String(o.l.from) === String(l.from) && String(o.l.to) === String(l.to) && String(o.l.label ?? '') === String(l.label ?? ''));
			if (hit) {
				hit.used = true;
				for (const [k, v] of Object.entries(hit.l)) {
					if (k !== 'from' && k !== 'to' && k !== 'label' && k !== 'condition') {
						l[k] = clone(v);
					}
				}
			}
		}
		// a new End node goes under the whole flow, in line with Start (the layout puts it beside its first sibling)
		const startNode = nodeById.get(startId);
		for (const pn of planned) {
			const node = nodeById.get(pn.nodeId);
			if (!node || pn.old || pn.nodeId === startId || node.type !== 'circle' || data.links.some(l => String(l.from) === pn.nodeId)) {
				continue;
			}
			const others = data.nodes.filter(n => n !== node);
			const bottom = Math.max(...others.map(n => Number(n.y) + Number(n.height)));
			const center = startNode ? Number(startNode.x) + Number(startNode.width) / 2 : Number(node.x) + Number(node.width) / 2;
			node.x = Math.round(center - Number(node.width) / 2);
			node.y = Math.round(bottom + 60);
		}
		// nodes and links that already existed keep their place in the file (unchanged code writes the same file)
		const oldNodeRank = new Map(old.nodes.map((n, i) => [String(n.id), i]));
		const nodeRank = new Map(data.nodes.map((n, i) => [n, oldNodeRank.get(String(n.id)) ?? old.nodes.length + i]));
		data.nodes.sort((a, b) => nodeRank.get(a)! - nodeRank.get(b)!);
		const oldLinkRank = new Map(old.links.map((l, i) => [String(l.id), i]));
		const linkRank = new Map(data.links.map((l, i) => [l, oldLinkRank.get(String(l.id)) ?? old.links.length + i]));
		data.links.sort((a, b) => linkRank.get(a)! - linkRank.get(b)!);
		// an AI Agent card whose permissions the code sent back unchanged keeps them: the grants worked out for the
		// default ticks of a new card are not reported (and nothing it already had is asked for again)
		const granted = result.granted?.filter(g => !keptTools.has(`${g.node}\u0000${g.card}`));
		const notGranted = result.notGranted?.filter(g => {
			const tools = keptTools.get(`${g.node}\u0000${g.card}`);
			return !(Array.isArray(tools) && tools.includes(g.permission));
		});
		return {
			...result,
			granted: granted?.length ? granted : undefined,
			notGranted: notGranted?.length ? notGranted : undefined,
			done: [`wrote the whole flow from code: ${counts.states} state(s), ${counts.cards} card(s), ${counts.transitions} transition(s)`]
		};
	};
	const editErrorText = (error: string): string => {
		const m = /^Operation (\d+) \([^)]*\): ([\s\S]*?)(?: Nothing was changed\.)?$/.exec(error);
		if (!m) {
			return error;
		}
		const line = opLines[Number(m[1]) - 1];
		return line ? `Line ${line}: ${m[2]}` : m[2];
	};
	return { compiled: { operations, opLines, warnings, counts, finish, editErrorText }, errors: [] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading a canvas as code
// ---------------------------------------------------------------------------------------------------------------------

function pyString(s: string, allowTriple = true): string {
	if (allowTriple && s.includes('\n') && !s.includes('"""') && !s.endsWith('"') && !s.includes('\\')) {
		return `"""${s}"""`;
	}
	return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

function pyValue(v: unknown, indent: string): string {
	if (v === null || v === undefined) {
		return 'None';
	}
	if (typeof v === 'boolean') {
		return v ? 'True' : 'False';
	}
	if (typeof v === 'number') {
		return Number.isFinite(v) ? String(v) : 'None';
	}
	if (typeof v === 'string') {
		return pyString(v);
	}
	const inner = indent + '    ';
	if (Array.isArray(v)) {
		const parts = v.map(x => pyValue(x, inner));
		const flat = `[${parts.join(', ')}]`;
		return flat.length <= 100 && !flat.includes('\n') ? flat : `[\n${parts.map(p => `${inner}${p}`).join(',\n')}\n${indent}]`;
	}
	if (isRecord(v)) {
		const parts = Object.entries(v).map(([k, x]) => `${pyString(k, false)}: ${pyValue(x, inner)}`);
		const flat = `{${parts.join(', ')}}`;
		return flat.length <= 100 && !flat.includes('\n') ? flat : `{\n${parts.map(p => `${inner}${p}`).join(',\n')}\n${indent}}`;
	}
	return pyString(String(v));
}

function callText(name: string, args: string[], indent: string): string {
	const flat = `${name}(${args.join(', ')})`;
	if (flat.length + indent.length <= 110 && !flat.includes('\n')) {
		return flat;
	}
	return `${name}(\n${args.map(a => `${indent}    ${a}`).join(',\n')}\n${indent})`;
}

/**
 * The canvas as code (see the file comment). `title`: the workflow's name for workflow("..."). Every card setting
 * with a value is written as a keyword argument; a pipeline step that is no card is written as legacy_step({...}).
 */
export function workflowToCode(raw: unknown, title?: string): string {
	const data = normalizeCanvasFile(raw);
	const start = data.nodes.find(n => isStartNode(n, data.links, data.nodes.length));
	const outOf = (id: string) => data.links.filter(l => String(l.from) === id);
	// states in the order a run reaches them, then the rest
	const order: Json[] = [];
	const seen = new Set<string>(start ? [String(start.id)] : []);
	const queue = start ? [String(start.id)] : [];
	while (queue.length) {
		const id = queue.shift()!;
		for (const l of outOf(id)) {
			const to = String(l.to);
			const n = data.nodes.find(x => String(x.id) === to);
			if (n && !seen.has(to)) {
				seen.add(to);
				order.push(n);
				queue.push(to);
			}
		}
	}
	data.nodes.forEach(n => { if (!seen.has(String(n.id))) { seen.add(String(n.id)); order.push(n); } });
	const cardTypes = new Set(aiWorkflowCardTypes());
	const names = new Map<string, string>();
	const used = new Set<string>(['start']);
	const isImplicitEnd = (n: Json) => String(n.id) === 'end' && String(n.label) === 'End' && isEndNode(n, data.links);
	for (const n of order) {
		let base = isImplicitEnd(n) ? 'end' : slugName(String(n.label));
		if (RESERVED.has(base) || cardTypes.has(base) || base === 'end' && !isImplicitEnd(n)) {
			base = `${base}_step`;
		}
		let name = base;
		for (let k = 2; used.has(name); k++) {
			name = `${base}_${k}`;
		}
		used.add(name);
		names.set(String(n.id), name);
	}
	const gotoLines = (id: string, indent: string): string[] => {
		const links = outOf(id);
		const conditional = links.filter(l => typeof l.label === 'string' && l.label.trim());
		const plain = links.filter(l => !(typeof l.label === 'string' && l.label.trim()));
		const lines: string[] = [];
		const g = (l: Json) => `goto(${pyString(names.get(String(l.to)) ?? String(l.to))})`;
		conditional.forEach((l, i) => {
			lines.push(`${indent}${i === 0 ? 'if' : 'elif'} ${String(l.label).replace(/\s+/g, ' ').trim()}:`);
			lines.push(`${indent}    ${g(l)}`);
		});
		if (conditional.length && plain.length) {
			lines.push(`${indent}else:`);
			plain.forEach(l => lines.push(`${indent}    ${g(l)}`));
		} else {
			plain.forEach(l => lines.push(`${indent}${g(l)}`));
		}
		return lines;
	};
	const out: string[] = [];
	out.push(`workflow(${pyString(title || 'Workflow')})`);
	const first = order[0];
	const startLinks = start ? outOf(String(start.id)) : [];
	const plainStart = startLinks.length === 1 && !(typeof startLinks[0].label === 'string' && startLinks[0].label.trim()) && first && String(startLinks[0].to) === String(first.id);
	// inputs(...) when the first state's first card is a plain Inputs card
	let liftedInputs: Json | undefined;
	if (plainStart && first && Array.isArray(first.pipeline)) {
		const step0 = first.pipeline.find(isRecord);
		const comp = step0 && isRecord(step0.component) ? step0.component : undefined;
		if (comp && comp.type === 'parameters' && comp.label === 'Inputs' && comp.disabled !== true && step0?.disabled !== true) {
			const form = cardCodeSettings(comp);
			const params = form.get('parameters');
			if ([...form.keys()].every(k => k === 'parameters') && Array.isArray(params) && params.length && params.every(p => isRecord(p) && !p.description && typeof p.name === 'string' && PY_IDENT.test(p.name))) {
				liftedInputs = comp;
				out.push(`inputs(${params.map(p => `${String((p as Json).name)}=${pyValue(String((p as Json).default_value ?? ''), '')}`).join(', ')})`);
			}
		}
	}
	if (start && !plainStart && startLinks.length) {
		out.push('', 'def start():', ...gotoLines(String(start.id), '    '));
	}
	for (const n of order) {
		const id = String(n.id);
		if (isImplicitEnd(n)) {
			continue;
		}
		const name = names.get(id)!;
		const shape = n.type === 'diamond' ? 'decision' : n.type === 'rect' ? 'rect' : n.type === 'circle' ? (isEndNode(n, data.links) ? 'end' : 'circle') : 'step';
		const deco = [pyString(String(n.label)), ...(shape !== 'step' ? [`shape=${pyString(shape)}`] : [])];
		out.push('', `@state(${deco.join(', ')})`, `def ${name}():`);
		const body: string[] = [];
		const desc = typeof n.description === 'string' ? n.description.trim() : '';
		if (desc) {
			body.push(`    ${pyString(desc)}`);
		}
		const vars = (Array.isArray(n.outputVariables) ? n.outputVariables : isRecord(n.outputVariable) ? [n.outputVariable] : []).filter(isRecord);
		for (const v of vars) {
			const args = [
				...(typeof v.initialValue === 'string' && v.initialValue !== 'None' ? [`initial_value=${pyString(v.initialValue)}`] : []),
				...(typeof v.expression === 'string' && v.expression.trim() ? [`expression=${pyString(v.expression)}`] : [])
			];
			body.push(`    ${String(v.name || '').replace(/^@/, '')} = variable(${args.join(', ')})`);
		}
		for (const step of (Array.isArray(n.pipeline) ? n.pipeline : []).filter(isRecord)) {
			const comp = isRecord(step.component) ? step.component : undefined;
			if (comp === liftedInputs && comp) {
				continue;
			}
			if (!comp || !cardTypes.has(String(comp.type))) {
				body.push(`    legacy_step(${pyValue(step, '    ')})`);
				continue;
			}
			const type = String(comp.type);
			const args = [pyString(String(comp.label ?? step.label ?? ''))];
			for (const [k, v] of cardCodeSettings(comp)) {
				args.push(PY_IDENT.test(k) && !CARD_OP_KWARGS.has(k) ? `${k}=${pyValue(v, '        ')}` : `**{${pyString(k, false)}: ${pyValue(v, '        ')}}`);
			}
			if (comp.ignoreError === true) {
				args.push('ignore_error=True');
			}
			if (comp.disabled === true || step.disabled === true) {
				args.push('disabled=True');
			}
			const variable = ['parameters', 'output', 'display'].includes(type) ? undefined : (typeof comp.outputVariableName === 'string' && comp.outputVariableName) || generateSmartPythonVarName(String(comp.label || comp.id || ''), type);
			const prefix = variable ? `${variable} = ` : '';
			body.push(`    ${prefix}${callText(type, args, '    ')}`);
		}
		body.push(...gotoLines(id, '    '));
		if (!body.length) {
			body.push('    pass');
		}
		out.push(...body);
	}
	return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------------------------------
// Texts for the AI
// ---------------------------------------------------------------------------------------------------------------------

/** One line per card type with its settings, from the component registry (kept in step with the cards). */
export function workflowCodeCardList(): string {
	return aiWorkflowCardTypes().map(type => {
		const names = getAiConfigProps(type).map(p => String(p.name)).filter(n => !MANAGED_CARD_KEYS.has(n) && n !== 'required');
		const structured = PLAIN_STRUCTURED[type];
		const spec = getComponentSpec(type);
		return `- ${type} (${spec?.displayName ?? type}): ${[...(structured ? [structured] : []), ...names].join(', ') || '(no settings)'}`;
	}).join('\n');
}

/** The format, in about 40 lines (returned by action "read"; CI-218 can serve it as on-demand tool help). */
export const WORKFLOW_CODE_GUIDE = [
	'WORKFLOW CODE: a small subset of Python that AnyAgent reads (never runs) and turns into the canvas.',
	'workflow("Name")                       # the flow\'s name (the ticket keeps its own title)',
	'inputs(project="Demo Site", owner="")  # optional: an Inputs card in the first state; use them as {project}',
	'',
	'@state("Write Spec")                   # a node; its title is shown on the canvas',
	'def write_spec():                      # the state name, used by goto',
	'    """Write the requirement spec."""  # optional: the node description',
	'    spec = prompt("Write Spec Text", defaultContent="Write the spec of {project}")',
	'    ticket = create_tickets("Create Spec Ticket", wfTicketType="<template id>", wfTicketTitle="Spec of {project}", wfTicketParams={"content": "{spec}"})',
	'    goto("review")',
	'',
	'@state("Review", shape="decision")',
	'def review():',
	'    decision = button_group("Approve Spec", buttons=[{"label": "Approve"}, {"label": "Reject"}], waitingPrompt="Approve the spec?")',
	'    if decision == "Approve":',
	'        goto("end")',
	'    else:',
	'        goto("write_spec")',
	'',
	'RULES',
	'1. The first state is where the run starts (write def start(): with goto(...) in it to start elsewhere). goto("end") ends at an End node.',
	'2. A card is <card type>("Card Title", setting=value, ...): the type and setting names are listed below (the names the canvas stores). Card titles in a state must differ.',
	'3. name = card(...) sets the card\'s Variable Name; later cards and conditions use it as {name} in text, or name in a condition. Every input, card variable and variable(...) name must differ.',
	'4. Values are plain: "text" or """several lines""", numbers, True / False / None, [lists], {"dicts"}. No f-strings, no + or other code: {name} inside text is filled at run time.',
	'5. A state runs its cards top to bottom, then its transitions: goto("x") inside if cond: / elif cond: (cond is a Python condition on variables, e.g. decision == "Approve" or count > 3; `if fail:` = the state failed); else: or a goto outside any if = when no condition holds. Every true condition is followed, so keep them exclusive.',
	'6. More per card: ignore_error=True, disabled=True; AI Agent cards also user_said="<the user\'s words>" for high-risk permissions and limits_reason="..." for limits.',
	'7. @state(..., shape="decision" | "rect" | "end"); attempt = variable(initial_value="0", expression="attempt + 1") is a node variable; legacy_step({...}) keeps an older step as it is.',
	'8. Writing replaces the whole canvas with the code (all or nothing). Nodes, cards and links that keep their state name / title keep their position, ids, run results and every setting you send back unchanged; settings you remove go back to their defaults.',
	'9. Templates and new card types are made with their own tools (anyagent_generate_custom_module); the code only names them (wfTicketType = the template id).',
	'10. Errors name the line: fix those lines and write the whole code again.'
].join('\n');

export const WORKFLOW_CODE_TOOL_DESCRIPTION = 'Read a workflow canvas as code, or write a whole workflow as code in one call. action "read": the current flow as code plus the code format guide. action "write": checks the code (errors give the line), builds nodes, cards and links from it and saves the canvas all or nothing; returns states, cards and transitions, warnings.';

/**
 * The always-sent building rules of Agent Central in Code mode (the setting "Build workflows by": Code), in place of
 * WORKFLOW_BUILD_GUIDANCE's rules 2-4; `rest` = its rules 5-7 (kept word for word).
 */
export function workflowCodeBuildGuidance(canvasGuidance: string): string {
	const lines = canvasGuidance.split('\n');
	const where = lines.find(l => l.startsWith('1. ')) ?? '';
	const rest = lines.filter(l => /^[567]\. /.test(l) || l.startsWith('   (do not reword'));
	return [
		'BUILDING A WORKFLOW FROM A DESCRIPTION (Code mode): write the whole flow as code and save it with ONE anyagent_workflow_code call (action "write"); do not build it with many anyagent_edit_workflow calls.',
		where,
		'2. Read once: anyagent_workflow_code action "read" (the flow as code and the code format guide) and anyagent_list_custom_modules for the templates.',
		'3. Write ALL states with their cards and transitions (inputs, decisions with if / else, loops with a counter and an exit, ONE Output card in the last step) in one "write". When it returns errors, fix the named lines and write the whole code again.',
		'4. anyagent_edit_workflow only for small touches afterwards (size, colour, moving a node).',
		...rest.map(l => l.replace(/^([567])\./, (_, d) => `${Number(d)}.`))
	].join('\n');
}
