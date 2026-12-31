/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-194 (ANYAG-0939): the AI's permission requests answered from AnyAgent Web (the phone or browser). UI-209: those of
 * AI Agent cards (a ticket's, a workflow node's) too, with the same view and the same code (webPermissionAnswers.ts).
 *
 * - A request an Agent Central answer waits on (CI-202 / CI-216 / CI-217) is sent with chat.poll / chat.open as
 *   `permission`: the same heading, sentence, reason, call and buttons as on the computer. The website answers with
 *   `permission.answer`; the first answer wins (the computer's click or the website's), the other side then shows who
 *   answered.
 * - A protected location (the direct request, the 10 s card, the step note "Some protected items were left out of this
 *   result.") is never shown with its path in the request. "Allow access…" on the website asks for the PIN
 *   (`permission.access`); the PIN goes to this computer and is checked here (the same lockout and waits as on the
 *   computer; Touch ID is the computer's only). After the PIN the computer sends the access panel (the left-out items
 *   with their paths, durations, scopes, levels); the choice comes back with `permission.grant` and the computer stores
 *   the grant and answers the request (or runs the call again). Nothing of it is kept on the website or the server.
 * This file holds the pure parts: what the website gets, and the checks of what it sends.
 */

import { CREDENTIAL_MASK } from '../../customModules/common/credentialVault.js';
import { FACTS_COUNT, IPlainRequest, plainRequest } from '../../aiAgent/common/plainRequest.js';
import { countdownTemplate, countdownText, countsDown, IPermissionAnswer, IPermissionRequest, PAUSED_TEXT, READ_TOOLS } from '../../aiAgent/common/permissionRequest.js';
import { PROTECTED_IN_TEXT } from '../../aiAgent/common/protectedRecord.js';

/** A button of a request on the website (its words and what it answers). */
export interface IWebPermissionButton {
	/** once / always / deny: answers; run_now / no_wait: the 10 s card; access: "Allow access…" (the PIN, then the panel) */
	readonly action: 'once' | 'always' | 'deny' | 'run_now' | 'no_wait' | 'access';
	readonly label: string;
	readonly title: string;
	readonly primary: boolean;
	/** a codicon */
	readonly icon?: string;
}

/** A waiting request as the website shows it (no protected path in it). */
export interface IWebPermissionRequest {
	readonly id: string;
	readonly kind: IPermissionRequest['kind'];
	readonly heading: string;
	/** the codicon of the heading (the computer's: shield, lock, warning, folder-opened) */
	readonly icon: string;
	readonly sentence: string;
	readonly why?: string;
	/** the folded box under the sentence ("The call: <tool>" and its parameters) */
	readonly details?: { readonly summary: string; readonly text: string; readonly open: boolean };
	/** UI-209: a value that looks like a key or a password is hidden in what the website shows (the page says so) */
	readonly masked?: boolean;
	readonly buttons: readonly IWebPermissionButton[];
	/** UI-210: the plain words, as on the computer (a website that does not know them shows the fields above) */
	readonly plain?: IWebPlainRequest;
	/** the 10 s card: the seconds left (undefined: not counting any more); kept for a website older than `countdown` */
	readonly countdown_ms?: number;
	/**
	 * CI-246: the countdown of the 10 s card and of a protected location (a website that does not know it shows
	 * `sentence`, which says the same): `ms` left (undefined: paused), its line (`text`; "{s}": the seconds) and the
	 * sentence without it ('': the line is the sentence). While it counts the website offers Pause (action "pause").
	 */
	readonly countdown?: { readonly ms?: number; readonly text: string; readonly sentence: string };
}

/** UI-210: a request in plain words for the website (plainRequest.ts), its texts made safe. */
export interface IWebPlainRequest extends Omit<IPlainRequest, 'details' | 'programs'> {
	/** The AI's own sentence (undefined: not there yet, or none: `title` is shown). */
	readonly words?: string;
	/** Who decided `does` and `places`. */
	readonly checked: string;
	readonly details: IPlainRequest['details'];
}

/** A protected location is not named: "Allow access…" shows it after the PIN. */
function webPlain(r: IPermissionRequest, words: string | undefined, safe: (t: string) => string): IWebPlainRequest {
	const p = plainRequest(r);
	const said = words ? { words: safe(withoutPath(words, r.hit?.path)) } : {};
	const checked = p.level === 'safe' ? 'Checked by AnyAgent, not by the AI.' : FACTS_COUNT;
	const asks = safe(p.asks);
	if (r.kind === 'protected') {
		const reads = r.hit?.access !== 'change' && verbOf(r.tool) === 'read';
		return {
			asks, ...said, title: reads ? 'Wants to look at a protected place' : 'Wants to use a protected place', level: p.level,
			// (what a command does is said, without a sentence that could name the place)
			does: [...(r.tool === 'anyagent_run_command' ? p.does.slice(0, -1).filter(d => !d.includes('(')) : []), `${reads ? 'Looks at' : 'Uses'} a protected place. Only you can allow it, with your PIN. "Allow access…" shows what it is.`],
			checked: FACTS_COUNT, places: [], covers: 'After your PIN you choose what to allow, where and for how long.', details: []
		};
	}
	return {
		asks, ...said, title: safe(p.title), does: p.does.map(safe), level: p.level, checked,
		places: p.places.map(x => ({ ...x, text: safe(x.text) })), ...(p.unclear ? { unclear: p.unclear } : {}),
		covers: r.skills && r.skills.length > 1 ? webSkillsNote(r.skills.length) : safe(p.covers).replace('PIN or Touch ID', 'PIN'),
		details: r.kind === 'private' ? [] : p.details.map(d => ({ ...d, label: safe(d.label), text: safe(d.text) }))
	};
}

/** CI-210: the website has one answer for all skills of a request; the computer has one for each. */
function webSkillsNote(count: number): string {
	return `Your answer here is for all ${count} skills. On your computer you can answer for each one. "Always allow" covers them in every chat and every card, until you take it back in Skills on your computer.`;
}

/** CI-246: the countdown of a request for the website (undefined: this kind waits until it is answered). */
function webCountdown(r: IPermissionRequest, end: number | undefined, now: number, sentence: string): { sentence: string; countdown?: IWebPermissionRequest['countdown'] } {
	if (!countsDown(r)) {
		return { sentence };
	}
	const ms = end !== undefined ? Math.max(0, end - now) : undefined;
	// (the sentence is for an older website. It has no running seconds: AnyAgent Web draws the page again when a text changes,
	// and that closed the node details that were open while a request waited)
	const line = ms === undefined ? PAUSED_TEXT : r.kind === 'wait' ? countdownText(r, ms) : countdownTemplate(r).replace('in {s} s', `after ${Math.round((r.autoAnswerMs ?? 0) / 1000)} s without an answer`);
	return { sentence: sentence ? `${sentence} ${line}` : line, countdown: { ...(ms !== undefined ? { ms } : {}), text: ms !== undefined ? countdownTemplate(r) : PAUSED_TEXT, sentence } };
}

/** Who answered a request of this chat last (the website shows "Answered on <device>"). */
export interface IWebPermissionAnswered {
	readonly id: string;
	/** "your computer" or "AnyAgent Web" */
	readonly by: string;
	/** CI-246: nobody answered it: what happened then (shown instead of "Answered on ...") */
	readonly note?: string;
}

/** CI-284: a request nobody answered, which was not allowed: permission.answer with `key` as request_id and "always" allows it. */
export interface IWebNotAllowed {
	readonly key: string;
	readonly text: string;
	/** What "Always allow" allows. */
	readonly label: string;
	/** UI-233: the same in the words of the request: what, where, until when. */
	readonly covers: string;
}

/** The permission state of one chat or card for the website (chat.poll / chat.open, getRunState). */
export interface IWebPermissionState {
	readonly permission?: IWebPermissionRequest;
	readonly permission_answered?: IWebPermissionAnswered;
	readonly left_out?: readonly string[];
	readonly not_allowed?: readonly IWebNotAllowed[];
}

/** CI-246: what a website is told about a request that is not waiting any more. */
export function answeredNote(a: IWebPermissionAnswered): string {
	return a.note ?? answeredOnText(a.by);
}

export const WEB_ANSWERED_ON_COMPUTER = 'your computer';
export const WEB_ANSWERED_ON_WEB = 'AnyAgent Web';

/** "Answered on <device>." */
export function answeredOnText(by: string): string {
	return `Answered on ${by}.`;
}

/** Shown on the website instead of the PIN box when no PIN is set (the PIN is set on the computer only). */
export const WEB_SET_PIN_FIRST = 'Set a PIN on your computer first. Open "Allow access…" there once to set it; then you can allow access from here.';

const masksIn = (t: string) => t.split(CREDENTIAL_MASK).length;

/** UI-209: a protected location's path (also below the home folder) taken out of the AI's own words about the call. */
function withoutPath(text: string, path: string | undefined): string {
	if (!path) {
		return text;
	}
	const inHome = path.replace(/^(?:\/Users|\/home)\/[^/]+(?=\/)/, '~');
	const name = path.split(/[\\/]/).filter(Boolean).pop() ?? '';
	return [path, inHome, name].filter(p => p.length > 1).reduce((t, p) => t.split(p).join('the protected location'), text);
}

function verbOf(tool: string): string {
	if (/^anyagent_(write|edit|delete)_file$/.test(tool)) {
		return 'change';
	}
	if (tool === 'anyagent_run_command' || tool === 'anyagent_run_component') {
		return 'run a command that reaches';
	}
	return 'read';
}

/**
 * A waiting request for the website. `safe` makes a text safe for the website (home folder as ~, secrets masked).
 * A protected location's request has neither its path nor the call (the path is in the call): the website sees the
 * paths only in the access panel, after the PIN.
 */
export function webPermissionRequest(r: IPermissionRequest, countdownEnd: number | undefined, now: number, safe: (t: string) => string, words?: string): IWebPermissionRequest {
	const icon = r.kind === 'protected' || r.kind === 'wait' || r.kind === 'private' ? 'lock' : r.kind === 'risk' ? 'warning' : r.outside ? 'folder-opened' : 'shield';
	const base = { id: r.id, kind: r.kind, heading: r.heading ?? 'Permission needed', icon, ...(r.why ? { why: safe(withoutPath(r.why, r.hit?.path)) } : {}), plain: webPlain(r, words, safe) };
	const deny: IWebPermissionButton = { action: 'deny', label: r.denyLabel ?? 'Don\'t allow', title: 'Do not run it; the agent goes on without it', primary: false, icon: 'close' };
	if (r.kind === 'private') {
		// CI-222: private memories: the PIN on the website, then Once / For this chat (the computer checks the PIN)
		return {
			...base,
			...webCountdown(r, countdownEnd, now, safe(r.sentence)),
			buttons: [{ action: 'access', label: 'Allow…', title: 'Enter your PIN, then allow it once or for this chat', primary: true, icon: 'unlock' }, deny]
		};
	}
	if (r.kind === 'protected') {
		return {
			...base,
			...webCountdown(r, countdownEnd, now, `${r.who} wants to ${verbOf(r.tool)} a protected location. Only you can allow it, with your PIN. "Allow access…" shows what it is.`),
			buttons: [{ action: 'access', label: 'Allow access…', title: 'Enter your PIN, then see what it is and choose what to allow, for how long and where', primary: true, icon: 'unlock' }, deny]
		};
	}
	const call = r.details?.text ?? r.args;
	const details = { summary: r.details?.summary ?? `The call: ${r.tool}`, text: safe(call), open: !!r.details?.open };
	const masked = masksIn(details.text) > masksIn(call) || masksIn(safe(r.sentence)) > masksIn(r.sentence) ? { masked: true } : {};
	if (r.kind === 'wait') {
		const where = r.asker === 'central' ? 'in this chat' : 'in this run';
		const left = countdownEnd !== undefined ? Math.max(0, countdownEnd - now) : undefined;
		return {
			...base,
			...webCountdown(r, countdownEnd, now, ''),
			details, ...masked,
			buttons: [
				{ action: 'run_now', label: 'Run now', title: 'Run it now with the protected items left out', primary: true, icon: 'play' },
				{ action: 'access', label: 'Allow access…', title: 'Enter your PIN, then choose what to allow, for how long and where', primary: false, icon: 'unlock' },
				{ action: 'no_wait', label: `Don't ask again ${where}`, title: `Run with the protected items left out at once, without this wait, ${where}`, primary: false }
			],
			...(left !== undefined ? { countdown_ms: left } : {})
		};
	}
	const buttons: IWebPermissionButton[] = [{ action: 'once', label: r.onceLabel ?? 'Allow once', title: r.kind === 'confirm' ? 'Confirm the script and run this step now' : 'Run this one call now; ask again next time', primary: true, icon: 'check' }];
	if (r.alwaysLabel) {
		buttons.push({ action: 'always', label: safe(r.alwaysLabel), title: safe(r.alwaysTitle ?? ''), primary: false });
	}
	if (r.skills) {
		// CI-210: the order and the meaning of the computer's table
		const [here, always] = buttons, where = r.asker === 'card' ? 'card' : 'chat', them = r.skills.length > 1 ? 'the skills' : 'the skill';
		buttons.splice(0, 2, always, { ...here, title: `Use ${them} in this ${where}; it is not asked again here` });
		buttons.push({ ...deny, title: `Take ${them} out of this ${where}; the AI goes on without ${r.skills.length > 1 ? 'them' : 'it'}` });
	} else {
		buttons.push(deny);
	}
	return { ...base, ...webCountdown(r, countdownEnd, now, safe(r.sentence)), details, ...masked, buttons };
}

/** AI-07: why a request of a call that uses a protected location is asked, without its path. */
const WITHOUT_CALL: Partial<Record<IPermissionRequest['kind'], string>> = {
	folder: ' It is outside the folders it may use.', project: ' It needs your OK in this project.', risk: ' It is a high-risk command.', confirm: ' No person has confirmed its script yet.'
};

/**
 * AI-07: the request `w` of a call that names a protected location, as the website may have it: who asks for what kind of
 * thing, and the buttons. What the call is made with stays on this computer (a command holds more than the path). Nobody
 * allows for always, or a high-risk command at all, what is not shown: {@link mayAnswerWithoutCall}.
 */
export function webRequestWithoutCall(w: IWebPermissionRequest, r: IPermissionRequest): IWebPermissionRequest {
	if (r.kind === 'protected' || r.kind === 'private') {
		return w; // (it never has the call)
	}
	const path = /"path"\s*:\s*"([^"]+)"/.exec(r.args)?.[1];
	const plain = (t: string) => withoutPath(t.split(`folder ${PROTECTED_IN_TEXT}`).join('the protected folder').split(PROTECTED_IN_TEXT).join('the protected location'), path);
	const verb = verbOf(r.tool);
	const sentence = `${r.who} wants to ${verb === 'read' && !READ_TOOLS.includes(r.tool) ? 'use' : verb} a protected location.${WITHOUT_CALL[r.kind] ?? ''} ${r.kind === 'risk' ? 'You can allow it on your computer, which shows the whole call.' : 'Your computer shows the whole call.'}`;
	return {
		...w, details: undefined, masked: undefined,
		...(r.kind === 'wait' ? {} : { sentence: w.countdown ? `${sentence} ${w.sentence.slice(w.countdown.sentence.length).trim()}` : sentence, ...(w.countdown ? { countdown: { ...w.countdown, sentence } } : {}) }),
		...(w.why ? { why: plain(w.why) } : {}),
		...(w.plain ? {
			plain: {
				...w.plain, title: plain(w.plain.title), ...(w.plain.words ? { words: plain(w.plain.words) } : {}),
				// (a sentence with a name of the call in it is left out)
				does: [...(r.limit ? [] : w.plain.does.filter(d => !d.includes('('))), 'Uses a protected place. Your computer shows the whole call.'],
				places: [], unclear: undefined, details: [],
				covers: r.kind === 'wait' ? plain(w.plain.covers) : r.kind === 'risk' ? 'You can only allow it on your computer.' : r.alwaysLabel ? 'To allow it for longer than this once, answer on your computer.' : plain(w.plain.covers)
			}
		} : {}),
		buttons: w.buttons.filter(b => mayAnswerWithoutCall(r, b.action)).map(b => ({ ...b, label: plain(b.label), title: plain(b.title) }))
	};
}

