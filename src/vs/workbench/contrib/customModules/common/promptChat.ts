/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-221: the AI Prompt card's multi-turn chat and its optional answer check.
 *
 * Chat: a card answers once (as before). After that, every new message is sent with the earlier turns: the first turn
 * is the prompt that was sent (instruction prompt plus user prompts, with {variables} filled in), then each answer and
 * message in order. Nothing else is sent (no Agent Central rules, no tools).
 *
 * Check ("Check the answer", off unless set): the final answer must be valid JSON (optionally matching a JSON Schema)
 * and / or a Python check must exit with code 0. The Python check gets two visible variables:
 *   {answer}        the final AI answer (a string)
 *   {conversation}  every turn as a dict, user prompt -> AI answer, in order; a prompt sent again gets " (2)", " (3)", ...
 * Both are given to Python as values read with json.loads (never pasted into the code as text).
 */

/** One turn of a card's conversation. */
export interface IPromptTurn {
	/** What the user (or the template) asked, as shown in the conversation and used as the {conversation} key. */
	readonly user: string;
	readonly answer: string;
	/** The full text that was sent for this turn when it differs from `user` (the first turn: instruction + prompts). */
	readonly sent?: string;
	readonly at?: string;
	/** Who sent it when it was not typed by a person: a template follow-up prompt or a fix request after a failed check. */
	readonly by?: 'follow-up' | 'fix';
}

export interface IPromptChatMessage {
	readonly role: 'user' | 'assistant';
	readonly content: string;
}

/** The result of the answer check, saved with the card's value. */
export interface IPromptCheckResult {
	readonly passed: boolean;
	/** Empty when passed. */
	readonly reason: string;
	/** What the checks printed (JSON check notes, the Python script's output). */
	readonly raw: string;
	readonly at: string;
	/** e.g. "The answer was one ```json block: the JSON inside it was checked." */
	readonly note?: string;
}

export const PROMPT_CHECK_ANSWER_VAR = 'answer';
export const PROMPT_CHECK_CONVERSATION_VAR = 'conversation';
export const PROMPT_REPEAT_KEY_NOTE = 'A prompt sent more than once gets " (2)", " (3)", ... added to its key.';
export const PROMPT_CHECK_VARIABLES: readonly { readonly name: string; readonly help: string }[] = [
	{ name: PROMPT_CHECK_ANSWER_VAR, help: 'The final AI answer, as a string.' },
	{ name: PROMPT_CHECK_CONVERSATION_VAR, help: `The whole conversation as a dict: user prompt -> AI answer, in order. ${PROMPT_REPEAT_KEY_NOTE}` }
];
export const PROMPT_FIX_ATTEMPTS_DEFAULT = 1;
export const PROMPT_FIX_ATTEMPTS_MAX = 3;
export const PROMPT_SCHEMA_CHECK_NOTE = 'The schema is checked with a basic check (type, required, properties, items, enum, const, minimum / maximum, minLength / maxLength, minItems / maxItems, pattern, additionalProperties: false); other schema keywords are not checked.';

/** The card settings this module reads (a template / node card definition). */
export interface IPromptChatSettings {
	readonly promptFollowUps?: unknown;
	readonly promptCheckJson?: unknown;
	readonly promptCheckJsonSchema?: unknown;
	readonly promptCheckPython?: unknown;
	readonly promptCheckPythonTimeoutSec?: unknown;
	readonly promptFixAttempts?: unknown;
}

export interface IPromptCheckSettings {
	readonly json: boolean;
	readonly jsonSchema: string;
	readonly python: string;
	readonly pythonTimeoutSec?: unknown;
}

/** The follow-up prompts of a card (empty ones left out). */
export function promptFollowUpsOf(field: IPromptChatSettings | undefined): string[] {
	const raw = field?.promptFollowUps;
	return Array.isArray(raw) ? raw.map(item => String(item ?? '')).filter(s => s.trim().length > 0) : [];
}

