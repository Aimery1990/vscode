/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { summarizeToolBlocks } from './agentCentralHistory.js';

/*
 * CI-162 (ANYAG-0708): anyagent_search_chat_history, the search over the saved Agent Central chats ("what did we say last
 * time about ..."). Read only. A chat matches when every keyword of the query is in its name or its messages (any
 * case); when no chat has all of them, the chats with some of them are returned (and the result says so). Each hit
 * gives the chat's name, id, date and a few short snippets around the matches.
 */

/** The part of a saved chat the search reads. */
export interface IChatHistoryLike {
	readonly id: string;
	readonly title?: string;
	readonly customTitle?: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly source?: string;
	readonly messages?: readonly { readonly role: string; readonly content: string }[];
}

export interface IChatHistoryHit {
	readonly chat_title: string;
	readonly chat_id: string;
	/** `YYYY-MM-DD HH:mm` of the chat's last message (local time). */
	readonly date: string;
	/** How many messages the chat has. */
	readonly messages: number;
	/** The keywords found in this chat. */
	readonly matched: readonly string[];
	/** Up to {@link CHAT_SEARCH_SNIPPETS_PER_CHAT} short pieces around the matches: `User: ...` / `AI: ...` / `Chat name: ...`. */
	readonly snippets: readonly string[];
}

export interface IChatHistorySearchResult {
	readonly query: string;
	readonly keywords: readonly string[];
	/** 'all': every hit has all keywords; 'some': no chat had all of them, these have some; 'none': nothing found. */
	readonly match: 'all' | 'some' | 'none';
	readonly searched_chats: number;
	readonly results: readonly IChatHistoryHit[];
}

export const CHAT_SEARCH_DEFAULT_LIMIT = 5;
export const CHAT_SEARCH_MAX_LIMIT = 20;
export const CHAT_SEARCH_SNIPPETS_PER_CHAT = 3;
/** Characters shown on each side of a match. */
export const CHAT_SEARCH_SNIPPET_RADIUS = 80;

const STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'for', 'is', 'it', 'we', 'i', 'you', 'about', 'with', 'that', 'this', 'what', 'did', 'do']);

/** The keywords of a query: lower case words (quoted phrases stay one keyword), common little words left out. */
export function chatSearchKeywords(query: string): string[] {
	const out: string[] = [];
	const text = String(query ?? '');
	const re = /"([^"]+)"|(\S+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const phrase = m[1] !== undefined;
		const word = (m[1] ?? m[2]).toLowerCase().replace(phrase ? /^\s+|\s+$/g : /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();
		if (word && (phrase || !STOP_WORDS.has(word)) && !out.includes(word)) {
			out.push(word);
		}
	}
	// a query of only little words still searches them
	if (!out.length) {
		for (const w of text.toLowerCase().split(/\s+/).map(x => x.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean)) {
			if (!out.includes(w)) {
				out.push(w);
			}
		}
	}
	return out;
}

const pad = (n: number) => String(n).padStart(2, '0');
function formatChatDate(ms: number | undefined): string {
	if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) {
		return '';
	}
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A message as searched: an AI answer without its tool call blocks (they are shortened to one line each). */
function searchableText(role: string, content: string): string {
	const text = role === 'assistant' ? summarizeToolBlocks(String(content ?? '')) : String(content ?? '');
	return text.replace(/\s+/g, ' ').trim();
}

/** The piece of `text` around `at` (match length `len`), with "..." where it was cut. */
function snippetAround(text: string, at: number, len: number, radius = CHAT_SEARCH_SNIPPET_RADIUS): string {
	const from = Math.max(0, at - radius);
	const to = Math.min(text.length, at + len + radius);
	return `${from > 0 ? '...' : ''}${text.slice(from, to).trim()}${to < text.length ? '...' : ''}`;
}

/** The name a chat shows (the user's name for it, else its title). */
function chatName(c: IChatHistoryLike): string {
	return (c.customTitle || '').trim() || (c.title || '').trim() || 'Untitled chat';
}

/**
 * Searches `chats` (saved Agent Central chats) for `query`. `excludeId` (the chat that asks) is left out, and so are
 * chats without messages. Newest chats first among equally good hits. `limit`: 1 to {@link CHAT_SEARCH_MAX_LIMIT}.
 */
export function searchChatHistory(chats: readonly IChatHistoryLike[], query: string, options: { excludeId?: string; limit?: number } = {}): IChatHistorySearchResult {
	const keywords = chatSearchKeywords(query);
	const limit = Math.max(1, Math.min(CHAT_SEARCH_MAX_LIMIT, Math.floor(Number(options.limit)) || CHAT_SEARCH_DEFAULT_LIMIT));
	const pool = chats.filter(c => c && typeof c.id === 'string' && c.id !== options.excludeId && Array.isArray(c.messages) && c.messages.length > 0);
	if (!keywords.length) {
		return { query: String(query ?? ''), keywords, match: 'none', searched_chats: pool.length, results: [] };
	}
	type Scored = { hit: IChatHistoryHit; found: number; count: number; time: number };
	const scored: Scored[] = [];
	for (const c of pool) {
		const name = chatName(c);
		const parts: { label: string; text: string }[] = [{ label: 'Chat name', text: name }];
		for (const m of c.messages!) {
			const t = searchableText(m.role, m.content);
			if (t) {
				parts.push({ label: m.role === 'user' ? 'User' : 'AI', text: t });
			}
		}
		const lower = parts.map(p => p.text.toLowerCase());
		const matched: string[] = [];
		let count = 0;
		const snippets: string[] = [];
		const snippetParts = new Set<number>();
		for (const k of keywords) {
			let any = false;
			lower.forEach((t, i) => {
				let at = t.indexOf(k);
				if (at < 0) {
					return;
				}
				any = true;
				while (at >= 0) {
					count++;
					at = t.indexOf(k, at + k.length);
				}
				if (snippets.length < CHAT_SEARCH_SNIPPETS_PER_CHAT && !snippetParts.has(i) && i > 0) {
					snippetParts.add(i);
					snippets.push(`${parts[i].label}: ${snippetAround(parts[i].text, t.indexOf(k), k.length)}`);
				}
			});
			if (any) {
				matched.push(k);
			}
		}
		if (!matched.length) {
			continue;
		}
		if (!snippets.length) {
			snippets.push(`Chat name: ${name}`);
		}
		const time = Math.max(Number(c.updatedAt) || 0, Number(c.createdAt) || 0);
		scored.push({ hit: { chat_title: name, chat_id: c.id, date: formatChatDate(time), messages: c.messages!.length, matched, snippets }, found: matched.length, count, time });
	}
	const all = scored.filter(s => s.found === keywords.length);
	const chosen = all.length ? all : scored;
	chosen.sort((a, b) => b.found - a.found || b.time - a.time || b.count - a.count);
	return {
		query: String(query ?? ''),
		keywords,
		match: !chosen.length ? 'none' : all.length ? 'all' : 'some',
		searched_chats: pool.length,
		results: chosen.slice(0, limit).map(s => s.hit)
	};
}
