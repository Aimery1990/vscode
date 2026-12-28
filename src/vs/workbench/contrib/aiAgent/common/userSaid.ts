/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import { AI_AGENT_PERMISSIONS, AiAgentPermissionId, permissionById } from './aiAgentToolGroups.js';

/*
 * CI-283 (ANYAG-1135): an AI gives `user_said` (the user's words that allow a permission, a limit or a model). An AI can
 * make such a sentence up, so the program looks it up in what the user really typed.
 *
 * The host of the AI (Agent Central, an AI Agent card) knows what the user typed: the messages of the chat, or the Goal
 * and Rules of the card. It gives them to the tool with withUserWords: the parameter holds a code only the host makes;
 * a value the model writes itself is an unknown code. The tool calls provenUserSaid on its parameters before it reads
 * them: a quote that is not found is taken out, a found one becomes the user's whole sentence.
 */

/** The parameter the host adds (never in a tool's input schema). */
export const USER_WORDS_PARAM = 'anyagent_user_words';

const USER_SAID = 'user_said';

const wordsOf = new Map<string, readonly string[]>();

/** The host: runs a call that knows what the user typed (`typed`: oldest first). The code is worth nothing afterwards. */
export async function withUserWords<T>(params: Readonly<Record<string, unknown>>, typed: readonly string[], run: (params: Record<string, unknown>) => Promise<T>): Promise<T> {
	const { [USER_WORDS_PARAM]: _own, ...rest } = params;
	if (!JSON.stringify(rest).includes(USER_SAID)) {
		return run(rest);
	}
	const code = generateUuid();
	wordsOf.set(code, typed.filter(t => !!t.trim()));
	try {
		return await run({ ...rest, [USER_WORDS_PARAM]: code });
	} finally {
		wordsOf.delete(code);
	}
}

/** The tool: what the user typed, oldest first; nothing when the caller does not know it. */
export function userWordsOf(params: Readonly<Record<string, unknown>> | undefined): readonly string[] {
	const code = params?.[USER_WORDS_PARAM];
	return typeof code === 'string' ? wordsOf.get(code) ?? [] : [];
}

