/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-214 (ANYAG-1069): a Quiz card (CI-220) taken in AnyAgent Web.
 * - `quiz.get` gives the questions as the learner may see them. Right answers, accepted blanks, exclude marks,
 *   explanations, references, key points, sources and transcripts are sent only for questions of a submitted attempt.
 *   Options and items are named by their place in an order made from their own content ("o1", "i2"): the stored order and
 *   ids of the items ARE the answer, so neither they nor an order worked out from them is sent. Media are named by their
 *   place too ("s0", "o1.0"): a file name may tell the answer.
 * - `quiz.submit` checks the answers (known questions, the type of each answer, sizes) and scores them here with
 *   `scoreQuiz`; `quiz.play` / `quiz.again` keep the plays of the attempt; `quiz.media` reads one piece of one media file
 *   of a question; `quiz.score` has the AI score a written answer. None of them can change a question or a setting.
 * - CI-302: `quiz.unlock` takes the password; the answer is a random access name that the other calls carry. A quiz that is
 *   not open, or locked, sends its state and times only ({@link gatedQuizForWeb}): no question, count, media or answer.
 * - CI-305: with "Show answers after submitting" off, only the total score is sent, never what was right or wrong.
 * - {@link stripQuizSecrets} takes the quiz settings and answers out of every other answer sent to the website.
 * Pure module: no I/O.
 */

import { StringSHA1 } from '../../../../base/common/hash.js';
import { canReviewQuiz, describeQuizTries, IQuizGate, IQuizTries, QUIZ_PASSWORD_MAX_CHARS, QUIZ_SUBMIT_GRACE_MS, quizAttemptsOf, quizShowsAnswers } from '../../customModules/common/quizAccess.js';
import {
	describeQuizResult, effectiveQuizConfig, formatLocalTime, IQuizConfig, IQuizQuestion, IQuizResult, IQuizTicketValue, normalizeQuizTicketValue, pickQuizConfig,
	QUIZ_COMPONENT_TYPE, questionPoints, rightBlanks, QuizAnswer, QuizContent, QuizContentPart, QuizMediaKind, QuizQuestionType
} from '../../customModules/common/quizComponent.js';
import { freestyleCardSettings } from '../../customModules/common/freestyleCardSettings.js';

export const WEB_QUIZ_BLANK_MAX = 1000;
export const WEB_QUIZ_WRITTEN_MAX = 20_000;
/** An attempt is counted at most this long (the phone tells how long it took). */
export const WEB_QUIZ_ELAPSED_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const WEB_QUIZ_MEDIA_CHUNK_BYTES = 2 * 1024 * 1024;
const MB = 1024 * 1024;
export const WEB_QUIZ_MEDIA_MAX: Readonly<Record<QuizMediaKind, number>> = { image: 25 * MB, audio: 25 * MB, video: 100 * MB };

type Json = Record<string, unknown>;
type Mask = (text: string) => string;

