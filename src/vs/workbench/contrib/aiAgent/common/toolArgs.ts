/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-175 (ANYAG-0777): the arguments of a tool call as the model sent them (a JSON text).
 * - Safe, common slips are repaired silently: a ```json fence around the object, trailing commas, and (with the
 *   tool's input schema) a parameter that should be a list / object but came as a JSON string (operations: "[...]").
 * - Anything else is not guessed: the call gets a problem (IToolArgsProblem) and is not run. The model is told the real
 *   cause in a few lines (parser error, position, the text around it, the length, whether its output was cut off);
 *   the user sees one plain sentence; the raw text stays in the problem for the run's log.
 * Before, broken arguments silently became {} and the tool answered with a misleading error ("operations must be a
 * non-empty list"), so the model retried blindly.
 */

/** Why the arguments of a tool call could not be used (the call is not run). */
export interface IToolArgsProblem {
	/** The parser's own error, e.g. "Expected ',' or '}' after property value in JSON at position 1234". */
	readonly parserError: string;
	/** Where the JSON goes wrong (0-based character index), when known. */
	readonly position?: number;
	/** Characters the model sent. */
	readonly length: number;
	/** The model's output was cut off (finish reason "length") or the JSON simply ends early. */
	readonly cutOff: boolean;
	/** The text was valid JSON but not an object (e.g. a list or a string). */
	readonly notObject?: boolean;
	/** The arguments exactly as the model sent them (for the log; never sent back to the model). */
	readonly raw: string;
}

export interface IParsedToolArgs {
	readonly args: Record<string, unknown>;
	/** Set when the arguments are not usable: the call must not run. */
	readonly problem?: IToolArgsProblem;
	/** The silent repairs made, e.g. ['removed a ```json fence', 'removed trailing commas']. */
	readonly repairs: readonly string[];
}

/** Batches above this size often get cut off; what the model is told to stay under. */
export const TOOL_ARGS_SMALLER_BATCH_HINT = 15;

/** Characters shown on each side of the error position. */
const CONTEXT_CHARS = 30;

/** The text inside a ```json ... ``` (or plain ```) fence that wraps the whole text; undefined when there is none. */
function unfence(text: string): string | undefined {
	const m = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/.exec(text.trim());
	return m ? m[1] : undefined;
}

/** The text with every comma that is followed only by white space and a closing } or ] removed (strings untouched). */
export function removeTrailingCommas(text: string): string {
	let out = '';
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inString) {
			out += ch;
			if (ch === '\\' && i + 1 < text.length) {
				out += text[++i];
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
		} else if (ch === ',') {
			let j = i + 1;
			while (j < text.length && /\s/.test(text[j])) {
				j++;
			}
			if (text[j] === '}' || text[j] === ']') {
				continue;
			}
		}
		out += ch;
	}
	return out;
}

/**
 * Where a JSON text first goes wrong: the index and whether it is the end of the text (the JSON ends early).
 * Undefined when the text is valid JSON. A small scanner of its own, so the position does not depend on the wording of
 * the JavaScript engine's error message.
 */
export function findJsonError(text: string): { readonly position: number; readonly atEnd: boolean } | undefined {
	let i = 0;
	const n = text.length;
	const ws = () => { while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) { i++; } };
	class Fail { constructor(readonly at: number) { } }
	const fail = (at = i): never => { throw new Fail(at); };
	const literal = (word: string) => {
		for (let k = 0; k < word.length; k++) {
			if (text[i] !== word[k]) {
				fail();
			}
			i++;
		}
	};
	const str = () => {
		i++; // opening quote
		while (i < n) {
			const ch = text[i];
			if (ch === '"') {
				i++;
				return;
			}
			if (ch === '\\') {
				i++;
				if (i >= n) {
					fail();
				}
				if (text[i] === 'u') {
					for (let k = 1; k <= 4; k++) {
						if (i + k >= n) {
							fail(n);
						}
						if (!/[0-9a-fA-F]/.test(text[i + k])) {
							fail(i + k);
						}
					}
					i += 5;
					continue;
				}
				if (!'"\\/bfnrt'.includes(text[i])) {
					fail();
				}
				i++;
				continue;
			}
			if (ch.charCodeAt(0) < 0x20) {
				fail();
			}
			i++;
		}
		fail(n);
	};
	const num = () => {
		const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 64));
		if (!m) {
			fail();
		}
		i += m![0].length;
	};
	const value = (): void => {
		ws();
		if (i >= n) {
			fail();
		}
		const ch = text[i];
		if (ch === '{') {
			i++;
			ws();
			if (text[i] === '}') {
				i++;
				return;
			}
			for (; ;) {
				ws();
				if (text[i] !== '"') {
					fail();
				}
				str();
				ws();
				if (text[i] !== ':') {
					fail();
				}
				i++;
				value();
				ws();
				if (text[i] === ',') {
					i++;
					continue;
				}
				if (text[i] === '}') {
					i++;
					return;
				}
				fail();
			}
		} else if (ch === '[') {
			i++;
			ws();
			if (text[i] === ']') {
				i++;
				return;
			}
			for (; ;) {
				value();
				ws();
				if (text[i] === ',') {
					i++;
					continue;
				}
				if (text[i] === ']') {
					i++;
					return;
				}
				fail();
			}
		} else if (ch === '"') {
			str();
		} else if (ch === 't') {
			literal('true');
		} else if (ch === 'f') {
			literal('false');
		} else if (ch === 'n') {
			literal('null');
		} else {
			num();
		}
	};
	try {
		value();
		ws();
		if (i < n) {
			fail();
		}
		return undefined;
	} catch (e) {
		if (e instanceof Fail) {
			const position = Math.min(e.at, n);
			return { position, atEnd: position >= n };
		}
		throw e;
	}
}

