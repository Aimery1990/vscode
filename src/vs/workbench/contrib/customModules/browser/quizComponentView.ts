/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/quiz.css';
import { $, addDisposableListener, append, clearNode, getWindow, disposableWindowInterval } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import {
	applyOpenScore, contentText, formatLocalTime, countBlanks, describeQuizResult, formatSeconds, IQuizConfig, IQuizOption, IQuizOrderItem, IQuizQuestion,
	IQuizResult, IQuizTicketValue, isContentEmpty, normalizeQuizTicketValue, QuizCardState as IQuizState, mediaKindOfFile, QUIZ_QUESTION_TYPES, QUIZ_SOURCE_CHECK_TEXT, QUIZ_TYPE_LABELS, QuizAnswer,
	QuizContent, QuizContentPart, QuizDifficulty, QuizQuestionType, questionPoints, hasQuizAnswers, quizOwnSettings, quizTotals, quizStemLine, quizTypeGroups, isQuizAnswered, normalizeQuestion, scoreQuiz, shuffledFor
} from '../common/quizComponent.js';
import {
	canReviewQuiz, describeQuizTries, formatTimeLeft, fromLocalInput, hashQuizPassword, IQuizAccess, IQuizGate, IQuizPassword, QUIZ_LAST_MINUTES_MS, QUIZ_PASSWORD_MAX_CHARS, quizAccessProblem, quizAttemptLimit, quizAttemptName as attemptKey, quizAttemptsOf as attemptsOf, quizAttemptsProblem, quizGate,
	quizPasswordProblem, quizShowsAnswers, quizTime, quizTries, toLocalInput
} from '../common/quizAccess.js';
import { renderQuizMatch } from './quizMatchView.js';
import { inQuizTurn, noteQuizBegun, quizBegunAfter } from './quizTurns.js';
import { isQuizUnlockedHere, tryQuizPassword, unlockQuizHere } from './quizUnlock.js';
import {
	chosenMaterials, generateQuizQuestions, IQuizEnv, IQuizMaterialItem, IQuizReadContext, listQuizMaterials, mimeOf, quizModelOf, readChosenMaterials,
	addQuizMaterialFile, QUIZ_MATERIAL_ACCEPT, readQuizMedia, regenerateQuizQuestion, saveQuizMedia, scoreOpenAnswerWithAi
} from './quizEngine.js';
import { canDownloadQuizPdf, downloadQuiz } from './quizDownload.js';
import { QuizExportFormat } from '../common/quizExport.js';
import { accButton, accIconButton, accPill, accSection, accSectionHeader } from './componentCardStyles.js';
import { attachVoiceInput } from '../../voiceModels/browser/textAreaVoiceInput.js';

/*
 * Quiz card (CI-220): Take (the learner answers, gets the score) and Edit (the admin writes or makes questions with AI,
 * picks the material, adds media). The same view is used on the ticket page (Take first, "Edit questions" for the
 * admin) and in the template designer (Edit only). Media are files under the ticket's attachments/ folder, shown from
 * blob URLs; the card is folded and opens level by level (UI-213: type, question, whole question); images enlarge on click; audio / video have their own play buttons so a Play limit can be kept.
 * Opening and closing time, password and "Show answers after submitting" (CI-302, CI-305): what may be seen now is decided by
 * `quizGate` (common/quizAccess.ts) each time the card is drawn and once a second. "Attempts allowed" (CI-307): `quizTries`
 * decides; a quiz with a limit is counted from the value the ticket has at that moment, in turn with AnyAgent Web.
 */

export interface IQuizCardOptions {
	readonly env: IQuizEnv;
	/** The template's settings (the Freestyle structure's on a Freestyle ticket). */
	readonly templateConfig: IQuizConfig;
	/** The ticket's own value (settings it changed + the learner's state). */
	readonly ticketValue?: IQuizTicketValue;
	/** 'template': the designer (Edit only; saves the whole config). */
	readonly mode: 'ticket' | 'template';
	readonly readOnly?: boolean;
	readonly initialView?: 'take' | 'edit';
	/** ticket: the ticket's own value; template: the field's settings. */
	readonly onSave: (value: IQuizTicketValue) => void;
	/** UI-214: the card's value was saved in the ticket by something else (AnyAgent Web): the page goes on from this one. */
	readonly onSavedElsewhere?: (stored: string) => void;
	/** CI-307: the card's value as the ticket holds it now, once what the page is saving is written. */
	readonly readSaved?: () => Promise<string | undefined>;
	/** A quiz was submitted (the card's run mark). */
	readonly onSubmitted?: (result: IQuizResult) => void;
	readonly copyText?: (text: string) => void;
	/** The quiz title of the Download file (CI-225): "<ticket title> - <card title>" or the card title. */
	readonly title?: string;
	/** Fixed "now" for tests. */
	readonly now?: () => number;
	/**
	 * Keeps the view, the answers being given and the last "Make questions" message while the page draws the card
	 * again (the ticket page redraws after a save); e.g. "<ticket folder>|<card id>".
	 */
	readonly sessionKey?: string;
}

interface IQuizSession {
	view: 'take' | 'edit';
	answers: Record<string, QuizAnswer>;
	startedAt: number;
	/** "Try again" was clicked: the last result is not shown under the questions. */
	retaking: boolean;
	genNotes: string[];
	/** CI-229: the AI's notes of the last "Make questions" (it followed the instructions over the settings), shown once. */
	genAiNotes?: string[];
	/** When those messages were made: they are shown in the redraws right after, not when the ticket is opened later. */
	genAt?: number;
	/** Plays used (saved when a clip stops, so a save never cuts a clip off). */
	plays?: Record<string, number>;
	/** CI-226: per question id, the question before its last Regenerate (one-step Undo) and the Regenerate state. */
	regen?: Record<string, IQuizRegenState>;
	/** UI-213: what the user opened or folded, by fold key (not listed: the fold's default). */
	open?: Record<string, boolean>;
	/** UI-214: the learner's state this card saved or read last (a newer one was made elsewhere, e.g. on the phone). */
	known?: string;
	/** UI-214: the `quizPlays` this card saved or read: only a value that is none of them came from elsewhere. */
	playsSeen?: string[];
	closedAt?: number;
	/** UI-214: a state saved elsewhere that the page's copy of the ticket does not have yet. */
	elsewhere?: IQuizState;
}

const playsKey = (s: IQuizState) => JSON.stringify(Object.entries(s.quizPlays ?? {}).sort(([a], [b]) => a < b ? -1 : 1));
const sameState = (a: IQuizState, b: IQuizState) => attemptKey(a) === attemptKey(b) && playsKey(a) === playsKey(b) && a.quizLastResult?.pending === b.quizLastResult?.pending && a.quizLastResult?.score === b.quizLastResult?.score;

interface IQuizRegenState {
	note?: string;
	busy?: boolean;
	progress?: string;
	error?: { sentence: string; raw?: string };
	undo?: IQuizQuestion;
	/** CI-229: the AI's note on the last new version (it followed the instructions over the settings). */
	aiNote?: string;
}

/** How long the message of a "Make questions" is shown again when the card is drawn again (the page redraws after a save). */
const GEN_MESSAGE_MS = 15000;

/** Unique ids that tie each "Instructions for the AI" label to its box. */
let instructionsIds = 0;

/** Unique ids that tie each fold's button to what it opens (UI-213). */
let foldIds = 0;

/** Session state of the cards on screen, by sessionKey (only while the window is open; small). */
const quizSessions = new Map<string, IQuizSession>();

/** UI-214: the cards on screen that take over a state saved elsewhere, by sessionKey. */
const quizListeners = new Map<string, Set<(state: IQuizState, stored: string) => void>>();

/**
 * UI-214: the learner's state of a Quiz card was saved in the ticket by something else than the card (AnyAgent Web):
 * an open card shows it at once and never writes its older state over it. Answers being given here stay. `stored`: the
 * card's whole value as it is in the ticket now.
 */
export function noteQuizSavedElsewhere(ticketFolder: URI, cardId: string, state: IQuizState, stored: string): void {
	quizListeners.get(`${ticketFolder.toString()}|${cardId}`)?.forEach(l => l(state, stored));
}

export interface IQuizCard extends IDisposable {
	readonly element: HTMLElement;
	/** Shows a view (tests). */
	setView(view: 'take' | 'edit'): void;
}

const icon = (i: ThemeIcon) => $(`span${ThemeIcon.asCSSSelector(i)}`, { 'aria-hidden': 'true' });

/** "Original error: ..." kept below the plain sentence. */
function errorBox(sentence: string, raw?: string): HTMLElement {
	const box = $('div.quiz-error', { role: 'alert' }, icon(Codicon.error), $('div', undefined, $('div.quiz-error-text', undefined, sentence)));
	if (raw && raw !== sentence) {
		append(box.lastChild as HTMLElement, $('div.quiz-error-raw', undefined, `Original error: ${raw}`));
	}
	return box;
}

/** Splits "The plain sentence. Original error: raw" made by the engine. */
function splitError(e: unknown, fallback: string): { sentence: string; raw?: string } {
	const msg = (e as Error)?.message ?? String(e);
	const at = msg.indexOf('Original error:');
	if (at > 0) {
		return { sentence: msg.slice(0, at).trim(), raw: msg.slice(at + 'Original error:'.length).trim() };
	}
	return { sentence: fallback, raw: msg };
}

