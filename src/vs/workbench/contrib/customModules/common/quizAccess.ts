/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * Who may see the questions of a Quiz card, and when (CI-302). Pure functions (no DOM, no services), used by the desktop
 * card and by the computer's side of AnyAgent Web, so both always decide the same, on the computer's clock.
 *
 * - `quizAccess`: { from, until }: the quiz is open from `from` (included) until `until` (not included). Not set: no limit.
 * - `quizPassword`: { salt, hash, iterations }: PBKDF2-SHA256 of the password. The password itself is never kept. It is a
 *   setting of its own, so a tool that writes `quizAccess` can neither set, change nor lose it. `null` on a ticket: this
 *   ticket has no password although its template has one.
 * - `quizAttemptsAllowed` (CI-307): how often the quiz may be submitted, counted per card. Not set: no limit. `null` on a
 *   ticket: no limit although its template has one.
 * - A stored value that cannot be read never opens the quiz: the state is then 'invalid', with the reason in plain words.
 */

export interface IQuizAccess {
	/** ISO date and time, e.g. "2026-12-28T20:00:00.000Z". */
	readonly from?: string;
	readonly until?: string;
}

export interface IQuizPassword {
	/** base64 */
	readonly salt: string;
	/** base64 */
	readonly hash: string;
	readonly iterations: number;
}

/** A whole number, 1 or more; `null`: no limit (said on the ticket); anything else is kept as it is and reported. */
export type QuizAttemptsAllowed = number | string | null;

export interface IQuizAccessSettings {
	readonly quizAccess?: IQuizAccess;
	readonly quizPassword?: IQuizPassword | null;
}

/** The answers of a phone count this long after closing time (its automatic submit may be on its way). */
export const QUIZ_SUBMIT_GRACE_MS = 60_000;
/** The time left is shown as a warning from here on. */
export const QUIZ_LAST_MINUTES_MS = 5 * 60_000;
export const QUIZ_PASSWORD_MAX_CHARS = 200;
export const QUIZ_PASSWORD_MAX_TRIES = 5;
export const QUIZ_PASSWORD_WAIT_MS = 60_000;
const PASSWORD_ITERATIONS = 600_000;
const PASSWORD_ITERATIONS_MAX = 5_000_000;

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function parsed(v: unknown): unknown {
	if (typeof v !== 'string' || !v.trim().startsWith('{')) {
		return v;
	}
	try { return JSON.parse(v); } catch { return v; }
}

// ---------------------------------------------------------------------------------------------
// Stored values
// ---------------------------------------------------------------------------------------------

/** The stored times. What cannot be read is kept as it is, so it is reported and does not open the quiz. */
export function normalizeQuizAccess(raw: unknown): IQuizAccess | undefined {
	const v = parsed(raw);
	if (v === undefined || v === null || v === '') {
		return undefined;
	}
	const text = (x: unknown) => x === undefined || x === null ? '' : (typeof x === 'string' ? x : JSON.stringify(x)).trim();
	if (!isRecord(v)) {
		return { from: text(v) };
	}
	const from = text(v.from);
	const until = text(v.until);
	return { ...(from ? { from } : {}), ...(until ? { until } : {}) };
}

/** The stored password hash; `null`: no password (said on the ticket). One that cannot be read never matches. */
export function normalizeQuizPassword(raw: unknown): IQuizPassword | null | undefined {
	const v = parsed(raw);
	if (v === undefined || v === '') {
		return undefined;
	}
	if (v === null) {
		return null;
	}
	const r = isRecord(v) ? v : {};
	const good = typeof r.salt === 'string' && typeof r.hash === 'string' && !!r.salt && !!r.hash && typeof r.iterations === 'number' && Number.isInteger(r.iterations) && r.iterations > 0 && r.iterations <= PASSWORD_ITERATIONS_MAX;
	return good ? { salt: r.salt as string, hash: r.hash as string, iterations: r.iterations as number } : { salt: '', hash: '', iterations: 0 };
}