/** JSON.parse with the repairs above; `repairs` gets what was repaired. Throws the parser error of the original text. */
function parseWithRepairs(text: string, repairs: string[]): unknown {
	try {
		return JSON.parse(text);
	} catch (original) {
		let candidate = text;
		const inner = unfence(candidate);
		const fixes: string[] = [];
		if (inner !== undefined) {
			candidate = inner;
			fixes.push('removed a ```json fence');
		}
		const noCommas = removeTrailingCommas(candidate);
		if (noCommas !== candidate) {
			candidate = noCommas;
			fixes.push('removed trailing commas');
		}
		if (fixes.length) {
			try {
				const v = JSON.parse(candidate);
				repairs.push(...fixes);
				return v;
			} catch {
				// not repairable: the original error
			}
		}
		throw original;
	}
}

/**
 * Parses the arguments of a tool call. `cutOff`: the provider said the model's output was cut off (finish reason
 * "length" / "max_tokens"). Empty text is `{}`.
 */
export function parseToolArguments(text: string | undefined, cutOff = false): IParsedToolArgs {
	const raw = text ?? '';
	if (!raw.trim()) {
		return { args: {}, repairs: [] };
	}
	const repairs: string[] = [];
	let value: unknown;
	try {
		value = parseWithRepairs(raw, repairs);
	} catch (err) {
		const parserError = err instanceof Error ? err.message : String(err);
		const found = findJsonError(unfence(raw) ?? raw);
		const offset = unfence(raw) !== undefined ? raw.indexOf(unfence(raw)!) : 0;
		const position = found ? found.position + Math.max(0, offset) : undefined;
		return {
			args: {},
			repairs,
			problem: { parserError, position, length: raw.length, cutOff: cutOff || !!found?.atEnd, raw }
		};
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {
			args: {},
			repairs,
			problem: { parserError: `The arguments are ${Array.isArray(value) ? 'a list' : value === null ? 'null' : `a ${typeof value}`}, not a JSON object.`, length: raw.length, cutOff, notObject: true, raw }
		};
	}
	return { args: value as Record<string, unknown>, repairs };
}

/** The JSON Schema types a schema allows ('array', 'object', ...). */
function schemaTypes(schema: unknown): string[] {
	if (!schema || typeof schema !== 'object') {
		return [];
	}
	const s = schema as { type?: unknown; anyOf?: unknown; oneOf?: unknown };
	const types: string[] = [];
	if (typeof s.type === 'string') {
		types.push(s.type);
	} else if (Array.isArray(s.type)) {
		types.push(...s.type.filter((t): t is string => typeof t === 'string'));
	}
	for (const alt of [s.anyOf, s.oneOf]) {
		if (Array.isArray(alt)) {
			for (const a of alt) {
				types.push(...schemaTypes(a));
			}
		}
	}
	return types;
}

/**
 * CI-175: a top-level parameter the tool's schema wants as a list or object but that came as a JSON string
 * (operations: "[{...}]") is replaced by the parsed value. Only when the schema does not also allow a string and the
 * string parses (with the safe repairs) to exactly that type. Returns the same object when nothing changed.
 */
/**
 * CI-196 (ANYAG-0856): a list / object sent as JSON text, also double-escaped (a JSON string that holds the JSON text,
 * e.g. "\"[{...}]\""), with the CI-175 repairs (```json fence, trailing commas). Not valid: the parser's error, the
 * character position and the text around it (so the model sees exactly where it went wrong).
 */