/** The answer check of a card, or undefined when none is on. */
export function promptCheckOf(field: IPromptChatSettings | undefined): IPromptCheckSettings | undefined {
	if (!field) {
		return undefined;
	}
	const json = field.promptCheckJson === true || field.promptCheckJson === 'true';
	const python = typeof field.promptCheckPython === 'string' ? field.promptCheckPython : '';
	if (!json && !python.trim()) {
		return undefined;
	}
	return {
		json,
		jsonSchema: json && typeof field.promptCheckJsonSchema === 'string' ? field.promptCheckJsonSchema : '',
		python,
		...(field.promptCheckPythonTimeoutSec !== undefined && field.promptCheckPythonTimeoutSec !== '' ? { pythonTimeoutSec: field.promptCheckPythonTimeoutSec } : {})
	};
}

/** "Fix attempts on failure" (0-3, default 1). */
export function promptFixAttemptsOf(field: IPromptChatSettings | undefined): number {
	const raw = field?.promptFixAttempts;
	const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
	if (!Number.isFinite(n)) {
		return PROMPT_FIX_ATTEMPTS_DEFAULT;
	}
	return Math.max(0, Math.min(PROMPT_FIX_ATTEMPTS_MAX, Math.floor(n)));
}

/** A problem with a "Fix attempts on failure" value, or undefined when it is fine. */
export function promptFixAttemptsProblem(value: unknown): string | undefined {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	const n = typeof value === 'number' ? value : Number(value);
	return Number.isInteger(n) && n >= 0 && n <= PROMPT_FIX_ATTEMPTS_MAX ? undefined : `must be a whole number from 0 to ${PROMPT_FIX_ATTEMPTS_MAX}`;
}

/** The turns saved in a card's value (its JSON record), or [] when it has none. */
export function promptTurnsFromSaved(saved: unknown): IPromptTurn[] {
	let rec: unknown = saved;
	if (typeof saved === 'string') {
		const t = saved.trim();
		if (!t.startsWith('{')) {
			return [];
		}
		try { rec = JSON.parse(t); } catch { return []; }
	}
	const turns = rec && typeof rec === 'object' ? (rec as { turns?: unknown }).turns : undefined;
	if (!Array.isArray(turns)) {
		return [];
	}
	const out: IPromptTurn[] = [];
	for (const t of turns) {
		if (!t || typeof t !== 'object') {
			continue;
		}
		const o = t as Record<string, unknown>;
		out.push({
			user: String(o.user ?? ''),
			answer: String(o.answer ?? ''),
			...(typeof o.sent === 'string' && o.sent !== o.user ? { sent: o.sent } : {}),
			...(typeof o.at === 'string' ? { at: o.at } : {}),
			...(o.by === 'follow-up' || o.by === 'fix' ? { by: o.by } : {})
		});
	}
	return out;
}

/** The check result saved in a card's value, or undefined. */
export function promptCheckFromSaved(saved: unknown): IPromptCheckResult | undefined {
	let rec: unknown = saved;
	if (typeof saved === 'string') {
		const t = saved.trim();
		if (!t.startsWith('{')) {
			return undefined;
		}
		try { rec = JSON.parse(t); } catch { return undefined; }
	}
	const c = rec && typeof rec === 'object' ? (rec as { check?: unknown }).check : undefined;
	if (!c || typeof c !== 'object') {
		return undefined;
	}
	const o = c as Record<string, unknown>;
	return {
		passed: o.passed === true,
		reason: String(o.reason ?? ''),
		raw: String(o.raw ?? ''),
		at: String(o.at ?? ''),
		...(typeof o.note === 'string' && o.note ? { note: o.note } : {})
	};
}

/** The messages sent before a new message: each earlier turn's prompt (the full sent text) and answer, in order. */
export function promptHistoryMessages(turns: readonly IPromptTurn[]): IPromptChatMessage[] {
	const out: IPromptChatMessage[] = [];
	for (const t of turns) {
		out.push({ role: 'user', content: t.sent ?? t.user });
		out.push({ role: 'assistant', content: t.answer });
	}
	return out;
}

