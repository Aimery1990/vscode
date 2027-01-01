/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * Quiz component (CI-220): the question set, its checks, scoring, the card value and the AI prompts / parsing. Pure
 * functions only (no DOM, no services), shared by the ticket card, the template designer, the ticket run and tests.
 *
 * Everything a user or the AI can name is visible JSON on the card (quizQuestions, quizMaterialText, ...): no hidden
 * fields. Media are files under the ticket's attachments/ folder, named by their path relative to that folder
 * (e.g. "quiz/map.png", "lecture.mp3").
 */

import { IQuizAccess, IQuizPassword, normalizeQuizAccess, normalizeQuizAttemptsAllowed, normalizeQuizPassword, QuizAttemptsAllowed, quizAttemptLimit, quizShowsAnswers, quizTime } from './quizAccess.js';

export const QUIZ_COMPONENT_TYPE = 'quiz';
/** Folder (under the ticket's attachments/) where the card stores the media it adds. */
export const QUIZ_MEDIA_DIR = 'quiz';
/** Folder next to a template file that holds the template's quiz media (`<template id>.quiz-media/quiz/...`). */
export const QUIZ_TEMPLATE_MEDIA_SUFFIX = '.quiz-media';

export type QuizQuestionType = 'single' | 'multiple' | 'fill' | 'open' | 'order' | 'match';
export const QUIZ_QUESTION_TYPES: readonly QuizQuestionType[] = ['single', 'multiple', 'fill', 'open', 'order', 'match'];
export const QUIZ_TYPE_LABELS: Readonly<Record<QuizQuestionType, string>> = {
	single: 'One answer',
	multiple: 'Several answers',
	fill: 'Fill in the blanks',
	open: 'Written answer',
	order: 'Put in order',
	match: 'Matching'
};

export type QuizContentPart =
	| { readonly type: 'text'; readonly text: string }
	| { readonly type: 'image'; readonly file: string; readonly alt?: string }
	| { readonly type: 'audio'; readonly file: string; readonly transcript?: string; readonly start?: number; readonly end?: number }
	| { readonly type: 'video'; readonly file: string; readonly start?: number; readonly end?: number };
export type QuizContent = readonly QuizContentPart[];
export type QuizMediaKind = 'image' | 'audio' | 'video';

export interface IQuizOption { readonly id: string; readonly content: QuizContent; readonly correct?: boolean }
export interface IQuizBlank { readonly accepted: readonly string[] }
export interface IQuizOrderItem { readonly id: string; readonly content: QuizContent; readonly exclude?: boolean }
/** CI-303: one left item with the right item it belongs to. The right item is named by the pair's id too. */
export interface IQuizPair { readonly id: string; readonly left: QuizContent; readonly right: QuizContent }
/** CI-303: a right item that belongs to nothing. */
export interface IQuizExtra { readonly id: string; readonly content: QuizContent }
export interface IQuizSource { readonly material: string; readonly location?: string; readonly quote?: string }
export type QuizSourceCheck = 'ok' | 'quote-not-found' | 'answer-not-in-source' | 'material-not-found';
export interface IQuizGeneratedBy { readonly provider?: string; readonly model?: string; readonly at?: string }

export interface IQuizQuestion {
	readonly id: string;
	readonly type: QuizQuestionType;
	readonly stem: QuizContent;
	/** single / multiple */
	readonly options?: readonly IQuizOption[];
	/** fill: one per "___" in the stem text, in order */
	readonly blanks?: readonly IQuizBlank[];
	/** order: the correct order; items with exclude are distractors */
	readonly items?: readonly IQuizOrderItem[];
	/** match: what belongs together */
	readonly pairs?: readonly IQuizPair[];
	/** match: right items that belong to nothing */
	readonly extras?: readonly IQuizExtra[];
	/** open */
	readonly reference?: QuizContent;
	readonly keyPoints?: readonly string[];
	readonly explanation?: QuizContent;
	readonly points?: number;
	/** How often the learner may play each audio / video of this question (empty: no limit). */
	readonly playLimit?: number;
	readonly source?: IQuizSource;
	readonly check?: QuizSourceCheck;
	readonly generatedBy?: IQuizGeneratedBy;
}

export type QuizDifficulty = 'easy' | 'medium' | 'hard';
export interface IQuizGenerateSettings {
	readonly counts?: Partial<Record<QuizQuestionType, number>>;
	readonly difficulty?: QuizDifficulty;
	/** Empty: the language of the material. */
	readonly language?: string;
}

/** single: option id; multiple: option ids; fill: one text per blank; open: text; order: item ids in the learner's order;
 * match: for every pair in order the id of the right item its left item is connected to, '' for no line. */
export type QuizAnswer = string | readonly string[];

export interface IQuizQuestionResult {
	readonly id: string;
	readonly type: QuizQuestionType;
	readonly score: number;
	readonly max: number;
	/** Objective questions: fully right. Open questions: undefined until scored. */
	readonly correct?: boolean;
	/** An open question not scored yet. */
	readonly pending?: boolean;
	readonly feedback?: string;
	readonly scoredBy?: string;
}

export interface IQuizResult {
	readonly attempt: number;
	readonly startedAt: string;
	readonly submittedAt: string;
	readonly durationMs: number;
	readonly answers: Readonly<Record<string, QuizAnswer>>;
	readonly questions: readonly IQuizQuestionResult[];
	readonly score: number;
	readonly maxScore: number;
	/** Open questions not scored yet. */
	readonly pending: number;
	/** CI-302: submitted by itself at closing time. */
	readonly auto?: boolean;
}

/** The quiz settings of a template field or a ticket value. */
export interface IQuizConfig {
	quizQuestions?: IQuizQuestion[];
	quizMaterialText?: string;
	quizMaterialSources?: string[];
	quizGenerate?: IQuizGenerateSettings;
	quizGenerateOnRun?: boolean;
	/**
	 * CI-229: "Instructions for the AI" written by the author (e.g. "more scenario questions", "questions 3-5 about the
	 * contract clauses"). Sent with the material when the AI makes or regenerates questions; empty: not sent.
	 */
	quizInstructions?: string;
	/** CI-302: from when until when the quiz can be opened (not set: always). */
	quizAccess?: IQuizAccess;
	/** CI-302: the hash of the password; `null`: none on this ticket although its template has one. */
	quizPassword?: IQuizPassword | null;
	/** CI-305: "Show answers after submitting"; only `false` turns it off. */
	quizShowAnswers?: boolean;
	/** CI-307: "Attempts allowed", a whole number; `null`: no limit on this ticket although its template has one. */
	quizAttemptsAllowed?: QuizAttemptsAllowed;
	targetProvider?: string;
	targetModel?: string;
	targetCredentialId?: string;
}

/** What a ticket keeps for its Quiz card: its own settings (win over the template) and the learner's state. */
export interface IQuizTicketValue extends IQuizConfig {
	quizLastResult?: IQuizResult;
	quizAttempts?: number;
	/** CI-307: the stored `quizAttempts` when it is not a whole number (never stored under this name). */
	quizAttemptsUnreadable?: unknown;
	/** Plays used per question in the current attempt (for Play limit): { "<question id>": n }. */
	quizPlays?: Record<string, number>;
}

/** The learner's part of a ticket's value. */
export type QuizCardState = Pick<IQuizTicketValue, 'quizLastResult' | 'quizAttempts' | 'quizAttemptsUnreadable' | 'quizPlays'>;