export function parseJsonValueText(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string; readonly at?: number; readonly near?: string } {
	let cur: unknown = text;
	for (let round = 0; round < 3 && typeof cur === 'string'; round++) {
		const t = cur.trim();
		if (round > 0 && !/^(\[|\{|```|")/.test(t)) {
			break;
		}
		try {
			cur = parseWithRepairs(t, []);
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			const pos = /position (\d+)/.exec(message);
			// the position in the text as sent (the first round's leading blanks were trimmed)
			const lead = round === 0 ? text.length - text.trimStart().length : 0;
			const at = pos ? Number(pos[1]) + lead : undefined;
			return { ok: false, error: message.replace(/\s*\(line \d+ column \d+\)\s*$/, '').replace(/position \d+/, `position ${at}`), ...(at !== undefined ? { at, near: `${at - lead > 40 ? '...' : ''}${t.slice(Math.max(0, at - lead - 40), at - lead)} <HERE> ${t.slice(at - lead, at - lead + 30)}${at - lead + 30 < t.length ? '...' : ''}` } : {}) };
		}
	}
	return { ok: true, value: cur };
}

export function coerceArgsToSchema(args: Record<string, unknown>, inputSchema: unknown): { readonly args: Record<string, unknown>; readonly repairs: readonly string[] } {
	const props = inputSchema && typeof inputSchema === 'object' ? (inputSchema as { properties?: unknown }).properties : undefined;
	if (!props || typeof props !== 'object') {
		return { args, repairs: [] };
	}
	let out: Record<string, unknown> | undefined;
	const repairs: string[] = [];
	for (const [key, value] of Object.entries(args)) {
		if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(props, key)) {
			continue;
		}
		const types = schemaTypes((props as Record<string, unknown>)[key]);
		const wantsArray = types.includes('array');
		const wantsObject = types.includes('object');
		if ((!wantsArray && !wantsObject) || types.includes('string')) {
			continue;
		}
		const trimmed = value.trim();
		// CI-196: also a double-escaped value (a JSON string holding the JSON text)
		if (!/^(\[|\{|```|")/.test(trimmed)) {
			continue;
		}
		const read = parseJsonValueText(trimmed);
		if (!read.ok) {
			continue;
		}
		const parsed = read.value;
		const ok = Array.isArray(parsed) ? wantsArray : (!!parsed && typeof parsed === 'object' && wantsObject);
		if (ok) {
			out ??= { ...args };
			out[key] = parsed;
			repairs.push(`"${key}" was a JSON string`);
		}
	}
	return { args: out ?? args, repairs };
}

const fmt = (n: number) => n.toLocaleString('en-US');

/** What the user reads (step row, run log): "The AI's tool request was not valid JSON (cut off at 12,345 characters)". */
export function toolArgsProblemSummary(problem: IToolArgsProblem): string {
	if (problem.notObject) {
		return 'The AI\'s tool request was not a JSON object';
	}
	if (problem.cutOff) {
		return `The AI's tool request was not valid JSON (cut off at ${fmt(problem.length)} characters)`;
	}
	const where = problem.position !== undefined ? `error at character ${fmt(problem.position + 1)} of ${fmt(problem.length)}` : `${fmt(problem.length)} characters`;
	return `The AI's tool request was not valid JSON (${where})`;
}

/** About 60 characters around `position`, on one line, with [HERE] at the position. */
export function textAround(raw: string, position: number): string {
	const start = Math.max(0, position - CONTEXT_CHARS);
	const end = Math.min(raw.length, position + CONTEXT_CHARS);
	const oneLine = (s: string) => s.replace(/\r\n|\r|\n/g, '\\n').replace(/\t/g, ' ');
	return `${start > 0 ? '…' : ''}${oneLine(raw.slice(start, position))}[HERE]${oneLine(raw.slice(position, end))}${end < raw.length ? '…' : ''}`;
}

/** The short tool error the model reads (never the whole broken text). */
export function toolArgsErrorForModel(toolName: string, problem: IToolArgsProblem): string {
	const lines: string[] = [];
	if (problem.notObject) {
		lines.push(`Not run: the arguments of this ${toolName} call must be one JSON object ({"name": value, ...}). ${problem.parserError}`);
		lines.push('Call the tool again with a JSON object.');
		return lines.join('\n');
	}
	lines.push(`Not run: the arguments of this ${toolName} call were not valid JSON (${fmt(problem.length)} characters), so the tool did nothing.`);
	lines.push(`Parser error: ${problem.parserError}`);
	if (problem.position !== undefined) {
		lines.push(`At character ${fmt(problem.position + 1)}: ${textAround(problem.raw, problem.position)}`);
	}
	if (problem.cutOff) {
		lines.push(`Your output was cut off before the JSON ended: it was too long for one reply. Do not give up and do not retype long texts: pass a long text with copy instead ({"copy": {"file": "<path>", "from_heading": "## Goal"}} as the value, or {"copy": {"ticket_id": ..., "field": ...}} / {"chat_message": "last_user"} ...: it is pasted verbatim, in any tool that writes text), or split the change into several smaller calls (for example under ${TOOL_ARGS_SMALLER_BATCH_HINT} operations or items per call).`);
	} else {
		lines.push('Fix the JSON and call the tool again.');
	}
	return lines.join('\n');
}