/** The {conversation} dict: user prompt -> AI answer in order; a repeated prompt gets " (2)", " (3)", ... */
export function promptConversationDict(turns: readonly IPromptTurn[]): Record<string, string> {
	const out: Record<string, string> = {};
	const seen = new Map<string, number>();
	for (const t of turns) {
		const n = (seen.get(t.user) ?? 0) + 1;
		seen.set(t.user, n);
		let key = n === 1 ? t.user : `${t.user} (${n})`;
		// a prompt that itself ends in " (2)" must not take the place of a repeat: it gets the next free number
		for (let k = Math.max(n, 1); Object.prototype.hasOwnProperty.call(out, key);) {
			key = `${t.user} (${++k})`;
		}
		out[key] = t.answer;
	}
	return out;
}

/** The text of a whole conversation (for logs and copying): "User:" / "AI:" blocks. */
export function promptConversationText(turns: readonly IPromptTurn[]): string {
	return turns.map((t, i) => `User${t.by === 'follow-up' ? ' (follow-up prompt)' : t.by === 'fix' ? ' (fix request)' : ''} #${i + 1}:\n${t.user}\n\nAI #${i + 1}:\n${t.answer}`).join('\n\n');
}

/** The message that asks the AI to fix an answer that failed the check. */
export function promptFixMessage(reason: string): string {
	return `Your last answer did not pass the check.\nReason: ${reason}\nPlease send the whole corrected answer.`;
}

// ---------------------------------------------------------------- JSON check

const SINGLE_FENCE = /^```[ \t]*(?:json|JSON|jsonc)?[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```$/;

export interface IJsonCheckResult {
	readonly passed: boolean;
	readonly reason: string;
	readonly note?: string;
	readonly value?: unknown;
}

