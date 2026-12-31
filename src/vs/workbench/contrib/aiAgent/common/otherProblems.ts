/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { AnswerLanguage } from './answerLanguage.js';

/*
 * CI-313: the problems an AI Agent card found that are not its task. It does not repair them: when its run ends, the
 * program makes a ticket for each (browser/otherProblemTickets.ts). One setting of the card says under which ticket.
 */

/** The setting: under the ticket of the card. A card without the setting does this. */
export const OTHER_PROBLEMS_HERE = 'this';
/** The setting: no tickets are made. */
export const OTHER_PROBLEMS_OFF = 'none';

/** 'this', 'none', or the ID or Ticket Path of the ticket they are made under; undefined: not set, or none of these. */
export function otherProblemsPlaceOf(value: unknown): string | undefined {
	const text = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '') : '';
	const word = text.toLowerCase();
	if (word === OTHER_PROBLEMS_HERE || word === 'this ticket') {
		return OTHER_PROBLEMS_HERE;
	}
	if (word === OTHER_PROBLEMS_OFF || word === 'do not create') {
		return OTHER_PROBLEMS_OFF;
	}
	return /^(?:[^/\\\s]+\/)*[A-Za-z][A-Za-z0-9]*-\d+$/.test(text) ? text : undefined;
}

/** One problem, as the agent engine hands it over: not asked for. */
export interface IOtherProblem {
	/** The engine's own name for it, the same in the next run. */
	readonly key: string;
	/** One short sentence. */
	readonly title: string;
	readonly what: string;
	readonly howToSee: string;
	readonly seen: string;
	/** The ticket of a known problem (IKnownProblem.ticket) that the AI says is the same one. */
	readonly sameAs?: string;
	/** CI-320: the work of this run brought it, and it is still there. Not set: it was there before the work. */
	readonly byThisRun?: true;
}

/** A problem that has an open ticket already, made by the same card. */
export interface IKnownProblem {
	readonly ticket: string;
	readonly key: string;
	readonly title: string;
	readonly what: string;
}

/** What a run did with the problems it found: saved with its result and shown there. */
export interface IOtherProblemsRecord {
	readonly tickets: readonly IOtherProblemTicket[];
	/** What did not go as the setting says, one sentence each. */
	readonly notes?: readonly string[];
}

export interface IOtherProblemTicket {
	readonly id: string;
	/** Its Ticket Path. */
	readonly path: string;
	readonly title: string;
	/** It was there before: this run found the same problem again. */
	readonly again?: true;
}

export function pickOtherProblems(value: unknown): IOtherProblemsRecord | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const tickets = (Array.isArray(value.tickets) ? value.tickets : []).filter(isRecord).filter(t => typeof t.id === 'string' && t.id)
		.map((t): IOtherProblemTicket => ({ id: String(t.id), path: String(t.path ?? t.id), title: String(t.title ?? ''), ...(t.again === true ? { again: true } : {}) }));
	const notes = (Array.isArray(value.notes) ? value.notes : []).filter((n): n is string => typeof n === 'string' && !!n);
	return tickets.length || notes.length ? { tickets, ...(notes.length ? { notes } : {}) } : undefined;
}

const WORDS = {
	English: { what: 'What is wrong', how: 'How to see it', seen: 'What was seen', mine: 'It came with the changes of this run, as far as the check could see.', by: (card: string, ticket: string, at: string) => `Found by the card "${card}" of ${ticket}, run of ${at}`, again: (card: string, at: string) => `Found again by the card "${card}", run of ${at}` },
	// allow-any-unicode-next-line
	Chinese: { what: '问题', how: '怎样看到', seen: '当时看到的', mine: '就检查看到的，它是这次运行的改动带来的。', by: (card: string, ticket: string, at: string) => `由 ${ticket} 的卡片「${card}」发现，运行时间 ${at}`, again: (card: string, at: string) => `卡片「${card}」再次发现，运行时间 ${at}` }
};

/** Who found the problems. */
export interface IProblemFinder {
	readonly card: string;
	readonly ticket: string;
	/** The time of the run, as people read it. */
	readonly at: string;
	/** The language of the task; not known: English. */
	readonly language?: AnswerLanguage;
}

export function otherProblemDescription(p: Pick<IOtherProblem, 'what' | 'howToSee' | 'seen' | 'byThisRun'>, f: IProblemFinder): string {
	const words = WORDS[f.language ?? 'English'];
	const parts = ([[words.what, p.what], [words.how, p.howToSee], [words.seen, p.seen]] as const).filter(([, text]) => text?.trim());
	return [...parts.map(([name, text]) => `${name}:\n${text.trim()}`), ...(p.byThisRun ? [words.mine] : []), words.by(f.card, f.ticket, f.at)].join('\n\n');
}

export const foundAgainLine = (f: IProblemFinder): string => WORDS[f.language ?? 'English'].again(f.card, f.at);

/** The list a ticket keeps of the tickets its cards made (`.agents/other_problems.json`). */
export interface IOtherProblemsList {
	/** The ticket the list belongs to: a copy of the ticket has a copy of the file, which is not its own. */
	readonly of: string;
	readonly made: readonly IMadeProblem[];
}

export interface IMadeProblem extends IKnownProblem {
	readonly card: string;
}

export function readOtherProblemsList(text: string | undefined, of: string): IOtherProblemsList {
	try {
		const read: unknown = JSON.parse(text ?? '');
		if (isRecord(read) && read.of === of && Array.isArray(read.made)) {
			return { of, made: read.made.filter(isRecord).filter(m => ['ticket', 'key', 'title', 'what', 'card'].every(k => typeof m[k] === 'string')) as unknown as IMadeProblem[] };
		}
	} catch {
		// none yet, or not readable: a new one
	}
	return { of, made: [] };
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}