export const QUIZ_CONFIG_KEYS: readonly (keyof IQuizConfig)[] = ['quizQuestions', 'quizMaterialText', 'quizMaterialSources', 'quizGenerate', 'quizGenerateOnRun', 'quizInstructions', 'quizAccess', 'quizPassword', 'quizShowAnswers', 'quizAttemptsAllowed', 'targetProvider', 'targetModel', 'targetCredentialId'];

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string {
	return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

function num(v: unknown): number | undefined {
	const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
	return Number.isFinite(n) ? n : undefined;
}

function round2(n: number): number {
	return Math.round(n * 100) / 100;
}

/** "2026-12-21 20:52:06" in local time (as the app's "Executed: ..." lines) of an ISO time; other text as it is. */
export function formatLocalTime(iso: string): string {
	const d = new Date(iso);
	if (!iso || isNaN(d.getTime())) {
		return iso;
	}
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** "1:05" for 65 seconds. */
export function formatSeconds(s: number): string {
	const t = Math.max(0, Math.round(s));
	return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

const MEDIA_EXT: Readonly<Record<QuizMediaKind, RegExp>> = {
	image: /\.(png|jpe?g|gif|webp|bmp|svg)$/i,
	audio: /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm)$/i,
	video: /\.(mp4|m4v|mov|webm|mkv|ogv)$/i
};

/** The media kind of a file name (webm counts as audio unless `preferVideo`). */
export function mediaKindOfFile(name: string, preferVideo = false): QuizMediaKind | undefined {
	if (MEDIA_EXT.image.test(name)) {
		return 'image';
	}
	if (preferVideo && MEDIA_EXT.video.test(name)) {
		return 'video';
	}
	if (MEDIA_EXT.audio.test(name)) {
		return 'audio';
	}
	return MEDIA_EXT.video.test(name) ? 'video' : undefined;
}

/** A media file name is relative to attachments/, without ".." or a leading "/". */
export function isSafeMediaFile(file: string): boolean {
	return !!file && !file.startsWith('/') && !file.includes('\\') && !file.split('/').some(p => p === '..' || p === '');
}

// ---------------------------------------------------------------------------------------------
// Content lists
// ---------------------------------------------------------------------------------------------

/** A content list from what was stored or written by the AI: a string is one text part; unknown parts are dropped. */
export function normalizeContent(raw: unknown, problems?: string[], where = 'content'): QuizContentPart[] {
	if (raw === undefined || raw === null || raw === '') {
		return [];
	}
	if (typeof raw === 'string' || typeof raw === 'number') {
		return [{ type: 'text', text: String(raw) }];
	}
	const list = Array.isArray(raw) ? raw : [raw];
	const out: QuizContentPart[] = [];
	list.forEach((p, i) => {
		if (typeof p === 'string') {
			if (p) {
				out.push({ type: 'text', text: p });
			}
			return;
		}
		if (!isRecord(p)) {
			problems?.push(`${where}[${i}]: not a content part`);
			return;
		}
		const type = str(p.type).toLowerCase();
		if (type === 'text') {
			out.push({ type: 'text', text: str(p.text) });
			return;
		}
		if (type === 'image' || type === 'audio' || type === 'video') {
			const file = str(p.file).trim();
			if (!isSafeMediaFile(file)) {
				problems?.push(`${where}[${i}]: ${type} needs "file", a file name under the ticket's attachments folder (e.g. "quiz/map.png")`);
				return;
			}
			if (type === 'image') {
				const alt = str(p.alt).trim();
				out.push({ type, file, ...(alt ? { alt } : {}) });
				return;
			}
			const start = num(p.start);
			const end = num(p.end);
			if (start !== undefined && end !== undefined && end <= start) {
				problems?.push(`${where}[${i}]: "end" (${end}) must be after "start" (${start})`);
			}
			const range = { ...(start !== undefined && start >= 0 ? { start } : {}), ...(end !== undefined && end > (start ?? 0) ? { end } : {}) };
			if (type === 'audio') {
				const transcript = str(p.transcript);
				out.push({ type, file, ...range, ...(transcript ? { transcript } : {}) });
			} else {
				out.push({ type, file, ...range });
			}
			return;
		}
		problems?.push(`${where}[${i}]: unknown part type "${type}" (use text, image, audio or video)`);
	});
	return out;
}

/** The text of a content list (media shown as "[image: x]"). */
export function contentText(content: QuizContent | undefined, withMedia = false): string {
	return (content ?? []).map(p => p.type === 'text' ? p.text : withMedia ? `[${p.type}: ${p.file}]` : '').filter(Boolean).join(' ').trim();
}

export function contentMedia(content: QuizContent | undefined): Exclude<QuizContentPart, { type: 'text' }>[] {
	return (content ?? []).filter((p): p is Exclude<QuizContentPart, { type: 'text' }> => p.type !== 'text');
}

export function isContentEmpty(content: QuizContent | undefined): boolean {
	return !(content ?? []).some(p => p.type !== 'text' || p.text.trim() !== '');
}

/** Every content list of a question (stem, options, items, pairs, reference, explanation). */
export function questionContents(q: IQuizQuestion): QuizContent[] {
	return [q.stem, ...(q.options ?? []).map(o => o.content), ...(q.items ?? []).map(i => i.content), ...(q.pairs ?? []).flatMap(p => [p.left, p.right]), ...(q.extras ?? []).map(x => x.content), q.reference ?? [], q.explanation ?? []];
}

/** All media file names a question set refers to, each once. */
export function quizMediaFiles(questions: readonly IQuizQuestion[] | undefined): string[] {
	const files = new Set<string>();
	for (const q of questions ?? []) {
		for (const c of questionContents(q)) {
			for (const m of contentMedia(c)) {
				files.add(m.file);
			}
		}
	}
	return [...files];
}

// ---------------------------------------------------------------------------------------------
// Questions: normalize and check
// ---------------------------------------------------------------------------------------------

const BLANK_RE = /_{3,}/g;

/** The number of blanks ("___", three or more underscores) in the stem text. */
export function countBlanks(stem: QuizContent | undefined): number {
	return (contentText(stem).match(BLANK_RE) ?? []).length;
}

/** Equal for contents that look the same to a learner. */
function contentKey(content: QuizContent): string {
	return JSON.stringify(content.map(p => p.type === 'text' ? normalizeAnswerText(p.text) : [p.type, p.file, p.type === 'image' ? '' : `${p.start ?? ''}-${p.end ?? ''}`]));
}

function idOf(raw: unknown, fallback: string): string {
	const s = str(raw).trim();
	return s || fallback;
}

/**
 * A question from stored / AI-written data, with its problems in plain words. `index` names the question in the
 * messages ("Question 3"). Returns no question when it cannot be used at all.
 */
export function normalizeQuestion(raw: unknown, index: number): { question?: IQuizQuestion; problems: string[] } {
	const where = `Question ${index + 1}`;
	const problems: string[] = [];
	if (!isRecord(raw)) {
		return { problems: [`${where}: not an object`] };
	}
	const type = str(raw.type).trim().toLowerCase() as QuizQuestionType;
	if (!QUIZ_QUESTION_TYPES.includes(type)) {
		return { problems: [`${where}: "type" must be one of ${QUIZ_QUESTION_TYPES.join(', ')} (got "${str(raw.type)}")`] };
	}
	const stem = normalizeContent(raw.stem ?? raw.question, problems, `${where} stem`);
	if (isContentEmpty(stem)) {
		problems.push(`${where}: the stem (question text) is empty`);
	}
	const points = num(raw.points);
	const playLimit = num(raw.playLimit);
	const base: { -readonly [K in keyof IQuizQuestion]: IQuizQuestion[K] } = {
		id: idOf(raw.id, `q${index + 1}`),
		type,
		stem,
		...(points !== undefined && points > 0 ? { points } : {}),
		...(playLimit !== undefined && playLimit >= 1 ? { playLimit: Math.floor(playLimit) } : {})
	};
	const explanation = normalizeContent(raw.explanation, problems, `${where} explanation`);
	if (!isContentEmpty(explanation)) {
		base.explanation = explanation;
	}
	if (isRecord(raw.source)) {
		const material = str(raw.source.material).trim();
		if (material) {
			const location = str(raw.source.location).trim();
			const quote = str(raw.source.quote).trim();
			base.source = { material, ...(location ? { location } : {}), ...(quote ? { quote } : {}) };
		}
	}
	const check = str(raw.check);
	if (check === 'ok' || check === 'quote-not-found' || check === 'answer-not-in-source' || check === 'material-not-found') {
		base.check = check;
	}
	if (isRecord(raw.generatedBy)) {
		base.generatedBy = { provider: str(raw.generatedBy.provider) || undefined, model: str(raw.generatedBy.model) || undefined, at: str(raw.generatedBy.at) || undefined };
	}

	if (type === 'single' || type === 'multiple') {
		const rawOptions = Array.isArray(raw.options) ? raw.options : [];
		const options: IQuizOption[] = rawOptions.map((o, i) => {
			const rec: Record<string, unknown> = isRecord(o) ? o : { content: o };
			return { id: idOf(rec.id, String.fromCharCode(97 + i)), content: normalizeContent(rec.content ?? rec.text, problems, `${where} option ${i + 1}`), ...(rec.correct === true ? { correct: true } : {}) };
		});
		if (options.length < 2) {
			problems.push(`${where}: needs at least 2 options`);
		}
		if (options.some(o => isContentEmpty(o.content))) {
			problems.push(`${where}: an option is empty`);
		}
		const nCorrect = options.filter(o => o.correct).length;
		if (type === 'single' && nCorrect !== 1) {
			problems.push(`${where}: a one-answer question needs exactly 1 correct option (has ${nCorrect})`);
		}
		if (type === 'multiple' && nCorrect < 1) {
			problems.push(`${where}: a several-answers question needs at least 1 correct option`);
		}
		if (new Set(options.map(o => o.id)).size !== options.length) {
			problems.push(`${where}: option ids must be different`);
		}
		base.options = options;
	} else if (type === 'fill') {
		const rawBlanks = Array.isArray(raw.blanks) ? raw.blanks : [];
		const blanks: IQuizBlank[] = rawBlanks.map(b => {
			const accepted = isRecord(b) ? b.accepted ?? b.answers ?? b.answer : b;
			return { accepted: (Array.isArray(accepted) ? accepted : [accepted]).map(str).map(s => s.trim()).filter(Boolean) };
		});
		const n = countBlanks(stem);
		if (n === 0) {
			problems.push(`${where}: mark each blank in the stem with ___ (three underscores)`);
		} else if (n !== blanks.length) {
			problems.push(`${where}: the stem has ${n} blank(s) (___) but ${blanks.length} answer list(s) in "blanks"`);
		}
		if (blanks.some(b => b.accepted.length === 0)) {
			problems.push(`${where}: every blank needs at least one accepted answer`);
		}
		base.blanks = blanks;
	} else if (type === 'order') {
		const rawItems = Array.isArray(raw.items) ? raw.items : [];
		const items: IQuizOrderItem[] = rawItems.map((it, i) => {
			const rec: Record<string, unknown> = isRecord(it) ? it : { content: it };
			return { id: idOf(rec.id, `i${i + 1}`), content: normalizeContent(rec.content ?? rec.text, problems, `${where} item ${i + 1}`), ...(rec.exclude === true ? { exclude: true } : {}) };
		});
		if (items.filter(i => !i.exclude).length < 2) {
			problems.push(`${where}: needs at least 2 items to put in order`);
		}
		if (items.some(i => isContentEmpty(i.content))) {
			problems.push(`${where}: an item is empty`);
		}
		if (new Set(items.map(i => i.id)).size !== items.length) {
			problems.push(`${where}: item ids must be different`);
		}
		base.items = items;
	} else if (type === 'match') {
		const pairs: IQuizPair[] = (Array.isArray(raw.pairs) ? raw.pairs : []).map((p, i) => {
			const rec: Record<string, unknown> = isRecord(p) ? p : Array.isArray(p) ? { left: p[0], right: p[1] } : {};
			return { id: idOf(rec.id, `p${i + 1}`), left: normalizeContent(rec.left, problems, `${where} pair ${i + 1} left`), right: normalizeContent(rec.right, problems, `${where} pair ${i + 1} right`) };
		});
		const extras: IQuizExtra[] = (Array.isArray(raw.extras) ? raw.extras : []).map((x, i) => {
			const rec: Record<string, unknown> = isRecord(x) && x.type === undefined ? x : { content: x };
			return { id: idOf(rec.id, `x${i + 1}`), content: normalizeContent(rec.content ?? rec.right ?? rec.text, problems, `${where} wrong item ${i + 1}`) };
		});
		if (pairs.length < 2) {
			problems.push(`${where}: a matching question needs at least 2 pairs`);
		}
		if (pairs.some(p => isContentEmpty(p.left) || isContentEmpty(p.right))) {
			problems.push(`${where}: a pair needs a left and a right side`);
		}
		if (extras.some(x => isContentEmpty(x.content))) {
			problems.push(`${where}: a wrong item is empty`);
		}
		if (new Set([...pairs, ...extras].map(x => x.id)).size !== pairs.length + extras.length) {
			problems.push(`${where}: the ids of pairs and wrong items must be different`);
		}
		// two that look the same: nobody could tell which one is meant
		const twice = (list: readonly QuizContent[]) => { const seen = list.filter(c => !isContentEmpty(c)).map(contentKey); return new Set(seen).size !== seen.length; };
		if (twice(pairs.map(p => p.left))) {
			problems.push(`${where}: two left items are the same`);
		}
		if (twice([...pairs.map(p => p.right), ...extras.map(x => x.content)])) {
			problems.push(`${where}: two right items are the same (also "extras"), so it is not clear which one is right`);
		}
		base.pairs = pairs;
		if (extras.length) {
			base.extras = extras;
		}
	} else {
		const reference = normalizeContent(raw.reference ?? raw.answer, problems, `${where} reference`);
		if (!isContentEmpty(reference)) {
			base.reference = reference;
		}
		const keyPoints = (Array.isArray(raw.keyPoints) ? raw.keyPoints : []).map(str).map(s => s.trim()).filter(Boolean);
		if (keyPoints.length) {
			base.keyPoints = keyPoints;
		}
		if (!base.reference && !keyPoints.length) {
			problems.push(`${where}: a written-answer question needs a reference answer or key points`);
		}
	}
	return { question: base, problems };
}

/** A question set with all problems; duplicate ids get a suffix. */
export function normalizeQuestions(raw: unknown): { questions: IQuizQuestion[]; problems: string[] } {
	const list = Array.isArray(raw) ? raw : [];
	const problems: string[] = [];
	const questions: IQuizQuestion[] = [];
	const ids = new Set<string>();
	list.forEach((r, i) => {
		const res = normalizeQuestion(r, i);
		problems.push(...res.problems);
		if (res.question) {
			let id = res.question.id;
			for (let n = 2; ids.has(id); n++) {
				id = `${res.question.id}_${n}`;
			}
			ids.add(id);
			questions.push(id === res.question.id ? res.question : { ...res.question, id });
		}
	});
	return { questions, problems };
}

/** The settings problems for validateComponentConfig (only what was given). */
export function quizConfigProblems(config: Readonly<Record<string, unknown>>): { prop: string; message: string }[] {
	const out: { prop: string; message: string }[] = [];
	if (config.quizQuestions !== undefined) {
		let raw = config.quizQuestions;
		if (typeof raw === 'string') {
			try { raw = JSON.parse(raw); } catch { out.push({ prop: 'quizQuestions', message: 'must be a list of questions (JSON)' }); return out; }
		}
		if (!Array.isArray(raw)) {
			out.push({ prop: 'quizQuestions', message: 'must be a list of questions' });
		} else {
			const { problems } = normalizeQuestions(raw);
			if (problems.length) {
				out.push({ prop: 'quizQuestions', message: problems.slice(0, 6).join('; ') });
			}
		}
	}
	if (config.quizInstructions !== undefined && typeof config.quizInstructions !== 'string') {
		out.push({ prop: 'quizInstructions', message: 'must be text (the instructions for the AI, e.g. "Make 3 of the questions about the contract clauses")' });
	}
	if (config.quizAccess !== undefined && config.quizAccess !== null) {
		const a = parseMaybeJson(config.quizAccess);
		if (!isRecord(a)) {
			out.push({ prop: 'quizAccess', message: 'must be an object: {from?, until?}, each a date and time like "2026-12-28T15:00:00-05:00"' });
		} else {
			const extra = Object.keys(a).filter(k => k !== 'from' && k !== 'until');
			if (extra.length) {
				out.push({ prop: 'quizAccess', message: `takes only from and until (got ${extra.join(', ')}). A password is set by a person on the card` });
			}
			const bad = ['from', 'until'].filter(k => a[k] !== undefined && a[k] !== null && a[k] !== '' && quizTime(str(a[k])) === undefined);
			if (bad.length) {
				out.push({ prop: 'quizAccess', message: `${bad.join(' and ')} must be a date and time like "2026-12-28T15:00:00-05:00" (without the last part: this computer's time)` });
			} else if (a.from && a.until && quizTime(str(a.until))! <= quizTime(str(a.from))!) {
				out.push({ prop: 'quizAccess', message: 'until must be after from' });
			}
		}
	}
	if (config.quizAttemptsAllowed !== undefined && config.quizAttemptsAllowed !== null && quizAttemptLimit(normalizeQuizAttemptsAllowed(config.quizAttemptsAllowed)) === undefined) {
		out.push({ prop: 'quizAttemptsAllowed', message: 'must be a whole number, 1 or more (null: no limit)' });
	}
	if (config.quizGenerate !== undefined) {
		const g = config.quizGenerate;
		if (!isRecord(g)) {
			out.push({ prop: 'quizGenerate', message: 'must be an object: {counts: {single, multiple, fill, open, order}, difficulty, language}' });
		} else {
			if (g.counts !== undefined && (!isRecord(g.counts) || Object.keys(g.counts).some(k => !QUIZ_QUESTION_TYPES.includes(k as QuizQuestionType)))) {
				out.push({ prop: 'quizGenerate', message: `counts takes the question types ${QUIZ_QUESTION_TYPES.join(', ')} with a number each` });
			}
			if (g.difficulty !== undefined && !['easy', 'medium', 'hard'].includes(str(g.difficulty))) {
				out.push({ prop: 'quizGenerate', message: 'difficulty is easy, medium or hard' });
			}
		}
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Card value (template settings + the ticket's own)
// ---------------------------------------------------------------------------------------------

function parseMaybeJson(v: unknown): unknown {
	if (typeof v !== 'string') {
		return v;
	}
	const t = v.trim();
	if (!t.startsWith('{') && !t.startsWith('[')) {
		return v;
	}
	try { return JSON.parse(t); } catch { return v; }
}

function normalizeGenerate(raw: unknown): IQuizGenerateSettings | undefined {
	const g = parseMaybeJson(raw);
	if (!isRecord(g)) {
		return undefined;
	}
	const counts: Partial<Record<QuizQuestionType, number>> = {};
	if (isRecord(g.counts)) {
		for (const t of QUIZ_QUESTION_TYPES) {
			const n = num(g.counts[t]);
			if (n !== undefined && n >= 0) {
				counts[t] = Math.min(50, Math.floor(n));
			}
		}
	}
	const difficulty = str(g.difficulty);
	const language = str(g.language).trim();
	return { counts, ...(difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard' ? { difficulty } : {}), ...(language ? { language } : {}) };
}

/** The quiz settings of a template field (or any object with the same keys). */
export function pickQuizConfig(field: unknown): IQuizConfig {
	if (!isRecord(field)) {
		return {};
	}
	const out: IQuizConfig = {};
	const q = parseMaybeJson(field.quizQuestions);
	if (Array.isArray(q)) {
		out.quizQuestions = normalizeQuestions(q).questions;
	}
	if (typeof field.quizMaterialText === 'string') {
		out.quizMaterialText = field.quizMaterialText;
	}
	const sources = parseMaybeJson(field.quizMaterialSources);
	if (Array.isArray(sources)) {
		out.quizMaterialSources = sources.map(str).filter(Boolean);
	}
	const gen = normalizeGenerate(field.quizGenerate);
	if (gen) {
		out.quizGenerate = gen;
	}
	if (typeof field.quizGenerateOnRun === 'boolean') {
		out.quizGenerateOnRun = field.quizGenerateOnRun;
	}
	if (typeof field.quizInstructions === 'string') {
		out.quizInstructions = field.quizInstructions;
	}
	const access = normalizeQuizAccess(field.quizAccess);
	if (access) {
		out.quizAccess = access;
	}
	const password = normalizeQuizPassword(field.quizPassword);
	if (password !== undefined) {
		out.quizPassword = password;
	}
	if (typeof field.quizShowAnswers === 'boolean') {
		out.quizShowAnswers = field.quizShowAnswers;
	}
	const allowed = normalizeQuizAttemptsAllowed(field.quizAttemptsAllowed);
	if (allowed !== undefined) {
		out.quizAttemptsAllowed = allowed;
	}
	for (const k of ['targetProvider', 'targetModel', 'targetCredentialId'] as const) {
		const v = str(field[k]).trim();
		if (v) {
			out[k] = v;
		}
	}
	return out;
}

function normalizeResult(raw: unknown): IQuizResult | undefined {
	if (!isRecord(raw) || !Array.isArray(raw.questions)) {
		return undefined;
	}
	const questions: IQuizQuestionResult[] = raw.questions.filter(isRecord).map(q => ({
		id: str(q.id), type: (QUIZ_QUESTION_TYPES.includes(str(q.type) as QuizQuestionType) ? str(q.type) : 'single') as QuizQuestionType,
		score: num(q.score) ?? 0, max: num(q.max) ?? 0,
		...(typeof q.correct === 'boolean' ? { correct: q.correct } : {}),
		...(q.pending === true ? { pending: true } : {}),
		...(str(q.feedback) ? { feedback: str(q.feedback) } : {}),
		...(str(q.scoredBy) ? { scoredBy: str(q.scoredBy) } : {})
	}));
	const answers: Record<string, QuizAnswer> = {};
	if (isRecord(raw.answers)) {
		for (const [k, v] of Object.entries(raw.answers)) {
			answers[k] = Array.isArray(v) ? v.map(str) : str(v);
		}
	}
	return {
		attempt: num(raw.attempt) ?? 1, startedAt: str(raw.startedAt), submittedAt: str(raw.submittedAt), durationMs: num(raw.durationMs) ?? 0,
		answers, questions, score: num(raw.score) ?? 0, maxScore: num(raw.maxScore) ?? 0, pending: num(raw.pending) ?? 0,
		...(raw.auto === true ? { auto: true } : {})
	};
}

/** The ticket's own value of a Quiz card (JSON text or object), or undefined. */
export function normalizeQuizTicketValue(raw: unknown): IQuizTicketValue | undefined {
	const v = parseMaybeJson(raw);
	if (!isRecord(v)) {
		return undefined;
	}
	const out: IQuizTicketValue = pickQuizConfig(v);
	const last = normalizeResult(v.quizLastResult);
	if (last) {
		out.quizLastResult = last;
	}
	const attempts = num(v.quizAttempts);
	if (attempts !== undefined) {
		out.quizAttempts = attempts;
	}
	if (v.quizAttempts !== undefined && !(attempts !== undefined && Number.isSafeInteger(attempts) && attempts >= 0)) {
		out.quizAttemptsUnreadable = v.quizAttempts;
	}
	if (isRecord(v.quizPlays)) {
		const plays: Record<string, number> = {};
		for (const [k, n] of Object.entries(v.quizPlays)) {
			const c = num(n);
			if (c !== undefined) {
				plays[k] = c;
			}
		}
		out.quizPlays = plays;
	}
	return out;
}

/** The settings used: the ticket's own value of each setting wins over the template's. */
export function effectiveQuizConfig(template: IQuizConfig, ticket: IQuizConfig | undefined): IQuizConfig {
	const out: IQuizConfig = { ...template };
	for (const k of QUIZ_CONFIG_KEYS) {
		const v = ticket?.[k];
		if (v !== undefined) {
			(out as Record<string, unknown>)[k] = v;
		}
	}
	return out;
}

/** What the ticket keeps of `next` settings: only what differs from the template, plus the learner's state. */
export function quizOwnSettings(template: IQuizConfig, next: IQuizConfig, state?: QuizCardState): IQuizTicketValue {
	const own: IQuizTicketValue = {};
	for (const k of QUIZ_CONFIG_KEYS) {
		const v = next[k];
		if (v !== undefined && JSON.stringify(v) !== JSON.stringify(template[k])) {
			(own as Record<string, unknown>)[k] = v;
		}
	}
	if (state?.quizLastResult) {
		own.quizLastResult = state.quizLastResult;
	}
	if (state?.quizAttempts) {
		own.quizAttempts = state.quizAttempts;
	}
	if (state?.quizAttemptsUnreadable !== undefined) {
		// (it stays until the attempts are reset or counted anew)
		(own as Record<string, unknown>).quizAttempts = state.quizAttemptsUnreadable;
	}
	if (state?.quizPlays && Object.keys(state.quizPlays).length) {
		own.quizPlays = state.quizPlays;
	}
	return own;
}

/**
 * CI-307: a whole card value an AI tool writes in place of `stored`. What the card counts (attempts, last result, plays) and
 * the password are not the tool's: they stay as they are. On a template ticket the times, "Show answers after submitting"
 * and "Attempts allowed" stay too when the tool leaves them out (on a Freestyle ticket they are in its structure).
 */
export function quizValueWrittenByTool(stored: unknown, written: Readonly<Record<string, unknown>>, freestyle: boolean): Record<string, unknown> {
	const parsed = parseMaybeJson(stored);
	const old = isRecord(parsed) ? parsed : {};
	const out = { ...written };
	for (const k of ['quizAttempts', 'quizLastResult', 'quizPlays', 'quizPassword']) {
		delete out[k];
		if (old[k] !== undefined && !(freestyle && k === 'quizPassword')) {
			out[k] = old[k];
		}
	}
	for (const k of freestyle ? [] : ['quizAccess', 'quizShowAnswers', 'quizAttemptsAllowed']) {
		if (out[k] === undefined && old[k] !== undefined) {
			out[k] = old[k];
		}
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------------------------

/** Text compare of fill answers: case, full / half width and spaces do not matter. */
export function normalizeAnswerText(s: string): string {
	return s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\u3002.,\uFF0C!\uFF01?\uFF1F;\uFF1B:\uFF1A]+$/u, '').trim();
}

export function questionPoints(q: IQuizQuestion): number {
	return q.points && q.points > 0 ? q.points : 1;
}

/** Fill in the blanks: whether each blank has one of its accepted answers. */
export function rightBlanks(q: IQuizQuestion, answer: QuizAnswer | undefined): boolean[] {
	const given = asList(answer);
	return (q.blanks ?? []).map((b, i) => {
		const a = normalizeAnswerText(given[i] ?? '');
		return !!a && b.accepted.some(acc => normalizeAnswerText(acc) === a);
	});
}

/** Length of the longest common subsequence of two id lists. */
export function lcsLength(a: readonly string[], b: readonly string[]): number {
	const dp: number[] = new Array(b.length + 1).fill(0);
	for (let i = 1; i <= a.length; i++) {
		let prev = 0;
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j];
			dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
			prev = tmp;
		}
	}
	return dp[b.length];
}

function asList(a: QuizAnswer | undefined): string[] {
	return a === undefined ? [] : typeof a === 'string' ? (a ? [a] : []) : [...a];
}

/** Scores one answer. Open questions come back pending (score 0) unless `open` carries an AI score. */
export function scoreQuestion(q: IQuizQuestion, answer: QuizAnswer | undefined, open?: { score: number; feedback?: string; scoredBy?: string }): IQuizQuestionResult {
	const max = questionPoints(q);
	const done = (fraction: number): IQuizQuestionResult => {
		const f = Math.max(0, Math.min(1, fraction));
		return { id: q.id, type: q.type, score: round2(f * max), max, correct: f >= 1 };
	};
	switch (q.type) {
		case 'single': {
			const right = (q.options ?? []).find(o => o.correct)?.id;
			return done(typeof answer === 'string' && answer === right ? 1 : 0);
		}
		case 'multiple': {
			const chosen = new Set(asList(answer));
			const correct = (q.options ?? []).filter(o => o.correct).map(o => o.id);
			if (!correct.length) {
				return done(0);
			}
			const good = correct.filter(id => chosen.has(id)).length;
			const bad = [...chosen].filter(id => !correct.includes(id)).length;
			return done(bad === 0 && good === correct.length ? 1 : (good - bad) / correct.length);
		}
		case 'fill': {
			const blanks = rightBlanks(q, answer);
			return done(blanks.length ? blanks.filter(b => b).length / blanks.length : 0);
		}
		case 'order': {
			const correct = (q.items ?? []).filter(i => !i.exclude).map(i => i.id);
			const distractors = new Set((q.items ?? []).filter(i => i.exclude).map(i => i.id));
			const given = asList(answer);
			if (!correct.length) {
				return done(0);
			}
			if (given.length === correct.length && given.every((id, i) => id === correct[i])) {
				return done(1);
			}
			const wrongIn = given.filter(id => distractors.has(id)).length;
			// partial credit: the longest run in the right order, minus each distractor put in
			return done((lcsLength(given.filter(id => !distractors.has(id)), correct) - wrongIn) / correct.length);
		}
		case 'match': {
			const pairs = q.pairs ?? [];
			const given = asList(answer);
			// (one right item counts for one left item only)
			const right = pairs.filter((p, i) => given[i] === p.id && given.indexOf(p.id) === i).length;
			return done(pairs.length ? right / pairs.length : 0);
		}
		case 'open': {
			if (open) {
				const s = Math.max(0, Math.min(max, open.score));
				return { id: q.id, type: q.type, score: round2(s), max, correct: s >= max, ...(open.feedback ? { feedback: open.feedback } : {}), ...(open.scoredBy ? { scoredBy: open.scoredBy } : {}) };
			}
			return { id: q.id, type: q.type, score: 0, max, pending: true };
		}
	}
}

/** Totals of a result from its per-question rows. */
export function withTotals<T extends { questions: readonly IQuizQuestionResult[] }>(r: T): T & { score: number; maxScore: number; pending: number } {
	return { ...r, score: round2(r.questions.reduce((s, q) => s + q.score, 0)), maxScore: round2(r.questions.reduce((s, q) => s + q.max, 0)), pending: r.questions.filter(q => q.pending).length };
}

/** Scores a submitted attempt. */
export function scoreQuiz(questions: readonly IQuizQuestion[], answers: Readonly<Record<string, QuizAnswer>>, meta: { attempt: number; startedAt: number; submittedAt: number; auto?: boolean }): IQuizResult {
	return withTotals({
		attempt: meta.attempt,
		startedAt: new Date(meta.startedAt).toISOString(),
		submittedAt: new Date(meta.submittedAt).toISOString(),
		durationMs: Math.max(0, meta.submittedAt - meta.startedAt),
		answers: { ...answers },
		questions: questions.map(q => scoreQuestion(q, answers[q.id])),
		score: 0, maxScore: 0, pending: 0,
		...(meta.auto ? { auto: true } : {})
	});
}

/** The result with one open question scored (by the AI). */
export function applyOpenScore(result: IQuizResult, q: IQuizQuestion, open: { score: number; feedback?: string; scoredBy?: string }): IQuizResult {
	return withTotals({ ...result, questions: result.questions.map(r => r.id === q.id ? scoreQuestion(q, result.answers[q.id], open) : r) });
}

/** "Score 7.5 / 10 (attempt 2, 3:05)" plus " - 1 written answer not scored yet". */
export function describeQuizResult(r: IQuizResult | undefined): string {
	if (!r) {
		return 'Not taken yet.';
	}
	const pend = r.pending ? ` - ${r.pending} written answer${r.pending === 1 ? '' : 's'} not scored yet` : '';
	return `Score ${r.score} / ${r.maxScore} (attempt ${r.attempt}, ${formatSeconds(r.durationMs / 1000)})${pend}`;
}

// ---------------- the folded card (UI-213) ----------------

export interface IQuizTypeGroup {
	readonly type: QuizQuestionType;
	/** The questions of this type with their place in the whole quiz (their number is index + 1). */
	readonly entries: readonly { readonly q: IQuizQuestion; readonly index: number }[];
}

/** The questions by type; the types in the order they first appear, the questions keep their numbers. */
export function quizTypeGroups(questions: readonly IQuizQuestion[]): IQuizTypeGroup[] {
	const groups = new Map<QuizQuestionType, { q: IQuizQuestion; index: number }[]>();
	questions.forEach((q, index) => {
		const list = groups.get(q.type);
		if (list) { list.push({ q, index }); } else { groups.set(q.type, [{ q, index }]); }
	});
	return [...groups].map(([type, entries]) => ({ type, entries }));
}

/** The learner gave an answer (fill in the blanks: every blank has text; matching: every left item has a line). */
export function isQuizAnswered(q: IQuizQuestion, answer: QuizAnswer | undefined): boolean {
	if (typeof answer === 'string') {
		return !!answer.trim();
	}
	if (!answer?.length) {
		return false;
	}
	const places = q.type === 'fill' ? q.blanks?.length ?? 0 : q.type === 'match' ? q.pairs?.length ?? 0 : undefined;
	return places === undefined || (answer.length >= places && Array.from(answer).every(a => !!a?.trim()));
}

/** Something was answered at all, also a half filled question. */
export function hasQuizAnswers(questions: readonly IQuizQuestion[], answers: Readonly<Record<string, QuizAnswer>>): boolean {
	return questions.some(q => { const a = answers[q.id]; return typeof a === 'string' ? !!a.trim() : !!a?.some(x => x?.trim()); });
}

/** CI-305: a result without anything that tells which answers were right: what a learner sees who may not see them. */
export function quizTotals(r: IQuizResult): Pick<IQuizResult, 'attempt' | 'submittedAt' | 'durationMs' | 'score' | 'maxScore' | 'pending'> {
	return { attempt: r.attempt, submittedAt: r.submittedAt, durationMs: r.durationMs, score: r.score, maxScore: r.maxScore, pending: r.pending };
}

/** A question as one line of text; a question with media only names its files. */
export function quizStemLine(content: QuizContent | undefined): string {
	return (contentText(content) || contentText(content, true)).replace(/\s+/g, ' ').trim() || 'No text yet';
}

/**
 * What the card publishes in a run: the last result with its sentence, or the question count. The scores of the single
 * questions are left out when the learner may not see the answers (CI-305).
 */
export function quizMainOutput(config: IQuizConfig, value: IQuizTicketValue | undefined): Record<string, unknown> {
	const r = value?.quizLastResult;
	return {
		summary: r ? describeQuizResult(r) : `${(config.quizQuestions ?? []).length} question(s), not taken yet.`,
		questions: (config.quizQuestions ?? []).length,
		...(r ? { score: r.score, maxScore: r.maxScore, attempt: r.attempt, durationMs: r.durationMs, pending: r.pending, submittedAt: r.submittedAt, ...(quizShowsAnswers(config) ? { results: r.questions } : {}) } : {})
	};
}

/** A stable order for showing options / order items to a learner (same every time for the same question). */
export function shuffledFor<T>(seed: string, list: readonly T[]): T[] {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
	}
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		h = Math.imul(h ^ (h >>> 15), 2246822507) ^ i;
		const j = Math.abs(h) % (i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

/** CI-303: the right items of a matching question as a learner sees them; never all of them next to their left item. */
export function matchRightItems(q: IQuizQuestion): IQuizExtra[] {
	const pairs = q.pairs ?? [];
	const out = shuffledFor(q.id, [...pairs.map(p => ({ id: p.id, content: p.right })), ...(q.extras ?? [])]);
	return out.length > 1 && pairs.every((p, i) => out[i].id === p.id) ? [...out.slice(1), out[0]] : out;
}

/** CI-303: the answer after connecting left item `left` to `rightId` ('' takes its line away). One right item has one line. */
export function matchConnect(answer: readonly string[], left: number, rightId: string, count: number): string[] {
	return Array.from({ length: count }, (_, i) => i === left ? rightId : answer[i] && answer[i] !== rightId ? answer[i] : '');
}

// ---------------------------------------------------------------------------------------------
// Material: chunks and batches
// ---------------------------------------------------------------------------------------------

export interface IQuizMaterialSection {
	/** "page 2", "0:30-1:00", "section 3" ... */
	readonly location: string;
	readonly text: string;
}

export interface IQuizMaterialDoc {
	/** The visible material name (a file name relative to attachments/, a card title, or "Pasted text"). */
	readonly name: string;
	readonly sections: readonly IQuizMaterialSection[];
	/** Media the AI may use as stimulus: images (e.g. PDF page images) and audio / video clips with their file name. */
	readonly media?: readonly { readonly file: string; readonly kind: QuizMediaKind; readonly note?: string }[];
}

export interface IQuizChunk {
	readonly material: string;
	readonly location: string;
	readonly text: string;
}

export const QUIZ_CHUNK_CHARS = 6000;
export const QUIZ_BATCH_CHARS = 12000;

/** Cuts the sections of a material into chunks of at most `maxChars`, at paragraph or sentence ends when possible. */
export function chunkMaterial(doc: IQuizMaterialDoc, maxChars = QUIZ_CHUNK_CHARS): IQuizChunk[] {
	const out: IQuizChunk[] = [];
	for (const s of doc.sections) {
		const text = s.text.replace(/\r\n/g, '\n').trim();
		if (!text) {
			continue;
		}
		if (text.length <= maxChars) {
			out.push({ material: doc.name, location: s.location, text });
			continue;
		}
		let rest = text;
		let part = 1;
		while (rest.length) {
			let cut = rest.length <= maxChars ? rest.length : rest.lastIndexOf('\n\n', maxChars);
			if (cut < maxChars / 2) {
				const sentence = Math.max(rest.lastIndexOf('. ', maxChars), rest.lastIndexOf('\u3002', maxChars), rest.lastIndexOf('\n', maxChars));
				cut = sentence >= maxChars / 2 ? sentence + 1 : Math.min(maxChars, rest.length);
			}
			out.push({ material: doc.name, location: `${s.location}${s.location ? ', ' : ''}part ${part++}`, text: rest.slice(0, cut).trim() });
			rest = rest.slice(cut).trim();
		}
	}
	return out;
}

/** Groups chunks into model calls of at most `maxChars` each (a chunk is never split here). */
export function batchChunks(chunks: readonly IQuizChunk[], maxChars = QUIZ_BATCH_CHARS): IQuizChunk[][] {
	const batches: IQuizChunk[][] = [];
	let cur: IQuizChunk[] = [];
	let size = 0;
	for (const c of chunks) {
		if (cur.length && size + c.text.length > maxChars) {
			batches.push(cur);
			cur = [];
			size = 0;
		}
		cur.push(c);
		size += c.text.length;
	}
	if (cur.length) {
		batches.push(cur);
	}
	return batches;
}

/** Shares the wanted counts per type over the batches, by their text size (every count is given out exactly). */
export function distributeCounts(counts: Partial<Record<QuizQuestionType, number>>, batchSizes: readonly number[]): Partial<Record<QuizQuestionType, number>>[] {
	const out: Partial<Record<QuizQuestionType, number>>[] = batchSizes.map(() => ({}));
	const total = batchSizes.reduce((a, b) => a + b, 0) || 1;
	let turn = 0;
	for (const t of QUIZ_QUESTION_TYPES) {
		const n = Math.max(0, Math.floor(counts[t] ?? 0));
		const shares = batchSizes.map(s => n * s / total);
		const given = shares.map(Math.floor);
		let left = n - given.reduce((a, b) => a + b, 0);
		const order = shares.map((s, i) => ({ i, frac: s - Math.floor(s) })).sort((a, b) => b.frac - a.frac || ((a.i - turn + batchSizes.length) % batchSizes.length) - ((b.i - turn + batchSizes.length) % batchSizes.length));
		for (const o of order) {
			if (left <= 0) {
				break;
			}
			given[o.i]++;
			left--;
		}
		given.forEach((g, i) => { if (g > 0) { out[i][t] = g; } });
		turn++;
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// AI: prompts and parsing
// ---------------------------------------------------------------------------------------------

export const QUIZ_GENERATE_SYSTEM = [
	'You write practice questions from study material. Answer with ONE JSON object and nothing else: {"questions": [...]}.',
	'Every question: {"type", "stem", "explanation", "points": 1, "source": {"material", "location", "quote"}}.',
	'"quote" is a short exact sentence copied from the material that contains or proves the answer; "material" and "location" are the names given in the material headers.',
	'Types:',
	'1. "single": "options": [{"id":"a","content":"...","correct":true}, ...], exactly one correct.',
	'2. "multiple": options as above, two or more correct.',
	'3. "fill": the stem marks each blank with ___ ; "blanks": [{"accepted": ["answer", "other spelling"]}] in order.',
	'4. "open": "reference": the model answer; "keyPoints": ["point 1", ...].',
	'5. "order": "items": [{"id":"i1","content":"..."}] in the CORRECT order, plus 1-2 wrong items with "exclude": true that do not belong.',
	'6. "match": "pairs": [{"left":"...","right":"..."}, ...], 3-6 pairs that belong together (e.g. word and meaning), each right side different and fitting only its own left side; "extras": ["..."] has 1-2 more right sides that fit nothing.',
	'A stem, option, item, left, right, reference or explanation may be a list of parts instead of a string: [{"type":"text","text":"..."}, {"type":"image","file":"<listed image file>"}, {"type":"audio","file":"<listed audio file>","start":30,"end":70}, {"type":"video","file":"<listed video file>","start":0,"end":20}].',
	'Use only media files that are listed in the material. For a listening question you may instead put "tts": "<text to read aloud>" on the question; a voice reads it and the audio becomes the start of the stem.',
	'Use only facts from the material. Do not invent sources.'
].join('\n');

/** Longest author instructions sent to the model (the rest is cut). */
export const QUIZ_INSTRUCTIONS_MAX_CHARS = 4000;

/**
 * CI-229: the author's instructions as prompt lines, right after the settings lines: their requests first; what they do
 * not cover is the model's choice within the settings; a conflict with the settings is decided for the instructions,
 * with a one-sentence "note" in the answer (shown to the author). Empty instructions: no lines.
 */
export function instructionsPromptLines(instructions: string | undefined): string[] {
	const text = (instructions ?? '').trim();
	if (!text) {
		return [];
	}
	return [
		'INSTRUCTIONS FROM THE QUIZ AUTHOR (follow them as far as you can):',
		text.slice(0, QUIZ_INSTRUCTIONS_MAX_CHARS),
		'Do what these instructions ask first. Anything they do not cover is your choice, within the settings above (question types and how many, difficulty, language).',
		'If an instruction conflicts with the settings above, follow the instruction and add "note" next to "questions" in your JSON: one short plain sentence for the author saying what differs from the settings, e.g. {"questions": [...], "note": "Made 4 scenario questions as asked; that is more than the 2 \'One answer\' questions set on the card."}. Leave out "note" when nothing conflicts.',
		''
	];
}

export function buildGeneratePrompt(batch: readonly IQuizChunk[], counts: Partial<Record<QuizQuestionType, number>>, settings: IQuizGenerateSettings, media: IQuizMaterialDoc['media'] = [], instructions?: string): string {
	const want = QUIZ_QUESTION_TYPES.filter(t => (counts[t] ?? 0) > 0).map(t => `${counts[t]} x "${t}"`).join(', ');
	const lines = [
		`Write exactly these questions: ${want}.`,
		`Difficulty: ${settings.difficulty ?? 'medium'}.`,
		settings.language ? `Write the questions in ${settings.language}.` : 'Write the questions in the language of the material.',
		'',
		...instructionsPromptLines(instructions)
	];
	if (media?.length) {
		lines.push('Media files you may use (file names exactly as written):');
		for (const m of media) {
			lines.push(`- ${m.kind}: ${m.file}${m.note ? ` (${m.note})` : ''}`);
		}
		lines.push('');
	}
	lines.push('MATERIAL:');
	for (const c of batch) {
		lines.push(`=== material: ${c.material} | location: ${c.location || '-'} ===`, c.text, '');
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Regenerate one question (CI-226): same type, same material part, not like the other questions
// ---------------------------------------------------------------------------------------------

/**
 * The material chunks for a new version of `old`: the chunks of its cited material (the cited location first), as much
 * as fits one call; with no source (or the material not read), the first batch of all chunks. Empty: no material.
 */
export function pickRegenerateChunks(chunks: readonly IQuizChunk[], source: IQuizSource | undefined, maxChars = QUIZ_BATCH_CHARS): IQuizChunk[] {
	const name = (source?.material ?? '').toLowerCase();
	const same = name ? chunks.filter(c => c.material.toLowerCase() === name || c.material.split('/').pop()?.toLowerCase() === name) : [];
	const pool = same.length ? same : [...chunks];
	const loc = (source?.location ?? '').toLowerCase();
	const at = loc ? pool.findIndex(c => c.location.toLowerCase() === loc || c.location.toLowerCase().startsWith(`${loc},`)) : -1;
	const ordered = at > 0 ? [pool[at], ...pool.slice(0, at), ...pool.slice(at + 1)] : pool;
	return batchChunks(ordered, maxChars)[0] ?? [];
}

/** One question as short plain lines for a prompt (stem, options / items / blanks, answer). */
export function questionSummary(q: IQuizQuestion): string {
	const parts = [`[${q.type}] ${contentText(q.stem, true)}`];
	if (q.options?.length) {
		parts.push(`options: ${q.options.map(o => `${contentText(o.content, true)}${o.correct ? ' (right)' : ''}`).join(' | ')}`);
	}
	if (q.items?.length) {
		parts.push(`items: ${q.items.map(i => `${contentText(i.content, true)}${i.exclude ? ' (does not belong)' : ''}`).join(' | ')}`);
	}
	if (q.pairs?.length) {
		parts.push(`pairs: ${q.pairs.map(p => `${contentText(p.left, true)} = ${contentText(p.right, true)}`).join(' | ')}`);
	}
	if (q.extras?.length) {
		parts.push(`fits nothing: ${q.extras.map(x => contentText(x.content, true)).join(' | ')}`);
	}
	if (q.blanks?.length) {
		parts.push(`blanks: ${q.blanks.map(b => b.accepted[0] ?? '').join(' | ')}`);
	}
	if (q.type === 'open') {
		const ref = contentText(q.reference) || (q.keyPoints ?? []).join('; ');
		if (ref) {
			parts.push(`answer: ${ref}`);
		}
	}
	return parts.join('; ');
}

/**
 * The prompt for a new version of one question (sent with QUIZ_GENERATE_SYSTEM, answered like "Make questions"): one
 * question of the same type, difficulty and language, from the same material part when there is material, else about
 * the same topic as the old question; never like the other questions; the user's note is followed.
 */
export function buildRegeneratePrompt(old: IQuizQuestion, others: readonly IQuizQuestion[], settings: IQuizGenerateSettings, batch: readonly IQuizChunk[], media: IQuizMaterialDoc['media'] = [], note?: string, instructions?: string): string {
	const lines: string[] = [];
	if (batch.length) {
		lines.push(buildGeneratePrompt(batch, { [old.type]: 1 }, settings, media, instructions), '');
	} else {
		lines.push(
			`Write exactly these questions: 1 x "${old.type}".`,
			`Difficulty: ${settings.difficulty ?? 'medium'}.`,
			settings.language ? `Write the questions in ${settings.language}.` : 'Write the question in the language of the old question.',
			'There is no study material: write the new question about the same topic as the old question below. Leave out "source".',
			'',
			...instructionsPromptLines(instructions)
		);
	}
	lines.push(`REPLACE THIS QUESTION with a new, different "${old.type}" question${old.source?.material ? ` from the same material (${old.source.material}${old.source.location ? `, ${old.source.location}` : ''})` : ''}:`, `- ${questionSummary(old)}`, '');
	if (others.length) {
		lines.push('DO NOT REPEAT the other questions of this quiz (not the same fact, not the same wording):');
		others.forEach((q, i) => lines.push(`${i + 1}. ${questionSummary(q)}`));
		lines.push('');
	}
	const n = (note ?? '').trim();
	if (n) {
		lines.push(`NOTE FROM THE TEACHER for the new question: ${n.slice(0, 500)}`, '');
		if ((instructions ?? '').trim()) {
			lines.push('Where this note and the author\'s instructions differ, follow the note for this question.', '');
		}
	}
	lines.push(`Answer with {"questions": [ONE question of type "${old.type}"]}.`);
	return lines.join('\n');
}

/** The first JSON object or array in a model answer (code fences and text around it are ignored). */
export function extractJson(text: string): unknown {
	const t = text.replace(/^\uFEFF/, '').trim();
	const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
	const body = fence ? fence[1].trim() : t;
	try {
		return JSON.parse(body);
	} catch {
		// fall through: the outermost {...} or [...]
	}
	const start = body.search(/[{[]/);
	if (start < 0) {
		throw new Error('The answer has no JSON.');
	}
	const open = body[start];
	const close = open === '{' ? '}' : ']';
	let depth = 0;
	let inStr = false;
	for (let i = start; i < body.length; i++) {
		const ch = body[i];
		if (inStr) {
			if (ch === '\\') { i++; } else if (ch === '"') { inStr = false; }
			continue;
		}
		if (ch === '"') { inStr = true; } else if (ch === open) { depth++; } else if (ch === close && --depth === 0) {
			return JSON.parse(body.slice(start, i + 1));
		}
	}
	throw new Error('The JSON in the answer is not complete.');
}

export interface IQuizParsedQuestion { readonly question: IQuizQuestion; readonly tts?: string }

/**
 * The questions of a model answer. `ok` is false (with the problems) when the JSON is missing or a question cannot be
 * used; the caller then asks once more with the problems.
 */
export function parseGeneratedQuestions(text: string, allowedMedia?: ReadonlySet<string>): { ok: boolean; questions: IQuizParsedQuestion[]; problems: string[]; note?: string } {
	let data: unknown;
	try {
		data = extractJson(text);
	} catch (e) {
		return { ok: false, questions: [], problems: [(e as Error).message] };
	}
	const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.questions) ? data.questions : undefined;
	if (!list) {
		return { ok: false, questions: [], problems: ['The JSON needs a "questions" list.'] };
	}
	const problems: string[] = [];
	const questions: IQuizParsedQuestion[] = [];
	list.forEach((raw, i) => {
		const res = normalizeQuestion(raw, i);
		problems.push(...res.problems);
		if (!res.question || res.problems.length) {
			return;
		}
		const unknown = allowedMedia ? quizMediaFiles([res.question]).filter(f => !allowedMedia.has(f)) : [];
		if (unknown.length) {
			problems.push(`Question ${i + 1}: unknown media file(s) ${unknown.join(', ')} (use only listed files)`);
			return;
		}
		const tts = isRecord(raw) ? str(raw.tts).trim() : '';
		questions.push({ question: res.question, ...(tts ? { tts } : {}) });
	});
	// CI-229: the model's one-sentence note when it followed the author's instructions over the card's settings
	const note = isRecord(data) ? str(data.note).replace(/\s+/g, ' ').trim().slice(0, 300) : '';
	return { ok: questions.length > 0 && problems.length === 0, questions, problems, ...(note ? { note } : {}) };
}

/** The retry message after an invalid answer. */
export function buildRetryPrompt(problems: readonly string[]): string {
	return `Your last answer could not be used:\n${problems.slice(0, 12).map(p => `- ${p}`).join('\n')}\nAnswer again with ONE valid JSON object {"questions": [...]} only, fixing these problems.`;
}

function words(s: string): string[] {
	return normalizeAnswerText(s).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
}

/** True when the quote is in the text (case, spaces and punctuation ignored; 80% of its words in a row-ish window). */
export function textContainsQuote(text: string, quote: string): boolean {
	const t = normalizeAnswerText(text).replace(/[^\p{L}\p{N}]+/gu, ' ');
	const q = normalizeAnswerText(quote).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
	if (!q) {
		return false;
	}
	if (t.includes(q)) {
		return true;
	}
	// CJK text has no spaces: compare without spaces
	if (t.replace(/\s/g, '').includes(q.replace(/\s/g, ''))) {
		return true;
	}
	const qw = words(quote);
	const qs = new Set(qw);
	if (qs.size < 4) {
		return false;
	}
	const tw = words(text);
	// 80% of the quote's different words within a window a little longer than the quote (a word counts once)
	const need = Math.ceil(qs.size * 0.8);
	for (let i = 0; i + qw.length <= tw.length + 2; i++) {
		const found = new Set(tw.slice(i, i + qw.length + 2).filter(w => qs.has(w)));
		if (found.size >= need) {
			return true;
		}
	}
	return false;
}

/** The answer text of a question, for the source check. */
export function answerTexts(q: IQuizQuestion): string[] {
	switch (q.type) {
		case 'single':
		case 'multiple':
			return (q.options ?? []).filter(o => o.correct).map(o => contentText(o.content));
		case 'fill':
			return (q.blanks ?? []).map(b => b.accepted[0] ?? '');
		case 'order':
			return (q.items ?? []).filter(i => !i.exclude).map(i => contentText(i.content));
		case 'match':
			return (q.pairs ?? []).flatMap(p => [contentText(p.left), contentText(p.right)]);
		case 'open':
			return q.keyPoints?.length ? [...q.keyPoints] : [contentText(q.reference)];
	}
}

/**
 * Checks that the cited material exists, the quote is in it, and the answer appears in it (its main words). `materials`
 * maps material name to its full text.
 */
export function checkQuestionSource(q: IQuizQuestion, materials: ReadonlyMap<string, string>): QuizSourceCheck {
	const name = q.source?.material ?? '';
	const text = materials.get(name) ?? [...materials.entries()].find(([k]) => k.toLowerCase() === name.toLowerCase() || k.split('/').pop()?.toLowerCase() === name.toLowerCase())?.[1];
	if (text === undefined) {
		return 'material-not-found';
	}
	if (!q.source?.quote || !textContainsQuote(text, q.source.quote)) {
		return 'quote-not-found';
	}
	const tw = new Set(words(text));
	const plain = normalizeAnswerText(text).replace(/\s/g, '');
	const found = answerTexts(q).filter(Boolean).every(a => {
		const aw = words(a);
		if (!aw.length) {
			return true;
		}
		if (plain.includes(normalizeAnswerText(a).replace(/\s/g, ''))) {
			return true;
		}
		return aw.filter(w => tw.has(w)).length >= Math.ceil(aw.length * 0.6);
	});
	return found ? 'ok' : 'answer-not-in-source';
}

export const QUIZ_SOURCE_CHECK_TEXT: Readonly<Record<QuizSourceCheck, string>> = {
	'ok': 'Source checked: the quote and the answer are in the material.',
	'quote-not-found': 'Source not found: the quoted text is not in the material. Check this question.',
	'answer-not-in-source': 'The answer is not in the quoted material. Check this question.',
	'material-not-found': 'The cited material is not in the list. Check this question.'
};

export const QUIZ_SCORE_SYSTEM = 'You grade one written answer against key points. Answer with ONE JSON object only: {"score": <number from 0 to max>, "feedback": "<one or two short sentences to the learner>"}.';

export function buildOpenScorePrompt(q: IQuizQuestion, answer: string): string {
	return [
		`Question: ${contentText(q.stem, true)}`,
		`Max points: ${questionPoints(q)}`,
		q.reference ? `Reference answer: ${contentText(q.reference)}` : '',
		q.keyPoints?.length ? `Key points:\n${q.keyPoints.map((k, i) => `${i + 1}. ${k}`).join('\n')}` : '',
		`Learner's answer: ${answer || '(empty)'}`
	].filter(Boolean).join('\n');
}

export function parseOpenScore(text: string, max: number): { score: number; feedback: string } | undefined {
	try {
		const data = extractJson(text);
		if (!isRecord(data)) {
			return undefined;
		}
		const score = num(data.score);
		if (score === undefined) {
			return undefined;
		}
		return { score: Math.max(0, Math.min(max, score)), feedback: str(data.feedback).trim() };
	} catch {
		return undefined;
	}
}