/** "Answer must be valid JSON" (a single ```json block is unwrapped first, and the result says so), then the schema. */
export function checkPromptJson(answer: string, schemaText?: string): IJsonCheckResult {
	let text = answer.trim();
	let note: string | undefined;
	const fence = SINGLE_FENCE.exec(text);
	if (fence && !fence[1].includes('```')) {
		text = fence[1].trim();
		note = 'The answer was one ```json block: the JSON inside it was checked.';
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (e) {
		return { passed: false, reason: `The answer is not valid JSON (${(e as Error).message}).`, ...(note ? { note } : {}) };
	}
	const schemaRaw = (schemaText ?? '').trim();
	if (schemaRaw) {
		let schema: unknown;
		try {
			schema = JSON.parse(schemaRaw);
		} catch (e) {
			return { passed: false, reason: `The JSON Schema of the check is not valid JSON (${(e as Error).message}).`, ...(note ? { note } : {}), value };
		}
		const problems = basicJsonSchemaProblems(value, schema);
		if (problems.length) {
			const shown = problems.slice(0, 3).join('; ');
			return { passed: false, reason: `The JSON does not match the schema: ${shown}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''}.`, ...(note ? { note } : {}), value };
		}
	}
	return { passed: true, reason: '', ...(note ? { note } : {}), value };
}

function typeOfJson(v: unknown): string {
	if (v === null) {
		return 'null';
	}
	if (Array.isArray(v)) {
		return 'array';
	}
	if (typeof v === 'number') {
		return Number.isInteger(v) ? 'integer' : 'number';
	}
	return typeof v;
}

function typeMatches(v: unknown, t: string): boolean {
	const actual = typeOfJson(v);
	return t === actual || (t === 'number' && actual === 'integer');
}

/** A basic JSON Schema check (see PROMPT_SCHEMA_CHECK_NOTE); returns the problems, [] when the value matches. */
export function basicJsonSchemaProblems(value: unknown, schema: unknown, path = '$'): string[] {
	if (schema === true || schema === undefined || schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
		return schema === false ? [`${path} is not allowed`] : [];
	}
	const s = schema as Record<string, unknown>;
	const problems: string[] = [];
	const types = typeof s.type === 'string' ? [s.type] : Array.isArray(s.type) ? s.type.filter((t): t is string => typeof t === 'string') : [];
	if (types.length && !types.some(t => typeMatches(value, t))) {
		return [`${path} should be ${types.join(' or ')}, not ${typeOfJson(value)}`];
	}
	if (Array.isArray(s.enum) && !s.enum.some(e => JSON.stringify(e) === JSON.stringify(value))) {
		problems.push(`${path} should be one of ${s.enum.map(e => JSON.stringify(e)).join(', ')}`);
	}
	if (Object.prototype.hasOwnProperty.call(s, 'const') && JSON.stringify(s.const) !== JSON.stringify(value)) {
		problems.push(`${path} should be ${JSON.stringify(s.const)}`);
	}
	if (typeof value === 'number') {
		if (typeof s.minimum === 'number' && value < s.minimum) {
			problems.push(`${path} should be at least ${s.minimum}`);
		}
		if (typeof s.maximum === 'number' && value > s.maximum) {
			problems.push(`${path} should be at most ${s.maximum}`);
		}
	}
	if (typeof value === 'string') {
		if (typeof s.minLength === 'number' && value.length < s.minLength) {
			problems.push(`${path} should have at least ${s.minLength} characters`);
		}
		if (typeof s.maxLength === 'number' && value.length > s.maxLength) {
			problems.push(`${path} should have at most ${s.maxLength} characters`);
		}
		if (typeof s.pattern === 'string') {
			try {
				if (!new RegExp(s.pattern, 'u').test(value)) {
					problems.push(`${path} should match ${s.pattern}`);
				}
			} catch { /* an invalid pattern is not checked */ }
		}
	}
	if (Array.isArray(value)) {
		if (typeof s.minItems === 'number' && value.length < s.minItems) {
			problems.push(`${path} should have at least ${s.minItems} items`);
		}
		if (typeof s.maxItems === 'number' && value.length > s.maxItems) {
			problems.push(`${path} should have at most ${s.maxItems} items`);
		}
		if (s.items && typeof s.items === 'object' && !Array.isArray(s.items)) {
			value.forEach((item, i) => problems.push(...basicJsonSchemaProblems(item, s.items, `${path}[${i}]`)));
		}
	}
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		if (Array.isArray(s.required)) {
			for (const key of s.required) {
				if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(obj, key)) {
					problems.push(`${path}.${key} is required`);
				}
			}
		}
		const props = s.properties && typeof s.properties === 'object' ? s.properties as Record<string, unknown> : {};
		for (const [key, v] of Object.entries(obj)) {
			if (Object.prototype.hasOwnProperty.call(props, key)) {
				problems.push(...basicJsonSchemaProblems(v, props[key], `${path}.${key}`));
			} else if (s.additionalProperties === false) {
				problems.push(`${path}.${key} is not allowed`);
			} else if (s.additionalProperties && typeof s.additionalProperties === 'object') {
				problems.push(...basicJsonSchemaProblems(v, s.additionalProperties, `${path}.${key}`));
			}
		}
	}
	return problems;
}

// ---------------------------------------------------------------- Python check

/**
 * A value as an ASCII-only Python string literal holding its JSON text. Non-ASCII characters are \uXXXX escapes of the
 * JSON text (json.loads joins surrogate pairs, e.g. emoji), so the Python literal itself is plain ASCII.
 */