/** The moment of a stored time; undefined when it is not a date with a time. */
export function quizTime(text: string | undefined): number | undefined {
	if (!text || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) {
		return undefined;
	}
	const t = Date.parse(text);
	return Number.isFinite(t) ? t : undefined;
}

/** What is wrong with the stored times, in plain words. */
export function quizAccessProblem(access: IQuizAccess | undefined): string | undefined {
	for (const [text, label] of [[access?.from, 'Opens at'], [access?.until, 'Closes at']] as const) {
		if (text && quizTime(text) === undefined) {
			return `The "${label}" time of this quiz cannot be read ("${text.slice(0, 60)}"), so the quiz stays closed. Set it again under "Edit questions".`;
		}
	}
	const from = quizTime(access?.from);
	const until = quizTime(access?.until);
	if (from !== undefined && until !== undefined && until <= from) {
		return 'The "Closes at" time of this quiz is not after its "Opens at" time, so the quiz stays closed. Set them again under "Edit questions".';
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------
// The state
// ---------------------------------------------------------------------------------------------

export type QuizAccessState = 'open' | 'not-open-yet' | 'password' | 'closed' | 'invalid';

export interface IQuizGate {
	readonly state: QuizAccessState;
	/** A password is set and was not given yet (also before opening and after closing time). */
	readonly locked: boolean;
	readonly from?: number;
	readonly until?: number;
	/** 'invalid': the reason. */
	readonly problem?: string;
}

/** The one decision: may the questions be seen and answered at `now`? Before opening time no password is asked. */
export function quizGate(settings: IQuizAccessSettings, unlocked: boolean, now: number): IQuizGate {
	const from = quizTime(settings.quizAccess?.from);
	const until = quizTime(settings.quizAccess?.until);
	const password = settings.quizPassword;
	const locked = !!password && !(unlocked && !!password.hash);
	const times = { ...(from !== undefined ? { from } : {}), ...(until !== undefined ? { until } : {}) };
	const problem = quizAccessProblem(settings.quizAccess)
		?? (password && !password.hash ? 'The saved password of this quiz cannot be read, so the quiz stays closed. Take "quizPassword" out of the card\'s settings in the ticket\'s files, then set a new password.' : undefined);
	if (problem) {
		return { state: 'invalid', locked, ...times, problem };
	}
	if (from !== undefined && now < from) {
		return { state: 'not-open-yet', locked, ...times };
	}
	if (until !== undefined && now >= until) {
		return { state: 'closed', locked, ...times };
	}
	return { state: locked ? 'password' : 'open', locked, ...times };
}

/** CI-305: the learner may see what was right after submitting (not set: yes). */
export function quizShowsAnswers(settings: { readonly quizShowAnswers?: boolean }): boolean {
	return settings.quizShowAnswers !== false;
}

// ---------------------------------------------------------------------------------------------
// How often it may be taken (CI-307)
// ---------------------------------------------------------------------------------------------

/** The stored limit; what cannot be read is kept as it is, so it is reported and does not count as "no limit". */
export function normalizeQuizAttemptsAllowed(raw: unknown): QuizAttemptsAllowed | undefined {
	if (raw === undefined || raw === null || typeof raw === 'number') {
		return raw;
	}
	if (typeof raw !== 'string') {
		return JSON.stringify(raw);
	}
	const text = raw.trim();
	return text === '' ? undefined : text === 'null' ? null : /^\d+$/.test(text) ? Number(text) : text;
}

/** The limit as a number; undefined: none, or it cannot be read ({@link quizTries} says which). */
export function quizAttemptLimit(allowed: unknown): number | undefined {
	return typeof allowed === 'number' && Number.isSafeInteger(allowed) && allowed >= 1 ? allowed : undefined;
}

/** What is wrong with the stored limit, in plain words. */
export function quizAttemptsProblem(allowed: QuizAttemptsAllowed | undefined): string | undefined {
	return allowed === undefined || allowed === null || quizAttemptLimit(allowed) !== undefined ? undefined
		: `The "Attempts allowed" number of this quiz cannot be read ("${String(allowed).slice(0, 60)}"), so it cannot be taken now. Set it again under "Edit questions".`;
}

/** The attempts kept with a ticket's card. */
export interface IQuizCounted {
	readonly quizAttempts?: number;
	/** The count as it is stored, when it is not a whole number. */
	readonly quizAttemptsUnreadable?: unknown;
	readonly quizLastResult?: { readonly attempt: number; readonly submittedAt: string };
}

/** How many attempts were submitted. */
export function quizAttemptsOf(state: IQuizCounted): number {
	return state.quizAttempts ?? state.quizLastResult?.attempt ?? 0;
}

/** Names the last submitted attempt (not its later AI scores). */
export function quizAttemptName(state: IQuizCounted): string {
	return `${quizAttemptsOf(state)}|${state.quizLastResult?.submittedAt ?? ''}`;
}

export interface IQuizTries {
	readonly used: number;
	/** undefined: no limit, or it cannot be read (then `problem`). */
	readonly limit?: number;
	/** A new attempt may begin. */
	readonly mayStart: boolean;
	/** An attempt being taken may be submitted: also one that began before the limit was made smaller. */
	readonly maySubmit: boolean;
	readonly problem?: string;
}

/** May the quiz be taken (once more)? `begunAfter`: the {@link quizAttemptName} "Try again" was allowed at, if it was. */
export function quizTries(settings: { readonly quizAttemptsAllowed?: QuizAttemptsAllowed }, state: IQuizCounted, begunAfter?: string): IQuizTries {
	const used = quizAttemptsOf(state);
	const allowed = settings.quizAttemptsAllowed;
	if (allowed === undefined || allowed === null) {
		return { used, mayStart: true, maySubmit: true };
	}
	const limit = quizAttemptLimit(allowed);
	const problem = quizAttemptsProblem(allowed)
		?? (state.quizAttemptsUnreadable !== undefined ? 'The number of attempts made cannot be read, so this quiz cannot be taken now. Click "Reset attempts" under "Edit questions" to start the count again.' : undefined);
	if (limit === undefined || problem) {
		return { used, ...(limit !== undefined ? { limit } : {}), mayStart: false, maySubmit: false, problem };
	}
	const mayStart = used < limit;
	return { used, limit, mayStart, maySubmit: mayStart || begunAfter === quizAttemptName(state) };
}

/** The attempts in words, or undefined without a limit. `answering`: an attempt is being taken. */
export function describeQuizTries(t: IQuizTries, answering: boolean): string | undefined {
	if (t.limit === undefined || t.problem) {
		return undefined;
	}
	const { used, limit } = t;
	const n = (x: number) => `${x} attempt${x === 1 ? '' : 's'}`;
	if (answering && t.maySubmit) {
		return used >= limit ? `Attempt ${used + 1}. It was begun before the limit was changed to ${limit}, so it still counts.`
			: `Attempt ${used + 1} of ${limit}${used + 1 < limit ? `, ${limit - used - 1} more after this one` : ', the last one'}`;
	}
	return used > limit ? `${n(used)} used, ${limit} allowed` : used === limit ? `${used} of ${limit} attempts used` : `${limit - used} of ${limit} attempts left`;
}

/** After closing time a submitted attempt can still be looked at, when its answers may be seen. */
export function canReviewQuiz(gate: IQuizGate, settings: { readonly quizShowAnswers?: boolean }, submitted: boolean): boolean {
	return gate.state === 'closed' && !gate.locked && submitted && quizShowsAnswers(settings);
}

/** "2 days 3 hours", "1 hour 5 minutes", "12:05" (minutes and seconds). */
export function formatTimeLeft(ms: number): string {
	const s = Math.max(0, Math.ceil(ms / 1000));
	const n = (x: number, word: string) => `${x} ${word}${x === 1 ? '' : 's'}`;
	if (s >= 86400) {
		const h = Math.floor(s % 86400 / 3600);
		return `${n(Math.floor(s / 86400), 'day')}${h ? ` ${n(h, 'hour')}` : ''}`;
	}
	if (s >= 3600) {
		const m = Math.floor(s % 3600 / 60);
		return `${n(Math.floor(s / 3600), 'hour')}${m ? ` ${n(m, 'minute')}` : ''}`;
	}
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** An ISO time as the value of a date and time box (this computer's time, to the minute). */
export function toLocalInput(iso: string | undefined): string {
	const t = quizTime(iso);
	if (t === undefined) {
		return '';
	}
	const d = new Date(t);
	const p = (x: number, l = 2) => String(x).padStart(l, '0');
	return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** What a date and time box holds as an ISO time; undefined: empty or not complete. */
export function fromLocalInput(value: string): string | undefined {
	const t = quizTime(value);
	return t === undefined ? undefined : new Date(t).toISOString();
}

// ---------------------------------------------------------------------------------------------
// The password
// ---------------------------------------------------------------------------------------------

function toBase64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
	// (the same letters typed on a phone may come in another Unicode form)
	const key = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
	return new Uint8Array(await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

/** Why a new password cannot be used, or undefined. */
export function quizPasswordProblem(password: string): string | undefined {
	if (!password.trim()) {
		return 'Type a password first.';
	}
	return password.length > QUIZ_PASSWORD_MAX_CHARS ? `The password is too long (at most ${QUIZ_PASSWORD_MAX_CHARS} characters).` : undefined;
}

/** What is kept of a new password: a new random salt and the hash. */
export async function hashQuizPassword(password: string, iterations = PASSWORD_ITERATIONS): Promise<IQuizPassword> {
	const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
	return { salt: toBase64(salt), hash: toBase64(await derive(password, salt, iterations)), iterations };
}

export async function isQuizPassword(stored: IQuizPassword, typed: string): Promise<boolean> {
	if (!stored.hash || !stored.salt || typed.length > QUIZ_PASSWORD_MAX_CHARS) {
		return false;
	}
	let want: Uint8Array;
	let salt: Uint8Array<ArrayBuffer>;
	try {
		want = fromBase64(stored.hash);
		salt = fromBase64(stored.salt);
	} catch {
		return false;
	}
	const got = await derive(typed, salt, stored.iterations);
	let diff = want.length ^ got.length;
	for (let i = 0; i < got.length; i++) {
		diff |= got[i] ^ (want[i] ?? 0);
	}
	return diff === 0;
}

/** Names one password (its salt is new each time it is set): an unlock is kept for this name only. */
export function quizPasswordName(p: IQuizPassword): string {
	return `${p.salt}:${p.hash}`;
}

/** Counts the wrong passwords per card: after {@link QUIZ_PASSWORD_MAX_TRIES} the next try waits. */
export class QuizPasswordTries {
	private readonly tries = new Map<string, { wrong: number; until: number }>();

	/** How long to wait, 0: this try may go on. It counts as wrong until {@link right}, so tries sent at once all count. */
	begin(key: string, now: number): number {
		let t = this.tries.get(key);
		if (t && t.until > now) {
			return t.until - now;
		}
		if (!t || t.until) {
			t = { wrong: 0, until: 0 };
			this.tries.set(key, t);
		}
		t.wrong++;
		if (t.wrong >= QUIZ_PASSWORD_MAX_TRIES) {
			t.until = now + QUIZ_PASSWORD_WAIT_MS;
		}
		return 0;
	}

	right(key: string): void {
		this.tries.delete(key);
	}

	/** After a wrong try: how long to wait now (0: try again at once). */
	waitMs(key: string, now: number): number {
		return Math.max(0, (this.tries.get(key)?.until ?? 0) - now);
	}
}
