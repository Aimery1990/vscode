/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLogItem, IStubOlderToolResults, ITranscriptOptions, NOTES_TRANSCRIPT, toolLabel } from './agentLongRun.js';
import { filesChangedBy, READ_FILE_TOOL } from './codingTools.js';
import { RESTORE_POINTS_TOOL } from './restorePoints.js';
import { readRangeOf } from './repeatFileReads.js';
import { AGENT_DEFAULT_INPUT_MAX_CHARS, agentInputCharLimit } from './toolResultFit.js';

/*
 * CI-247: when a long run folds its older steps into notes, and which file reads stay whole then.
 *
 * AI-98: every model folds at DEFAULT_FOLD_AT_TOKENS (or where the card says), or at FOLD_AT_CONTEXT of a smaller context its server reports. One whose name
 * says that it is small folds at AGENT_FOLD_AT_CHARS (about 40k tokens). The characters per token come from the token count the
 * server reports for the last request, so code, English and Chinese are all measured, not guessed.
 */

/** Parts of a known context size: where the run folds, where older results become stubs, the largest request. */
export const FOLD_AT_CONTEXT = 0.6;
export const STUB_AT_CONTEXT = 0.75;
export const REQUEST_MAX_CONTEXT = 0.85;

/**
 * AI-98: where a run folds unless its server can read less (tokens), whatever the model. It was 40k, to keep a step cheap, but nearly
 * all of a request is read from the cache for little, and a fold costs its notes (most of a minute), a new start without the cache,
 * and all that has to be read again. 12 real runs played again (about 4,000 calls): 201 folds at 40k, 33 at 150k, 22 at 200k, 13 at
 * 250k; the text to change was gone from the request 246, 77, 57 and 40 times; each of the last two steps costs about a tenth more.
 * A run that folded at 40k read the same files for 35 minutes and changed nothing.
 */
export const DEFAULT_FOLD_AT_TOKENS = 200_000;

/**
 * AI-98: the context (tokens) the limits of a run are parts of, and a line about it for the log. `reported`: what the user's own
 * server says the model can read. `picked`: "Context size" of the card, where to fold; only what the server can read counts more, less
 * the room for the reply. Undefined tokens: the usual limits, for a model whose name says that it is small.
 */
export function contextSizeOf(provider: { readonly providerId: string; readonly model: string }, reported: number | undefined, picked = 0): { readonly tokens: number | undefined; readonly says: string } {
	if (picked) {
		const most = reported ? Math.floor(reported * REQUEST_MAX_CONTEXT) : picked;
		return most < picked ? { tokens: most / FOLD_AT_CONTEXT, says: `Context size: ${inWords(most)} tokens, not the ${inWords(picked)} set on the card: its server says that the model can read ${inWords(reported!)}.` }
			: { tokens: picked / FOLD_AT_CONTEXT, says: `Context size: ${inWords(picked)} tokens (set on the card).` };
	}
	if (!reported && agentInputCharLimit(provider.providerId, provider.model) < AGENT_DEFAULT_INPUT_MAX_CHARS) {
		return { tokens: undefined, says: 'Context size: small, as the name of the model says.' };
	}
	const usual = DEFAULT_FOLD_AT_TOKENS / FOLD_AT_CONTEXT;
	return reported && reported < usual ? { tokens: reported, says: `Context size: inside the ${inWords(reported)} tokens that the model can read, as its server says.` }
		: { tokens: usual, says: `Context size: ${inWords(DEFAULT_FOLD_AT_TOKENS)} tokens (Default).` };
}

const inWords = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');

/** Characters per token before the server reported any (low: also safe for Chinese), and the range a report is taken in. */
export const CHARS_PER_TOKEN_UNKNOWN = 1.5;
const CHARS_PER_TOKEN_MIN = 1;
const CHARS_PER_TOKEN_MAX = 4;

/** The characters per token of a request as the server counted it. */
export function charsPerToken(requestChars: number, inputTokens: number): number {
	return inputTokens > 0 ? Math.min(CHARS_PER_TOKEN_MAX, Math.max(CHARS_PER_TOKEN_MIN, requestChars / inputTokens)) : CHARS_PER_TOKEN_UNKNOWN;
}

