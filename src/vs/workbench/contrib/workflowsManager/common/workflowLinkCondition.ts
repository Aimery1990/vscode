/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-174 (ANYAG-0773): link (branch) conditions that a run cannot work out.
 *
 * A run evaluates a link condition as a Python expression (except the keywords of ALWAYS / FAILED_LINK_CONDITIONS). A
 * plain word such as "Proceed" is then a name nobody set: the run stops with "NameError: name 'Proceed' is not
 * defined". This file finds such conditions before a run (AI canvas tools, canvas label, link settings) and gives the
 * plain sentence a failed run shows before the original error.
 *
 * - `goOnConditionToAlways`: a condition that only says "go on" (Proceed, Next, Done, ...) -> "always".
 * - `checkLinkCondition`: a bare name that is no variable of the workflow, or text that is no expression at all.
 * - `linkConditionErrorSentence`: the plain sentence before the raw run error.
 */

/** Link conditions that always pass / pass only when the node before failed or was rejected (the run engine's keywords). */
export const ALWAYS_LINK_CONDITIONS: readonly string[] = ['true', 'yes', 'success', 'pass', 'continue', 'ok', 'always'];
export const FAILED_LINK_CONDITIONS: readonly string[] = ['false', 'no', 'fail', 'reject'];

/**
 * Words that only say "go on to the next step"; the AI writes them as a condition and means "always". The run keywords
 * (Yes, OK, Success, Continue ...) already pass on every run and are kept as written (a "success" / "fail" pair reads well).
 */
const GO_ON_WORDS = new Set([
	'proceed', 'next', 'next step', 'done', 'okay', 'succeeded', 'successful', 'go', 'go on', 'go ahead', 'move on',
	'then', 'complete', 'completed', 'finished', 'ready', 'start', 'begin'
]);

/** "Proceed" / "next step." / "Done!" -> "always"; anything else (also the run keywords "always", "Yes" ...) -> undefined. */
export function goOnConditionToAlways(condition: string, knownNames?: ReadonlySet<string>): 'always' | undefined {
	const word = condition.trim().replace(/[.!]+$/, '').trim().toLowerCase().replace(/\s+/g, ' ');
	if (!word || ALWAYS_LINK_CONDITIONS.includes(word) || !GO_ON_WORDS.has(word)) {
		return undefined;
	}
	// a variable of that name (e.g. a card publishing {done}) is a real check
	if (knownNames?.has(nameKey(word))) {
		return undefined;
	}
	return 'always';
}

export interface ILinkConditionProblem {
	readonly kind: 'unknown_name' | 'not_an_expression';
	/** Short reason, e.g. `"Proceed" is not a variable of this workflow`. */
	readonly reason: string;
}

/** The key a name is compared with (same as the variable checks: letters, digits and _ only, any case). */
export function nameKey(name: string): string {
	return (name || '').trim().replace(/^@/, '').replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
}

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'for', 'lambda']);
const CONSTANTS = new Set(['True', 'False', 'None']);

type Tok = { kind: 'name' | 'num' | 'str' | 'op' | 'open' | 'close' | 'bad'; text: string };