function pythonJsonLiteral(value: unknown): string {
	const asciiJson = JSON.stringify(value).replace(/[\u007f-\uffff]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
	return JSON.stringify(asciiJson);
}

const STRING_START = /^(?:[rRuUbBfF]{1,2})?('''|"""|'|")/;

/**
 * Replaces the {answer} / {conversation} references of the check code with the Python variables `answer` /
 * `conversation`: outside strings and when a whole string literal is the reference ('{answer}' -> answer). In an
 * f-string the reference already names the variable and stays. Other string text is left as it is.
 */
export function replacePromptCheckTokens(code: string): string {
	let out = '';
	let i = 0;
	while (i < code.length) {
		const ch = code[i];
		if (ch === '#') {
			const end = code.indexOf('\n', i);
			const stop = end < 0 ? code.length : end;
			out += code.slice(i, stop);
			i = stop;
			continue;
		}
		const prevIsWord = i > 0 && /[A-Za-z0-9_]/.test(code[i - 1]);
		const m = !prevIsWord ? STRING_START.exec(code.slice(i, i + 5)) : null;
		if (m) {
			const quote = m[1];
			const prefix = m[0].slice(0, m[0].length - quote.length);
			let j = i + m[0].length;
			while (j < code.length) {
				if (code[j] === '\\') {
					j += 2;
					continue;
				}
				if (code.startsWith(quote, j)) {
					break;
				}
				if (quote.length === 1 && code[j] === '\n') {
					break;
				}
				j++;
			}
			const end = Math.min(code.length, j + (code.startsWith(quote, j) ? quote.length : 0));
			const literal = code.slice(i, end);
			const body = code.slice(i + m[0].length, j);
			const whole = /^\{\s*(answer|conversation)\s*\}$/.exec(body);
			out += whole && !/[fF]/.test(prefix) ? whole[1] : literal;
			i = end;
			continue;
		}
		// outside strings
		const rest = code.slice(i);
		const tok = /^\{\s*(answer|conversation)\s*\}/.exec(rest);
		if (tok) {
			out += tok[1];
			i += tok[0].length;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

/** The script the Python check runs: `answer` and `conversation` read with json.loads, then the user's code. */
export function buildPromptCheckScript(code: string, turns: readonly IPromptTurn[]): string {
	const answer = turns.length ? turns[turns.length - 1].answer : '';
	const prelude = `import json as _anyagent_check_json; answer = _anyagent_check_json.loads(${pythonJsonLiteral(answer)}); conversation = _anyagent_check_json.loads(${pythonJsonLiteral(promptConversationDict(turns))})`;
	return `${prelude}\n${replacePromptCheckTokens(code)}`;
}

/** Pass: exit code 0. Fail: anything else; the reason is the last line printed (with the failing line for a bare error). */
export function pythonCheckVerdict(exitCode: number | undefined, output: string, error?: string): { readonly passed: boolean; readonly reason: string } {
	if (exitCode === 0 && !error) {
		return { passed: true, reason: '' };
	}
	const lines = `${output || ''}\n${error && !(output || '').includes(error) ? error : ''}`.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim() && !/^\[(?:Exit code|Process exited|Python exited)/i.test(l.trim()));
	let reason = lines.length ? lines[lines.length - 1].trim() : '';
	if (reason && /^[A-Za-z_][\w.]*(?:Error|Exception)$/.test(reason) && lines.length >= 2) {
		reason = `${reason} at: ${lines[lines.length - 2].trim()}`;
	}
	return { passed: false, reason: reason || `The Python check exited with code ${exitCode ?? 'unknown'}.` };
}

export interface IPromptPythonRun {
	readonly exitCode?: number;
	readonly output: string;
	readonly success?: boolean;
	readonly error?: string;
}

/** Runs the check on the final answer (the last turn). `runPython` runs a script with the Python component's runner. */
export async function runPromptCheck(check: IPromptCheckSettings, turns: readonly IPromptTurn[], runPython: (script: string, timeLimitSec: unknown) => Promise<IPromptPythonRun>): Promise<IPromptCheckResult> {
	const at = new Date().toISOString();
	const answer = turns.length ? turns[turns.length - 1].answer : '';
	const raw: string[] = [];
	let note: string | undefined;
	if (check.json) {
		const j = checkPromptJson(answer, check.jsonSchema);
		note = j.note;
		raw.push(`JSON check: ${j.passed ? 'passed' : `failed: ${j.reason}`}${j.note ? `\n${j.note}` : ''}${check.jsonSchema.trim() ? `\n${PROMPT_SCHEMA_CHECK_NOTE}` : ''}`);
		if (!j.passed) {
			return { passed: false, reason: j.reason, raw: raw.join('\n\n'), at, ...(note ? { note } : {}) };
		}
	}
	if (check.python.trim()) {
		let res: IPromptPythonRun;
		try {
			res = await runPython(buildPromptCheckScript(check.python, turns), check.pythonTimeoutSec);
		} catch (e) {
			res = { exitCode: undefined, output: '', success: false, error: (e as Error)?.message || String(e) };
		}
		const verdict = pythonCheckVerdict(res.success === false && res.exitCode === 0 ? 1 : res.exitCode, res.output, res.error);
		raw.push(`Python check: ${verdict.passed ? 'passed' : `failed: ${verdict.reason}`} (exit code ${res.exitCode ?? 'none'})${res.output ? `\n${res.output.trimEnd()}` : ''}${res.error && !(res.output || '').includes(res.error) ? `\n${res.error}` : ''}`);
		if (!verdict.passed) {
			return { passed: false, reason: verdict.reason, raw: raw.join('\n\n'), at, ...(note ? { note } : {}) };
		}
	}
	return { passed: true, reason: '', raw: raw.join('\n\n'), at, ...(note ? { note } : {}) };
}

/**
 * A saved run time as the card shows it: an ISO time (written by ticket and workflow runs) becomes the local date and
 * time in the app's usual format ("12/21/2026 9:17:26 PM"); any other text (already local) stays as it is.
 */
export function promptRunTimeText(saved: string): string {
	const text = saved.trim();
	if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(text)) {
		return text;
	}
	const d = new Date(text);
	return isNaN(d.getTime()) ? text : `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`;
}

/** The line a card shows for a check result. */
export function promptCheckLine(result: IPromptCheckResult): string {
	return result.passed ? 'Check passed' : `Check failed: ${result.reason}`;
}

export interface IPromptConversationHost {
	/** Sends `message` after `history`; returns the answer, throws on an error. */
	send(history: readonly IPromptChatMessage[], message: string): Promise<string>;
	runPython(script: string, timeLimitSec: unknown): Promise<IPromptPythonRun>;
	isCancelled?(): boolean;
}

export interface IPromptConversationResult {
	readonly turns: IPromptTurn[];
	readonly check?: IPromptCheckResult;
	/** A message could not be sent (the turns before it are kept). */
	readonly error?: string;
}

/**
 * After the first answer: sends the follow-up prompts in order, then checks the final answer; when the check fails and
 * fix attempts are left, asks the AI to fix it (a new turn with the reason) and checks again.
 */
export async function continuePromptConversation(first: readonly IPromptTurn[], followUps: readonly string[], check: IPromptCheckSettings | undefined, fixAttempts: number, host: IPromptConversationHost): Promise<IPromptConversationResult> {
	const turns = [...first];
	const sendTurn = async (message: string, by: 'follow-up' | 'fix'): Promise<string | undefined> => {
		if (host.isCancelled?.()) {
			return 'Stopped: the run was stopped.';
		}
		try {
			const answer = await host.send(promptHistoryMessages(turns), message);
			turns.push({ user: message, answer, at: new Date().toISOString(), by });
			return undefined;
		} catch (e) {
			return (e as Error)?.message || String(e);
		}
	};
	for (const f of followUps) {
		const error = await sendTurn(f, 'follow-up');
		if (error) {
			return { turns, error };
		}
	}
	if (!check) {
		return { turns };
	}
	let result = await runPromptCheck(check, turns, (s, t) => host.runPython(s, t));
	for (let attempt = 0; !result.passed && attempt < fixAttempts; attempt++) {
		const error = await sendTurn(promptFixMessage(result.reason), 'fix');
		if (error) {
			return { turns, check: result, error };
		}
		result = await runPromptCheck(check, turns, (s, t) => host.runPython(s, t));
	}
	return { turns, check: result };
}
