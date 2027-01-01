/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { allowNotAllowed, coveredLater, leftOutCallOf, notAllowedCallOf, whenAllowed } from '../common/leftOutCalls.js';
import { $, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { INotificationHandle, INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { FocusMode } from '../../../../platform/native/common/native.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { closeOnEscapeAndOutsideClick, overlayHostOf } from '../../../browser/overlayHost.js';
import { countdownAnswer, countdownText, countsDown, IPermissionAnswer, IPermissionRequest, PAUSED_TEXT } from '../common/permissionRequest.js';
import { allowedAlone } from '../common/unanswered.js';
import { IPlainPlace, placeLine, PLACES_IN_NOTE, plainRequest, shortPlace, showAllLabel } from '../common/plainRequest.js';
import { dropRequestViewState, renderAsks, renderCovers, renderDetails, renderFacts, renderWants, requestViewState } from './plainRequestView.js';
import { agentPermissionsForViews } from './agentPermissionsService.js';
import { renderAccessPanel } from './accessPanel.js';
import { renderIdentityCheck } from './identityCheckView.js';

/*
 * CI-202 (ANYAG-0873): the permission requests waiting for the user in this window (Agent Central chats and AI Agent
 * card runs alike), and the one request view both show. A run that asks waits on `ask` until the user clicks a button
 * (or the run stops: Stop, its time limit). Only a click allows a request: nothing the model sends can. CI-246: the 10 s
 * card and a protected location's request count down; when nobody answers the first runs with the items left out, the
 * second is not run ("timeout": nothing is allowed). A click on the card, Pause or Tab into it stops the countdown, for
 * every view of the request; every other kind waits until it is answered.
 */

interface IPending {
	readonly request: IPermissionRequest;
	readonly resolve: (a: IPermissionAnswer) => void;
}

class PermissionRequests {
	private readonly pending = new Map<string, IPending>();
	/** The countdowns. CI-284: without `start` it has not begun: the request is not shown to anybody yet. */
	private readonly timers = new Map<string, { readonly wait: number; start?: { readonly handle: number; readonly end: number } }>();
	private readonly _onDidChange = new Emitter<IPermissionRequest>();
	/** Fires with a request when it is shown and when it is answered. */
	readonly onDidChange: Event<IPermissionRequest> = this._onDidChange.event;

	private readonly _onDidEndByItself = new Emitter<IPermissionRequest>();
	/** CI-246: fires with a request whose countdown ended with no answer (before onDidChange). */
	readonly onDidEndByItself: Event<IPermissionRequest> = this._onDidEndByItself.event;

	private readonly said = new Map<string, string>();
	private readonly _onDidSay = new Emitter<string>();
	/** UI-210: the AI's sentence of a request is there (its id). */
	readonly onDidSay: Event<string> = this._onDidSay.event;

	/** UI-210: the AI's own sentence of a request (already cleaned: requestWords.ts); every view shows it now. */
	setAiWords(id: string, words: string): void {
		this.said.set(id, words);
		for (const view of drawnViews.get(id) ?? []) {
			wordViews.get(view)?.();
		}
		this._onDidSay.fire(id);
	}

	aiWords(id: string): string | undefined {
		return this.said.get(id);
	}

	/**
	 * Shows the request and waits for the answer ("cancelled" when `token` is cancelled first). CI-284 `whenSeen`: the
	 * countdown begins when the caller says that the user can see the request ({@link shown}).
	 */
	ask(request: IPermissionRequest, token: CancellationToken, whenSeen = false): Promise<IPermissionAnswer> {
		if (token.isCancellationRequested) {
			return Promise.resolve({ answer: 'cancelled' });
		}
		const wait = countsDown(request) ? request.autoAnswerMs! : undefined;
		if (wait !== undefined && wait <= 0) {
			// CI-246: the setting is 0: no card (a protected location: not run at once)
			return Promise.resolve(countdownAnswer(request));
		}
		return new Promise<IPermissionAnswer>(resolve => {
			const sub = token.onCancellationRequested(() => this.answer(request.id, { answer: 'cancelled' }));
			// CI-217: the 10 s card runs by itself (protected items left out) when nobody answers it. CI-246: a protected
			// location is not run
			if (wait !== undefined) {
				this.timers.set(request.id, { wait });
			}
			this.pending.set(request.id, {
				request, resolve: a => {
					sub.dispose();
					this.holdCountdown(request.id);
					resolve(a);
				}
			});
			if (!whenSeen) {
				this.shown(request.id);
			}
			this._onDidChange.fire(request);
		});
	}

	/** CI-284: the user can see the request somewhere (the card, a notification, the phone): its countdown begins. */
	shown(id: string): void {
		const t = this.timers.get(id);
		const p = this.pending.get(id);
		if (t && p && !t.start) {
			t.start = { handle: mainWindow.setTimeout(() => this.endByItself(p.request), t.wait), end: Date.now() + t.wait };
		}
	}

	/** CI-284: whether its countdown began (or it has none any more). */
	isShown(id: string): boolean {
		const t = this.timers.get(id);
		return !t || !!t.start;
	}

	private endByItself(request: IPermissionRequest): void {
		if (this.pending.has(request.id) && this.timers.has(request.id)) {
			this._onDidEndByItself.fire(request);
			this.answer(request.id, countdownAnswer(request));
		}
	}

	/**
	 * CI-217 / CI-246: stops the countdown of a request (a click on its card, Pause, "Allow access…"; here or on AnyAgent
	 * Web): it waits for the answer with no time limit now.
	 */
	holdCountdown(id: string): void {
		const t = this.timers.get(id);
		if (t !== undefined) {
			mainWindow.clearTimeout(t.start?.handle);
			this.timers.delete(id);
		}
	}

	/** CI-217: when the countdown of a 10 s card ends (undefined: not counting). */
	countdownEnd(id: string): number | undefined {
		const t = this.timers.get(id);
		return t && (t.start?.end ?? Date.now() + t.wait);
	}

	/** CI-217: whether the countdown of a 10 s card still runs. */
	isCounting(id: string): boolean {
		return this.timers.has(id);
	}

	/** The user's answer (a click). False when the request is not waiting any more. */
	answer(id: string, a: IPermissionAnswer): boolean {
		const p = this.pending.get(id);
		if (!p) {
			return false;
		}
		this.pending.delete(id);
		drawnViews.delete(id);
		openAccessViews.delete(id);
		dropRequestViewState(id);
		this.said.delete(id);
		p.resolve(a);
		this._onDidChange.fire(p.request);
		return true;
	}

	isWaiting(id: string): boolean {
		return this.pending.has(id);
	}

	/** The request a chat / card waits on (undefined: none). */
	waitingFor(key: string): IPermissionRequest | undefined {
		return [...this.pending.values()].find(p => p.request.key === key)?.request;
	}

	/** Every request waiting now (oldest first). */
	all(): IPermissionRequest[] {
		return [...this.pending.values()].map(p => p.request);
	}
}

export const permissionRequests = new PermissionRequests();
import { drawSkillQuestions } from '../../skills/browser/skillQuestions.js';

const BTN = 'font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 2px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vscode-button-border, transparent); max-width: 100%; min-width: 0; white-space: normal; overflow-wrap: anywhere; text-align: left;';
const PRIMARY = `${BTN} background: var(--vscode-button-background); color: var(--vscode-button-foreground);`;
const SECONDARY = `${BTN} background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);`;
/** CI-310: "Always allow" of an MCP tool is for that one tool. */
function alwaysButtonText(r: IPermissionRequest): string {
	return r.mcp && !r.mcp.reads ? 'Always allow this tool' : 'Always allow';
}
/** CI-210: for skills "Always allow" is first, as in their table. */
function inOrder<T>(r: IPermissionRequest, ...buttons: T[]): T[] {
	return r.skills ? buttons.reverse() : buttons;
}
/** How many lines a notification shows; the values a tool of an MCP server gets are what the user says yes to. */
function placesInNote(r: IPermissionRequest): number {
	return r.mcp ? 12 : PLACES_IN_NOTE;
}
/** CI-223: the same secondary text button elsewhere in Agent Central (the Stop of an answer to AnyAgent Web). */
export const SECONDARY_BUTTON_STYLE = SECONDARY;

/**
 * CI-202: the one permission request view (Agent Central and the AI Agent card): the plain words (UI-210, see
 * plainRequestView.ts) and the buttons Allow once / Always allow / Don't allow. `onAnswer` gets the click. CI-217: a protected location and the 10 s card offer "Allow access…" (renderAccessButtons). "Allow
 * all for Agent Central" is in Settings, not here.
 */
export function renderPermissionRequest(parent: HTMLElement, r: IPermissionRequest, onAnswer: (a: IPermissionAnswer) => void): HTMLElement {
	// CI-231: "Allow access…" is open (PIN / Touch ID, then the access panel): a redraw of the card moves that same view
	// here, so what is typed and the focus stay (the live card redraws every second)
	const kept = openAccessViews.get(r.id);
	if (kept) {
		parent.appendChild(kept);
		const last = lastFocused.get(kept);
		if (last && kept.contains(last) && kept.ownerDocument.activeElement !== last) {
			last.focus();
		}
		return kept;
	}
	const box = append(parent, $('div.anyagent-permission-request', {
		role: 'group', 'aria-label': plainRequest(r).asks, 'data-request-id': r.id, 'data-kind': r.kind, 'data-missing': r.missing,
		...(r.outside ? { 'data-outside': 'true' } : {}),
		// (tabindex: a click or Pause leaves the focus on the card, so the live card keeps it: isRequestFocused)
		...(countsDown(r) ? { tabindex: '-1' } : {}),
		style: 'display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; margin: 6px 0; border: 1px solid var(--vscode-editorWarning-foreground, #cca700); border-radius: 4px; background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); font-size: 12.5px; min-width: 0; outline: none;'
	}));
	let views = drawnViews.get(r.id);
	if (!views) {
		views = new Set();
		drawnViews.set(r.id, views);
	}
	views.add(box);
	// UI-210: what the AI wants (its words), what it really does and to what, the buttons, what Always allow covers, Details
	renderAsks(box, r);
	wordViews.set(box, renderWants(box, r, () => permissionRequests.aiWords(r.id)));
	renderFacts(box, r);
	// CI-246: the countdown line of a protected location and of the 10 s card
	const countdown = countsDown(r) ? append(box, $('div.anyagent-permission-request-countdown', { style: 'line-height: 1.45; font-weight: 600;' })) : undefined;
	const row = append(box, $('div.anyagent-permission-request-buttons', { style: 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center;' }));
	renderCovers(box, r);
	renderDetails(box, r);
	let answered = false;
	const controls: HTMLButtonElement[] = [];
	const setEnabled = (on: boolean) => controls.forEach(el => el.disabled = !on);
	const button = (cls: string, text: string, title: string, style: string, icon: ThemeIcon | undefined, a: () => IPermissionAnswer) => {
		const b = append(row, $<HTMLButtonElement>(`button.${cls}`, { type: 'button', title, style }));
		if (icon) {
			append(b, $(`span${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }));
		}
		append(b, $('span', undefined, text));
		controls.push(b);
		b.onclick = e => {
			e.stopPropagation();
			if (answered || b.disabled) {
				return;
			}
			setEnabled(false);
			answered = true;
			onAnswer(a());
		};
		return b;
	};
	if (r.kind === 'protected' || r.kind === 'wait') {
		renderAccessButtons(box, countdown, row, r, controls, setEnabled, a => { answered = true; onAnswer(a); }, () => answered);
		return box;
	}
	if (r.kind === 'private') {
		renderPrivateButtons(box, row, controls, setEnabled, a => { answered = true; onAnswer(a); }, () => answered);
		if (countdown) {
			renderCountdown(box, countdown, row, r);
		}
		return box;
	}
	if (r.skills) {
		// CI-210: one answer per skill; the first one keeps this view (a card that runs is drawn again every second)
		row.before(drawSkillQuestions($('div'), r.skills, r.asker === 'card' ? 'card' : 'chat', skills => {
			answered = true;
			onAnswer({ answer: Object.values(skills).some(c => c !== 'remove') ? 'once' : 'deny', skills });
		}, () => {
			permissionRequests.holdCountdown(r.id);
			openAccessViews.set(r.id, box);
		}));
		if (countdown) {
			renderCountdown(box, countdown, row, r);
		}
		return box;
	}
	// CI-322: one button for each web page the user has open
	r.choices?.forEach((c, i) => button('anyagent-permission-choice', c.label, c.title, i ? SECONDARY : PRIMARY, undefined, () => ({ answer: 'once', choice: c.id })));
	if (!r.choices) {
		button('anyagent-permission-once', r.onceLabel ?? 'Allow once', r.kind === 'confirm' ? 'Confirm the script (like Confirm on the card) and run this step now' : 'Run this one call now; ask again next time', PRIMARY, Codicon.check, () => ({ answer: 'once' }));
	}
	if (r.alwaysLabel) {
		// CI-203: a request for one call only (another workspace, unlocking a canvas ...) has no Always button
		button('anyagent-permission-always', alwaysButtonText(r), r.alwaysTitle, SECONDARY, undefined, () => ({ answer: 'always' }));
	}
	button('anyagent-permission-deny', r.denyLabel ?? 'Don\'t allow', 'Do not run it; the agent goes on without it', SECONDARY, Codicon.close, () => ({ answer: 'deny' }));
	if (countdown) {
		renderCountdown(box, countdown, row, r);
	}
	return box;
}

/**
 * CI-246: the countdown of a request view: the line with the seconds left, the "Pause" button, and what pauses it: a
 * click anywhere on the card, or the user moving the keyboard focus into it (Tab, or a key in it). A redraw or a focus
 * set by code never pauses: neither comes with a click or a key. The state is the request's own (permissionRequests), so
 * a redrawn view and every other view show it too. Returns what pauses.
 */
function renderCountdown(box: HTMLElement, line: HTMLElement, row: HTMLElement, r: IPermissionRequest): () => void {
	const pauseButton = append(row, $<HTMLButtonElement>('button.anyagent-permission-pause', { type: 'button', title: 'Stop the countdown and wait for your choice', style: SECONDARY }));
	append(pauseButton, $(`span${ThemeIcon.asCSSSelector(Codicon.debugPause)}`, { 'aria-hidden': 'true', style: 'color: inherit;' }));
	append(pauseButton, $('span', undefined, 'Pause'));
	let waited = false;
	let ticks = 0;
	const draw = () => {
		const end = permissionRequests.countdownEnd(r.id);
		const waiting = permissionRequests.isWaiting(r.id);
		waited ||= waiting;
		if (waiting || !waited) {
			const text = !waiting ? countdownText(r, r.autoAnswerMs ?? 0) : end !== undefined ? countdownText(r, end - Date.now()) : PAUSED_TEXT;
			if (line.textContent !== text) {
				line.textContent = text;
			}
			const paused = waiting && end === undefined;
			box.dataset.countdown = paused ? 'paused' : 'counting';
			if (paused && pauseButton.style.display !== 'none') {
				if (pauseButton.ownerDocument.activeElement === pauseButton) {
					box.focus();
				}
				pauseButton.style.display = 'none';
			}
		}
	};
	const timer = mainWindow.setInterval(() => {
		draw();
		// counting only (it never starts again after a pause); also while its chat is not on screen: the same view may come back
		if (!permissionRequests.isCounting(r.id) && (waited || ++ticks > 8)) {
			mainWindow.clearInterval(timer);
		}
	}, 250);
	draw();
	const pause = () => {
		if (permissionRequests.isCounting(r.id)) {
			permissionRequests.holdCountdown(r.id);
		}
		draw();
	};
	pauseButton.onclick = e => { e.stopPropagation(); pause(); };
	box.addEventListener('click', pause);
	// Tab that brought the focus in ends (keyup) inside the card; a key pressed in it is the user too
	box.addEventListener('keyup', e => { if (e.key === 'Tab') { pause(); } });
	box.addEventListener('keydown', pause);
	return pause;
}

/**
 * CI-217: the buttons of a protected location request and of the 10 s card. Protected: "Allow access…" (the identity
 * check, then the one access panel: duration, scope, level) and "Don't allow". The 10 s card: a countdown, "Run now",
 * "Allow access…" and "Don't ask again in this chat" (this run, on a card); nobody answering runs it with the protected
 * items left out. The panel shows the paths only after the check; the request itself never does. CI-246: both have a
 * countdown (`countdown`: its line) with "Pause"; a protected location nobody answers is not run.
 */
function renderAccessButtons(box: HTMLElement, countdown: HTMLElement | undefined, row: HTMLElement, r: IPermissionRequest, controls: HTMLButtonElement[], setEnabled: (on: boolean) => void, answer: (a: IPermissionAnswer) => void, isAnswered: () => boolean): void {
	const add = (cls: string, text: string, title: string, style: string, icon: ThemeIcon | undefined, run: () => void) => {
		const b = append(row, $<HTMLButtonElement>(`button.${cls}`, { type: 'button', title, style }));
		if (icon) {
			append(b, $(`span${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }));
		}
		append(b, $('span', undefined, text));
		controls.push(b);
		b.onclick = e => {
			e.stopPropagation();
			if (isAnswered() || b.disabled) {
				return;
			}
			run();
		};
		return b;
	};
	const wait = r.kind === 'wait';
	let stopCountdown = () => permissionRequests.holdCountdown(r.id);
	if (wait) {
		add('anyagent-permission-once', 'Run now', 'Run it now with the protected items left out', PRIMARY, Codicon.play, () => { setEnabled(false); stopCountdown(); answer({ answer: 'once' }); });
	}
	add('anyagent-permission-access', 'Allow access…', 'Confirm it is you (PIN or Touch ID), then choose what to allow, for how long and where', wait ? SECONDARY : PRIMARY, Codicon.unlock, () => {
		const service = agentPermissionsForViews();
		if (!service) {
			setEnabled(false);
			answer(wait ? { answer: 'once' } : { answer: 'deny' });
			return;
		}
		stopCountdown();
		setEnabled(false);
		openAccessViews.set(r.id, box);
		const remember = (e: UIEvent) => { if (isHTMLElement(e.target)) { lastFocused.set(box, e.target); } };
		box.addEventListener('focusin', remember);
		box.addEventListener('input', remember);
		const entries = wait ? [...(r.waitEntries ?? [])] : r.hit ? [r.hit.entry] : [];
		const level = (wait ? r.level : r.hit?.access) === 'change' ? 'change' : 'read';
		void renderAccessPanel(box, service, { entries, project: r.hit?.project ?? r.project, workspace: r.workspace, level, who: r.who, reason: 'allow access to a protected location' }).then(result => {
			openAccessViews.delete(r.id);
			if (result) {
				answer({ answer: 'once', marks: result.marks, level: result.level });
			} else {
				setEnabled(true);
			}
		});
	});
	if (wait) {
		const where = r.asker === 'central' ? 'in this chat' : 'in this run';
		add('anyagent-permission-no-wait', `Don't ask again ${where}`, `Run with the protected items left out at once, without this wait, ${where}`, SECONDARY, undefined, () => { setEnabled(false); stopCountdown(); answer({ answer: 'once', noWaitAgain: true }); });
	} else {
		add('anyagent-permission-deny', r.denyLabel ?? 'Don\'t allow', 'Do not run it; the agent goes on without it', SECONDARY, Codicon.close, () => { setEnabled(false); answer({ answer: 'deny' }); });
	}
	if (countdown) {
		stopCountdown = renderCountdown(box, countdown, row, r);
	}
}

/**
 * CI-222 (ANYAG-0944): the buttons of a request to read private memories: "Allow…" (the same identity check as a
 * protected location: PIN or Touch ID), then "Once" or "For this chat"; and "Don't allow".
 */
function renderPrivateButtons(box: HTMLElement, row: HTMLElement, controls: HTMLButtonElement[], setEnabled: (on: boolean) => void, answer: (a: IPermissionAnswer) => void, isAnswered: () => boolean): void {
	const add = (parent: HTMLElement, cls: string, text: string, title: string, style: string, icon: ThemeIcon | undefined, run: () => void) => {
		const b = append(parent, $<HTMLButtonElement>(`button.${cls}`, { type: 'button', title, style }));
		if (icon) {
			append(b, $(`span${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }));
		}
		append(b, $('span', undefined, text));
		controls.push(b);
		b.onclick = e => {
			e.stopPropagation();
			if (isAnswered() || b.disabled) {
				return;
			}
			run();
		};
		return b;
	};
	add(row, 'anyagent-permission-access', 'Allow…', 'Confirm it is you (PIN or Touch ID), then allow it once or for this chat', PRIMARY, Codicon.unlock, () => {
		const service = agentPermissionsForViews();
		setEnabled(false);
		if (!service) {
			answer({ answer: 'deny' });
			return;
		}
		void renderIdentityCheck(box, service, 'read private memories').then(ok => {
			if (!ok) {
				setEnabled(true);
				return;
			}
			// the identity check passed: only the choice is left (the disabled Allow… / Don't allow go away)
			row.style.display = 'none';
			const choice = append(box, $('div.anyagent-private-choice', { style: 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center;' }));
			append(choice, $('span', { style: 'opacity: 0.85;' }, 'Allow it:'));
			add(choice, 'anyagent-private-once', 'Once', 'Only for this call', PRIMARY, Codicon.check, () => { setEnabled(false); answer({ answer: 'once' }); });
			add(choice, 'anyagent-private-chat', 'For this chat', 'Every call of this chat may read them (until the chat is deleted)', SECONDARY, undefined, () => { setEnabled(false); answer({ answer: 'always' }); });
		});
	});
	add(row, 'anyagent-permission-deny', 'Don\'t allow', 'The AI goes on without them', SECONDARY, Codicon.close, () => { setEnabled(false); answer({ answer: 'deny' }); });
}

/**
 * CI-216: a request shown in a small dialog over the window (a protected location asked from a card nobody looks at:
 * the identity check cannot be done in a notification). Closes when the request is answered.
 */
export function openPermissionRequestDialog(request: IPermissionRequest, open?: 'places' | 'details'): void {
	// UI-210: "Show all" and "Details" of the notification open these parts
	const state = requestViewState(request.id);
	state.all ||= !!open;
	state.details ||= open === 'details';
	if (open === 'places') {
		// "Show the whole path" of one or two places
		plainRequest(request).places.slice(0, placesInNote(request)).forEach((_p, i, all) => plainRequest(request).places.length === all.length && state.whole.add(i));
	}
	// CI-233: inside the workbench container (the theme colours are set there, not on the body)
	const overlay = append(overlayHostOf(mainWindow), $('div.anyagent-permission-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': plainRequest(request).asks, style: 'position: fixed; inset: 0; z-index: 2600; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.35);' }));
	const panel = append(overlay, $('div', { style: 'width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; padding: 4px 12px; border-radius: 6px; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground, #cccccc); box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);' }));
	const close = append(panel, $<HTMLButtonElement>('button.anyagent-permission-dialog-close', { type: 'button', title: 'Close (the run keeps waiting for your answer)', 'aria-label': 'Close', style: 'float: right; margin-top: 6px; background: none; border: none; color: var(--vscode-foreground); cursor: pointer;' }));
	append(close, $(`span${ThemeIcon.asCSSSelector(Codicon.close)}`, { 'aria-hidden': 'true' }));
	// CI-233: Escape, a click on the dim area and the X only close the dialog: the run keeps waiting for the answer
	const closeDialog = closeOnEscapeAndOutsideClick(overlay, panel, () => {
		gone.dispose();
		overlay.remove();
	});
	close.onclick = () => closeDialog();
	renderPermissionRequest(panel, request, a => {
		closeDialog();
		permissionRequests.answer(request.id, a);
	});
	const gone = permissionRequests.onDidChange(r => {
		if (r.id === request.id && !permissionRequests.isWaiting(request.id)) {
			closeDialog();
		}
	});
}

/** UI-210: what puts the AI's sentence into a view, by view. */
const wordViews = new WeakMap<HTMLElement, () => void>();

/** CI-202: the request views drawn so far, by request id (until the request is answered). */
const drawnViews = new Map<string, Set<HTMLElement>>();

/** CI-231: the request views whose "Allow access…" panel is open, by request id (kept across redraws of the card). */
const openAccessViews = new Map<string, HTMLElement>();
/**
 * CI-235: whether the "Allow access…" panel of this request is open (PIN, then For / Where / level). A live card does
 * not redraw while it is: moving it closes an open dropdown and loses the choice.
 */
export function isAccessPanelOpen(id: string): boolean {
	return openAccessViews.has(id);
}

/**
 * CI-246: whether the user's focus is on a view of this request inside `parent` (after a click or Tab). A live card does
 * not redraw while it is: a redraw would take the focus away from the button the user is about to press.
 */
export function isRequestFocused(id: string, parent: HTMLElement): boolean {
	const active = parent.ownerDocument.activeElement;
	return !!active && parent.contains(active) && [...(drawnViews.get(id) ?? [])].some(el => el.contains(active));
}

/** CI-231: the last focused control of such a view (the PIN box), focused again after a redraw moved the view. */
const lastFocused = new WeakMap<HTMLElement, HTMLElement>();

/** UI-210: the command behind "Show all" in a notification. */
export const SHOW_REQUEST_COMMAND = 'anyagent.permission.showPlaces';

function showAllHref(id: string): string {
	return `command:${SHOW_REQUEST_COMMAND}?${encodeURIComponent(JSON.stringify([id]))}`;
}

/** Opens a waiting request with its whole list of places. */
export function showWaitingRequest(id: unknown): void {
	const r = permissionRequests.all().find(x => x.id === id);
	if (r) {
		permissionRequests.holdCountdown(r.id);
		openPermissionRequestDialog(r, 'places');
	}
}

/** CI-202: whether a request view of this request is on screen (a card on a ticket page or in node settings). */
export function isRequestVisible(id: string): boolean {
	// (the views are dropped when the request is answered)
	return [...(drawnViews.get(id) ?? [])].some(el => el.isConnected && el.getClientRects().length > 0);
}

/**
 * CI-202: an AI Agent card's request: shown on the card (aiAgentLiveRuns) and, when the card's request is not in
 * view (no editor shows that card, or the window is not focused), as a notification with the same answers, so a run
 * started by a workflow with nobody looking at the card still reaches the user. CI-231: the notification stays (toast
 * for the usual time, then in the bell) until the request is answered. An answer in one place removes the other.
 * Waits for the first click. CI-308: while another program is in front, `host` also shows it as a notification of the system,
 * with its sound (both can be turned off there). A click on it stops the countdown and opens the request here.
 */
export function askCardPermission(notifications: INotificationService | undefined, request: IPermissionRequest, token: CancellationToken, checkEveryMs = 1500, host?: Pick<IHostService, 'showToast' | 'focus'>): Promise<IPermissionAnswer> {
	// CI-284: the countdown begins when the card or the notification is there
	const answered = permissionRequests.ask(request, token, !!notifications);
	if (!notifications) {
		return answered;
	}
	let handle: INotificationHandle | undefined;
	/** the user closed the notification without answering: not shown again (the card still shows the request) */
	let dismissed = false;
	const answer = (a: IPermissionAnswer) => () => permissionRequests.answer(request.id, a);
	// CI-246: a request that ends by itself says so; "Pause" (and "Review") stop its countdown
	const counting = () => permissionRequests.isCounting(request.id);
	const seconds = Math.round((request.autoAnswerMs ?? 0) / 1000);
	const plain = plainRequest(request);
	const noteLine = (x: IPlainPlace) => placeLine({ ...x, text: shortPlace(x.text, 46) });
	// (a path is shortened in a notification: one click shows it whole)
	const showAll = plain.places.length > placesInNote(request) ? showAllLabel(plain.places.length) : plain.places.some(x => noteLine(x) !== placeLine(x)) ? 'Show the whole path' : undefined;
	/** UI-210: the same order as the card, one thing per line; the whole call is in "Details" */
	const message = () => {
		const said = permissionRequests.aiWords(request.id);
		return [
			`${plain.asks}.`,
			said ? `The AI says: ${said}` : `${plain.title}.`,
			`Checked by AnyAgent: ${plain.does.join(' ')}`,
			...plain.places.slice(0, placesInNote(request)).map(noteLine),
			...(showAll ? [showAll] : []),
			...(plain.unclear ? [plain.unclear] : []),
			plain.covers,
			counting()
				? request.kind === 'wait' ? `If you do not answer in ${seconds} s, it runs with the protected items left out.`
					: allowedAlone(request) ? `If you do not answer in ${seconds} s, it is allowed once.` : `If you do not answer in ${seconds} s, it is not run and the AI goes on without it.`
				: `${countsDown(request) ? 'Paused. ' : ''}The run waits for your answer.`
		].join('\n');
	};
	const review = () => { permissionRequests.holdCountdown(request.id); openPermissionRequestDialog(request); };
	const pause = { label: 'Pause', keepOpen: true, run: () => { permissionRequests.holdCountdown(request.id); showPaused(); } };
	/** the buttons without "Pause", once the countdown is stopped */
	let afterPause: { readonly label: string; readonly keepOpen?: boolean; readonly run: () => void }[] = [];
	let toldCounting = false;
	const showPaused = () => {
		const h = handle;
		if (!h || !toldCounting || counting()) {
			return;
		}
		toldCounting = false;
		h.updateMessage(message());
		h.updateActions({ primary: afterPause.map(c => toAction({ id: `anyagent.permission.${c.label}`, label: c.label, run: () => { c.run(); if (!c.keepOpen) { h.close(); } } })) });
	};
	const system = new CancellationTokenSource();
	let toldSystem = false;
	const tellSystem = async () => {
		if (!host || toldSystem || mainWindow.document.hasFocus()) {
			return;
		}
		toldSystem = true;
		try {
			const { clicked } = await host.showToast({ title: `${plain.asks}`, body: [`${plain.title}.`, ...(counting() ? [`Click to answer. Without an answer it is decided in ${seconds} s.`] : ['Click to answer.'])].join('\n'), silent: false }, system.token);
			if (clicked && permissionRequests.isWaiting(request.id)) {
				review();
				await host.focus(mainWindow, { mode: FocusMode.Force });
			}
		} catch {
			// (the system shows none: the request is in the window all the same)
		}
	};
	const update = () => {
		if (!permissionRequests.isWaiting(request.id)) {
			return;
		}
		void tellSystem();
		showPaused();
		const seen = isRequestVisible(request.id) && mainWindow.document.hasFocus();
		if (seen) {
			permissionRequests.shown(request.id);
		}
		if (!seen && !handle && !dismissed) {
			// UI-210: the plain words, the first places and the buttons; "Show all" and "Details" open the whole request
			// CI-216: a protected location needs the identity check: "Review" opens the request in a small dialog
			afterPause = request.kind === 'protected' ? [
				{ label: 'Review', run: review },
				{ label: 'Don\'t allow', run: answer({ answer: 'deny' }) }
			] : request.kind === 'wait' ? [
				{ label: 'Run now', run: answer({ answer: 'once' }) },
				{ label: 'Allow access…', run: review }
			] : [
				...inOrder(request, { label: request.onceLabel ?? 'Allow once', run: answer({ answer: 'once' }) },
					...(request.alwaysLabel ? [{ label: alwaysButtonText(request), run: answer({ answer: 'always' }) }] : [])),
				{ label: request.denyLabel ?? 'Don\'t allow', run: answer({ answer: 'deny' }) },
				{ label: 'Details', keepOpen: true, run: () => { permissionRequests.holdCountdown(request.id); showPaused(); openPermissionRequestDialog(request, 'details'); } }
			];
			toldCounting = counting();
			handle = notifications.prompt(Severity.Warning, message(), [...afterPause, ...(toldCounting ? [pause] : [])], { priority: NotificationPriority.URGENT, plainLines: { links: showAll ? [{ label: showAll, href: showAllHref(request.id), title: 'Show everything this would touch' }] : [] } });
			permissionRequests.shown(request.id);
			const h = handle;
			const closed = h.onDidClose(() => {
				closed.dispose();
				if (handle === h) {
					handle = undefined;
					dismissed = true;
				}
			});
		}
		// CI-231: once shown it is never pulled away when the card comes into view (it flashed for a moment and was gone
		// from the bell too); it hides into the bell after the usual time and closes when the request is answered
	};
	// the card draws the request first; then the notification only when it is not in view
	const timer = mainWindow.setInterval(update, checkEveryMs);
	const said = permissionRequests.onDidSay(id => { if (id === request.id) { handle?.updateMessage(message()); } });
	const first = mainWindow.setTimeout(update, Math.min(800, checkEveryMs));
	void answered.finally(() => {
		drawnViews.delete(request.id);
		mainWindow.clearInterval(timer);
		mainWindow.clearTimeout(first);
		said.dispose();
		system.dispose(true);
		handle?.close();
		handle = undefined;
	});
	return answered;
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-217: "Some protected items were left out of this result." -> Allow access… -> Run again
// ---------------------------------------------------------------------------------------------------------------------

export type { ILeftOutCall } from '../common/leftOutCalls.js';
export { registerLeftOut } from '../common/leftOutCalls.js';

/** CI-217: the muted note of a step whose result left protected items out (shown to the user only). */
export const LEFT_OUT_NOTE = 'Some protected items were left out of this result.';

/** CI-217: the note and its "Allow access…" text button, for a step row (Agent Central and the AI Agent card). */
export function renderLeftOutNote(parent: HTMLElement, key: string): HTMLElement {
	if (notAllowedCallOf(key)) {
		return renderNotAllowedNote(parent, key);
	}
	const box = append(parent, $('span.anyagent-left-out', { style: 'display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; opacity: 0.85; flex-wrap: wrap;' }));
	append(box, $(`span${ThemeIcon.asCSSSelector(Codicon.lock)}`, { 'aria-hidden': 'true' }));
	append(box, $('span.anyagent-left-out-text', undefined, leftOutCallOf(key)?.note ?? LEFT_OUT_NOTE));
	const b = append(box, $<HTMLButtonElement>('button.anyagent-left-out-allow', { type: 'button', title: 'See what was left out (after your PIN or Touch ID) and allow access to it', style: `${SECONDARY} font-size: 11.5px; padding: 1px 8px;` }));
	append(b, $('span', undefined, 'Allow access…'));
	b.onclick = e => { e.preventDefault(); e.stopPropagation(); openAllowAccessDialog(key); };
	return box;
}

/** CI-284: a request nobody answered, not allowed: what it was, and "Always allow" for the next time. */
function renderNotAllowedNote(parent: HTMLElement, key: string): HTMLElement {
	const call = notAllowedCallOf(key)!;
	const box = append(parent, $('span.anyagent-not-allowed', { role: 'status', style: 'display: inline-flex; align-items: flex-start; gap: 6px; font-size: 11.5px; min-width: 0;' }));
	append(box, $(`span${ThemeIcon.asCSSSelector(Codicon.circleSlash)}`, { 'aria-hidden': 'true', style: 'color: inherit; opacity: 0.85; flex: none;' }));
	const main = append(box, $('span', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0;' }));
	const text = append(main, $('span.anyagent-not-allowed-text', { style: 'opacity: 0.85; overflow-wrap: anywhere; min-width: 0;' }));
	const b = append(main, $<HTMLButtonElement>('button.anyagent-not-allowed-allow', { type: 'button', title: `${call.request.alwaysLabel}. ${call.request.alwaysTitle}`, style: `${SECONDARY} font-size: 11.5px; padding: 1px 8px;` }));
	append(b, $('span', undefined, alwaysButtonText(call.request)));
	// UI-233: how much it allows, in the words of the request
	const covers = append(main, $('div.anyagent-permission-request-covers', { style: 'flex: 1 1 100%; line-height: 1.45; opacity: 0.9; overflow-wrap: anywhere;' }, coveredLater(call.request)));
	const draw = () => {
		text.textContent = `${call.done ? 'Was not allowed' : 'Not allowed'} (nobody answered): ${call.request.action}${call.done ? `. ${call.done}` : ''}`;
		b.style.display = covers.style.display = call.done ? 'none' : '';
	};
	draw();
	if (!call.done) {
		whenAllowed(call, draw);
	}
	b.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		b.disabled = true;
		allowNotAllowed(key).then(draw, err => {
			b.disabled = false;
			text.textContent = `It could not be allowed. Original error: ${err instanceof Error ? err.message : String(err)}`;
		});
	};
	return box;
}

/**
 * CI-217: the dialog of "Allow access…": the identity check, then the protected items the result left out (shown now
 * only), which to allow, for how long and at which level; then "Run again" runs the same call with that access (the AI
 * gets the new result as a normal tool result).
 */
export function openAllowAccessDialog(key: string): void {
	const call = leftOutCallOf(key);
	const service = agentPermissionsForViews();
	// CI-233: inside the workbench container (the theme colours are set there, not on the body)
	const overlay = append(overlayHostOf(mainWindow), $('div.anyagent-allow-access-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Allow access to protected items', style: 'position: fixed; inset: 0; z-index: 2600; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.35);' }));
	const panel = append(overlay, $('div', { style: 'width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; padding: 10px 14px; border-radius: 6px; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground, #cccccc); box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35); display: flex; flex-direction: column; gap: 8px; font-size: 12.5px;' }));
	const head = append(panel, $('div', { style: 'display: flex; align-items: center; gap: 6px; font-weight: 600;' }));
	append(head, $(`span${ThemeIcon.asCSSSelector(Codicon.lock)}`, { 'aria-hidden': 'true' }));
	append(head, $('span', { style: 'flex: 1;' }, 'Allow access to protected items'));
	const close = append(head, $<HTMLButtonElement>('button.anyagent-allow-access-close', { type: 'button', title: 'Close', 'aria-label': 'Close', style: 'background: none; border: none; color: var(--vscode-foreground); cursor: pointer;' }));
	append(close, $(`span${ThemeIcon.asCSSSelector(Codicon.close)}`, { 'aria-hidden': 'true' }));
	// CI-233: Escape and a click on the dim area close it too
	const closeDialog = closeOnEscapeAndOutsideClick(overlay, panel);
	close.onclick = () => closeDialog();
	if (!call || !service) {
		append(panel, $('div', undefined, 'This result can no longer be run again. Run the request again instead.'));
		return;
	}
	append(panel, $('div', { style: 'line-height: 1.45;' }, `${call.note ?? LEFT_OUT_NOTE} Confirm it is you to see what was left out and allow access to it. ${call.who} sees it only after you allow it and run the call again.`));
	const status = append(panel, $('div.anyagent-allow-access-status', { role: 'status', style: 'opacity: 0.9;' }));
	void renderAccessPanel(panel, service, { entries: call.entries, project: call.project, workspace: call.workspace, level: call.level ?? 'read', who: call.who, reason: 'see what was left out' }).then(result => {
		if (!result) {
			closeDialog();
			return;
		}
		status.textContent = result.duration === 'once' ? 'Allowed for the run again only.' : 'Allowed. You can revoke it in Settings > Workspace Permissions.';
		const row = append(panel, $('div', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
		const again = append(row, $<HTMLButtonElement>('button.anyagent-allow-access-rerun', { type: 'button', title: 'Run the same call again with this access; the AI gets the new result', style: PRIMARY }));
		append(again, $(`span${ThemeIcon.asCSSSelector(Codicon.refresh)}`, { 'aria-hidden': 'true' }));
		append(again, $('span', undefined, 'Run again'));
		again.onclick = async () => {
			again.disabled = true;
			status.textContent = 'Running again…';
			try {
				status.textContent = await call.rerun(result.marks);
			} catch (err) {
				status.textContent = `It could not run again. Original error: ${err instanceof Error ? err.message : String(err)}`;
			}
		};
	});
}