export function mountQuizCard(parent: HTMLElement, options: IQuizCardOptions): IQuizCard {
	const store = new DisposableStore();
	const root = append(parent, $('div.quiz-card', { 'data-quiz-mode': options.mode }));
	const now = options.now ?? (() => Date.now());
	const template = options.templateConfig;
	const known = options.sessionKey ? quizSessions.get(options.sessionKey) : undefined;
	let own = options.ticketValue ?? {};
	if (known?.elsewhere) {
		if (sameState(own, known.elsewhere)) {
			known.elsewhere = undefined;
		} else {
			// the page was drawn again from an older copy of the ticket
			own = { ...own, quizLastResult: known.elsewhere.quizLastResult, quizAttempts: known.elsewhere.quizAttempts, quizAttemptsUnreadable: known.elsewhere.quizAttemptsUnreadable, quizPlays: known.elsewhere.quizPlays };
		}
	}
	// the settings in use: the ticket's own win over the template's
	const config: IQuizConfig = {
		...template,
		...Object.fromEntries(Object.entries(own).filter(([k, v]) => v !== undefined && !['quizLastResult', 'quizAttempts', 'quizAttemptsUnreadable', 'quizPlays'].includes(k)))
	};
	config.quizQuestions = [...(config.quizQuestions ?? [])];
	let lastResult: IQuizResult | undefined = own.quizLastResult;
	let attempts = attemptsOf(own);
	/** CI-307: the stored count when it cannot be read. */
	let attemptsUnreadable = own.quizAttemptsUnreadable;
	let plays: Record<string, number> = { ...(own.quizPlays ?? {}) };
	let playsDirty = false;
	const session: IQuizSession = known
		?? { view: options.mode === 'template' ? 'edit' : options.initialView ?? 'take', answers: {}, startedAt: now(), retaking: false, genNotes: [] };
	if (options.sessionKey) {
		quizSessions.delete(options.sessionKey);
		quizSessions.set(options.sessionKey, session);
		while (quizSessions.size > 50) {
			quizSessions.delete(quizSessions.keys().next().value!);
		}
	}
	let view = session.view;
	// ---------------- who may see it, and when (CI-302) ----------------
	const cardKey = options.sessionKey ?? `card-${foldIds++}`;
	const gateNow = (): IQuizGate => quizGate(config, isQuizUnlockedHere(config.quizPassword), now());
	const gateName = (g: IQuizGate) => `${g.state}|${g.locked}`;
	/** What the card was drawn for. */
	let gate = gateNow();
	// ---------------- how often it may be taken (CI-307) ----------------
	const stateNow = (): IQuizState => ({ quizLastResult: lastResult, quizAttempts: attempts, quizAttemptsUnreadable: attemptsUnreadable, quizPlays: plays });
	const triesNow = () => quizTries(config, stateNow(), quizBegunAfter(cardKey));
	/** Submit or Reset is on its way. */
	let counting = false;
	let submitButton: HTMLButtonElement | undefined;
	/** Why the last submit was not counted. */
	let notCounted: { sentence: string; raw?: string } | undefined;
	/** Take: an answer can be given, or there is something of an attempt to show. */
	const canShowTake = () => !!lastResult || triesNow().maySubmit || hasQuizAnswers(config.quizQuestions ?? [], session.answers);
	/** The questions are on the card now (Take), or may be changed (Edit). */
	const contentShown = () => view === 'edit' ? !gate.locked : gate.state === 'open' ? canShowTake() : canReviewQuiz(gate, config, !!lastResult);
	/** What was right may be seen: always for the author (Edit). */
	const answersVisible = () => contentShown() && (view === 'edit' || quizShowsAnswers(config));
	let clocks: (() => void)[] = [];
	// plays not saved yet are kept over a redraw; a count changed elsewhere (UI-214) wins
	if (session.plays && now() - (session.closedAt ?? 0) < 3000 && session.playsSeen?.includes(playsKey(own))) {
		plays = session.plays;
	}
	const seePlays = () => { session.playsSeen = [...(session.playsSeen ?? []).slice(-20), playsKey({ quizPlays: plays })]; };
	(session.playsSeen ??= []).push(playsKey(own));
	const inProgress = () => (config.quizQuestions ?? []).some(q => isQuizAnswered(q, session.answers[q.id]));
	if (session.known !== undefined && session.known !== attemptKey(own) && attemptsOf(own) >= Number(session.known.split('|')[0])) {
		// UI-214: submitted elsewhere since this card was drawn: its result shows, but answers being given here stay
		if ((session.retaking || session.known === '0|') && inProgress()) {
			session.retaking = true;
		} else {
			session.answers = {};
			session.retaking = false;
			for (const k of Object.keys(session.open ?? {})) { if (k.startsWith('t:')) { delete session.open![k]; } }
		}
	}
	if (session.known !== undefined && !session.retaking && !own.quizLastResult && attemptsOf(own) < Number(session.known.split('|')[0])) {
		// CI-307: the attempts were reset elsewhere: the answers of the attempt that is gone are not given again
		session.answers = {};
	}
	// Take: answers of the attempt in progress; `shown` is the result shown under the questions (after Submit)
	let answers = session.answers;
	let startedAt = session.startedAt;
	let shown: IQuizResult | undefined = session.retaking ? undefined : lastResult;
	const readCache: IQuizReadContext['cache'] = new Map();
	// the message of the last "Make questions" (shown once after the redraw)
	let genNotes = session.genNotes;
	let genAiNotes = session.genAiNotes ?? [];
	let genAt = session.genAt ?? 0;
	// mics of the boxes drawn by the last render (CI-229)
	const renderStore = store.add(new DisposableStore());
	const regen: Record<string, IQuizRegenState> = session.regen ??= {};
	// ---------------- folds (UI-213) ----------------
	const open: Record<string, boolean> = session.open ??= {};
	interface IFold { readonly body: HTMLElement; readonly toggle: HTMLButtonElement; readonly isOpen: () => boolean; readonly set: (on: boolean) => void }
	/** The folds drawn now. Keys: "t:" Take, "e:" Edit, "o:" Output. */
	const folds = new Map<string, IFold>();
	let expandBtn: HTMLButtonElement | undefined;
	/** The audio and video elements drawn now. */
	const players = new Set<HTMLMediaElement>();
	const viewFolds = () => [...folds].filter(([k]) => k.startsWith(view === 'take' ? 't:' : 'e:')).map(([, f]) => f);
	const updateExpandBtn = () => {
		if (expandBtn) {
			const all = viewFolds();
			const allOpen = all.every(f => f.isOpen());
			expandBtn.style.display = all.length ? '' : 'none';
			clearNode(expandBtn);
			append(expandBtn, icon(allOpen ? Codicon.collapseAll : Codicon.expandAll), $('span', undefined, allOpen ? 'Collapse all' : 'Expand all'));
		}
	};
	/** A header line in `box` that opens and folds what is below it; returns the head (for buttons beside the line) and the body. */
	const fold = (box: HTMLElement, key: string, line: readonly HTMLElement[], openByDefault = false): { head: HTMLElement; body: HTMLElement } => {
		const id = `quiz-fold-${foldIds++}`;
		const chevron = $('span', { 'aria-hidden': 'true' });
		const toggle = $<HTMLButtonElement>('button.quiz-fold-toggle', { type: 'button', 'aria-controls': id, 'data-fold': key }, chevron, ...line);
		const head = append(box, $('div.quiz-fold-head', undefined, toggle));
		const body = append(box, $('div.quiz-fold-body', { id }));
		const isOpen = () => open[key] ?? openByDefault;
		const show = () => {
			const on = isOpen();
			chevron.className = `quiz-fold-chevron ${ThemeIcon.asClassName(on ? Codicon.chevronDown : Codicon.chevronRight)}`;
			toggle.setAttribute('aria-expanded', String(on));
			box.classList.toggle('quiz-folded', !on);
			body.hidden = !on;
			if (!on) {
				// a clip that is folded away does not go on playing
				players.forEach(m => { if (body.contains(m)) { m.pause(); } });
			}
		};
		const set = (on: boolean) => { open[key] = on; show(); updateExpandBtn(); };
		renderStore.add(addDisposableListener(toggle, 'click', e => { e.preventDefault(); e.stopPropagation(); set(!isOpen()); }));
		folds.set(key, { body, toggle, isOpen, set });
		show();
		return { head, body };
	};
	const foldAway = (prefix: string) => { for (const k of Object.keys(open)) { if (k.startsWith(prefix)) { delete open[k]; } } };
	const remember = () => {
		session.view = view;
		session.answers = answers;
		session.startedAt = startedAt;
		session.retaking = !shown && !!lastResult;
		session.genNotes = genNotes;
		session.genAiNotes = genAiNotes;
		session.genAt = genAt;
		session.plays = plays;
		if (attempts >= Number(session.known?.split('|')[0] ?? 0)) {
			session.known = attemptKey(stateNow());
		}
	};

	const save = () => {
		if (options.readOnly) {
			return;
		}
		const value: IQuizTicketValue = options.mode === 'template'
			? { ...config }
			: quizOwnSettings(template, config, stateNow());
		seePlays();
		session.elsewhere = undefined;
		options.onSave(value);
	};
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	const saveNow = () => {
		if (saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = undefined;
		}
		save();
	};
	const saveSoon = () => {
		if (saveTimer) {
			clearTimeout(saveTimer);
		}
		saveTimer = setTimeout(() => { saveTimer = undefined; save(); }, 500);
	};
	store.add(toDisposable(() => { if (saveTimer || playsDirty) { if (saveTimer) { clearTimeout(saveTimer); } playsDirty = false; save(); } }));

	// UI-214: a state saved elsewhere (AnyAgent Web) while this card is on screen
	if (options.sessionKey && options.mode === 'ticket') {
		const key = options.sessionKey;
		const listener = (state: IQuizState, stored: string) => {
			options.onSavedElsewhere?.(stored);
			const newAttempt = attemptKey(state) !== attemptKey(stateNow());
			const answering = !shown && inProgress();
			lastResult = state.quizLastResult;
			attempts = attemptsOf(state);
			attemptsUnreadable = state.quizAttemptsUnreadable;
			plays = { ...(state.quizPlays ?? {}) };
			playsDirty = false;
			seePlays();
			session.elsewhere = state;
			if (newAttempt && !answering) {
				answers = {};
				shown = lastResult;
				foldAway('t:');
			} else if (shown) {
				shown = lastResult;
			}
			if (newAttempt || shown) {
				// (someone writing an answer here keeps the box they are in: only the Output changes then)
				// (CI-307: it can no longer be submitted: said at once)
				if ((answering && triesNow().maySubmit) || view === 'edit') { remember(); renderOutput(); accessChanged(); } else { render(); }
			} else {
				remember();
			}
		};
		const set = quizListeners.get(key) ?? new Set();
		quizListeners.set(key, set.add(listener));
		store.add(toDisposable(() => { set.delete(listener); if (!set.size && quizListeners.get(key) === set) { quizListeners.delete(key); } }));
	}
	store.add(toDisposable(() => { session.closedAt = now(); }));

	// ---------------- media (blob URLs) ----------------
	const urls = new Map<string, Promise<string | undefined>>();
	store.add(toDisposable(() => { for (const p of urls.values()) { void p.then(u => { if (u) { URL.revokeObjectURL(u); } }); } }));
	const mediaUrl = (file: string): Promise<string | undefined> => {
		let p = urls.get(file);
		if (!p) {
			p = readQuizMedia(options.env, file).then(bytes => bytes ? URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeOf(file) })) : undefined);
			urls.set(file, p);
		}
		return p;
	};

	const openImage = (src: string, name: string, returnFocus: HTMLElement) => {
		const host = (root.closest('.monaco-workbench') as HTMLElement | null) ?? getWindow(root).document.body;
		const overlay = append(host, $('div.quiz-image-viewer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': `Image ${name}`, tabindex: '-1' }));
		const frame = append(overlay, $('div.quiz-image-viewer-frame'));
		const img = append(frame, $<HTMLImageElement>('img.quiz-image-viewer-img', { alt: name }));
		img.src = src;
		const bar = append(frame, $('div.quiz-image-viewer-bar', undefined, $('span.quiz-image-viewer-name', undefined, name)));
		const close = append(bar, accButton('Close', 'secondary', { icon: Codicon.close, small: true, className: 'quiz-image-viewer-close', attrs: { title: 'Close (Esc)' } }));
		const listeners = new DisposableStore();
		const done = () => { listeners.dispose(); overlay.remove(); if (returnFocus.isConnected) { returnFocus.focus(); } };
		listeners.add(addDisposableListener(overlay, 'click', e => { if (e.target === overlay || e.target === frame) { done(); } }));
		listeners.add(addDisposableListener(close, 'click', e => { e.preventDefault(); done(); }));
		listeners.add(addDisposableListener(overlay, 'keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } }));
		store.add(listeners);
		overlay.focus();
	};

	/** One media part for the learner (images enlarge; audio / video with play buttons and the Play limit). */
	const renderMedia = (host: HTMLElement, part: Exclude<QuizContentPart, { type: 'text' }>, q: IQuizQuestion | undefined, key: string, submitted: boolean) => {
		const box = append(host, $(`div.quiz-media.quiz-media-${part.type}`, { 'data-file': part.file }));
		if (part.type === 'image') {
			const img = append(box, $<HTMLImageElement>('img.quiz-image', { alt: part.alt || part.file, title: 'Click to enlarge', tabindex: '0', role: 'button', 'aria-label': `Enlarge image ${part.file}` }));
			void mediaUrl(part.file).then(u => { if (u) { img.src = u; } else { box.replaceChildren(errorBox(`The image ${part.file} is missing from the ticket's attachments.`)); } });
			const open = (e: Event) => { e.preventDefault(); e.stopPropagation(); if (img.src) { openImage(img.src, part.alt || part.file, img); } };
			store.add(addDisposableListener(img, 'click', open));
			store.add(addDisposableListener(img, 'keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { open(e); } }));
			return;
		}
		const limit = q?.playLimit;
		const el = part.type === 'audio' ? $<HTMLAudioElement>('audio.quiz-audio-el', { preload: 'auto' }) : $<HTMLVideoElement>('video.quiz-video-el', { preload: 'metadata', playsinline: 'true' });
		players.add(el);
		const player = append(box, $('div.quiz-player'));
		if (part.type === 'video') {
			append(box, el);
		} else {
			append(player, el);
		}
		const playBtn = append(player, accButton('Play', 'secondary', { icon: Codicon.play, small: true, className: 'quiz-play-btn' }));
		const timeEl = append(player, $('span.quiz-player-time'));
		const leftEl = append(player, $('span.quiz-player-left'));
		const range = `${part.start !== undefined || part.end !== undefined ? `${formatSeconds(part.start ?? 0)}-${part.end !== undefined ? formatSeconds(part.end) : 'end'}` : ''}`;
		const start = part.start ?? 0;
		const used = () => plays[key] ?? 0;
		const showLeft = () => {
			const n = used();
			if (limit && !submitted) {
				leftEl.textContent = n >= limit ? 'No plays left' : `${limit - n} of ${limit} play${limit === 1 ? '' : 's'} left`;
				playBtn.disabled = n >= limit && el.paused;
			} else {
				leftEl.textContent = n ? `Played ${n} time${n === 1 ? '' : 's'}` : '';
			}
		};
		const showTime = () => { timeEl.textContent = `${formatSeconds(Math.max(0, el.currentTime - start))}${range ? ` (${range})` : ''}`; };
		const setPlaying = (on: boolean) => {
			clearNode(playBtn);
			append(playBtn, icon(on ? Codicon.debugPause : used() > 0 ? Codicon.debugRestart : Codicon.play), $('span', undefined, on ? 'Pause' : used() > 0 ? 'Play again' : 'Play'));
		};
		void mediaUrl(part.file).then(u => { if (u) { el.src = u; } else { box.replaceChildren(errorBox(`The ${part.type} file ${part.file} is missing from the ticket's attachments.`)); } });
		let resumable = false;
		store.add(addDisposableListener(playBtn, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (!el.paused) {
				el.pause();
				return;
			}
			if (!resumable) {
				if (limit && !submitted && used() >= limit) {
					showLeft();
					return;
				}
				plays = { ...plays, [key]: used() + 1 };
				session.plays = plays;
				playsDirty = true;
				if (Math.abs(el.currentTime - start) > 0.05) {
					// play once the seek back to the start is done (play() during a seek can stall)
					el.currentTime = start;
					const once = addDisposableListener(el, 'seeked', () => { once.dispose(); startPlaying(); });
					store.add(once);
					return;
				}
			}
			startPlaying();
		}));
		const startPlaying = () => {
			void el.play().catch(() => { resumable = false; setPlaying(false); savePlays(); showLeft(); });
		};
		// a clip that cannot go on (decode error, stalled source) does not stay on "Pause"
		store.add(addDisposableListener(el, 'error', () => { resumable = false; setPlaying(false); savePlays(); showLeft(); }));
		const savePlays = () => {
			if (playsDirty) {
				playsDirty = false;
				saveNow();
			}
		};
		store.add(addDisposableListener(el, 'play', () => { resumable = true; setPlaying(true); showLeft(); }));
		store.add(addDisposableListener(el, 'pause', () => { setPlaying(false); showLeft(); savePlays(); }));
		store.add(addDisposableListener(el, 'ended', () => { resumable = false; setPlaying(false); showLeft(); savePlays(); }));
		store.add(addDisposableListener(el, 'timeupdate', () => {
			showTime();
			if (part.end !== undefined && el.currentTime >= part.end) {
				resumable = false;
				el.pause();
			}
		}));
		store.add(addDisposableListener(el, 'loadedmetadata', () => { el.currentTime = start; showTime(); }));
		setPlaying(false);
		showLeft();
		showTime();
		if (part.type === 'audio' && part.transcript) {
			if (submitted) {
				append(box, $('div.quiz-transcript', undefined, $('span.quiz-transcript-label', undefined, 'Transcript: '), part.transcript));
			} else {
				append(box, $('div.quiz-transcript-hidden', undefined, 'The transcript shows after you submit.'));
			}
		}
	};

	/** A content list for the learner; `fillInputs` replaces each ___ of the text by an input. */
	const renderContent = (host: HTMLElement, content: QuizContent | undefined, q: IQuizQuestion | undefined, keyBase: string, submitted: boolean, fillInputs?: (index: number) => HTMLElement): HTMLElement => {
		const box = append(host, $('div.quiz-content'));
		let blank = 0;
		let mediaIndex = 0;
		for (const part of content ?? []) {
			if (part.type === 'text') {
				const t = append(box, $('div.quiz-text'));
				if (fillInputs) {
					const pieces = part.text.split(/_{3,}/);
					pieces.forEach((p, i) => {
						append(t, $('span', undefined, p));
						if (i < pieces.length - 1) {
							append(t, fillInputs(blank++));
						}
					});
				} else {
					t.textContent = part.text;
				}
			} else {
				renderMedia(box, part, q, `${keyBase}#${mediaIndex++}`, submitted);
			}
		}
		return box;
	};

	// ---------------- layout ----------------
	const top = append(root, $('div.quiz-top'));
	const downloadHost = append(root, $('div.quiz-download-host'));
	const body = append(root, $('div.quiz-body'));
	const outputHost = append(root, $('div.quiz-output-host'));

	// ---------------- the place on the page (UI-215) ----------------
	let drawnView: 'take' | 'edit' | undefined;
	const holding = store.add(new MutableDisposable());
	/**
	 * Editing draws the card again. What the user looks at stays where it is on the screen, also while pictures and lists
	 * come in later, until the user scrolls, clicks or types. Returns what puts the page back after the card is drawn.
	 */
	const keepPlace = (): (() => void) | undefined => {
		holding.clear();
		let scroller = root.parentElement;
		while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getWindow(root).getComputedStyle(scroller).overflowY))) {
			scroller = scroller.parentElement;
		}
		if (view !== 'edit' || drawnView !== 'edit' || !scroller) {
			return undefined;
		}
		const box = scroller;
		const topOf = (el: HTMLElement) => el.getBoundingClientRect().top - box.getBoundingClientRect().top;
		// lines above the visible part: nothing the user does in the visible part moves them
		const above = [...folds].filter(([, f]) => f.toggle.offsetParent).map(([key, f]) => ({ key, top: topOf(f.toggle) })).filter(a => a.top < 0).reverse();
		const rootTop = topOf(root);
		return () => {
			const line = above.map(a => ({ el: folds.get(a.key)?.toggle, top: a.top })).find(a => a.el?.offsetParent);
			const el = line?.el ?? root;
			const at = line?.top ?? rootTop;
			const put = () => {
				const off = topOf(el) - at;
				if (el.isConnected && Math.abs(off) >= 1) {
					box.scrollTop += off;
				}
			};
			put();
			const held = new DisposableStore();
			const anchoring = box.style.overflowAnchor;
			box.style.overflowAnchor = 'none';
			held.add(toDisposable(() => { box.style.overflowAnchor = anchoring; }));
			const observer = new ResizeObserver(put);
			observer.observe(root);
			held.add(toDisposable(() => observer.disconnect()));
			const end = () => holding.clear();
			for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
				held.add(addDisposableListener(box, type, end, { capture: true, passive: true }));
			}
			const timer = setTimeout(end, 4000);
			held.add(toDisposable(() => clearTimeout(timer)));
			holding.value = held;
		};
	};
	/** The same button of the question now at `index`, so the keyboard goes on from there. */
	const focusQuestionButton = (index: number, button: 'up' | 'down' | 'delete') => {
		const btn = questionButtons[Math.min(index, questionButtons.length - 1)]?.[button];
		btn?.focus({ preventScroll: true });
	};
	const questionButtons: Record<'up' | 'down' | 'delete', HTMLButtonElement>[] = [];

	const render = () => {
		const putBack = keepPlace();
		remember();
		questionButtons.length = 0;
		renderStore.clear();
		folds.clear();
		players.clear();
		expandBtn = undefined;
		clearNode(top);
		clearNode(body);
		clocks = [];
		gate = gateNow();
		const visible = contentShown();
		if (view === 'take' && gate.state === 'open' && !shown && lastResult && !triesNow().maySubmit && !hasQuizAnswers(config.quizQuestions ?? [], answers)) {
			// CI-307: no attempt is left, and none is being taken
			shown = lastResult;
		}
		if (view === 'take' && gate.state === 'closed' && visible) {
			// closed: only the submitted attempt can be looked at
			shown = lastResult;
		}
		const qs = visible ? config.quizQuestions ?? [] : [];
		const total = qs.reduce((s, q) => s + questionPoints(q), 0);
		append(top, $('span.quiz-summary', undefined, !visible ? gateTitle(gate) : qs.length ? `${qs.length} question${qs.length === 1 ? '' : 's'}, ${total} point${total === 1 ? '' : 's'}` : 'No questions yet'));
		const topActions = append(top, $('div.quiz-top-actions'));
		if (qs.length) {
			const btn = expandBtn = append(topActions, accButton('Expand all', 'secondary', { small: true, className: 'quiz-expand-btn' }));
			btn.onclick = e => { e.preventDefault(); e.stopPropagation(); const all = viewFolds(); const on = !all.every(f => f.isOpen()); all.forEach(f => f.set(on)); };
			const dl = append(topActions, accButton('Download', 'secondary', { icon: Codicon.desktopDownload, small: true, className: 'quiz-download-btn', attrs: { title: 'Save the questions as a printable PDF or HTML file', 'aria-expanded': String(download.open) } }));
			dl.onclick = e => { e.preventDefault(); e.stopPropagation(); download.open = !download.open; download.message = undefined; render(); };
		}
		if (options.mode === 'ticket' && !options.readOnly) {
			const toggle = view === 'take'
				? accButton('Edit questions', 'secondary', { icon: Codicon.edit, small: true, className: 'quiz-edit-btn', attrs: { title: 'Write questions, pick the material, or make questions with AI' } })
				: accButton('Take quiz', 'secondary', { icon: Codicon.mortarBoard, small: true, className: 'quiz-take-btn', attrs: { title: 'Back to answering the questions' } });
			toggle.onclick = e => { e.preventDefault(); e.stopPropagation(); view = view === 'take' ? 'edit' : 'take'; render(); };
			append(topActions, toggle);
		}
		renderDownload(qs);
		if (!visible) {
			renderGate(body);
		} else if (view === 'take') {
			renderTake(body);
		} else {
			renderEdit(body);
		}
		updateExpandBtn();
		renderOutput();
		drawnView = view;
		putBack?.();
	};

	// ---------------- Download (CI-225) ----------------
	const download: { open: boolean; format: QuizExportFormat; answers: boolean; busy: boolean; message?: { saved?: string; sentence?: string; raw?: string } } = {
		open: false, format: canDownloadQuizPdf() ? 'pdf' : 'html', answers: true, busy: false
	};
	const renderDownload = (qs: readonly IQuizQuestion[]) => {
		clearNode(downloadHost);
		if (!download.open || !qs.length || !contentShown()) {
			return;
		}
		// CI-305: the learner's file has no answers when they may not be seen
		const mayHaveAnswers = answersVisible();
		const panel = append(downloadHost, $('div.quiz-download-panel.acc-panel', { role: 'group', 'aria-label': 'Download the questions' }));
		append(panel, $('div.quiz-download-title', undefined, 'Download the questions as a printable file'));
		const formats = append(panel, $('div.quiz-download-row', { role: 'radiogroup', 'aria-label': 'File type' }));
		append(formats, $('span.quiz-download-label', undefined, 'File type'));
		const group = `quiz-dl-${Math.random().toString(36).slice(2, 8)}`;
		for (const [f, label] of [['pdf', 'PDF'], ['html', 'HTML (web page)']] as const) {
			const lab = append(formats, $('label.quiz-download-opt', { 'data-format': f }));
			const r = append(lab, $<HTMLInputElement>('input', { type: 'radio', name: group, value: f }));
			r.checked = download.format === f;
			r.disabled = download.busy || (f === 'pdf' && !canDownloadQuizPdf());
			append(lab, $('span', undefined, label));
			store.add(addDisposableListener(r, 'change', () => { if (r.checked) { download.format = f; } }));
		}
		if (mayHaveAnswers) {
			const ansLab = append(panel, $('label.quiz-download-opt.quiz-download-answers'));
			const ans = append(ansLab, $<HTMLInputElement>('input.quiz-download-answers-input', { type: 'checkbox' }));
			ans.checked = download.answers;
			ans.disabled = download.busy;
			append(ansLab, $('span', undefined, 'Include answers (an "Answer key" section at the end)'));
			store.add(addDisposableListener(ans, 'change', () => { download.answers = ans.checked; }));
		}
		const actions = append(panel, $('div.quiz-download-row'));
		const saveBtn = append(actions, accButton(download.busy ? 'Saving...' : 'Save file', 'primary', { icon: download.busy ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.save, small: true, className: 'quiz-download-save', attrs: { title: 'Choose where to save the file' } }));
		saveBtn.disabled = download.busy;
		const cancel = append(actions, accButton('Close', 'secondary', { small: true, className: 'quiz-download-close' }));
		cancel.disabled = download.busy;
		cancel.onclick = e => { e.preventDefault(); e.stopPropagation(); download.open = false; download.message = undefined; renderDownload(qs); };
		const status = append(panel, $('div.quiz-status.quiz-download-status', { 'aria-live': 'polite' }));
		if (download.message?.saved) {
			append(status, $('div.quiz-done', undefined, icon(Codicon.check), $('span', undefined, 'Saved: '), $('span.quiz-download-path', undefined, download.message.saved)));
		} else if (download.message?.sentence) {
			append(status, errorBox(download.message.sentence, download.message.raw));
		}
		saveBtn.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			download.busy = true;
			download.message = undefined;
			renderDownload(qs);
			void downloadQuiz(options.env, { title: options.title || 'Quiz', format: download.format, includeAnswers: mayHaveAnswers && download.answers, questions: qs })
				.then(uri => { download.message = uri ? { saved: uri.fsPath } : undefined; })
				.catch(err => { download.message = splitError(err, 'Could not save the file.'); })
				.finally(() => { download.busy = false; if (!store.isDisposed) { renderDownload(config.quizQuestions ?? []); } });
		};
	};

	// ---------------- not open yet, password, closed (CI-302) ----------------
	const gateTitle = (g: IQuizGate) => view === 'edit' || g.state === 'password' ? 'Password needed' : g.state === 'not-open-yet' ? 'Not open yet' : g.state === 'closed' ? 'Closed' : g.state === 'open' && !triesNow().problem ? 'No attempts left' : 'Not available';
	const timeText = (t: number) => formatLocalTime(new Date(t).toISOString()).slice(0, 16);
	const AUTO_SUBMITTED = 'Time was up, so the answers given until then were submitted automatically.';

	/** What the card shows in place of the questions. */
	const renderGate = (host: HTMLElement) => {
		const noAttempts = view === 'take' && gate.state === 'open';
		const panel = append(host, $('div.quiz-gate.acc-panel', { 'data-gate': view === 'edit' ? 'password' : noAttempts ? 'no-attempts' : gate.state }));
		const title = (i: ThemeIcon, text: string) => append(panel, $('div.quiz-gate-title', { role: 'status' }, icon(i), $('span', undefined, text)));
		if (view === 'edit') {
			title(Codicon.lock, 'This quiz has a password');
			if (gate.problem && !config.quizPassword?.hash) {
				append(panel, errorBox(gate.problem));
				return;
			}
			renderPassword(panel, 'Enter it to change the questions and settings.');
		} else if (noAttempts) {
			const t = triesNow();
			if (t.problem) {
				append(panel, errorBox(t.problem));
			} else {
				title(Codicon.circleSlash, 'No attempts left');
				append(panel, $('div.quiz-gate-score.quiz-tries', undefined, describeQuizTries(t, false) ?? ''));
			}
		} else if (gate.state === 'invalid') {
			append(panel, errorBox(gate.problem ?? ''));
		} else if (gate.state === 'not-open-yet') {
			title(Codicon.watch, `This quiz opens at ${timeText(gate.from!)}`);
			const left = append(panel, $('div.quiz-hint.quiz-gate-left'));
			const update = () => { left.textContent = `It opens here by itself in ${formatTimeLeft(gate.from! - now())}.`; };
			clocks.push(update);
			update();
		} else if (gate.state === 'closed') {
			title(Codicon.watch, `This quiz closed at ${timeText(gate.until!)}`);
			append(panel, $('div.quiz-gate-score', undefined, lastResult ? describeQuizResult(lastResult) : 'It was not taken.'));
			if (lastResult?.auto) {
				append(panel, $('div.quiz-hint', undefined, AUTO_SUBMITTED));
			}
			if (gate.locked && lastResult && quizShowsAnswers(config)) {
				renderPassword(panel, 'Enter the password to see your answers.');
			}
		} else {
			title(Codicon.lock, 'This quiz has a password');
			renderPassword(panel, 'Enter it to see the questions.');
			if (gate.until !== undefined) {
				append(panel, $('div.quiz-hint', undefined, `The quiz closes at ${timeText(gate.until)}.`));
			}
		}
	};

	/** The password box. What is typed is only compared here; it is not kept, saved or logged. */
	const renderPassword = (host: HTMLElement, hint: string) => {
		append(host, $('div.quiz-hint', undefined, hint));
		const row = append(host, $('div.quiz-password-row'));
		const input = append(row, $<HTMLInputElement>('input.quiz-password-input', { type: 'password', autocomplete: 'off', spellcheck: 'false', maxlength: String(QUIZ_PASSWORD_MAX_CHARS), placeholder: 'Password', 'aria-label': 'Password of this quiz' }));
		const btn = append(row, accButton('Open', 'primary', { icon: Codicon.unlock, small: true, className: 'quiz-password-open' }));
		const status = append(host, $('div.quiz-status.quiz-password-status', { 'aria-live': 'polite' }));
		let busy = false;
		const waiting = (until: number) => {
			const update = () => {
				const left = until - now();
				btn.disabled = left > 0;
				status.replaceChildren(...(left > 0 ? [errorBox(`Too many wrong passwords. Try again in ${formatTimeLeft(left)}.`)] : []));
				if (left <= 0) {
					clocks = clocks.filter(c => c !== update);
				}
			};
			clocks.push(update);
			update();
		};
		const open = async () => {
			const password = config.quizPassword;
			if (busy || btn.disabled || !password || !input.value) {
				return;
			}
			busy = btn.disabled = true;
			const r = await tryQuizPassword(cardKey, password, input.value, now);
			busy = btn.disabled = false;
			if (store.isDisposed || !input.isConnected) {
				return;
			}
			if (r.ok) {
				unlockQuizHere(password);
				if (!hasQuizAnswers(config.quizQuestions ?? [], answers)) {
					startedAt = now();
				}
				render();
				return;
			}
			input.value = '';
			input.focus();
			if (r.waitMs > 0) {
				waiting(now() + r.waitMs);
			} else {
				status.replaceChildren(errorBox('That password is not right.'));
			}
		};
		renderStore.add(addDisposableListener(input, 'keydown', (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); void open(); } }));
		btn.onclick = e => { e.preventDefault(); e.stopPropagation(); void open(); };
	};

	/** CI-302: opens, closes and submits by itself. */
	const tick = () => {
		if (counting) {
			clocks.forEach(c => c());
			return;
		}
		const next = gateNow();
		if (next.state === 'closed' && answering()) {
			submitQuiz(next.until);
		} else if (gateName(next) !== gateName(gate)) {
			if (view === 'take') {
				if (next.state === 'open' && !hasQuizAnswers(config.quizQuestions ?? [], answers)) {
					startedAt = now();
				}
				render();
			} else {
				gate = next;
			}
		}
		clocks.forEach(c => c());
	};
	/** Answers are being given and were not submitted yet. */
	const answering = () => options.mode === 'ticket' && !options.readOnly && !shown && triesNow().maySubmit && hasQuizAnswers(config.quizQuestions ?? [], answers);

	/** CI-305: after submitting, when the answers may not be seen. */
	const renderScoreOnly = (host: HTMLElement) => {
		const panel = append(host, $('div.quiz-gate.acc-panel', { 'data-gate': 'submitted' }));
		append(panel, $('div.quiz-gate-title', { role: 'status' }, icon(Codicon.check), $('span', undefined, 'Your answers were submitted')));
		append(panel, $('div.quiz-gate-score.quiz-score-line', undefined, describeQuizResult(shown)));
		append(panel, $('div.quiz-hint', undefined, 'The right answers of this quiz are not shown.'));
		if (!options.readOnly) {
			const actions = append(host, $('div.quiz-actions'));
			renderAgain(actions);
			if (shown?.pending) {
				renderScorePending(host, actions);
			}
		}
	};

	/** The AI scores every written answer that is not scored yet; only the total changes on the card. */
	const renderScorePending = (host: HTMLElement, actions: HTMLElement) => {
		const btn = append(actions, accButton('Score written answers with AI', 'secondary', { icon: Codicon.sparkle, className: 'quiz-ai-score-all-btn', attrs: { title: 'The AI compares the written answers with the key points and adds their points to the score' } }));
		const status = append(host, $('div.quiz-status'));
		btn.onclick = async e => {
			e.preventDefault();
			e.stopPropagation();
			btn.disabled = true;
			status.textContent = 'Scoring with AI...';
			const of = lastResult;
			try {
				for (const row of of?.questions.filter(q => q.pending) ?? []) {
					const q = (config.quizQuestions ?? []).find(x => x.id === row.id);
					const answer = of?.answers[row.id];
					if (!q) {
						continue;
					}
					const r = await scoreOpenAnswerWithAi(options.env, config, q, typeof answer === 'string' ? answer : '');
					if (!lastResult || lastResult.attempt !== of?.attempt || lastResult.submittedAt !== of.submittedAt) {
						return; // submitted again meanwhile: this score is not its
					}
					lastResult = applyOpenScore(lastResult, q, r);
					if (shown) {
						shown = lastResult;
					}
					save();
				}
				if (lastResult && !store.isDisposed) {
					options.onSubmitted?.(lastResult);
					render();
				}
			} catch (err) {
				btn.disabled = false;
				const se = splitError(err, 'Could not score the written answers with AI.');
				status.replaceChildren(errorBox(se.sentence, se.raw));
			}
		};
	};

	/** After submitting: "Try again" while another attempt is allowed, and how many are left (CI-307). */
	const renderAgain = (actions: HTMLElement) => {
		const t = triesNow();
		if (t.mayStart) {
			append(actions, againButton());
		}
		if (t.problem) {
			append(actions, errorBox(t.problem));
		}
		const text = describeQuizTries(t, false);
		if (text) {
			append(actions, $('span.quiz-hint.quiz-tries', undefined, text));
		}
	};

	const againButton = () => {
		const again = accButton('Try again', 'secondary', { icon: Codicon.debugRestart, className: 'quiz-again-btn', attrs: { title: 'Answer the questions again (the last result stays until you submit)' } });
		again.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			if (gateNow().state !== 'open') {
				tick();
				return;
			}
			if (!triesNow().mayStart) {
				render();
				return;
			}
			noteQuizBegun(cardKey, attemptKey(stateNow()));
			answers = {}; shown = undefined; plays = {}; foldAway('t:'); startedAt = now(); render(); saveNow();
		};
		return again;
	};

	// ---------------- Take ----------------
	const renderTake = (host: HTMLElement) => {
		const qs = config.quizQuestions ?? [];
		if (!qs.length) {
			append(host, $('div.quiz-empty', undefined, options.mode === 'ticket' && !options.readOnly ? 'No questions yet. Click "Edit questions" to write some or make them with AI.' : 'No questions yet.'));
			return;
		}
		const submitted = !!shown;
		if (submitted && !quizShowsAnswers(config)) {
			renderScoreOnly(host);
			return;
		}
		if (gate.state === 'closed') {
			append(host, $('div.quiz-notice', { role: 'status' }, icon(Codicon.watch), $('span', undefined, `This quiz closed at ${timeText(gate.until!)}. You can look at your answers.${shown?.auto ? ` ${AUTO_SUBMITTED}` : ''}`)));
		} else if (gate.until !== undefined && !submitted) {
			const until = gate.until;
			const text = $('span');
			const line = append(host, $('div.quiz-time-left', undefined, icon(Codicon.watch), text));
			const update = () => {
				const left = until - now();
				text.textContent = `Closes in ${formatTimeLeft(left)} (at ${timeText(until)}). Your answers are submitted by themselves then.`;
				line.classList.toggle('quiz-time-short', left <= QUIZ_LAST_MINUTES_MS);
			};
			clocks.push(update);
			update();
		}
		const tries = triesNow();
		const triesText = submitted ? undefined : describeQuizTries(tries, true);
		if (!submitted && !tries.maySubmit) {
			// CI-307: submitted elsewhere, or the limit cannot be read, while answers were being given here
			const lost = append(host, $('div.quiz-notice.quiz-tries-over', { role: 'status' }, icon(Codicon.warning), $('span', undefined, `${tries.problem ?? `The last attempt was used in the meantime (${triesText}).`} Your answers here cannot be submitted.`)));
			if (lastResult && !options.readOnly) {
				const show = append(lost, accButton('Show the last result', 'secondary', { small: true, className: 'quiz-show-result-btn', attrs: { title: 'Discards the answers given here' } }));
				show.onclick = e => { e.preventDefault(); e.stopPropagation(); answers = {}; shown = lastResult; foldAway('t:'); render(); };
			}
		} else if (triesText) {
			append(host, $('div.quiz-hint.quiz-tries', undefined, triesText));
		}
		const groups = quizTypeGroups(qs);
		const flow = groups.flatMap(g => g.entries.map(e => ({ group: `t:g:${g.type}`, key: `t:q:${e.q.id}` })));
		const wrap = append(host, $('div.quiz-groups'));
		const refreshers: (() => void)[] = [];
		const setAnswer = (qid: string, value: QuizAnswer) => { answers[qid] = value; refreshers.forEach(f => f()); };
		groups.forEach(group => {
			const groupStatus = $('span.quiz-group-status');
			const results = group.entries.map(e => shown?.questions.find(r => r.id === e.q.id));
			const count = group.entries.length;
			if (submitted) {
				const right = results.filter(r => r?.correct).length;
				const pending = results.filter(r => r?.pending).length;
				append(groupStatus, accPill(`${right} of ${count} right`, right === count ? 'success' : 'neutral', right === count ? Codicon.pass : undefined));
				if (pending) {
					append(groupStatus, accPill(`${pending} not scored yet`, 'warning', Codicon.circleSlash));
				}
			} else {
				const update = () => { groupStatus.textContent = `${group.entries.filter(e => isQuizAnswered(e.q, answers[e.q.id])).length} of ${count} answered`; };
				refreshers.push(update);
				update();
			}
			const groupBox = append(wrap, $('div.quiz-group', { 'data-question-type': group.type }));
			// one type only: its questions show at once
			const groupBody = fold(groupBox, `t:g:${group.type}`, [$('span.quiz-group-title', undefined, QUIZ_TYPE_LABELS[group.type]), $('span.quiz-group-count', undefined, `${count} question${count === 1 ? '' : 's'}`), groupStatus], groups.length === 1).body;
			const list = append(groupBody, $('ol.quiz-take-list'));
			group.entries.forEach(({ q, index }, at) => {
				const li = append(list, $('li.quiz-q', { 'data-question-id': q.id, 'data-question-type': q.type }));
				const res = results[at];
				const mark = $('span.quiz-q-state');
				const line = [$('span.quiz-q-num', undefined, `${index + 1}.`), $('span.quiz-fold-stem', undefined, quizStemLine(q.stem)), $('span.quiz-q-points', undefined, `${questionPoints(q)} point${questionPoints(q) === 1 ? '' : 's'}`), mark];
				if (res) {
					const label = res.pending ? 'Not scored yet' : res.correct ? 'Correct' : res.score > 0 ? `Partly right: ${res.score} / ${res.max}` : 'Wrong';
					append(mark, accPill(label, res.pending ? 'warning' : res.correct ? 'success' : res.score > 0 ? 'warning' : 'neutral', res.pending ? Codicon.circleSlash : res.correct ? Codicon.pass : res.score > 0 ? Codicon.warning : Codicon.error)).classList.add('quiz-q-mark');
				} else if (!submitted) {
					const update = () => { clearNode(mark); if (isQuizAnswered(q, answers[q.id])) { append(mark, $('span.quiz-q-answered', undefined, icon(Codicon.check), $('span', undefined, 'Answered'))); } };
					refreshers.push(update);
					update();
				}
				const key = `t:q:${q.id}`;
				const item = fold(li, key, line, qs.length === 1).body;
				const given = (shown?.answers ?? answers)[q.id];
				const fillInputs = q.type === 'fill' ? (i: number) => {
					const inp = $<HTMLInputElement>('input.quiz-blank', { type: 'text', 'aria-label': `Blank ${i + 1}`, 'data-blank': String(i), spellcheck: 'false' });
					inp.value = Array.isArray(given) ? given[i] ?? '' : '';
					// read-only (not disabled) after submit, so the learner's text stays plainly visible
					inp.readOnly = submitted || !!options.readOnly;
					inp.classList.toggle('quiz-submitted', submitted);
					if (submitted && q.blanks?.[i]) {
						inp.title = `Accepted: ${q.blanks[i].accepted.join(' | ')}`;
					}
					store.add(addDisposableListener(inp, 'input', () => {
						const cur = Array.isArray(answers[q.id]) ? [...answers[q.id] as string[]] : new Array(q.blanks?.length ?? 0).fill('');
						cur[i] = inp.value;
						setAnswer(q.id, cur);
					}));
					return inp;
				} : undefined;
				renderContent(item, q.stem, q, q.id, submitted, fillInputs);
				if (q.type === 'fill' && countBlanks(q.stem) === 0) {
					for (let i = 0; i < (q.blanks?.length ?? 0); i++) {
						append(item, fillInputs!(i));
					}
				}
				const controls = append(item, $('div.quiz-answer'));
				if (q.type === 'single' || q.type === 'multiple') {
					renderChoice(controls, q, given, submitted, setAnswer);
				} else if (q.type === 'open') {
					const ta = append(controls, $<HTMLTextAreaElement>('textarea.quiz-open-input', { rows: '4', placeholder: 'Write your answer', 'aria-label': 'Your answer' }));
					ta.value = typeof given === 'string' ? given : '';
					ta.readOnly = submitted || !!options.readOnly;
					store.add(addDisposableListener(ta, 'input', () => setAnswer(q.id, ta.value)));
				} else if (q.type === 'order') {
					renderOrder(controls, q, given, submitted, setAnswer);
				} else if (q.type === 'match') {
					renderQuizMatch(controls, q, {
						answer: Array.isArray(given) ? given : [], locked: submitted || !!options.readOnly, submitted, onChange: a => setAnswer(q.id, a),
						renderContent: (h, content, key) => renderContent(h, content, q, key, submitted),
						enlarge: (file, alt, from) => void mediaUrl(file).then(u => { if (u) { openImage(u, alt, from); } })
					}, renderStore);
				}
				if (submitted) {
					renderAfterSubmit(item, q, res);
				}
				const pos = flow.findIndex(f => f.key === key);
				const next = flow[pos + 1];
				if (next) {
					const nextBtn = append(append(item, $('div.quiz-next-row')), accButton('Next question', 'secondary', { icon: Codicon.arrowDown, small: true, className: 'quiz-next-btn', attrs: { title: 'Fold this question and open the next one' } }));
					nextBtn.onclick = e => {
						e.preventDefault();
						e.stopPropagation();
						folds.get(key)?.set(false);
						if (next.group !== flow[pos].group) {
							folds.get(flow[pos].group)?.set(false);
							folds.get(next.group)?.set(true);
						}
						const to = folds.get(next.key);
						to?.set(true);
						to?.toggle.focus({ preventScroll: true });
						to?.toggle.parentElement?.parentElement?.scrollIntoView({ block: 'nearest' });
					};
				}
			});
		});
		const actions = append(host, $('div.quiz-actions'));
		if (!options.readOnly) {
			if (!submitted && tries.maySubmit) {
				const submit = append(actions, accButton('Submit answers', 'primary', { icon: Codicon.check, className: 'quiz-submit-btn' }));
				submitButton = submit;
				submit.disabled = counting;
				submit.onclick = e => { e.preventDefault(); e.stopPropagation(); submitQuiz(); };
				const answered = append(actions, $('span.quiz-answered-line', { 'aria-live': 'polite' }));
				const update = () => { answered.textContent = `${qs.filter(q => isQuizAnswered(q, answers[q.id])).length} of ${qs.length} answered`; };
				refreshers.push(update);
				update();
			} else if (submitted && gate.state === 'open') {
				renderAgain(actions);
			}
		}
		if (notCounted && !submitted && tries.maySubmit) {
			append(host, errorBox(notCounted.sentence, notCounted.raw));
		}
		if (shown) {
			append(actions, $('span.quiz-score-line', undefined, describeQuizResult(shown)));
		}
	};

	const renderChoice = (host: HTMLElement, q: IQuizQuestion, given: QuizAnswer | undefined, submitted: boolean, setAnswer: (qid: string, value: QuizAnswer) => void) => {
		const multi = q.type === 'multiple';
		const chosen = new Set(typeof given === 'string' ? [given] : given ?? []);
		const group = `quiz-${q.id}-${Math.random().toString(36).slice(2, 8)}`;
		if (multi) {
			append(host, $('div.quiz-hint', undefined, 'Pick all that are right.'));
		}
		for (const opt of shuffledFor(q.id, q.options ?? [])) {
			const row = append(host, $('label.quiz-option', { 'data-option-id': opt.id }));
			const inp = append(row, $<HTMLInputElement>('input', { type: multi ? 'checkbox' : 'radio', name: group, value: opt.id }));
			inp.checked = chosen.has(opt.id);
			const locked = submitted || !!options.readOnly;
			if (locked) {
				// not "disabled" (a disabled radio / box is drawn grey, so the choice could not be seen): it stays as
				// drawn and cannot be changed
				inp.setAttribute('aria-disabled', 'true');
				inp.tabIndex = -1;
				row.classList.add('quiz-option-locked');
				store.add(addDisposableListener(row, 'click', e => e.preventDefault()));
			}
			renderContent(row, opt.content, q, `${q.id}.${opt.id}`, submitted);
			if (submitted && chosen.has(opt.id)) {
				row.classList.add('quiz-option-chosen');
				append(row, accPill('Your answer', 'accent', Codicon.account)).classList.add('quiz-your-answer');
			}
			if (submitted && opt.correct) {
				row.classList.add('quiz-option-correct');
				append(row, accPill('Right answer', 'success', Codicon.check));
			} else if (submitted && chosen.has(opt.id)) {
				row.classList.add('quiz-option-wrong');
			}
			store.add(addDisposableListener(inp, 'change', () => {
				if (multi) {
					const cur = new Set(Array.isArray(answers[q.id]) ? answers[q.id] as string[] : []);
					if (inp.checked) { cur.add(opt.id); } else { cur.delete(opt.id); }
					setAnswer(q.id, [...cur]);
				} else if (inp.checked) {
					setAnswer(q.id, opt.id);
				}
			}));
		}
	};

	const renderOrder = (host: HTMLElement, q: IQuizQuestion, given: QuizAnswer | undefined, submitted: boolean, setAnswer: (qid: string, value: QuizAnswer) => void) => {
		const items = q.items ?? [];
		const byId = new Map(items.map(i => [i.id, i]));
		let picked: string[] = (Array.isArray(given) ? given : []).filter(id => byId.has(id));
		append(host, $('div.quiz-hint', undefined, 'Put the needed items in the right order. Some items do not belong: leave them out.'));
		const wrap = append(host, $('div.quiz-order'));
		const draw = () => {
			clearNode(wrap);
			const mine = append(wrap, $('div.quiz-order-col.quiz-order-mine', undefined, $('div.quiz-order-title', undefined, 'Your order')));
			const pool = append(wrap, $('div.quiz-order-col.quiz-order-pool', undefined, $('div.quiz-order-title', undefined, 'Items')));
			if (!picked.length) {
				append(mine, $('div.quiz-order-empty', undefined, submitted ? 'Nothing was put in order.' : 'Click "Add" on an item to put it here.'));
			}
			let dragFrom = -1;
			picked.forEach((id, i) => {
				const it = byId.get(id)!;
				const row = append(mine, $('div.quiz-order-item', { 'data-item-id': id, draggable: submitted ? 'false' : 'true' }, $('span.quiz-order-pos', undefined, `${i + 1}`)));
				renderContent(row, it.content, q, `${q.id}.${id}`, submitted);
				if (submitted) {
					const correctIds = items.filter(x => !x.exclude).map(x => x.id);
					if (it.exclude) { append(row, accPill('Does not belong', 'warning', Codicon.warning)); } else if (correctIds[i] === id) { append(row, accPill('Right place', 'success', Codicon.check)); }
					return;
				}
				const btns = append(row, $('span.quiz-order-btns'));
				const up = append(btns, accIconButton(Codicon.arrowUp, 'Move up', undefined, 'quiz-order-up'));
				const down = append(btns, accIconButton(Codicon.arrowDown, 'Move down', undefined, 'quiz-order-down'));
				const out = append(btns, accButton('Leave out', 'secondary', { small: true, className: 'quiz-order-out' }));
				up.disabled = i === 0;
				down.disabled = i === picked.length - 1;
				const move = (to: number) => { const next = [...picked]; const [x] = next.splice(i, 1); next.splice(to, 0, x); picked = next; setAnswer(q.id, picked); draw(); };
				up.onclick = e => { e.preventDefault(); move(i - 1); };
				down.onclick = e => { e.preventDefault(); move(i + 1); };
				out.onclick = e => { e.preventDefault(); picked = picked.filter(x => x !== id); setAnswer(q.id, picked); draw(); };
				store.add(addDisposableListener(row, 'dragstart', () => { dragFrom = i; }));
				store.add(addDisposableListener(row, 'dragover', (e: DragEvent) => { e.preventDefault(); }));
				store.add(addDisposableListener(row, 'drop', (e: DragEvent) => { e.preventDefault(); if (dragFrom >= 0 && dragFrom !== i) { const next = [...picked]; const [x] = next.splice(dragFrom, 1); next.splice(i, 0, x); picked = next; setAnswer(q.id, picked); draw(); } }));
			});
			const left = shuffledFor(q.id, items).filter(it => !picked.includes(it.id));
			if (!left.length) {
				append(pool, $('div.quiz-order-empty', undefined, 'All items are used.'));
			}
			for (const it of left) {
				const row = append(pool, $('div.quiz-order-item', { 'data-item-id': it.id }));
				renderContent(row, it.content, q, `${q.id}.${it.id}`, submitted);
				if (submitted) {
					if (!it.exclude) { append(row, accPill('Was needed', 'warning', Codicon.warning)); }
					continue;
				}
				const add = append(row, accButton('Add', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-order-add' }));
				add.onclick = e => { e.preventDefault(); picked = [...picked, it.id]; setAnswer(q.id, picked); draw(); };
			}
		};
		draw();
	};

	const renderAfterSubmit = (item: HTMLElement, q: IQuizQuestion, res: IQuizResult['questions'][number] | undefined) => {
		const after = append(item, $('div.quiz-after'));
		if (q.type === 'fill') {
			append(after, $('div.quiz-correct-answer', undefined, `Accepted answers: ${(q.blanks ?? []).map((b, i) => `${i + 1}) ${b.accepted.join(' | ')}`).join('   ')}`));
		}
		if (q.type === 'order') {
			append(after, $('div.quiz-correct-answer', undefined, `Right order: ${(q.items ?? []).filter(i => !i.exclude).map((i, n) => `${n + 1}) ${contentText(i.content, true)}`).join('   ')}`));
		}
		if (q.type === 'match') {
			append(after, $('div.quiz-correct-answer.quiz-right-pairs', undefined, $('div', undefined, 'Right pairs:'), ...(q.pairs ?? []).map((p, i) => $('div', undefined, `${i + 1}) ${contentText(p.left, true)} - ${contentText(p.right, true)}`))));
		}
		if (q.type === 'open') {
			if (q.reference) {
				append(after, $('div.quiz-ref-label', undefined, 'Reference answer'));
				renderContent(after, q.reference, q, `${q.id}.ref`, true);
			}
			if (q.keyPoints?.length) {
				append(after, $('div.quiz-ref-label', undefined, 'Key points'));
				const ol = append(after, $('ol.quiz-key-points'));
				q.keyPoints.forEach(k => append(ol, $('li', undefined, k)));
			}
			if (res?.feedback) {
				append(after, $('div.quiz-feedback', undefined, `${res.scoredBy ? `AI (${res.scoredBy})` : 'AI'}: ${res.score} / ${res.max}. ${res.feedback}`));
			}
			if (!options.readOnly) {
				const scoreBtn = append(after, accButton(res?.pending ? 'Score with AI' : 'Score again with AI', 'secondary', { icon: Codicon.sparkle, small: true, className: 'quiz-ai-score-btn', attrs: { title: 'The AI compares your answer with the key points and gives a score and a short comment' } }));
				const status = append(after, $('div.quiz-status'));
				scoreBtn.onclick = async e => {
					e.preventDefault();
					e.stopPropagation();
					if (!shown) {
						return;
					}
					scoreBtn.disabled = true;
					status.textContent = 'Scoring with AI...';
					try {
						const answer = typeof shown.answers[q.id] === 'string' ? shown.answers[q.id] as string : '';
						const r = await scoreOpenAnswerWithAi(options.env, config, q, answer);
						shown = applyOpenScore(shown, q, r);
						lastResult = shown;
						save();
						options.onSubmitted?.(shown);
						render();
					} catch (err) {
						scoreBtn.disabled = false;
						const se = splitError(err, 'Could not score the answer with AI.');
						status.replaceChildren(errorBox(se.sentence, se.raw));
					}
				};
			}
		}
		if (q.explanation && !isContentEmpty(q.explanation)) {
			append(after, $('div.quiz-ref-label', undefined, 'Explanation'));
			renderContent(after, q.explanation, q, `${q.id}.exp`, true);
		}
		if (q.source) {
			append(after, $('div.quiz-source', undefined, `Source: ${q.source.material}${q.source.location ? `, ${q.source.location}` : ''}${q.source.quote ? ` - "${q.source.quote}"` : ''}`));
		}
	};

	/** `closedAt`: closing time, when the card submits by itself. */
	const submitQuiz = (closedAt?: number) => {
		if (closedAt === undefined && gateNow().state !== 'open') {
			tick();
			return;
		}
		if (config.quizAttemptsAllowed !== undefined && config.quizAttemptsAllowed !== null) {
			void submitLimited(closedAt);
			return;
		}
		const result = count(answers, closedAt);
		save();
		submitted(result, closedAt);
	};
	/** Scores the answers as the next attempt. */
	const count = (given: Readonly<Record<string, QuizAnswer>>, closedAt?: number): IQuizResult => {
		attempts += 1;
		attemptsUnreadable = undefined;
		const submittedAt = closedAt === undefined ? now() : Math.min(closedAt, now());
		const result = scoreQuiz(config.quizQuestions ?? [], given, { attempt: attempts, startedAt: Math.min(startedAt, submittedAt), submittedAt, ...(closedAt !== undefined ? { auto: true } : {}) });
		lastResult = result;
		shown = result;
		foldAway('t:');
		return result;
	};
	const submitted = (result: IQuizResult, closedAt?: number) => {
		notCounted = undefined;
		options.onSubmitted?.(result);
		if (closedAt !== undefined && view === 'edit') {
			// (someone changes questions: the box they are in stays)
			gate = gateNow();
			remember();
			renderOutput();
		} else {
			render();
		}
	};

	/** CI-307: takes over the attempts the ticket has now (submitted or reset elsewhere). Fails when they cannot be read. */
	const readState = async (): Promise<void> => {
		if (!options.readSaved) {
			return;
		}
		const stored = await options.readSaved();
		const saved = normalizeQuizTicketValue(stored) ?? {};
		if (attemptKey(saved) !== attemptKey(stateNow()) || saved.quizAttemptsUnreadable !== attemptsUnreadable) {
			if (stored !== undefined) {
				options.onSavedElsewhere?.(stored);
			}
			lastResult = saved.quizLastResult;
			attempts = attemptsOf(saved);
			attemptsUnreadable = saved.quizAttemptsUnreadable;
			plays = { ...(saved.quizPlays ?? {}) };
		}
	};

	/**
	 * CI-307: a submit of a quiz with a limit: the attempts in the ticket are read, checked and written in one turn, so two
	 * devices that submit at the same moment never get one attempt too many.
	 */
	const submitLimited = async (closedAt?: number) => {
		if (counting) {
			return;
		}
		counting = true;
		notCounted = undefined;
		if (submitButton) { submitButton.disabled = true; }
		const mine = answers;
		const given = { ...answers };
		let result: IQuizResult | undefined;
		try {
			await inQuizTurn(options.env.ticketFolder, async () => {
				await readState();
				if (store.isDisposed || !triesNow().maySubmit) {
					return; // (drawn again meanwhile: the answers are still there, nothing was counted)
				}
				result = count(given, closedAt);
				save();
				const name = attemptKey(stateNow());
				await readState();
				if (attemptKey(stateNow()) !== name) {
					notCounted = { sentence: attempts >= result.attempt ? 'This quiz was submitted somewhere else at the same moment, so your answers were not counted. Submit again to count them as a new attempt.' : 'Your answers could not be saved in the ticket, so they were not counted. Submit them again.' };
					result = undefined;
				}
			});
		} catch (e) {
			result = undefined;
			notCounted = { sentence: 'The attempts made so far could not be read from the ticket, so your answers were not counted. Submit them again.', raw: (e as Error)?.message ?? String(e) };
		}
		counting = false;
		if (result) {
			if (store.isDisposed) {
				// the page drew the card again meanwhile: the new one shows the result
				for (const k of Object.keys(mine)) { delete mine[k]; }
				quizListeners.get(options.sessionKey ?? '')?.forEach(l => l(stateNow(), JSON.stringify(quizOwnSettings(template, config, stateNow()))));
				options.onSubmitted?.(result);
			} else {
				submitted(result, closedAt);
			}
			return;
		}
		shown = undefined;
		if (!store.isDisposed) {
			if (view === 'edit') { gate = gateNow(); remember(); renderOutput(); accessChanged(); } else { render(); }
		}
	};

	/** CI-307: the author sets the count back to 0. `expected`: the attempt the question before it named. */
	const resetAttempts = async (expected: string): Promise<'done' | 'changed'> => {
		counting = true;
		try {
			return await inQuizTurn(options.env.ticketFolder, async () => {
				await readState();
				if (store.isDisposed || attemptKey(stateNow()) !== expected) {
					return 'changed';
				}
				lastResult = shown = attemptsUnreadable = undefined;
				attempts = 0;
				plays = {};
				answers = {};
				notCounted = undefined;
				startedAt = now();
				session.known = attemptKey({});
				save();
				await readState();
				if (attempts || lastResult) {
					throw new Error('The ticket still has the attempts.');
				}
				return 'done';
			});
		} finally {
			counting = false;
		}
	};

	// ---------------- Output ----------------
	const renderOutput = () => {
		clearNode(outputHost);
		const copy = accIconButton(Codicon.copy, 'Copy output', undefined, 'acc-output-copy quiz-output-copy');
		copy.onclick = e => { e.preventDefault(); e.stopPropagation(); options.copyText?.(lastResult ? JSON.stringify(answersVisible() ? lastResult : quizTotals(lastResult), null, 2) : 'Not taken yet.'); };
		const box = $('div.acc-output.quiz-output');
		if (!lastResult) {
			append(box, $('span.acc-output-empty', undefined, 'Not taken yet. Answer the questions and click Submit answers.'));
		} else {
			append(box, $('div.quiz-output-line', undefined, describeQuizResult(lastResult)));
			append(box, $('div.quiz-output-when', undefined, `Submitted: ${formatLocalTime(lastResult.submittedAt)}${lastResult.auto ? ' (automatically at closing time)' : ''}`));
		}
		if (lastResult && answersVisible()) {
			const rowsBox = append(box, $('div.quiz-output-detail'));
			const tbl = append(fold(rowsBox, 'o:rows', [$('span', undefined, 'Score of each question')]).body, $('div.quiz-output-rows'));
			lastResult.questions.forEach((r, i) => {
				append(tbl, $('div.quiz-output-row', { 'data-question-id': r.id }, $('span', undefined, `${i + 1}. ${QUIZ_TYPE_LABELS[r.type]}`), $('span', undefined, r.pending ? 'not scored yet' : `${r.score} / ${r.max}`)));
			});
		}
		const section = append(outputHost, accSection('acc-output-section quiz-output-section', ...accSectionHeader('Output', { aside: [copy] }), box));
		if (view === 'edit' && !gate.locked && !quizShowsAnswers(config) && lastResult?.pending && options.mode === 'ticket' && !options.readOnly) {
			// (the learner has no button for it after closing time)
			renderScorePending(section, append(section, $('div.quiz-actions')));
		}
	};

	// ---------------- Edit ----------------
	let listedMaterials: readonly IQuizMaterialItem[] | undefined;
	const renderEdit = (host: HTMLElement) => {
		const ro = !!options.readOnly;
		// Material
		// UI-213: with questions there, the material, the AI settings and the questions fold to one line each
		const has = !!config.quizQuestions?.length;
		const matInfo = $('span.quiz-fold-info');
		const mat = fold(append(host, accSection('quiz-material-section')), 'e:material', [$('span.quiz-group-title', undefined, 'Material'), matInfo], !has).body;
		append(mat, $('div.quiz-hint', undefined, options.env.ticketFolder ? 'Paste or speak text, add files, and tick what to make questions from.' : 'Paste or speak text to make questions from.'));
		const paste = append(mat, $<HTMLTextAreaElement>('textarea.quiz-material-text', { rows: '4', placeholder: 'Paste study text here', 'aria-label': 'Pasted material' }));
		paste.value = config.quizMaterialText ?? '';
		paste.disabled = ro;
		store.add(addDisposableListener(paste, 'input', () => { config.quizMaterialText = paste.value; saveSoon(); }));
		store.add(addDisposableListener(paste, 'change', () => { saveNow(); void drawMaterials(); }));
		// CI-317: talk instead of typing (the text is saved and listed like typed text)
		const pasteMic = attachVoiceInput(paste, { isReadOnly: () => ro });
		if (pasteMic) {
			renderStore.add(pasteMic);
		}
		// CI-317: files from the computer, copied into the ticket's attachments and ticked
		if (options.env.ticketFolder && !ro) {
			const row = append(mat, $('div.quiz-material-add'));
			const fileInput = append(row, $<HTMLInputElement>('input.quiz-material-file-input', { type: 'file', multiple: 'true', accept: QUIZ_MATERIAL_ACCEPT, style: 'display: none;', 'aria-label': 'Material files' }));
			const addBtn = append(row, accButton('Add files', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-material-add-btn', attrs: { title: 'Pick PDF, Word, text, image, audio or video files from this computer. They are copied into the attachments of the ticket.' } }));
			const status = append(mat, $('div.quiz-material-add-status', { role: 'status' }));
			addBtn.onclick = e => { e.preventDefault(); fileInput.value = ''; fileInput.click(); };
			store.add(addDisposableListener(fileInput, 'change', async () => {
				const files = [...fileInput.files ?? []];
				if (!files.length) {
					return;
				}
				clearNode(status);
				addBtn.disabled = true;
				const added: string[] = [];
				for (const f of files) {
					try {
						added.push(await addQuizMaterialFile(options.env, f.name, new Uint8Array(await f.arrayBuffer())));
					} catch (err) {
						append(status, errorBox(`Could not add ${f.name}.`, (err as Error).message));
					}
				}
				addBtn.disabled = false;
				// no ticks saved yet means everything is ticked, the new files too
				if (added.length && config.quizMaterialSources) {
					config.quizMaterialSources = [...new Set([...config.quizMaterialSources, ...added])];
					saveNow();
				}
				await drawMaterials(true);
			}));
		}
		const matList = append(mat, $('div.quiz-material-list'));
		const drawMaterials = async (again = false) => {
			let items: IQuizMaterialItem[];
			try {
				items = await listQuizMaterials(options.env, config);
			} catch (e) {
				listedMaterials = undefined;
				matList.replaceChildren(errorBox('Could not list the material.', (e as Error).message));
				return;
			}
			if (again || JSON.stringify(items) !== JSON.stringify(listedMaterials) || !matList.hasChildNodes()) {
				showMaterials(items);
			}
		};
		const showMaterials = (items: readonly IQuizMaterialItem[]) => {
			listedMaterials = items;
			clearNode(matList);
			const showCount = () => { matInfo.textContent = items.length ? `${chosenMaterials(items, config).length} of ${items.length} ticked` : 'None yet'; };
			showCount();
			if (!items.length) {
				append(matList, $('div.quiz-hint', undefined, options.env.ticketFolder ? 'No material yet: paste text or add files above, or add a text / audio card to the ticket.' : 'In a template only pasted text is material; tickets also offer their own files and cards.'));
				return;
			}
			const chosen = new Set(chosenMaterials(items, config).map(i => i.id));
			for (const it of items) {
				const row = append(matList, $('label.quiz-material-item', { 'data-material-id': it.id }));
				const cb = append(row, $<HTMLInputElement>('input', { type: 'checkbox' }));
				cb.checked = chosen.has(it.id);
				cb.disabled = ro;
				append(row, icon(it.kind === 'pdf' ? Codicon.filePdf : it.kind === 'audio' ? Codicon.unmute : it.kind === 'video' ? Codicon.deviceCameraVideo : it.kind === 'image' ? Codicon.fileMedia : it.kind === 'card' ? Codicon.symbolField : Codicon.file));
				append(row, $('span.quiz-material-name', undefined, it.name), $('span.quiz-material-detail', undefined, it.detail));
				store.add(addDisposableListener(cb, 'change', () => {
					const now2 = new Set(chosenMaterials(items, config).map(i => i.id));
					if (cb.checked) { now2.add(it.id); } else { now2.delete(it.id); }
					config.quizMaterialSources = items.map(i => i.id).filter(id => now2.has(id));
					showCount();
					saveNow();
				}));
			}
		};
		// UI-215: what was listed last is there at once, so the page keeps its height
		if (listedMaterials) {
			showMaterials(listedMaterials);
		}
		void drawMaterials();

		// AI
		const aiSec = append(host, accSection('quiz-ai-section'));
		const ai = fold(aiSec, 'e:ai', [$('span.quiz-group-title', undefined, 'Make questions with AI')], !has).body;
		const gen = config.quizGenerate ?? {};
		const counts = append(ai, $('div.quiz-counts'));
		for (const t of QUIZ_QUESTION_TYPES) {
			const lab = append(counts, $('label.quiz-count', undefined, $('span', undefined, QUIZ_TYPE_LABELS[t])));
			const inp = append(lab, $<HTMLInputElement>('input.quiz-count-input', { type: 'number', min: '0', max: '50', step: '1', 'data-type': t, 'aria-label': `${QUIZ_TYPE_LABELS[t]}: how many` }));
			inp.value = String(gen.counts?.[t] ?? 0);
			inp.disabled = ro;
			store.add(addDisposableListener(inp, 'change', () => {
				const n = Math.max(0, Math.min(50, Math.floor(Number(inp.value) || 0)));
				config.quizGenerate = { ...config.quizGenerate, counts: { ...config.quizGenerate?.counts, [t]: n } };
				saveNow();
			}));
		}
		const opts = append(ai, $('div.quiz-gen-options'));
		const diff = append(append(opts, $('label.quiz-gen-opt', undefined, $('span', undefined, 'Difficulty'))), $<HTMLSelectElement>('select.quiz-difficulty.acc-select', { 'aria-label': 'Difficulty' }));
		for (const d of ['easy', 'medium', 'hard']) {
			append(diff, $<HTMLOptionElement>('option', { value: d }, d[0].toUpperCase() + d.slice(1)));
		}
		diff.value = gen.difficulty ?? 'medium';
		diff.disabled = ro;
		store.add(addDisposableListener(diff, 'change', () => { config.quizGenerate = { ...config.quizGenerate, difficulty: diff.value as QuizDifficulty }; saveNow(); }));
		const lang = append(append(opts, $('label.quiz-gen-opt', undefined, $('span', undefined, 'Language'))), $<HTMLInputElement>('input.quiz-language', { type: 'text', placeholder: 'Same as the material', 'aria-label': 'Language of the questions' }));
		lang.value = gen.language ?? '';
		lang.disabled = ro;
		store.add(addDisposableListener(lang, 'change', () => { config.quizGenerate = { ...config.quizGenerate, language: lang.value.trim() || undefined }; saveNow(); }));
		// CI-229: the author's instructions, sent with the material (Make questions, Regenerate, a ticket run)
		const instrBox = append(ai, $('div.quiz-instructions'));
		append(instrBox, $('label.quiz-instructions-label', { for: `quiz-instructions-${instructionsIds++}` }, 'Instructions for the AI (optional)'));
		append(instrBox, $('div.quiz-hint.quiz-instructions-hint', undefined, 'The AI does these first and decides the rest within the settings above.'));
		const instr = append(instrBox, $<HTMLTextAreaElement>('textarea.quiz-instructions-text', {
			id: `quiz-instructions-${instructionsIds - 1}`, rows: '3', 'aria-label': 'Instructions for the AI (optional)',
			placeholder: 'e.g. More scenario questions. Questions 3-5 about the contract clauses.'
		}));
		instr.value = config.quizInstructions ?? '';
		instr.disabled = ro;
		store.add(addDisposableListener(instr, 'input', () => { config.quizInstructions = instr.value; saveSoon(); }));
		store.add(addDisposableListener(instr, 'change', () => saveNow()));
		const mic = attachVoiceInput(instr, { isReadOnly: () => ro }); // CI-224: talk instead of typing
		if (mic) {
			renderStore.add(mic);
		}
		const modelRow = append(ai, $('div.quiz-model-row'));
		const model = quizModelOf(options.env, config);
		append(modelRow, $('span.quiz-model-label', undefined, 'Model: '), $('span.quiz-model-name', undefined, model ? `${model.providerId ? `${model.providerId} / ` : ''}${model.modelId}${config.targetModel ? '' : ' (Default Model)'}` : 'none (set a Default Model in Settings)'));
		const modelInput = append(modelRow, $<HTMLInputElement>('input.quiz-model-input', { type: 'text', placeholder: 'Other model ID', 'aria-label': 'Model ID for this card (empty: the Default Model)', title: 'Model ID for this card (empty: the Default Model)' }));
		modelInput.value = config.targetModel ?? '';
		modelInput.disabled = ro;
		store.add(addDisposableListener(modelInput, 'change', () => { config.targetModel = modelInput.value.trim() || undefined; if (!config.targetModel) { config.targetProvider = undefined; config.targetCredentialId = undefined; } saveNow(); render(); }));
		const onRunRow = append(ai, $('label.quiz-on-run'));
		const onRun = append(onRunRow, $<HTMLInputElement>('input.quiz-on-run-input', { type: 'checkbox' }));
		onRun.checked = config.quizGenerateOnRun === true;
		onRun.disabled = ro;
		append(onRunRow, $('span', undefined, 'When the ticket runs and this card has no questions yet, make them with AI'));
		store.add(addDisposableListener(onRun, 'change', () => { config.quizGenerateOnRun = onRun.checked; saveNow(); }));
		const genBtn = append(ai, accButton('Make questions', 'primary', { icon: Codicon.sparkle, className: 'quiz-generate-btn', attrs: { title: 'Read the ticked material and ask the AI for the questions set above; they are added below as drafts you can change' } }));
		genBtn.disabled = ro;
		const genStatus = append(aiSec, $('div.quiz-status.quiz-generate-status')) /* outside the fold: the result shows also when it is folded */;
		if (Date.now() - genAt > GEN_MESSAGE_MS) {
			genNotes = [];
			genAiNotes = [];
		}
		if (genNotes.length) {
			append(genStatus, $('div.quiz-done', undefined, genNotes[0]));
			for (const p of genNotes.slice(1)) {
				append(genStatus, $('div.quiz-warn', undefined, icon(Codicon.warning), $('span', undefined, p)));
			}
			genNotes = [];
		}
		for (const n of genAiNotes) {
			append(genStatus, $('div.quiz-ai-note', undefined, icon(Codicon.info), $('span', undefined, `Note from the AI: ${n}`)));
		}
		genAiNotes = [];
		genBtn.onclick = async e => {
			e.preventDefault();
			e.stopPropagation();
			genBtn.disabled = true;
			clearNode(genStatus);
			const progress = append(genStatus, $('div.quiz-progress', undefined, 'Reading the material...'));
			try {
				const { docs, errors } = await readChosenMaterials(options.env, config, { cache: readCache, onProgress: t => { progress.textContent = t; } });
				const readNotes = errors.map(err => `Could not read ${err}`);
				for (const note of readNotes) {
					append(genStatus, $('div.quiz-warn', undefined, icon(Codicon.warning), $('span', undefined, note)));
				}
				const res = await generateQuizQuestions(options.env, config, docs, (config.quizQuestions ?? []).map(q => q.id), t => { progress.textContent = t; });
				config.quizQuestions = [...(config.quizQuestions ?? []), ...res.questions];
				genAiNotes = res.notes;
				genAt = Date.now();
				genNotes = [`Added ${res.questions.length} question${res.questions.length === 1 ? '' : 's'} made by ${res.model.providerId ? `${res.model.providerId} / ` : ''}${res.model.modelId} (${res.calls} call${res.calls === 1 ? '' : 's'}). Check them below.`, ...readNotes, ...res.problems.slice(0, 8)];
				save();
				render();
			} catch (err) {
				progress.remove();
				const se = splitError(err, 'Could not make the questions.');
				append(genStatus, errorBox(se.sentence, se.raw));
				genBtn.disabled = false;
			}
		};

		renderAccess(host, has);

		// Questions
		const qs = config.quizQuestions ?? [];
		const qSec = fold(append(host, accSection('quiz-questions-section')), 'e:questions', [$('span.quiz-group-title', undefined, 'Questions'), $('span.quiz-fold-info', undefined, String(qs.length))], !has).body;
		if (!qs.length) {
			append(qSec, $('div.quiz-hint', undefined, 'No questions yet. Add one below or make them with AI.'));
		}
		qs.forEach((q, i) => renderQuestionEditor(qSec, q, i));
		if (!ro) {
			const addRow = append(qSec, $('div.quiz-add-row'));
			const typeSel = append(addRow, $<HTMLSelectElement>('select.quiz-add-type.acc-select', { 'aria-label': 'Type of the new question' }));
			for (const t of QUIZ_QUESTION_TYPES) {
				append(typeSel, $<HTMLOptionElement>('option', { value: t }, QUIZ_TYPE_LABELS[t]));
			}
			const addBtn = append(addRow, accButton('Add question', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-add-btn' }));
			addBtn.onclick = e => {
				e.preventDefault();
				const t = typeSel.value as QuizQuestionType;
				const ids = new Set(qs.map(x => x.id));
				let n = qs.length + 1;
				while (ids.has(`q${n}`)) { n++; }
				config.quizQuestions = [...qs, newQuestion(t, `q${n}`)];
				open['e:questions'] = open[`e:q:q${n}`] = true;
				save();
				render();
			};
		}
	};

	// ---------------- Edit: times, password and answers (CI-302, CI-305) ----------------
	/** CI-307: draws what the edit view says about the attempts again (submitted elsewhere meanwhile). */
	let accessChanged = () => { };
	const renderAccess = (host: HTMLElement, folded: boolean) => {
		const ro = !!options.readOnly;
		const info = $('span.quiz-fold-info');
		const problem = quizAccessProblem(config.quizAccess);
		const sec = fold(append(host, accSection('quiz-access-section')), 'e:access', [$('span.quiz-group-title', undefined, 'Times, password and answers'), info], !folded || !!problem || !!triesNow().problem).body;
		const showInfo = () => {
			const from = quizTime(config.quizAccess?.from);
			const until = quizTime(config.quizAccess?.until);
			const limit = quizAttemptLimit(config.quizAttemptsAllowed);
			info.textContent = [
				quizAccessProblem(config.quizAccess) ? 'times cannot be used' : from === undefined && until === undefined ? 'always open' : [from !== undefined ? `opens ${timeText(from)}` : '', until !== undefined ? `closes ${timeText(until)}` : ''].filter(Boolean).join(', '),
				config.quizPassword ? 'password set' : 'no password', quizShowsAnswers(config) ? 'answers shown' : 'answers not shown',
				...(limit !== undefined ? [`${limit} attempt${limit === 1 ? '' : 's'} allowed`] : quizAttemptsProblem(config.quizAttemptsAllowed) ? ['attempts allowed cannot be read'] : [])
			].join('; ');
		};
		/** On a ticket, "none" is said when the template has one. */
		const keepAccess = (a: IQuizAccess) => { config.quizAccess = a.from || a.until || (options.mode === 'ticket' && template.quizAccess) ? a : undefined; };

		append(sec, $('div.quiz-hint', undefined, 'Outside these times nobody can see or answer the questions, here and on the phone. Empty: no limit. The time of this computer counts.'));
		const times = append(sec, $('div.quiz-access-times'));
		const status = append(sec, $('div.quiz-status.quiz-access-status', { 'aria-live': 'polite' }));
		if (problem) {
			append(status, errorBox(problem));
		}
		const boxes = ([['from', 'Opens at', 'quiz-opens-at'], ['until', 'Closes at', 'quiz-closes-at']] as const).map(([key, label, cls]) => {
			const lab = append(times, $('label.quiz-gen-opt', undefined, $('span', undefined, label)));
			const input = append(lab, $<HTMLInputElement>(`input.quiz-date-input.${cls}`, { type: 'datetime-local', max: '9999-12-31T23:59', 'aria-label': label }));
			input.value = toLocalInput(config.quizAccess?.[key]);
			input.disabled = ro;
			const clear = accIconButton(Codicon.close, `Clear "${label}"`, undefined, `${cls}-clear`);
			clear.style.visibility = input.value ? '' : 'hidden';
			if (!ro) {
				append(times, clear);
			}
			return { key, input, clear };
		});
		let timer: ReturnType<typeof setTimeout> | undefined;
		const commit = () => {
			if (timer) { clearTimeout(timer); timer = undefined; }
			if (store.isDisposed || boxes.some(b => b.input.validity.badInput)) {
				return; // a date that is only half typed
			}
			const next: { from?: string; until?: string } = {};
			for (const { key, input, clear } of boxes) {
				clear.style.visibility = input.value ? '' : 'hidden';
				// (seconds of a time set by a tool stay while its minute stays)
				const kept = config.quizAccess?.[key];
				const iso = input.value === toLocalInput(kept) ? (quizTime(kept) !== undefined ? kept : undefined) : fromLocalInput(input.value);
				if (iso) { next[key] = iso; }
			}
			if (next.from && next.until && quizTime(next.until)! <= quizTime(next.from)!) {
				status.replaceChildren(errorBox('"Closes at" must be later than "Opens at". This change is not saved.'));
				return;
			}
			clearNode(status);
			if (next.from !== config.quizAccess?.from || next.until !== config.quizAccess?.until) {
				keepAccess(next);
				gate = gateNow();
				showInfo();
				saveNow();
			}
		};
		for (const { input, clear } of boxes) {
			renderStore.add(addDisposableListener(input, 'change', () => { if (timer) { clearTimeout(timer); } timer = setTimeout(commit, 900); }));
			renderStore.add(addDisposableListener(input, 'blur', commit));
			clear.onclick = e => { e.preventDefault(); e.stopPropagation(); input.value = ''; commit(); };
		}
		renderStore.add(toDisposable(() => { if (timer) { clearTimeout(timer); } }));

		const pw = append(sec, $('div.quiz-access-password'));
		const drawPassword = (asking: boolean): HTMLInputElement | undefined => {
			clearNode(pw);
			const row = append(pw, $('div.quiz-password-row'));
			append(row, icon(config.quizPassword ? Codicon.lock : Codicon.unlock), $('span.quiz-password-state', undefined, config.quizPassword ? 'A password is needed to see the questions.' : 'No password: everybody who opens the ticket can see the questions.'));
			if (ro) {
				return undefined;
			}
			if (!asking) {
				const set = append(row, accButton(config.quizPassword ? 'Change password' : 'Set password', 'secondary', { icon: Codicon.key, small: true, className: 'quiz-password-set' }));
				set.onclick = e => { e.preventDefault(); e.stopPropagation(); drawPassword(true)?.focus(); };
				if (config.quizPassword) {
					const rm = append(row, accButton('Remove password', 'secondary', { icon: Codicon.trash, small: true, className: 'quiz-password-remove' }));
					rm.onclick = e => { e.preventDefault(); e.stopPropagation(); keepPassword(undefined); };
				}
				return undefined;
			}
			const form = append(pw, $('div.quiz-password-row'));
			const input = append(form, $<HTMLInputElement>('input.quiz-password-new', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', maxlength: String(QUIZ_PASSWORD_MAX_CHARS), placeholder: 'New password', 'aria-label': 'New password of this quiz' }));
			const show = append(form, $('label.quiz-gen-opt'));
			const showBox = append(show, $<HTMLInputElement>('input.quiz-password-show', { type: 'checkbox' }));
			append(show, $('span', undefined, 'Show'));
			renderStore.add(addDisposableListener(showBox, 'change', () => { input.type = showBox.checked ? 'text' : 'password'; }));
			const ok = append(form, accButton('Save password', 'primary', { icon: Codicon.save, small: true, className: 'quiz-password-save' }));
			const cancel = append(form, accButton('Cancel', 'secondary', { small: true, className: 'quiz-password-cancel' }));
			append(pw, $('div.quiz-hint', undefined, 'Tell it to the learners yourself: it is not kept as text and cannot be shown again.'));
			const note = append(pw, $('div.quiz-status'));
			const savePassword = async () => {
				const problem = quizPasswordProblem(input.value);
				if (problem) {
					note.replaceChildren(errorBox(problem));
					return;
				}
				ok.disabled = cancel.disabled = true;
				const next = await hashQuizPassword(input.value);
				input.value = '';
				if (!store.isDisposed) {
					unlockQuizHere(next);
					keepPassword(next);
				}
			};
			ok.onclick = e => { e.preventDefault(); e.stopPropagation(); void savePassword(); };
			cancel.onclick = e => { e.preventDefault(); e.stopPropagation(); drawPassword(false); };
			renderStore.add(addDisposableListener(input, 'keydown', (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); if (!ok.disabled) { void savePassword(); } } }));
			return input;
		};
		const keepPassword = (next: IQuizPassword | undefined) => {
			config.quizPassword = next ?? (options.mode === 'ticket' && template.quizPassword ? null : undefined);
			gate = gateNow();
			showInfo();
			saveNow();
			if (pw.isConnected) {
				drawPassword(false);
			}
		};
		drawPassword(false);

		const ansRow = append(sec, $('label.quiz-on-run'));
		const ans = append(ansRow, $<HTMLInputElement>('input.quiz-show-answers-input', { type: 'checkbox' }));
		ans.checked = quizShowsAnswers(config);
		ans.disabled = ro;
		append(ansRow, $('span', undefined, 'Show answers after submitting (off: the learner sees only the total score)'));
		renderStore.add(addDisposableListener(ans, 'change', () => {
			config.quizShowAnswers = ans.checked ? (options.mode === 'ticket' && template.quizShowAnswers === false ? true : undefined) : false;
			showInfo();
			saveNow();
			renderOutput();
		}));

		// CI-307
		const attemptsBox = append(sec, $('div.quiz-access-attempts'));
		const allowedRow = append(attemptsBox, $('div.quiz-access-times'));
		const allowedLabel = append(allowedRow, $('label.quiz-gen-opt', undefined, $('span', undefined, 'Attempts allowed')));
		const allowedInput = append(allowedLabel, $<HTMLInputElement>('input.quiz-attempts-allowed', { type: 'number', min: '1', step: '1', placeholder: 'No limit', 'aria-label': 'Attempts allowed' }));
		allowedInput.disabled = ro;
		const allowedClear = accIconButton(Codicon.close, 'Clear "Attempts allowed"', undefined, 'quiz-attempts-clear');
		if (!ro) {
			append(allowedRow, allowedClear);
		}
		append(attemptsBox, $('div.quiz-hint', undefined, 'Empty: no limit. Each submit counts, here and on the phone together.'));
		const allowedStatus = append(attemptsBox, $('div.quiz-status.quiz-attempts-status', { 'aria-live': 'polite' }));
		const usedBox = append(attemptsBox, $('div.quiz-attempts-used'));
		const drawAllowed = () => {
			allowedInput.value = String(quizAttemptLimit(config.quizAttemptsAllowed) ?? '');
			allowedClear.style.visibility = config.quizAttemptsAllowed === undefined || config.quizAttemptsAllowed === null ? 'hidden' : '';
			const wrong = quizAttemptsProblem(config.quizAttemptsAllowed);
			allowedStatus.replaceChildren(...(wrong ? [errorBox(wrong)] : []));
		};
		const keepAllowed = (next: number | undefined) => {
			// (on a ticket, "no limit" is said when the template has one)
			config.quizAttemptsAllowed = next ?? (options.mode === 'ticket' && template.quizAttemptsAllowed !== undefined && template.quizAttemptsAllowed !== null ? null : undefined);
			drawAllowed();
			showInfo();
			saveNow();
			drawUsed();
		};
		renderStore.add(addDisposableListener(allowedInput, 'change', () => {
			const next = quizAttemptLimit(Number(allowedInput.value));
			if (allowedInput.validity.badInput || (allowedInput.value !== '' && next === undefined)) {
				allowedStatus.replaceChildren(errorBox('"Attempts allowed" must be a whole number, 1 or more. This change is not saved.'));
				return;
			}
			keepAllowed(next);
		}));
		allowedClear.onclick = e => { e.preventDefault(); e.stopPropagation(); keepAllowed(undefined); };
		/** How many were used, and Reset attempts (a ticket's card only). `asking`: the attempt the question is about. */
		let asking: string | undefined;
		let cancelReset: HTMLElement | undefined;
		const drawUsed = (note?: HTMLElement) => {
			clearNode(usedBox);
			if (options.mode !== 'ticket' || (!attempts && !lastResult && attemptsUnreadable === undefined)) {
				asking = undefined;
				if (note) { append(usedBox, note); }
				return;
			}
			const count = `${attempts} attempt${attempts === 1 ? '' : 's'}`;
			if (asking === undefined || ro) {
				const row = append(usedBox, $('div.quiz-password-row'));
				append(row, $('span.quiz-password-state.quiz-attempts-count', undefined, attemptsUnreadable !== undefined ? 'The number of attempts made cannot be read.' : `${count} used on this ticket.`));
				if (!ro) {
					const reset = append(row, accButton('Reset attempts', 'secondary', { icon: Codicon.debugRestart, small: true, className: 'quiz-attempts-reset', attrs: { title: 'Asks first: the last result is deleted too' } }));
					reset.onclick = e => { e.preventDefault(); e.stopPropagation(); asking = attemptKey(stateNow()); drawUsed(); cancelReset?.focus(); };
				}
				if (note) { append(usedBox, note); }
				return;
			}
			if (note) { append(usedBox, note); }
			const box = append(usedBox, $('div.quiz-notice.quiz-attempts-confirm', { role: 'alertdialog', 'aria-label': 'Reset attempts' }, icon(Codicon.warning)));
			const text = append(box, $('div.quiz-attempts-question'));
			append(text, $('div', undefined, `Set the count${attemptsUnreadable !== undefined ? '' : ` of ${count}`} back to 0?`));
			append(text, $('div', undefined, lastResult ? `The last result is deleted with its answers: ${describeQuizResult(lastResult)}, submitted ${formatLocalTime(lastResult.submittedAt)}.` : 'There is no result to delete.'));
			const row = append(text, $('div.quiz-password-row'));
			const yes = append(row, accButton(lastResult ? 'Reset and delete the result' : 'Reset attempts', 'primary', { icon: Codicon.trash, small: true, className: 'quiz-attempts-confirm-yes' }));
			const no = append(row, accButton('Cancel', 'secondary', { small: true, className: 'quiz-attempts-cancel' }));
			cancelReset = no;
			no.onclick = e => { e.preventDefault(); e.stopPropagation(); asking = undefined; drawUsed(); };
			yes.onclick = async e => {
				e.preventDefault();
				e.stopPropagation();
				if (counting) {
					return;
				}
				yes.disabled = no.disabled = true;
				let after: HTMLElement;
				try {
					if (await resetAttempts(asking!) === 'done') {
						asking = undefined;
						after = $('div.quiz-done', { role: 'status' }, icon(Codicon.check), $('span', undefined, 'The attempts were reset.'));
					} else {
						asking = attemptKey(stateNow());
						after = $('div.quiz-warn', { role: 'status' }, icon(Codicon.info), $('span', undefined, 'The quiz was submitted or reset somewhere else meanwhile. This is what the ticket has now:'));
					}
				} catch (err) {
					asking = undefined;
					after = errorBox('The attempts could not be reset.', (err as Error)?.message ?? String(err));
				}
				if (!store.isDisposed) {
					remember();
					renderOutput();
					if (usedBox.isConnected) { drawUsed(after); }
				}
			};
		};
		accessChanged = () => {
			if (usedBox.isConnected) {
				asking = undefined;
				drawUsed();
			}
		};
		drawAllowed();
		drawUsed();
		showInfo();
	};

	// ---------------- Regenerate one question (CI-226) ----------------
	const regenProgressEls = new Map<string, HTMLElement>();
	const renderRegenerate = (outer: HTMLElement, box: HTMLElement, q: IQuizQuestion) => {
		const st = regen[q.id] ?? {};
		regenProgressEls.delete(q.id);
		outer.classList.toggle('quiz-edit-q-busy', !!st.busy);
		outer.setAttribute('aria-busy', String(!!st.busy));
		const row = append(box, $('div.quiz-regen-row'));
		const note = append(row, $<HTMLInputElement>('input.quiz-regen-note', { type: 'text', placeholder: 'Note for the new question (optional), e.g. easier, about chapter 2', 'aria-label': 'Note for the new question (optional)' }));
		note.value = st.note ?? '';
		note.disabled = !!st.busy;
		store.add(addDisposableListener(note, 'input', () => { (regen[q.id] ??= {}).note = note.value; }));
		store.add(addDisposableListener(note, 'keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void regenerate(q.id); } }));
		const btn = append(row, accButton(st.busy ? 'Regenerating...' : 'Regenerate', 'secondary', {
			icon: st.busy ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.sparkle, small: true, className: 'quiz-regen-btn',
			attrs: { title: 'Replace only this question with a new one made by AI: same type and material, not like the other questions' }
		}));
		btn.disabled = !!st.busy;
		btn.onclick = e => { e.preventDefault(); e.stopPropagation(); void regenerate(q.id); };
		if (st.undo && !st.busy) {
			const undo = append(row, accButton('Undo', 'secondary', { icon: Codicon.discard, small: true, className: 'quiz-regen-undo', attrs: { title: 'Put back the question as it was before Regenerate' } }));
			undo.onclick = e => { e.preventDefault(); e.stopPropagation(); undoRegenerate(q.id); };
		}
		if (st.aiNote && !st.busy) {
			append(box, $('div.quiz-ai-note.quiz-regen-ai-note', undefined, icon(Codicon.info), $('span', undefined, `Note from the AI: ${st.aiNote}`)));
		}
		if (st.busy && st.progress) {
			regenProgressEls.set(q.id, append(box, $('div.quiz-progress.quiz-regen-progress', undefined, st.progress)));
		}
		if (st.error && !st.busy) {
			const err = append(box, $('div.quiz-regen-error'));
			append(err, errorBox(st.error.sentence, st.error.raw));
			const retry = append(err, accButton('Retry', 'secondary', { icon: Codicon.refresh, small: true, className: 'quiz-regen-retry' }));
			retry.onclick = e => { e.preventDefault(); e.stopPropagation(); void regenerate(q.id); };
		}
	};

	/** The material a question was made from (by its source name), ticked or not; none for a question without source. */
	const materialOf = async (q: IQuizQuestion) => {
		const name = (q.source?.material ?? '').toLowerCase();
		if (!name) {
			return [];
		}
		const all = await listQuizMaterials(options.env, config);
		const match = all.filter(i => i.name.toLowerCase() === name || i.name.split('/').pop()?.toLowerCase() === name);
		if (!match.length) {
			return [];
		}
		const { docs } = await readChosenMaterials(options.env, { ...config, quizMaterialSources: match.map(i => i.id) }, { cache: readCache });
		return docs;
	};

	const regenerate = async (qid: string) => {
		const st = regen[qid] ??= {};
		if (st.busy) {
			return;
		}
		const old = (config.quizQuestions ?? []).find(x => x.id === qid);
		if (!old) {
			return;
		}
		st.busy = true;
		st.error = undefined;
		st.aiNote = undefined;
		st.progress = 'Reading the material...';
		const redraw = () => { if (!store.isDisposed) { render(); } };
		redraw();
		try {
			const docs = await materialOf(old);
			const others = (config.quizQuestions ?? []).filter(x => x.id !== qid);
			const onProgress = (t: string) => {
				st.progress = t;
				const el = regenProgressEls.get(qid);
				if (el?.isConnected) {
					el.textContent = t;
				}
			};
			const res = await regenerateQuizQuestion(options.env, config, docs, old, others, st.note, onProgress);
			const list = [...(config.quizQuestions ?? [])];
			const at = list.findIndex(x => x.id === qid);
			if (at < 0) {
				return;
			}
			list[at] = res.question;
			config.quizQuestions = list;
			st.undo = old;
			st.note = '';
			st.aiNote = res.aiNote;
			save();
		} catch (err) {
			st.error = splitError(err, 'Could not make a new question.');
		} finally {
			st.busy = false;
			st.progress = undefined;
			redraw();
		}
	};

	const undoRegenerate = (qid: string) => {
		const st = regen[qid];
		const list = [...(config.quizQuestions ?? [])];
		const at = list.findIndex(x => x.id === qid);
		if (!st?.undo || at < 0) {
			return;
		}
		list[at] = st.undo;
		config.quizQuestions = list;
		st.undo = undefined;
		st.error = undefined;
		st.aiNote = undefined;
		save();
		render();
	};

	const updateQuestion = (index: number, next: IQuizQuestion, redraw = false, final = true) => {
		const qs = [...(config.quizQuestions ?? [])];
		qs[index] = next;
		config.quizQuestions = qs;
		if (final) {
			saveNow();
		} else {
			saveSoon();
		}
		if (redraw) {
			render();
		}
	};

	const renderQuestionEditor = (host: HTMLElement, q: IQuizQuestion, index: number) => {
		const ro = !!options.readOnly;
		const outer = append(host, $('div.quiz-edit-q', { 'data-question-id': q.id, 'data-question-type': q.type }));
		const stemEl = $('span.quiz-fold-stem', undefined, quizStemLine(q.stem));
		const state = $('span.quiz-q-state');
		const st = regen[q.id];
		if (st?.busy) {
			append(state, icon(ThemeIcon.modify(Codicon.loading, 'spin')));
		} else if (st?.error) {
			append(state, $(`span.quiz-row-error${ThemeIcon.asCSSSelector(Codicon.error)}`, { title: st.error.sentence, role: 'img', 'aria-label': st.error.sentence }));
		} else if (q.check && q.check !== 'ok') {
			append(state, $(`span.quiz-row-warn${ThemeIcon.asCSSSelector(Codicon.warning)}`, { title: QUIZ_SOURCE_CHECK_TEXT[q.check], role: 'img', 'aria-label': QUIZ_SOURCE_CHECK_TEXT[q.check] }));
		}
		const { head, body: box } = fold(outer, `e:q:${q.id}`, [$('span.quiz-q-num', undefined, `${index + 1}.`), accPill(QUIZ_TYPE_LABELS[q.type], 'accent'), stemEl, state]);
		if (q.generatedBy) {
			append(box, $('div', undefined, accPill(`Generated by AI: ${q.generatedBy.provider ? `${q.generatedBy.provider} / ` : ''}${q.generatedBy.model ?? ''}`, 'neutral', Codicon.sparkle))).lastElementChild!.classList.add('quiz-generated-pill');
		}
		if (!ro) {
			const btns = append(head, $('span.quiz-edit-q-btns'));
			const up = append(btns, accIconButton(Codicon.arrowUp, 'Move this question up', undefined, 'quiz-q-up'));
			const down = append(btns, accIconButton(Codicon.arrowDown, 'Move this question down', undefined, 'quiz-q-down'));
			const del = append(btns, accIconButton(Codicon.trash, 'Delete this question', undefined, 'quiz-q-delete'));
			questionButtons[index] = { up, down, delete: del };
			const n = (config.quizQuestions ?? []).length;
			up.disabled = index === 0;
			down.disabled = index === n - 1;
			const move = (to: number) => { const qs = [...(config.quizQuestions ?? [])]; const [x] = qs.splice(index, 1); qs.splice(to, 0, x); config.quizQuestions = qs; save(); render(); focusQuestionButton(to, to < index ? 'up' : 'down'); };
			up.onclick = e => { e.preventDefault(); move(index - 1); };
			down.onclick = e => { e.preventDefault(); move(index + 1); };
			del.onclick = e => { e.preventDefault(); delete open[`e:q:${q.id}`]; delete open[`e:m:${q.id}`]; config.quizQuestions = (config.quizQuestions ?? []).filter((_, i) => i !== index); save(); render(); focusQuestionButton(index, 'delete'); };
		}
		if (!ro) {
			renderRegenerate(outer, box, q);
		}
		if (q.check && q.check !== 'ok') {
			append(box, $('div.quiz-warn.quiz-source-warn', undefined, icon(Codicon.warning), $('span', undefined, QUIZ_SOURCE_CHECK_TEXT[q.check])));
		}
		let cur = q;
		const set = (patch: Partial<IQuizQuestion>, redraw = false, final = true) => { cur = { ...cur, ...patch }; stemEl.textContent = quizStemLine(cur.stem); updateQuestion(index, cur, redraw, final); };

		append(box, $('div.quiz-edit-label', undefined, q.type === 'fill' ? 'Question (mark each blank with ___ )' : 'Question'));
		// a fill question redraws its blank rows when the number of ___ changed, once the text box is left
		let drawnBlanks = countBlanks(q.stem);
		contentEditor(box, q.stem, (next, final) => {
			const redraw = final && q.type === 'fill' && countBlanks(next) !== drawnBlanks;
			if (redraw) {
				drawnBlanks = countBlanks(next);
			}
			set({ stem: next }, redraw, final);
		}, `${q.id}-stem`);

		if (q.type === 'single' || q.type === 'multiple') {
			append(box, $('div.quiz-edit-label', undefined, q.type === 'single' ? 'Options (tick the right one)' : 'Options (tick every right one)'));
			const opts = q.options ?? [];
			const group = `quiz-edit-${q.id}-${Math.random().toString(36).slice(2, 8)}`;
			opts.forEach((o, oi) => {
				const row = append(box, $('div.quiz-edit-option', { 'data-option-id': o.id }));
				const cb = append(row, $<HTMLInputElement>('input.quiz-edit-correct', { type: q.type === 'single' ? 'radio' : 'checkbox', name: group, title: 'Right answer', 'aria-label': `Option ${oi + 1} is right` }));
				cb.checked = !!o.correct;
				cb.disabled = ro;
				store.add(addDisposableListener(cb, 'change', () => {
					const next: IQuizOption[] = (cur.options ?? []).map((x, xi) => q.type === 'single' ? { ...x, correct: xi === oi } : xi === oi ? { ...x, correct: cb.checked } : x);
					set({ options: next });
				}));
				contentEditor(row, o.content, (c, final) => set({ options: (cur.options ?? []).map((x, xi) => xi === oi ? { ...x, content: c } : x) }, false, final), `${q.id}-opt-${o.id}`);
				if (!ro) {
					const rm = append(row, accIconButton(Codicon.trash, 'Remove this option', undefined, 'quiz-edit-option-remove'));
					rm.onclick = e => { e.preventDefault(); set({ options: (cur.options ?? []).filter((_, xi) => xi !== oi) }, true); };
				}
			});
			if (!ro) {
				const add = append(box, accButton('Add option', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-edit-add-option' }));
				add.onclick = e => { e.preventDefault(); const ids = new Set(opts.map(o => o.id)); let c = 97; while (ids.has(String.fromCharCode(c))) { c++; } set({ options: [...(cur.options ?? []), { id: String.fromCharCode(c), content: [{ type: 'text', text: '' }] }] }, true); };
			}
		} else if (q.type === 'fill') {
			const n = countBlanks(cur.stem);
			append(box, $('div.quiz-edit-label', undefined, n ? 'Accepted answers of each blank (separate several with | ; case and spaces do not matter)' : 'Write ___ in the question where a blank goes.'));
			for (let bi = 0; bi < n; bi++) {
				const row = append(box, $('label.quiz-edit-blank', undefined, $('span', undefined, `Blank ${bi + 1}`)));
				const inp = append(row, $<HTMLInputElement>('input.quiz-edit-blank-input', { type: 'text', 'data-blank': String(bi), 'aria-label': `Accepted answers of blank ${bi + 1}` }));
				inp.value = (cur.blanks?.[bi]?.accepted ?? []).join(' | ');
				inp.disabled = ro;
				store.add(addDisposableListener(inp, 'change', () => {
					const blanks = Array.from({ length: countBlanks(cur.stem) }, (_, k) => cur.blanks?.[k] ?? { accepted: [] });
					blanks[bi] = { accepted: inp.value.split('|').map(s => s.trim()).filter(Boolean) };
					set({ blanks });
				}));
			}
		} else if (q.type === 'order') {
			append(box, $('div.quiz-edit-label', undefined, 'Items in the right order (tick "Does not belong" for distractors)'));
			const items = q.items ?? [];
			items.forEach((it, ii) => {
				const row = append(box, $('div.quiz-edit-item', { 'data-item-id': it.id }, $('span.quiz-order-pos', undefined, it.exclude ? '-' : String(items.slice(0, ii + 1).filter(x => !x.exclude).length))));
				contentEditor(row, it.content, (c, final) => set({ items: (cur.items ?? []).map((x, xi) => xi === ii ? { ...x, content: c } : x) }, false, final), `${q.id}-item-${it.id}`);
				const exLab = append(row, $('label.quiz-edit-exclude'));
				const ex = append(exLab, $<HTMLInputElement>('input', { type: 'checkbox' }));
				ex.checked = !!it.exclude;
				ex.disabled = ro;
				append(exLab, $('span', undefined, 'Does not belong'));
				store.add(addDisposableListener(ex, 'change', () => set({ items: (cur.items ?? []).map((x, xi): IQuizOrderItem => xi === ii ? { ...x, exclude: ex.checked || undefined } : x) }, true)));
				if (!ro) {
					const up = append(row, accIconButton(Codicon.arrowUp, 'Move up', undefined, 'quiz-edit-item-up'));
					const rm = append(row, accIconButton(Codicon.trash, 'Remove this item', undefined, 'quiz-edit-item-remove'));
					up.disabled = ii === 0;
					up.onclick = e => { e.preventDefault(); const next = [...(cur.items ?? [])]; const [x] = next.splice(ii, 1); next.splice(ii - 1, 0, x); set({ items: next }, true); };
					rm.onclick = e => { e.preventDefault(); set({ items: (cur.items ?? []).filter((_, xi) => xi !== ii) }, true); };
				}
			});
			if (!ro) {
				const add = append(box, accButton('Add item', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-edit-add-item' }));
				add.onclick = e => { e.preventDefault(); const ids = new Set(items.map(i => i.id)); let k = items.length + 1; while (ids.has(`i${k}`)) { k++; } set({ items: [...(cur.items ?? []), { id: `i${k}`, content: [{ type: 'text', text: '' }] }] }, true); };
			}
		} else if (q.type === 'match') {
			const pairs = q.pairs ?? [];
			const extras = q.extras ?? [];
			const used = new Set([...pairs, ...extras].map(x => x.id));
			const freeId = (letter: string) => { let k = 1; while (used.has(`${letter}${k}`)) { k++; } return `${letter}${k}`; };
			append(box, $('div.quiz-edit-label', undefined, 'Pairs: left and what belongs to it on the right'));
			const same = $('div.quiz-warn.quiz-match-same');
			// two that look the same: the learner could not tell which one is meant
			const checkSame = () => {
				const found = normalizeQuestion(cur, index).problems.join('\n');
				const problem = /two left items are the same/.test(found) ? 'Two left items are the same' : /two right items are the same/.test(found) ? 'Two items on the right are the same (the wrong items count too), so it is not clear which one is right' : '';
				same.replaceChildren(...(problem ? [icon(Codicon.warning), $('span', undefined, `${problem}. Change one of them.`)] : []));
				same.style.display = problem ? '' : 'none';
			};
			const setMatch = (patch: Partial<IQuizQuestion>, redraw: boolean, final: boolean) => { set(patch, redraw, final); checkSame(); };
			checkSame();
			pairs.forEach((p, pi) => {
				const row = append(box, $('div.quiz-edit-pair', { 'data-pair-id': p.id }));
				const sides = append(row, $('div.quiz-edit-pair-sides'));
				for (const [name, label] of [['left', `Left ${pi + 1}`], ['right', `Right ${pi + 1}`]] as const) {
					const col = append(sides, $(`div.quiz-edit-pair-${name}`, undefined, $('div.quiz-hint', undefined, label)));
					contentEditor(col, p[name], (c, final) => setMatch({ pairs: (cur.pairs ?? []).map((x, xi) => xi === pi ? { ...x, [name]: c } : x) }, false, final), `${q.id}-pair-${p.id}-${name}`);
				}
				if (!ro) {
					const rm = append(row, accIconButton(Codicon.trash, 'Remove this pair', undefined, 'quiz-edit-pair-remove'));
					rm.onclick = e => { e.preventDefault(); set({ pairs: (cur.pairs ?? []).filter((_, xi) => xi !== pi) }, true); };
				}
			});
			if (!ro) {
				const add = append(box, accButton('Add pair', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-edit-add-pair' }));
				add.onclick = e => { e.preventDefault(); set({ pairs: [...(cur.pairs ?? []), { id: freeId('p'), left: [{ type: 'text', text: '' }], right: [{ type: 'text', text: '' }] }] }, true); };
			}
			append(box, same);
			append(box, $('div.quiz-edit-label', undefined, 'Wrong items on the right (they belong to nothing)'));
			extras.forEach((x, xi) => {
				const row = append(box, $('div.quiz-edit-item', { 'data-extra-id': x.id }));
				contentEditor(row, x.content, (c, final) => setMatch({ extras: (cur.extras ?? []).map((o, oi) => oi === xi ? { ...o, content: c } : o) }, false, final), `${q.id}-extra-${x.id}`);
				if (!ro) {
					const rm = append(row, accIconButton(Codicon.trash, 'Remove this wrong item', undefined, 'quiz-edit-extra-remove'));
					rm.onclick = e => { e.preventDefault(); const next = (cur.extras ?? []).filter((_, oi) => oi !== xi); set({ extras: next.length ? next : undefined }, true); };
				}
			});
			if (!ro) {
				const add = append(box, accButton('Add wrong item', 'secondary', { icon: Codicon.add, small: true, className: 'quiz-edit-add-extra' }));
				add.onclick = e => { e.preventDefault(); set({ extras: [...(cur.extras ?? []), { id: freeId('x'), content: [{ type: 'text', text: '' }] }] }, true); };
			}
		} else {
			append(box, $('div.quiz-edit-label', undefined, 'Reference answer'));
			contentEditor(box, q.reference ?? [], (c, final) => set({ reference: c }, false, final), `${q.id}-ref`);
			append(box, $('div.quiz-edit-label', undefined, 'Key points (one per line; the AI scores against them)'));
			const kp = append(box, $<HTMLTextAreaElement>('textarea.quiz-edit-keypoints', { rows: '3', 'aria-label': 'Key points' }));
			kp.value = (q.keyPoints ?? []).join('\n');
			kp.disabled = ro;
			store.add(addDisposableListener(kp, 'change', () => set({ keyPoints: kp.value.split('\n').map(s => s.trim()).filter(Boolean) })));
		}
		const more = fold(append(box, $('div.quiz-edit-more')), `e:m:${q.id}`, [$('span', undefined, 'Explanation, points and source')]).body;
		append(more, $('div.quiz-edit-label', undefined, 'Explanation (shown after submit)'));
		contentEditor(more, q.explanation ?? [], (c, final) => set({ explanation: c }, false, final), `${q.id}-exp`);
		const meta = append(more, $('div.quiz-edit-meta'));
		const pts = append(append(meta, $('label.quiz-edit-opt', undefined, $('span', undefined, 'Points'))), $<HTMLInputElement>('input.quiz-edit-points', { type: 'number', min: '0.5', step: '0.5', 'aria-label': 'Points' }));
		pts.value = String(questionPoints(q));
		pts.disabled = ro;
		store.add(addDisposableListener(pts, 'change', () => set({ points: Number(pts.value) > 0 ? Number(pts.value) : undefined })));
		const pl = append(append(meta, $('label.quiz-edit-opt', undefined, $('span', undefined, 'Play limit'))), $<HTMLInputElement>('input.quiz-edit-play-limit', { type: 'number', min: '1', step: '1', placeholder: 'None', 'aria-label': 'How often each audio or video of this question may be played (empty: no limit)', title: 'How often each audio or video of this question may be played (empty: no limit)' }));
		pl.value = q.playLimit ? String(q.playLimit) : '';
		pl.disabled = ro;
		store.add(addDisposableListener(pl, 'change', () => set({ playLimit: Number(pl.value) >= 1 ? Math.floor(Number(pl.value)) : undefined })));
		const src = append(more, $('div.quiz-edit-source'));
		append(src, $('span.quiz-edit-opt-label', undefined, 'Source'));
		const srcFields: [keyof NonNullable<IQuizQuestion['source']>, string][] = [['material', 'Material'], ['location', 'Page / section / time'], ['quote', 'Quote']];
		for (const [key, ph] of srcFields) {
			const inp = append(src, $<HTMLInputElement>(`input.quiz-edit-source-${key}`, { type: 'text', placeholder: ph, 'aria-label': `Source: ${ph}` }));
			inp.value = q.source?.[key] ?? '';
			inp.disabled = ro;
			store.add(addDisposableListener(inp, 'change', () => {
				const s = { material: cur.source?.material ?? '', ...cur.source, [key]: inp.value.trim() || undefined };
				set({ source: s.material ? s : undefined, check: undefined });
			}));
		}
	};

	/**
	 * The editor of one content list: the text, then its media (file name, start / end of audio and video, the
	 * transcript of audio) with Replace / Remove, and "Add image, audio or video" (pick a file, paste an image into the
	 * text) and "Record audio".
	 */
	const contentEditor = (host: HTMLElement, content: QuizContent, onChange: (next: QuizContentPart[], final: boolean) => void, key: string) => {
		const ro = !!options.readOnly;
		const wrap = append(host, $('div.quiz-content-editor', { 'data-content-key': key }));
		let parts: QuizContentPart[] = [...content];
		const textAt = () => { const i = parts.findIndex(p => p.type === 'text'); return i < 0 ? parts.length : i; };
		const media = () => parts.filter((p): p is Exclude<QuizContentPart, { type: 'text' }> => p.type !== 'text');
		const ta = append(wrap, $<HTMLTextAreaElement>('textarea.quiz-content-text', { rows: '2', 'aria-label': 'Text' }));
		ta.value = contentText(parts);
		ta.disabled = ro;
		const emit = (final: boolean) => {
			const at = textAt();
			const text = ta.value;
			const before = parts.slice(0, at).filter(p => p.type !== 'text');
			const after = parts.slice(at).filter(p => p.type !== 'text');
			parts = [...before, ...(text ? [{ type: 'text' as const, text }] : []), ...after];
			onChange(parts, final);
		};
		store.add(addDisposableListener(ta, 'input', () => emit(false)));
		store.add(addDisposableListener(ta, 'change', () => emit(true)));
		const mediaList = append(wrap, $('div.quiz-media-list'));
		const status = append(wrap, $('div.quiz-status'));
		const drawMedia = () => {
			clearNode(mediaList);
			media().forEach(m => {
				const row = append(mediaList, $('div.quiz-media-row', { 'data-file': m.file, 'data-kind': m.type }));
				append(row, icon(m.type === 'image' ? Codicon.fileMedia : m.type === 'audio' ? Codicon.unmute : Codicon.deviceCameraVideo), $('span.quiz-media-file', undefined, m.file));
				const replacePart = (next: QuizContentPart) => { parts = parts.map(p => p === m ? next : p); onChange(parts, true); drawMedia(); };
				if (m.type === 'audio' || m.type === 'video') {
					for (const which of ['start', 'end'] as const) {
						const inp = append(row, $<HTMLInputElement>(`input.quiz-media-${which}`, { type: 'number', min: '0', step: '1', placeholder: which === 'start' ? 'Start (s)' : 'End (s)', 'aria-label': `${which === 'start' ? 'Start' : 'End'} second of ${m.file}` }));
						inp.value = m[which] !== undefined ? String(m[which]) : '';
						inp.disabled = ro;
						store.add(addDisposableListener(inp, 'change', () => { const v = inp.value === '' ? undefined : Math.max(0, Number(inp.value)); replacePart({ ...m, [which]: v }); }));
					}
				}
				if (!ro) {
					const rep = append(row, accButton('Replace', 'secondary', { small: true, className: 'quiz-media-replace' }));
					const rm = append(row, accButton('Remove', 'secondary', { small: true, className: 'quiz-media-remove' }));
					rep.onclick = e => { e.preventDefault(); pickFile(m.type === 'image' ? 'image/*' : m.type === 'audio' ? 'audio/*' : 'video/*', async (name, bytes) => { const file = await saveQuizMedia(options.env, name, bytes); replacePart({ ...m, file }); }); };
					rm.onclick = e => { e.preventDefault(); parts = parts.filter(p => p !== m); onChange(parts, true); drawMedia(); };
				}
				if (m.type === 'audio') {
					const tr = append(row, $<HTMLTextAreaElement>('textarea.quiz-media-transcript', { rows: '1', placeholder: 'Transcript (shown after submit)', 'aria-label': `Transcript of ${m.file}` }));
					tr.value = m.transcript ?? '';
					tr.disabled = ro;
					store.add(addDisposableListener(tr, 'change', () => replacePart({ ...m, transcript: tr.value.trim() || undefined })));
				}
			});
		};
		drawMedia();
		const addPart = (part: QuizContentPart) => { parts = [...parts, part]; onChange(parts, true); drawMedia(); };
		const fileInput = append(wrap, $<HTMLInputElement>('input.quiz-file-input', { type: 'file', accept: 'image/*,audio/*,video/*', style: 'display: none;', 'aria-label': 'Media file' }));
		// a picked file is added as media, unless a Replace asked for it (one time)
		const addPicked = async (name: string, bytes: Uint8Array) => {
			const kind = mediaKindOfFile(name, /\.(mp4|m4v|mov|mkv)$/i.test(name)) ?? 'image';
			const file = await saveQuizMedia(options.env, name, bytes);
			addPart(kind === 'image' ? { type: 'image', file } : kind === 'audio' ? { type: 'audio', file } : { type: 'video', file });
		};
		let onPicked: ((name: string, bytes: Uint8Array) => Promise<void>) | undefined;
		const pickFile = (accept: string, done: (name: string, bytes: Uint8Array) => Promise<void>) => { fileInput.accept = accept; onPicked = done; fileInput.value = ''; fileInput.click(); };
		store.add(addDisposableListener(fileInput, 'change', async () => {
			const f = fileInput.files?.[0];
			const handler = onPicked ?? addPicked;
			onPicked = undefined;
			if (!f) {
				return;
			}
			try {
				await handler(f.name, new Uint8Array(await f.arrayBuffer()));
				clearNode(status);
			} catch (e) {
				status.replaceChildren(errorBox('Could not add the file.', (e as Error).message));
			}
		}));
		if (ro) {
			return;
		}
		const tools = append(wrap, $('div.quiz-content-tools'));
		const addMedia = append(tools, accButton('Add image, audio or video', 'secondary', { icon: Codicon.fileMedia, small: true, className: 'quiz-add-media', attrs: { title: 'Pick a file; it is copied into the ticket\'s attachments (quiz folder). You can also paste an image into the text box.' } }));
		addMedia.onclick = e => {
			e.preventDefault();
			pickFile('image/*,audio/*,video/*', addPicked);
		};
		const rec = append(tools, accButton('Record audio', 'secondary', { icon: Codicon.mic, small: true, className: 'quiz-record-btn', attrs: { title: 'Record from the microphone; the recording is added as audio' } }));
		let recorder: MediaRecorder | undefined;
		rec.onclick = async e => {
			e.preventDefault();
			if (recorder) {
				recorder.stop();
				return;
			}
			try {
				const win = getWindow(root);
				const stream = await win.navigator.mediaDevices.getUserMedia({ audio: true });
				const chunks: Blob[] = [];
				const r = new win.MediaRecorder(stream);
				recorder = r;
				r.ondataavailable = ev => { if (ev.data?.size) { chunks.push(ev.data); } };
				r.onstop = async () => {
					recorder = undefined;
					stream.getTracks().forEach(t => t.stop());
					clearNode(rec);
					append(rec, icon(Codicon.mic), $('span', undefined, 'Record audio'));
					try {
						const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
						const ext = /wav/.test(blob.type) ? 'wav' : /mp4|m4a/.test(blob.type) ? 'm4a' : 'webm';
						const file = await saveQuizMedia(options.env, `recording-${new Date(now()).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`, new Uint8Array(await blob.arrayBuffer()));
						addPart({ type: 'audio', file });
					} catch (err) {
						status.replaceChildren(errorBox('Could not save the recording.', (err as Error).message));
					}
				};
				r.start();
				clearNode(rec);
				append(rec, icon(Codicon.debugStop), $('span', undefined, 'Stop recording'));
			} catch (err) {
				status.replaceChildren(errorBox('Could not use the microphone.', (err as Error).message));
			}
		};
		store.add(addDisposableListener(ta, 'paste', async (e: ClipboardEvent) => {
			const file = Array.from(e.clipboardData?.files ?? []).find(f => f.type.startsWith('image/'));
			if (!file) {
				return;
			}
			e.preventDefault();
			try {
				const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
				const saved = await saveQuizMedia(options.env, file.name && file.name !== 'image.png' ? file.name : `pasted-image.${ext}`, new Uint8Array(await file.arrayBuffer()));
				addPart({ type: 'image', file: saved });
			} catch (err) {
				status.replaceChildren(errorBox('Could not add the pasted image.', (err as Error).message));
			}
		}));
	};

	if (gate.state === 'closed' && answering()) {
		// the time ran out while the ticket was not on screen
		submitQuiz(gate.until);
	} else {
		render();
	}
	store.add(disposableWindowInterval(getWindow(parent), () => { if (config.quizAccess || clocks.length) { tick(); } }, 1000));
	return {
		element: root,
		setView: v => { view = v; render(); },
		dispose: () => { store.dispose(); root.remove(); }
	};
}

/** A new empty question of a type (the editor fills it in). */
export function newQuestion(type: QuizQuestionType, id: string): IQuizQuestion {
	const stem: QuizContentPart[] = [{ type: 'text', text: type === 'fill' ? 'The capital of France is ___.' : '' }];
	switch (type) {
		case 'single': return { id, type, stem, options: [{ id: 'a', content: [], correct: true }, { id: 'b', content: [] }] };
		case 'multiple': return { id, type, stem, options: [{ id: 'a', content: [], correct: true }, { id: 'b', content: [], correct: true }, { id: 'c', content: [] }] };
		case 'fill': return { id, type, stem, blanks: [{ accepted: ['Paris'] }] };
		case 'order': return { id, type, stem, items: [{ id: 'i1', content: [] }, { id: 'i2', content: [] }, { id: 'i3', content: [], exclude: true }] };
		case 'match': return { id, type, stem, pairs: [{ id: 'p1', left: [], right: [] }, { id: 'p2', left: [], right: [] }, { id: 'p3', left: [], right: [] }] };
		case 'open': return { id, type, stem, keyPoints: [] };
	}
}