/** Spaces, quotes, marks of Markdown, full-width forms and case do not count. */
function plain(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/["'`*\u2018-\u201f\u300c-\u300f\u00ab\u00bb]/g, '').replace(/\s+/g, ' ').trim();
}

function sentencesOf(text: string): string[] {
	return text.split(/(?<=[!?;](?=\s|$)|\.(?=\s|$)|[\u3002\uff01\uff1f\uff1b])|\n/).map(s => s.trim()).filter(s => !!plain(s));
}

/** What is left of a message when the texts the program put into the input are taken away: what the user typed. */
export function typedPart(message: string, filledIn: readonly string[]): string {
	const lines = new Set(filledIn.flatMap(f => f.split('\n')).map(plain).filter(l => !!l));
	let text = message;
	for (const f of filledIn.map(x => x.trim()).filter(x => !!x)) {
		text = text.split(f).join('\n');
	}
	return text.split('\n').filter(l => !lines.has(plain(l))).join('\n').trim();
}

/** One word, or a few letters, are found in almost every text: they prove nothing. */
function isLongEnough(quote: string): boolean {
	const han = quote.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
	return han >= 5 || (quote.length >= 8 && quote.split(' ').filter(w => /[\p{L}\p{N}]/u.test(w)).length >= 2);
}

const isLetter = (c: string | undefined) => !!c && /[a-z0-9]/.test(c);

/** Where `part` stands in `text` as whole words. */
function placesOf(text: string, part: string): number[] {
	const out: number[] = [];
	for (let i = text.indexOf(part); part && i >= 0; i = text.indexOf(part, i + 1)) {
		const end = i + part.length;
		if (!(isLetter(part[0]) && isLetter(text[i - 1])) && !(isLetter(part[part.length - 1]) && isLetter(text[end]))) {
			out.push(i);
		}
	}
	return out;
}

/** The sentences of a message that hold the quote, or undefined. */
function sentencesWith(message: string, quote: string): string[] | undefined {
	const sentences = sentencesOf(message);
	const starts: number[] = [];
	let text = '';
	for (const s of sentences) {
		text += text ? ' ' : '';
		starts.push(text.length);
		text += plain(s);
	}
	const places = placesOf(text, quote);
	return places.length ? sentences.filter((s, i) => places.some(p => starts[i] < p + quote.length && starts[i] + plain(s).length > p)) : undefined;
}

/** What the permission is called for the user: its name on the card, or its id. */
const namesOf = (id: AiAgentPermissionId) => [plain(permissionById(id)?.label ?? id), id];

const names = (text: string, id: AiAgentPermissionId) => namesOf(id).some(n => placesOf(plain(text), n).length > 0);

/**
 * The user's own sentences that hold what the AI quotes (the newest message with it), or undefined when the user did not
 * type it. A later sentence about the same permission comes along: it may take the first one back.
 */
export function findUserSaid(said: string | undefined, typed: readonly string[]): string | undefined {
	const parts = (said ?? '').split(/\u2026|\.{3}/).map(p => plain(sentencesOf(p).map(plain).join(' ')).replace(/^[\s.,:;!?\u3001\u3002]+|[\s.,:;!?\u3001\u3002]+$/g, '')).filter(p => !!p);
	if (!parts.length || !parts.every(isLongEnough)) {
		return undefined;
	}
	for (let i = typed.length - 1; i >= 0; i--) {
		const found = parts.map(p => sentencesWith(typed[i], p));
		if (found.every(f => f !== undefined)) {
			const own = [...new Set(found.flat() as string[])];
			const named = AI_AGENT_PERMISSIONS.filter(p => own.some(s => names(s, p.id)));
			const later = typed.slice(i).flatMap(sentencesOf).filter(s => !own.includes(s) && named.some(p => names(s, p.id)));
			return [...own, ...later].join(' ');
		}
	}
	return undefined;
}

/** The value with every user_said looked up, also in JSON written as text (a card value); the same object when nothing changed. */
function proven(value: unknown, typed: readonly string[]): unknown {
	if (typeof value === 'string') {
		if (!value.includes(USER_SAID) || !/^\s*[[{]/.test(value)) {
			return value;
		}
		try {
			const read: unknown = JSON.parse(value);
			const next = proven(read, typed);
			return next === read ? value : JSON.stringify(next);
		} catch {
			return value;
		}
	}
	if (Array.isArray(value)) {
		const next = value.map(v => proven(v, typed));
		return next.some((v, i) => v !== value[i]) ? next : value;
	}
	if (!value || typeof value !== 'object') {
		return value;
	}
	let changed = false;
	const out: Record<string, unknown> = {};
	for (const [key, v] of Object.entries(value)) {
		const next = key === USER_SAID ? findUserSaid(typeof v === 'string' ? v : undefined, typed) : proven(v, typed);
		changed ||= next !== v;
		if (key !== USER_SAID || next !== undefined) {
			out[key] = next;
		}
	}
	return changed ? out : value;
}

/** The tool: `value` (its parameters, or operations it made of them) with only what the user really typed as user_said. */
export function provenUserSaid<T>(value: T, typed: readonly string[]): T {
	return proven(value, typed) as T;
}

/*
 * Whether a sentence allows the permission. It must call the permission by its name AND speak of allowing; a "not", a
 * condition or a question in it, or anything else that is not clear, only leads to the question. These words never tick
 * anything by themselves: without them the user is asked.
 */
const ALLOWS = /\b(allow(s|ed)?|permit(s|ted)?|permissions?|may|can|tick(ed)?|tools?|grant(ed)?|enable[d]?|turn on|give it)\b|\u5141\u8bb8|\u53ef\u4ee5|\u6743\u9650|\u52fe|\u6388\u6743|\u540c\u610f/;
const NOT_CLEAR = /\b(not?|never|none|nothing|cannot|without|except|unless|if|but|only|dont|doesnt|didnt|cant|wont|isnt|mustnt|shouldnt|stop|remove|revoke|untick(ed)?|disable[d]?|forbid(den)?|deny|denied|instead|ask|until|when)\b|\?|[\u4e0d\u522b\u6ca1\u65e0\u7981\u52ff\u5982\u82e5\u5417\u95ee\u53ea\u9664\u53d6]/;

/** `said`: the user's own sentences (findUserSaid). Every sentence that names the permission must allow it. */
export function userAllowsPermission(said: string, id: AiAgentPermissionId): boolean {
	const about = sentencesOf(said).filter(s => names(s, id));
	return about.length > 0 && about.every(s => ALLOWS.test(plain(s)) && !NOT_CLEAR.test(plain(s)));
}