/** `part` of a known context in characters, never below `usual` (the limit without a known context). */
export function contextChars(usual: number, contextTokens: number | undefined, part: number, perToken: number): number {
	return contextTokens ? Math.max(usual, Math.floor(contextTokens * part * perToken)) : usual;
}

/** AI-98: where to fold after the provider refused a request of so many characters as too long for the model. */
export const foldAtMost = (refusedChars: number): number => Math.floor(refusedChars * FOLD_AT_CONTEXT);

/** The stub settings for a known context (they only cut after a fold was not enough). */
export function stubsFor(stubs: IStubOlderToolResults, contextTokens: number | undefined, perToken: number): IStubOlderToolResults {
	return contextTokens ? { ...stubs, minRequestChars: contextChars(stubs.minRequestChars ?? 0, contextTokens, STUB_AT_CONTEXT, perToken) } : stubs;
}

/** How much of the steps the notes call reads: half of what is folded, so a late fold does not lose its older half unseen. */
export function notesTranscriptFor(foldAtChars: number): ITranscriptOptions {
	return { ...NOTES_TRANSCRIPT, maxChars: Math.max(NOTES_TRANSCRIPT.maxChars, Math.floor(foldAtChars / 2)) };
}

/** The file reads a fold keeps whole take at most this part of the room below the fold threshold, within these numbers. */
export const KEPT_READS_PART = 0.35;
export const KEPT_READS_MIN_CHARS = 10000;
export const KEPT_READS_MAX_CHARS = 200000;

/** `fixedChars`: what every request has anyway (system prompt, tools, task, notes). */
export function keptReadsBudget(foldAtChars: number, fixedChars: number): number {
	return Math.min(KEPT_READS_MAX_CHARS, Math.max(KEPT_READS_MIN_CHARS, Math.floor(KEPT_READS_PART * (foldAtChars - fixedChars))));
}

type ToolLogItem = Extract<AgentLogItem, { kind: 'tool' }>;

const plain = (path: string) => path.trim().replace(/\\/g, '/').replace(/^\.\//, '');

function pathOf(args: unknown): string {
	const p = args && typeof args === 'object' ? (args as { path?: unknown }).path : undefined;
	return typeof p === 'string' ? plain(p) : '';
}

/** The newest file reads that fit in `maxChars`, oldest first. Not: a file changed since, a range inside a kept one. */
export function readsToKeep(log: readonly AgentLogItem[], maxChars: number): ToolLogItem[] {
	const changed = new Set<string>();
	const kept: { readonly item: ToolLogItem; readonly path: string; readonly from: number; readonly to: number }[] = [];
	let left = maxChars;
	for (let i = log.length - 1; i >= 0; i--) {
		const item = log[i];
		if (item.kind !== 'tool' || item.isError) {
			continue;
		}
		if (item.name === RESTORE_POINTS_TOOL && (item.args as { action?: unknown } | undefined)?.action === 'restore') {
			break; // CI-259: files were put back: what was read before may be old
		}
		const path = pathOf(item.args);
		const changes = filesChangedBy(item.name, item.args && typeof item.args === 'object' ? item.args as Record<string, unknown> : {});
		if (changes) {
			changes.forEach(p => changed.add(plain(p)));
			continue;
		}
		const range = item.name === READ_FILE_TOOL && path && !changed.has(path) ? readRangeOf(item.text) : undefined;
		if (!range || item.text.length > left || kept.some(k => k.path === path && k.from <= range.from && k.to >= range.to)) {
			continue;
		}
		kept.push({ item, path, from: range.from, to: range.to });
		left -= item.text.length;
	}
	return kept.reverse().map(k => k.item);
}

/** The kept reads as text for the first message after a fold (empty without any). */
export function keptReadsText(reads: readonly ToolLogItem[]): string {
	return reads.map(r => `Result of ${toolLabel(r.name, r.args)}:\n${r.text}`).join('\n\n');
}