function isRecord(v: unknown): v is Json {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function sha(text: string): string {
	const h = new StringSHA1();
	h.update(text);
	return h.digest();
}

// ---------------------------------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------------------------------

export interface IWebQuizField { readonly id?: string; readonly label?: string; readonly type?: string;[key: string]: unknown }

/** The Quiz card `cardId` among a ticket's cards (by id, then by title). */
export function findQuizField(fields: readonly unknown[] | undefined, cardId: string): IWebQuizField | undefined {
	const list = (fields ?? []).filter((f): f is IWebQuizField => isRecord(f) && String(f.type || '').toLowerCase() === QUIZ_COMPONENT_TYPE);
	const want = cardId.trim().toLowerCase();
	return list.find(f => String(f.id || '').toLowerCase() === want) ?? list.find(f => String(f.label || '').toLowerCase() === want);
}

/** The settings the ticket uses and the learner's state, as the ticket page works them out (CI-238: Freestyle). */
export function quizOfTicket(field: IWebQuizField, stored: string | undefined, freestyle: boolean): { config: IQuizConfig; state: IQuizTicketValue } {
	const state = normalizeQuizTicketValue(stored ?? '') ?? {};
	const config = freestyle ? pickQuizConfig(freestyleCardSettings(QUIZ_COMPONENT_TYPE, field, state)) : effectiveQuizConfig(pickQuizConfig(field), state);
	return { config, state };
}

/**
 * The card's stored value with a new state; every other key it holds stays as it is. `undefined` removes a key.
 */
export function quizValueWithState(stored: string | undefined, next: Pick<IQuizTicketValue, 'quizLastResult' | 'quizAttempts' | 'quizPlays'>): string {
	let value: Json = {};
	if (stored?.trim() && stored.trim() !== 'None') {
		let parsed: unknown;
		try { parsed = JSON.parse(stored); } catch { parsed = undefined; }
		if (!isRecord(parsed)) {
			throw new Error('The saved value of this Quiz card could not be read on the computer, so nothing was changed.');
		}
		value = { ...parsed };
	}
	const { quizLastResult, quizAttempts, quizPlays } = next;
	for (const [k, v] of Object.entries({ quizLastResult, quizAttempts: quizAttempts || undefined, quizPlays: quizPlays && Object.keys(quizPlays).length ? quizPlays : undefined })) {
		if (v !== undefined) {
			value[k] = v;
		} else if (k !== 'quizAttempts' || normalizeQuizTicketValue(value)?.quizAttemptsUnreadable === undefined) {
			// (a count that cannot be read stays, so it goes on being reported)
			delete value[k];
		}
	}
	return JSON.stringify(value);
}

/** Why the web may not take this ticket's quiz, or undefined. */
export function webQuizRefusal(ticket: { readonly removed?: boolean; readonly category?: string; readonly isWorkspace?: boolean; readonly isWorkflow?: boolean }): string | undefined {
	if (ticket.isWorkspace) {
		return 'A workspace has no Quiz card. Open one of its tickets.';
	}
	if (ticket.isWorkflow) {
		return 'A workflow has no Quiz card to take.';
	}
	if (ticket.removed || ticket.category === 'Removed') {
		return 'This ticket is removed, so its quiz cannot be taken.';
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Names of options, items and media
// ---------------------------------------------------------------------------------------------------------------------

/** Options or items in the order the website shows them. It comes from their content only, never from the stored order. */
function webOrder<T extends { readonly content: QuizContent }>(q: IQuizQuestion, list: readonly T[], salt = ''): T[] {
	return list.map(x => ({ x, k: sha(`${q.id}\n${salt}${JSON.stringify(x.content)}`) })).sort((a, b) => a.k < b.k ? -1 : a.k > b.k ? 1 : 0).map(e => e.x);
}

interface IToken { readonly token: string; readonly id: string; readonly content: QuizContent }

/** The names ("o1" / "i1") of a question's options or items, in the order shown. */
export function webQuizTokens(q: IQuizQuestion): IToken[] {
	const [prefix, list] = q.type === 'order' ? ['i', q.items ?? []] as const : ['o', q.options ?? []] as const;
	return webOrder<{ readonly id: string; readonly content: QuizContent }>(q, list).map((x, i) => ({ token: `${prefix}${i + 1}`, id: x.id, content: x.content }));
}

/**
 * CI-303: the names of a matching question's left ("a1") and right ("b1") items, each side in the order shown. The two
 * orders do not depend on each other, so the places of two items never tell that they belong together.
 */
export function webMatchTokens(q: IQuizQuestion): { left: IToken[]; right: IToken[] } {
	const named = (list: readonly { readonly id: string; readonly content: QuizContent }[], prefix: string, salt: string) => webOrder(q, list, salt).map((x, i) => ({ token: `${prefix}${i + 1}`, id: x.id, content: x.content }));
	const pairs = q.pairs ?? [];
	return {
		left: named(pairs.map(p => ({ id: p.id, content: p.left })), 'a', 'left\n'),
		right: named([...pairs.map(p => ({ id: p.id, content: p.right })), ...(q.extras ?? [])], 'b', 'right\n')
	};
}

export interface IWebQuizMedia {
	readonly token: string;
	readonly part: Exclude<QuizContentPart, { type: 'text' }>;
	/** The key the desktop card counts its plays under. */
	readonly playKey: string;
	/** Of the reference answer or the explanation: only after Submit. */
	readonly afterSubmit: boolean;
}

/** Every media part of a question with its name. */
export function webQuizMedia(q: IQuizQuestion): IWebQuizMedia[] {
	const out: IWebQuizMedia[] = [];
	const add = (content: QuizContent | undefined, token: string, key: string, afterSubmit = false) => {
		let i = 0;
		for (const part of content ?? []) {
			if (part.type !== 'text') {
				out.push({ token: `${token}${i}`, part, playKey: `${key}#${i}`, afterSubmit });
				i++;
			}
		}
	};
	add(q.stem, 's', q.id);
	for (const t of webQuizTokens(q)) {
		add(t.content, `${t.token}.`, `${q.id}.${t.id}`);
	}
	const match = webMatchTokens(q);
	match.left.forEach(t => add(t.content, `${t.token}.`, `${q.id}.${t.id}.l`));
	match.right.forEach(t => add(t.content, `${t.token}.`, `${q.id}.${t.id}.r`));
	add(q.reference, 'r', `${q.id}.ref`, true);
	add(q.explanation, 'e', `${q.id}.exp`, true);
	return out;
}

/** The media part named `token` of question `questionId`, when it may be read now. */
export function findWebQuizMedia(config: IQuizConfig, result: IQuizResult | undefined, questionId: string, token: string): IWebQuizMedia | undefined {
	const q = (config.quizQuestions ?? []).find(x => x.id === questionId);
	const m = q && webQuizMedia(q).find(x => x.token === token);
	return m && (!m.afterSubmit || (quizShowsAnswers(config) && answersShown(q, result))) ? m : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// What the website gets
// ---------------------------------------------------------------------------------------------------------------------

export type WebQuizPart =
	| { readonly type: 'text'; readonly text: string }
	| { readonly type: 'image'; readonly media: string; readonly alt: string }
	| { readonly type: 'audio' | 'video'; readonly media: string; readonly start?: number; readonly end?: number; readonly has_transcript?: boolean; readonly played: number };

export interface IWebQuizChoice { readonly id: string; readonly content: WebQuizPart[] }

export interface IWebQuizQuestion {
	readonly id: string;
	readonly type: QuizQuestionType;
	/** Changes when what the learner sees changes (the phone keeps its answer while it stays the same). */
	readonly rev: string;
	readonly points: number;
	readonly stem: WebQuizPart[];
	readonly choices?: IWebQuizChoice[];
	/** matching: the two sides; the answer is one name of `right` (or '') per item of `left` */
	readonly left?: IWebQuizChoice[];
	readonly right?: IWebQuizChoice[];
	readonly blanks?: number;
	readonly play_limit?: number;
}

/** What Submit reveals of one question. */
export interface IWebQuizAnswers {
	readonly answer?: string | string[];
	/** one / several answers: the right ones */
	readonly right?: string[];
	/** put in order: the right order (the rest does not belong) */
	readonly order?: string[];
	/** matching: the right item of every left item, in the order shown */
	readonly matches?: string[];
	readonly accepted?: string[][];
	/** fill in the blanks: whether each blank was right */
	readonly blanks_right?: boolean[];
	readonly reference?: WebQuizPart[];
	readonly key_points?: string[];
	readonly explanation?: WebQuizPart[];
	readonly source?: string;
	readonly feedback?: string;
	/** by media name */
	readonly transcripts?: Record<string, string>;
}

export interface IWebQuizScore { readonly id: string; readonly type: QuizQuestionType; readonly score: number; readonly max: number; readonly correct?: boolean; readonly pending?: boolean }

export interface IWebQuizResult {
	readonly attempt: number;
	/** "Score 7 / 10 (attempt 1, 3:05)" */
	readonly line: string;
	/** On this computer's clock, as its card shows it. */
	readonly submitted: string;
	readonly scores: IWebQuizScore[];
	/** By question id; left out while the learner answers again. */
	readonly answers?: Record<string, IWebQuizAnswers>;
}

export interface IWebQuiz {
	readonly card_id: string;
	readonly rev: string;
	readonly attempts: number;
	readonly questions: IWebQuizQuestion[];
	readonly result?: IWebQuizResult;
	/** CI-302: only when the card has times or a password. */
	readonly access?: IWebQuizAccess;
	/** CI-305: the learner may not see what was right: `result` then has no scores and answers. */
	readonly answers_hidden?: boolean;
	/** CI-307: only when the card has a limit of attempts. */
	readonly tries?: IWebQuizTries;
	/** With answers_hidden, after Submit: the written answers that are not scored yet. */
	readonly to_score?: string[];
}

/** CI-307: how often the quiz may be taken; the texts are the desktop card's. */
export interface IWebQuizTries {
	readonly used: number;
	readonly may_start: boolean;
	readonly may_submit: boolean;
	/** "Attempt 2 of 3, the last one" */
	readonly answering_text?: string;
	/** "1 of 3 attempts left" */
	readonly text?: string;
	readonly problem?: string;
}

/** CI-302: whether the questions may be seen now, and what the learner needs to know about it. Times: ms since 1970. */
export interface IWebQuizAccess {
	/** 'review': closed, the submitted attempt can be looked at. 'no-attempts' (CI-307): it may not be taken and there is no result. */
	readonly state: 'open' | 'not-open-yet' | 'password' | 'closed' | 'review' | 'invalid' | 'no-attempts';
	/** This computer's clock when this was sent: the phone counts from it, not from its own. */
	readonly now: number;
	readonly opens_at?: number;
	readonly closes_at?: number;
	/** The password can be given now. */
	readonly needs_password?: boolean;
	readonly problem?: string;
	/** The last attempt was submitted by itself at closing time. */
	readonly auto?: boolean;
}

export function triesForWeb(t: IQuizTries): IWebQuizTries | undefined {
	return t.limit === undefined && !t.problem ? undefined : {
		used: t.used, may_start: t.mayStart, may_submit: t.maySubmit,
		...(t.problem ? { problem: t.problem } : { answering_text: describeQuizTries(t, true), text: describeQuizTries(t, false) })
	};
}

export function accessForWeb(gate: IQuizGate, config: IQuizConfig, state: IQuizTicketValue, now: number, tries?: IQuizTries): IWebQuizAccess {
	const review = canReviewQuiz(gate, config, !!state.quizLastResult);
	const canUnlock = gate.locked && (gate.state === 'password' || canReviewQuiz({ ...gate, locked: false }, config, !!state.quizLastResult));
	return {
		state: review ? 'review' : gate.state === 'open' && tries && !tries.maySubmit && !state.quizLastResult ? 'no-attempts' : gate.state, now,
		...(gate.from !== undefined ? { opens_at: gate.from } : {}), ...(gate.until !== undefined ? { closes_at: gate.until } : {}),
		...(canUnlock ? { needs_password: true } : {}), ...(gate.problem ? { problem: gate.problem } : {}),
		...(gate.state === 'closed' && state.quizLastResult?.auto ? { auto: true } : {})
	};
}

/** What is sent of a quiz whose questions may not be seen now: its state, and after closing time the last total. */
export function gatedQuizForWeb(cardId: string, access: IWebQuizAccess, state: IQuizTicketValue): IWebQuiz {
	const r = access.state === 'closed' ? state.quizLastResult : undefined;
	return { card_id: cardId, rev: '', attempts: 0, questions: [], access, ...(r ? { result: { attempt: r.attempt, line: describeQuizResult(r), submitted: formatLocalTime(r.submittedAt), scores: [] } } : {}) };
}

/** Answers of the website count until {@link QUIZ_SUBMIT_GRACE_MS} after closing time: its own submit may be on its way. */
export function webSubmitInTime(gate: IQuizGate, now: number): boolean {
	return gate.state === 'open' || (gate.state === 'closed' && !gate.locked && gate.until !== undefined && now <= gate.until + QUIZ_SUBMIT_GRACE_MS);
}

function partsForWeb(content: QuizContent | undefined, token: string, playKey: string, plays: Readonly<Record<string, number>>, mask: Mask): WebQuizPart[] {
	let i = 0;
	return (content ?? []).map((p): WebQuizPart => {
		if (p.type === 'text') {
			return { type: 'text', text: mask(p.text) };
		}
		const n = i++;
		if (p.type === 'image') {
			return { type: 'image', media: `${token}${n}`, alt: p.alt ? mask(p.alt) : 'Picture' };
		}
		return {
			type: p.type, media: `${token}${n}`, ...(p.start !== undefined ? { start: p.start } : {}), ...(p.end !== undefined ? { end: p.end } : {}),
			...(p.type === 'audio' && p.transcript ? { has_transcript: true } : {}), played: plays[`${playKey}#${n}`] ?? 0
		};
	});
}

function questionForWeb(q: IQuizQuestion, plays: Readonly<Record<string, number>>, mask: Mask): IWebQuizQuestion {
	const choices = q.type === 'single' || q.type === 'multiple' || q.type === 'order' ? webQuizTokens(q).map(t => ({ id: t.token, content: partsForWeb(t.content, `${t.token}.`, `${q.id}.${t.id}`, plays, mask) })) : undefined;
	const match = q.type === 'match' ? webMatchTokens(q) : undefined;
	const side = (list: readonly IToken[], key: string) => list.map(t => ({ id: t.token, content: partsForWeb(t.content, `${t.token}.`, `${q.id}.${t.id}.${key}`, plays, mask) }));
	const shown = {
		id: q.id, type: q.type, points: questionPoints(q), stem: partsForWeb(q.stem, 's', q.id, plays, mask),
		...(choices ? { choices } : {}), ...(match ? { left: side(match.left, 'l'), right: side(match.right, 'r') } : {}), ...(q.type === 'fill' ? { blanks: q.blanks?.length ?? 0 } : {}), ...(q.playLimit ? { play_limit: q.playLimit } : {})
	};
	// only what the learner sees (and which media it is), never an answer: a hash of an answer could be guessed
	const media = webQuizMedia(q).filter(m => !m.afterSubmit).map(m => m.part.file);
	const seen = JSON.stringify([shown, media], (k, v) => k === 'played' ? undefined : v);
	return { ...shown, rev: sha(seen).slice(0, 16) };
}

/** The questions' version: what a submit must name. */
export function webQuizRev(questions: readonly IWebQuizQuestion[]): string {
	return sha(questions.map(q => `${q.id}:${q.rev}`).join('\n')).slice(0, 16);
}

/** Whether the answers of a question may be shown: the submitted attempt had it, and it was not made anew since. */
export function answersShown(q: IQuizQuestion, result: IQuizResult | undefined): boolean {
	if (!result?.questions.some(r => r.id === q.id && r.type === q.type)) {
		return false;
	}
	const made = Date.parse(q.generatedBy?.at ?? '');
	const submitted = Date.parse(result.submittedAt);
	return !(made > submitted);
}

function answersForWeb(q: IQuizQuestion, result: IQuizResult, mask: Mask): IWebQuizAnswers {
	const tokens = new Map(webQuizTokens(q).map(t => [t.id, t.token]));
	const names = (ids: readonly string[]) => ids.map(id => tokens.get(id)).filter((t): t is string => !!t);
	const given = result.answers[q.id];
	const list = typeof given === 'string' ? (given ? [given] : []) : [...(given ?? [])];
	const res = result.questions.find(r => r.id === q.id);
	const transcripts: Record<string, string> = {};
	for (const m of webQuizMedia(q)) {
		if (m.part.type === 'audio' && m.part.transcript) {
			transcripts[m.token] = mask(m.part.transcript);
		}
	}
	const src = q.source;
	const match = webMatchTokens(q);
	const rightName = (id: string | undefined) => match.right.find(t => t.id === id)?.token ?? '';
	return {
		...(q.type === 'open' ? { answer: mask(typeof given === 'string' ? given : '') } : { answer: q.type === 'fill' ? list.map(mask) : q.type === 'match' ? match.left.map(t => rightName(list[(q.pairs ?? []).findIndex(p => p.id === t.id)])) : names(list) }),
		...(q.type === 'single' || q.type === 'multiple' ? { right: names((q.options ?? []).filter(o => o.correct).map(o => o.id)) } : {}),
		...(q.type === 'order' ? { order: names((q.items ?? []).filter(i => !i.exclude).map(i => i.id)) } : {}),
		...(q.type === 'match' ? { matches: match.left.map(t => rightName(t.id)) } : {}),
		...(q.type === 'fill' ? { accepted: (q.blanks ?? []).map(b => b.accepted.map(mask)), blanks_right: rightBlanks(q, given) } : {}),
		...(q.type === 'open' && q.reference ? { reference: partsForWeb(q.reference, 'r', `${q.id}.ref`, {}, mask) } : {}),
		...(q.type === 'open' && q.keyPoints?.length ? { key_points: q.keyPoints.map(mask) } : {}),
		...(q.explanation?.length ? { explanation: partsForWeb(q.explanation, 'e', `${q.id}.exp`, {}, mask) } : {}),
		...(src ? { source: mask(`${src.material}${src.location ? `, ${src.location}` : ''}${src.quote ? ` - "${src.quote}"` : ''}`) } : {}),
		...(res?.feedback ? { feedback: mask(`${res.scoredBy ? `AI (${res.scoredBy})` : 'AI'}: ${res.score} / ${res.max}. ${res.feedback}`) } : {}),
		...(Object.keys(transcripts).length ? { transcripts } : {})
	};
}

/** The quiz as the website shows it. `answering`: the learner answers again, so the last result's answers stay here. */
export function quizForWeb(cardId: string, config: IQuizConfig, state: IQuizTicketValue, answering: boolean, mask: Mask): IWebQuiz {
	const all = config.quizQuestions ?? [];
	const questions = all.map(q => questionForWeb(q, state.quizPlays ?? {}, mask));
	const r = state.quizLastResult;
	const hidden = !quizShowsAnswers(config);
	const toScore = hidden && r && !answering ? r.questions.filter(x => x.pending && all.some(q => q.id === x.id)).map(x => x.id) : [];
	return {
		card_id: cardId, rev: webQuizRev(questions), attempts: quizAttemptsOf(state), questions,
		...(hidden ? { answers_hidden: true } : {}), ...(toScore.length ? { to_score: toScore } : {}),
		...(r ? {
			result: {
				attempt: r.attempt, line: describeQuizResult(r), submitted: formatLocalTime(r.submittedAt),
				scores: hidden ? [] : r.questions.map(x => ({ id: x.id, type: x.type, score: x.score, max: x.max, ...(x.correct !== undefined ? { correct: x.correct } : {}), ...(x.pending ? { pending: true } : {}) })),
				...(answering || hidden ? {} : { answers: Object.fromEntries(all.filter(q => answersShown(q, r)).map(q => [q.id, answersForWeb(q, r, mask)])) })
			}
		} : {})
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// What the website sends
// ---------------------------------------------------------------------------------------------------------------------

/** The answers of the phone as the desktop card keeps them (real ids), or what is wrong with them. */
export function readWebQuizAnswers(questions: readonly IQuizQuestion[], raw: unknown): { ok: true; answers: Record<string, QuizAnswer> } | { ok: false; error: string } {
	const fail = (error: string) => ({ ok: false as const, error });
	if (!isRecord(raw)) {
		return fail('The answers are missing.');
	}
	const byId = new Map(questions.map(q => [q.id, q]));
	const answers: Record<string, QuizAnswer> = {};
	for (const [id, a] of Object.entries(raw)) {
		const q = byId.get(id);
		if (!q) {
			return fail('An answer belongs to a question this quiz does not have.');
		}
		const n = questions.indexOf(q) + 1;
		const list = Array.isArray(a) && a.every((x): x is string => typeof x === 'string') ? a : undefined;
		if (q.type === 'open') {
			if (typeof a !== 'string') {
				return fail(`The answer to question ${n} must be text.`);
			}
			if (a.length > WEB_QUIZ_WRITTEN_MAX) {
				return fail(`The answer to question ${n} is too long (at most ${WEB_QUIZ_WRITTEN_MAX} characters).`);
			}
			answers[id] = a;
			continue;
		}
		if (q.type === 'fill') {
			if (!list || list.length > (q.blanks?.length ?? 0)) {
				return fail(`The answer to question ${n} does not fit its blanks.`);
			}
			if (list.some(x => x.length > WEB_QUIZ_BLANK_MAX)) {
				return fail(`A blank of question ${n} is too long (at most ${WEB_QUIZ_BLANK_MAX} characters).`);
			}
			answers[id] = list;
			continue;
		}
		if (q.type === 'match') {
			const { left, right } = webMatchTokens(q);
			const real = new Map(right.map(t => [t.token, t.id]));
			const lines = (list ?? []).filter(t => t);
			if (!list || list.length > left.length || lines.some(t => !real.has(t)) || new Set(lines).size !== lines.length) {
				return fail(`The answer to question ${n} is not made of its items.`);
			}
			answers[id] = (q.pairs ?? []).map(p => real.get(list[left.findIndex(t => t.id === p.id)] ?? '') ?? '');
			continue;
		}
		const ids = new Map(webQuizTokens(q).map(t => [t.token, t.id]));
		if (q.type === 'single') {
			const real = typeof a === 'string' ? ids.get(a) : undefined;
			if (real === undefined) {
				return fail(`The answer to question ${n} is not one of its options.`);
			}
			answers[id] = real;
			continue;
		}
		if (!list || new Set(list).size !== list.length || list.some(t => !ids.has(t))) {
			return fail(`The answer to question ${n} is not made of its ${q.type === 'order' ? 'items' : 'options'}.`);
		}
		answers[id] = list.map(t => ids.get(t)!);
	}
	return { ok: true, answers };
}

/** Same answers (several answers: in any order; a question left empty counts as not answered). */
export function sameQuizAnswers(questions: readonly IQuizQuestion[], a: Readonly<Record<string, QuizAnswer>>, b: Readonly<Record<string, QuizAnswer>>): boolean {
	const plain = (q: IQuizQuestion, v: QuizAnswer | undefined) => {
		const list = typeof v === 'string' ? [v] : [...(v ?? [])];
		return list.some(x => x) ? JSON.stringify(q.type === 'multiple' ? list.sort() : list) : '';
	};
	return questions.every(q => plain(q, a[q.id]) === plain(q, b[q.id]));
}

/** `access`: the name quiz.unlock gave (CI-302). */
export type WebQuizRequest = { readonly workspaceId: string; readonly ticketId: string; readonly cardId: string; readonly access?: string } & (
	| { readonly action: 'unlock'; readonly password: string }
	| { readonly action: 'get'; readonly answering: boolean }
	| { readonly action: 'submit'; readonly rev: string; readonly attempt: number; readonly elapsedMs: number; readonly answers: unknown }
	| { readonly action: 'play'; readonly questionId: string; readonly media: string; readonly playId: string }
	| { readonly action: 'again'; readonly attempt: number }
	| { readonly action: 'media'; readonly questionId: string; readonly media: string; readonly offset: number }
	| { readonly action: 'score'; readonly questionId: string }
);

const MEDIA_TOKEN = /^(?:s|r|e|[oiab]\d{1,3}\.)\d{1,3}$/;

/** The request of a `quiz.*` call, or what is missing. */
export function parseWebQuizRequest(method: string, p: Json): { ok: true; request: WebQuizRequest } | { ok: false; error: string } {
	const fail = (error: string) => ({ ok: false as const, error });
	const text = (k: string, max = 200) => { const v = p[k]; return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined; };
	const count = (k: string) => { const v = p[k]; return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined; };
	const workspaceId = text('workspace_id');
	const ticketId = text('ticket_id');
	const cardId = text('card_id');
	if (!workspaceId || !ticketId || !cardId) {
		return fail(`${!workspaceId ? 'workspace_id' : !ticketId ? 'ticket_id' : 'card_id'} is missing.`);
	}
	const access = text('access', 100);
	const of = { workspaceId, ticketId, cardId, ...(access ? { access } : {}) };
	const questionId = typeof p.question_id === 'string' && p.question_id.length <= 200 ? p.question_id : undefined;
	const media = typeof p.media === 'string' && MEDIA_TOKEN.test(p.media) ? p.media : undefined;
	switch (method) {
		case 'quiz.get':
			return { ok: true, request: { ...of, action: 'get', answering: p.answering === true } };
		case 'quiz.unlock':
			return typeof p.password === 'string' && p.password && p.password.length <= QUIZ_PASSWORD_MAX_CHARS ? { ok: true, request: { ...of, action: 'unlock', password: p.password } } : fail('password is missing.');
		case 'quiz.submit': {
			const rev = text('rev', 40);
			const attempt = count('attempt');
			if (!rev || !attempt) {
				return fail(`${!rev ? 'rev' : 'attempt'} is missing.`);
			}
			const elapsed = typeof p.elapsed_ms === 'number' && Number.isFinite(p.elapsed_ms) ? p.elapsed_ms : 0;
			return { ok: true, request: { ...of, action: 'submit', rev, attempt, elapsedMs: Math.max(0, Math.min(WEB_QUIZ_ELAPSED_MAX_MS, Math.round(elapsed))), answers: p.answers } };
		}
		case 'quiz.again': {
			const attempt = count('attempt');
			return attempt ? { ok: true, request: { ...of, action: 'again', attempt } } : fail('attempt is missing.');
		}
		case 'quiz.score':
			return questionId ? { ok: true, request: { ...of, action: 'score', questionId } } : fail('question_id is missing.');
		case 'quiz.play':
		case 'quiz.media': {
			if (!questionId || !media) {
				return fail(`${!questionId ? 'question_id' : 'media'} is missing.`);
			}
			if (method === 'quiz.play') {
				const playId = text('play_id', 80);
				return playId ? { ok: true, request: { ...of, action: 'play', questionId, media, playId } } : fail('play_id is missing.');
			}
			const offset = p.offset === undefined ? 0 : count('offset');
			return offset === undefined ? fail('offset must be a whole number.') : { ok: true, request: { ...of, action: 'media', questionId, media, offset } };
		}
	}
	return fail('Not allowed from the web');
}

/** Whether the first bytes of a media file are of its kind (a renamed file is never sent). */
export function looksLikeQuizMedia(kind: QuizMediaKind, head: Uint8Array): boolean {
	const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
	const riff = ascii(0, 4) === 'RIFF' ? ascii(8, 12) : '';
	const matroska = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
	const mp4 = ascii(4, 8) === 'ftyp';
	const ogg = ascii(0, 4) === 'OggS';
	if (kind === 'image') {
		return (head[0] === 0x89 && ascii(1, 4) === 'PNG') || (head[0] === 0xff && head[1] === 0xd8) || ascii(0, 4) === 'GIF8' || riff === 'WEBP' || ascii(0, 2) === 'BM'
			|| /^(?:\u00ef\u00bb\u00bf)?\s*<(?:svg|\?xml|!--|!DOCTYPE svg)/i.test(ascii(0, head.length));
	}
	if (kind === 'video') {
		return mp4 || matroska || ogg || ['moov', 'mdat', 'wide', 'free'].includes(ascii(4, 8));
	}
	return riff === 'WAVE' || ascii(0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || ogg || ascii(0, 4) === 'fLaC' || mp4 || matroska;
}

// ---------------------------------------------------------------------------------------------------------------------
// Every other answer to the website
// ---------------------------------------------------------------------------------------------------------------------

export const QUIZ_HIDDEN_TEXT = 'Quiz questions and answers are shown in the Quiz card.';
const HIDDEN_KEYS = new Set(['quizQuestions', 'quizMaterialText', 'quizMaterialSources', 'quizInstructions', 'quizGenerate', 'quizPassword']);
/** Quiz settings written as JSON inside a text (also JSON in JSON, with its quotes escaped). */
const QUIZ_JSON = /\\*"quiz(?:Questions|MaterialText|MaterialSources|Instructions|Generate|LastResult|Password)\\*"\s*:/;
/** A piece of a question's JSON (a history diff may show a few lines of it only). */
const QUESTION_JSON = /\\*"(?:correct|accepted|exclude|pairs|extras|keyPoints|explanation|reference|transcript|salt|iterations)\\*"\s*:|\\*"left\\*"\s*:\s*(?:\[|\\*")[\s\S]{0,4000}?\\*"right\\*"\s*:\s*(?:\[|\\*")/;

/**
 * A copy of `value` without the questions, material and answers of any Quiz card: in objects, and in texts that hold
 * them as JSON. A text that cannot be taken apart is replaced whole. `pieces`: also hide texts with a piece of a
 * question (the change history, whose diffs are cut).
 */
export function stripQuizSecrets<T>(value: T, pieces = false): T {
	const walk = (v: unknown): unknown => {
		if (typeof v === 'string') {
			if (!QUIZ_JSON.test(v)) {
				return pieces && QUESTION_JSON.test(v) ? QUIZ_HIDDEN_TEXT : v;
			}
			try {
				const parsed: unknown = JSON.parse(v);
				if (parsed && typeof parsed === 'object') {
					return JSON.stringify(walk(parsed), null, v.includes('\n') ? 2 : undefined);
				}
			} catch { /* not JSON as a whole */ }
			return QUIZ_HIDDEN_TEXT;
		}
		if (Array.isArray(v)) {
			return v.map(walk);
		}
		if (!isRecord(v)) {
			return v;
		}
		const out: Json = {};
		for (const [k, x] of Object.entries(v)) {
			if (HIDDEN_KEYS.has(k)) {
				continue;
			}
			if (k === 'quizLastResult') {
				const r = typeof x === 'string' ? undefined : x;
				if (isRecord(r)) {
					out[k] = Object.fromEntries(['attempt', 'submittedAt', 'durationMs', 'score', 'maxScore', 'pending'].filter(n => typeof r[n] !== 'object' && r[n] !== undefined).map(n => [n, r[n]]));
				}
				continue;
			}
			out[k] = walk(x);
		}
		return out;
	};
	return walk(value) as T;
}