/** AI-07: the answers the website may give to a request whose call it does not see. */
export function mayAnswerWithoutCall(r: Pick<IPermissionRequest, 'kind'>, action: string): boolean {
	return action !== 'always' && !(action === 'once' && r.kind === 'risk');
}

/** The answer of a button tapped on the website; undefined when this request has no such button. */
export function webPermissionAnswer(r: IPermissionRequest, action: unknown): IPermissionAnswer | undefined {
	switch (action) {
		case 'once':
			return r.kind !== 'protected' && r.kind !== 'wait' && r.kind !== 'private' ? { answer: 'once' } : undefined;
		case 'always':
			return r.kind !== 'protected' && r.kind !== 'wait' && r.kind !== 'private' && r.alwaysLabel ? { answer: 'always' } : undefined;
		case 'deny':
			return r.kind !== 'wait' ? { answer: 'deny' } : undefined;
		case 'run_now':
			return r.kind === 'wait' ? { answer: 'once' } : undefined;
		case 'no_wait':
			return r.kind === 'wait' ? { answer: 'once', noWaitAgain: true } : undefined;
		default:
			return undefined;
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// the access panel ("Allow access…" after the PIN)
// ---------------------------------------------------------------------------------------------------------------------

export type WebAccessDuration = 'once' | '15m' | '1h' | 'today' | 'until' | 'always';

/** CI-222: the durations of the private memories panel: this call only, or the rest of this chat. */
export const WEB_PRIVATE_DURATIONS: readonly { readonly value: 'once' | 'chat'; readonly label: string }[] = [{ value: 'once', label: 'Once' }, { value: 'chat', label: 'For this chat' }];

/** CI-222: the private memories panel's choice ("once" or "chat"); undefined when it is neither. */
export function parseWebPrivateChoice(raw: unknown): 'once' | 'chat' | undefined {
	const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).duration : undefined;
	return d === 'once' || d === 'chat' ? d : undefined;
}

/** The panel's durations, as on the computer. */
export const WEB_ACCESS_DURATIONS: readonly { readonly value: WebAccessDuration; readonly label: string }[] = [
	{ value: 'once', label: 'Once' }, { value: '15m', label: '15 minutes' }, { value: '1h', label: '1 hour' },
	{ value: 'today', label: 'Today' }, { value: 'until', label: 'Until a date' }, { value: 'always', label: 'Always' }
];

/** The access panel for the website: the items with their paths (shown only while it is open). */
export interface IWebAccessPanel {
	readonly items: readonly { readonly id: string; readonly path: string }[];
	readonly durations: typeof WEB_ACCESS_DURATIONS | typeof WEB_PRIVATE_DURATIONS;
	readonly duration: WebAccessDuration | 'chat';
	/** CI-222: the private memories panel (no Where / Level; Once or For this chat) */
	readonly private?: boolean;
	/** "This workspace (<code>)" (undefined: no workspace: shown but off) and "This project" */
	readonly workspace?: string;
	readonly project?: string;
	readonly scope: 'workspace' | 'project';
	readonly level: 'read' | 'change';
}

/** The choice sent back from the panel, checked. */
export interface IWebAccessChoice {
	readonly entries: readonly string[];
	readonly duration: WebAccessDuration;
	readonly until?: number;
	readonly scope: 'workspace' | 'project';
	readonly level: 'read' | 'change';
}

/**
 * The panel's choice from the website: only items the panel offered, a known duration (a date not in the past for
 * "Until a date"), a scope the panel offered and a level. One plain sentence when it is not valid.
 */
export function parseWebAccessChoice(raw: unknown, offered: readonly string[], scopes: { readonly workspace?: string; readonly project?: string }, now: number): { readonly ok: true; readonly choice: IWebAccessChoice } | { readonly ok: false; readonly error: string } {
	const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	const entries = Array.isArray(p.entries) ? p.entries.filter((e): e is string => typeof e === 'string' && offered.includes(e)) : [];
	if (!entries.length) {
		return { ok: false, error: 'Pick at least one item.' };
	}
	const duration = WEB_ACCESS_DURATIONS.find(d => d.value === p.duration)?.value;
	if (!duration) {
		return { ok: false, error: 'Pick for how long.' };
	}
	let until: number | undefined;
	if (duration === 'until') {
		const m = typeof p.until === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.until) : null;
		const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59) : undefined;
		until = d && !isNaN(d.getTime()) ? d.getTime() : undefined;
		if (!until || until < now) {
			return { ok: false, error: 'Pick a date that is not in the past.' };
		}
	}
	const scope = p.scope === 'workspace' || p.scope === 'project' ? p.scope : undefined;
	if (!scope || (scope === 'workspace' && !scopes.workspace) || (scope === 'project' && !scopes.project)) {
		return { ok: false, error: 'Pick where the access counts.' };
	}
	const level = p.level === 'change' ? 'change' : 'read';
	return { ok: true, choice: { entries, duration, ...(until ? { until } : {}), scope, level } };
}

/** A PIN as typed (6 digits); undefined when it is not one. */
export function webPin(raw: unknown): string | undefined {
	return typeof raw === 'string' && /^\d{6}$/.test(raw) ? raw : undefined;
}