function tokenize(text: string): Tok[] | string {
	const out: Tok[] = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		const strStart = /^(?:[rRbBfFuU]{1,2})?(['"])/.exec(text.slice(i));
		if (strStart && (strStart[0].length === 1 || !/[A-Za-z0-9_]/.test(text[i - 1] ?? ''))) {
			const quote = strStart[1];
			let j = i + strStart[0].length;
			while (j < text.length && text[j] !== quote) {
				j += text[j] === '\\' ? 2 : 1;
			}
			if (j >= text.length) {
				return 'a quote is not closed';
			}
			out.push({ kind: 'str', text: text.slice(i, j + 1) });
			i = j + 1;
			continue;
		}
		const num = /^\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
		if (num) {
			out.push({ kind: 'num', text: num[0] });
			i += num[0].length;
			continue;
		}
		const name = /^@?[A-Za-z_\u00C0-\uFFFF][\w\u00C0-\uFFFF]*/.exec(text.slice(i));
		if (name) {
			out.push({ kind: 'name', text: name[0].replace(/^@/, '') });
			i += name[0].length;
			continue;
		}
		const op = /^(?:==|!=|<=|>=|\/\/|\*\*|<<|>>|:=|[<>+\-*/%~&|^,:.=])/.exec(text.slice(i));
		if (op) {
			if (op[0] === '=') {
				return 'use == to compare, not =';
			}
			out.push({ kind: 'op', text: op[0] });
			i += op[0].length;
			continue;
		}
		if ('([{'.includes(ch)) {
			out.push({ kind: 'open', text: ch });
			i++;
			continue;
		}
		if (')]}'.includes(ch)) {
			out.push({ kind: 'close', text: ch });
			i++;
			continue;
		}
		return `"${ch}" cannot be used here`;
	}
	return out;
}

/** An operand: a name (not a keyword), a number or a text. */
function isOperand(t: Tok | undefined): boolean {
	return !!t && (t.kind === 'num' || t.kind === 'str' || (t.kind === 'name' && !KEYWORDS.has(t.text)));
}

/** Why `text` is not a Python expression ("" when it looks like one). A light check: brackets, quotes, two words in a row. */
export function expressionSyntaxProblem(text: string): string {
	const toks = tokenize(text);
	if (typeof toks === 'string') {
		return toks;
	}
	const stack: string[] = [];
	const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
	for (let k = 0; k < toks.length; k++) {
		const t = toks[k];
		const prev = toks[k - 1];
		if (t.kind === 'open') {
			stack.push(t.text);
		} else if (t.kind === 'close') {
			if (stack.pop() !== pairs[t.text]) {
				return `"${t.text}" has no matching opening bracket`;
			}
		}
		// two words / values in a row ("Proceed to review", "if approved"); texts next to each other are fine in Python
		if (isOperand(t) && (isOperand(prev) || prev?.kind === 'close') && !(t.kind === 'str' && prev?.kind === 'str')) {
			return `"${prev!.text} ${t.text}" is two words in a row, not a check`;
		}
		if (t.kind === 'name' && t.text === 'if' && k === 0) {
			return 'a condition does not start with "if"';
		}
	}
	if (stack.length) {
		return `"${stack[stack.length - 1]}" is not closed`;
	}
	const first = toks[0];
	const last = toks[toks.length - 1];
	if (first && ((first.kind === 'op' && !['-', '+', '~'].includes(first.text)) || (first.kind === 'name' && ['and', 'or', 'in', 'is', 'else'].includes(first.text)))) {
		return `it starts with "${first.text}"`;
	}
	if (last && (last.kind === 'op' || last.kind === 'open' || (last.kind === 'name' && KEYWORDS.has(last.text)))) {
		return `it ends with "${last.text}"`;
	}
	return '';
}

/**
 * The problem of a link condition ("" / always / the run keywords are fine). `knownNames`: the variable keys the workflow
 * sets (nameKey); a bare name outside them is reported (runtime NameError). Longer expressions are only checked for syntax.
 */
export function checkLinkCondition(condition: string, knownNames: ReadonlySet<string>): ILinkConditionProblem | undefined {
	const text = (condition || '').trim();
	if (!text) {
		return undefined;
	}
	const lower = text.toLowerCase();
	if (ALWAYS_LINK_CONDITIONS.includes(lower) || FAILED_LINK_CONDITIONS.includes(lower)) {
		return undefined;
	}
	const bare = /^@?[A-Za-z_\u00C0-\uFFFF][\w\u00C0-\uFFFF]*$/.exec(text);
	if (bare) {
		const name = text.replace(/^@/, '');
		if (CONSTANTS.has(name) || knownNames.has(nameKey(name))) {
			return undefined;
		}
		return { kind: 'unknown_name', reason: `"${name}" is not a variable of this workflow` };
	}
	const syntax = expressionSyntaxProblem(text);
	return syntax ? { kind: 'not_an_expression', reason: syntax } : undefined;
}

/** The plain sentence about a condition a run cannot work out (canvas, link settings, AI warning, run error). */
export function linkConditionErrorSentence(condition: string): string {
	return `This link's condition "${condition}" is not a check the app can work out. Use always, or a check like status == "Pass".`;
}

/** The run error: the plain sentence, then the original error kept as it was. */
export function linkConditionRunError(condition: string, rawError: string): string {
	return `${linkConditionErrorSentence(condition)} Original error: ${rawError}`;
}
