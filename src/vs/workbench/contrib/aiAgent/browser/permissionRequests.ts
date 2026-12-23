/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { leftOutCallOf } from '../common/leftOutCalls.js';
import { $, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { INotificationHandle, INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { closeOnEscapeAndOutsideClick, overlayHostOf } from '../../../browser/overlayHost.js';
import { IPermissionAnswer, IPermissionRequest, shortRequestSentence } from '../common/permissionRequest.js';
import { agentPermissionsForViews } from './agentPermissionsService.js';
import { renderAccessPanel } from './accessPanel.js';
import { renderIdentityCheck } from './identityCheckView.js';

/*
 * CI-202 (ANYAG-0873): the permission requests waiting for the user in this window (Agent Central chats and AI Agent
 * card runs alike), and the one request view both show. A run that asks waits on `ask` until the user clicks a button
 * (or the run stops: Stop, its time limit). Only a click answers a request: nothing the model sends can.
 */

interface IPending {
	readonly request: IPermissionRequest;
	readonly resolve: (a: IPermissionAnswer) => void;
}

class PermissionRequests {
	private readonly pending = new Map<string, IPending>();
	private readonly timers = new Map<string, { readonly handle: number; readonly end: number }>();
	private readonly _onDidChange = new Emitter<IPermissionRequest>();
	/** Fires with a request when it is shown and when it is answered. */
	readonly onDidChange: Event<IPermissionRequest> = this._onDidChange.event;

	/** Shows the request and waits for the answer ("cancelled" when `token` is cancelled first). */
	ask(request: IPermissionRequest, token: CancellationToken): Promise<IPermissionAnswer> {
		if (token.isCancellationRequested) {
			return Promise.resolve({ answer: 'cancelled' });
		}
		return new Promise<IPermissionAnswer>(resolve => {
			const sub = token.onCancellationRequested(() => this.answer(request.id, { answer: 'cancelled' }));
			// CI-217: the 10 s card runs by itself (protected items left out) when nobody answers it
			if (request.autoAnswerMs !== undefined) {
				this.timers.set(request.id, { handle: mainWindow.setTimeout(() => this.answer(request.id, { answer: 'once' }), request.autoAnswerMs), end: Date.now() + request.autoAnswerMs });
			}
			this.pending.set(request.id, {
				request, resolve: a => {
					sub.dispose();
					this.holdCountdown(request.id);
					resolve(a);
				}
			});
			this._onDidChange.fire(request);
		});
	}

	/** CI-217: stops the countdown of a 10 s card (the user opened "Allow access…"): it waits for the click now. */
	holdCountdown(id: string): void {
		const t = this.timers.get(id);
		if (t !== undefined) {
			mainWindow.clearTimeout(t.handle);
			this.timers.delete(id);
		}
	}

	/** CI-217: when the countdown of a 10 s card ends (undefined: not counting). */
	countdownEnd(id: string): number | undefined {
		return this.timers.get(id)?.end;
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

const BTN = 'font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 2px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vscode-button-border, transparent); max-width: 100%; min-width: 0; white-space: normal; overflow-wrap: anywhere; text-align: left;';
const PRIMARY = `${BTN} background: var(--vscode-button-background); color: var(--vscode-button-foreground);`;
const SECONDARY = `${BTN} background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);`;
/** CI-223: the same secondary text button elsewhere in Agent Central (the Stop of an answer to AnyAgent Web). */
export const SECONDARY_BUTTON_STYLE = SECONDARY;

/**
 * CI-202: the one permission request view (Agent Central and the AI Agent card): the sentence, the exact call and the
 * buttons Allow once / Always allow ... / Don't allow. `onAnswer` gets the click. CI-216: the title says what kind of
 * request it is ("Outside this project", "Change in this project", "High-risk command", "Protected location"), the AI's
 * reason is shown. CI-217: a protected location and the 10 s card offer "Allow access…" (renderAccessButtons). "Allow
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
		role: 'group', 'aria-label': r.heading ?? 'Permission request', 'data-request-id': r.id, 'data-kind': r.kind, 'data-missing': r.missing,
		...(r.outside ? { 'data-outside': 'true' } : {}),
		style: 'display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; margin: 6px 0; border: 1px solid var(--vscode-editorWarning-foreground, #cca700); border-radius: 4px; background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); font-size: 12.5px; min-width: 0;'
	}));
	let views = drawnViews.get(r.id);
	if (!views) {
		views = new Set();
		drawnViews.set(r.id, views);
	}
	views.add(box);
	const head = append(box, $('div.anyagent-permission-request-title', { style: 'display: flex; align-items: center; gap: 6px; font-weight: 600;' }));
	const headIcon = r.kind === 'protected' || r.kind === 'wait' || r.kind === 'private' ? Codicon.lock : r.kind === 'risk' ? Codicon.warning : r.outside ? Codicon.folderOpened : Codicon.shield;
	append(head, $(`span${ThemeIcon.asCSSSelector(headIcon)}`, { 'aria-hidden': 'true', style: 'color: var(--vscode-editorWarning-foreground, #cca700);' }));
	append(head, $('span', undefined, r.heading ?? 'Permission needed'));
	const sentence = append(box, $('div.anyagent-permission-request-sentence', { style: 'line-height: 1.45; word-break: break-word;' }, r.sentence));
	if (r.why) {
		append(box, $('div.anyagent-permission-request-why', { style: 'line-height: 1.4; word-break: break-word; opacity: 0.9;' }, `The AI's reason: ${r.why}`));
	}
	const call = append(box, $('details.anyagent-permission-request-call', { style: 'font-size: 11.5px;' })) as HTMLDetailsElement;
	// CI-203: a Confirm request shows the script open
	call.open = !!r.details?.open;
	append(call, $('summary', { style: 'cursor: pointer; opacity: 0.85;' }, r.details?.summary ?? `The call: ${r.tool}`));
	append(call, $('pre', { style: `margin: 4px 0 0; padding: 6px; white-space: pre-wrap; word-break: break-word; max-height: ${r.details?.open ? 260 : 160}px; overflow: auto; font-family: var(--monaco-monospace-font); background: var(--vscode-textCodeBlock-background);` }, r.details?.text ?? r.args));
	const row = append(box, $('div.anyagent-permission-request-buttons', { style: 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center;' }));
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
		renderAccessButtons(box, sentence, row, r, controls, setEnabled, a => { answered = true; onAnswer(a); }, () => answered);
		return box;
	}
	if (r.kind === 'private') {
		renderPrivateButtons(box, row, controls, setEnabled, a => { answered = true; onAnswer(a); }, () => answered);
		return box;
	}
	button('anyagent-permission-once', r.onceLabel ?? 'Allow once', r.kind === 'confirm' ? 'Confirm the script (like Confirm on the card) and run this step now' : 'Run this one call now; ask again next time', PRIMARY, Codicon.check, () => ({ answer: 'once' }));
	if (r.alwaysLabel) {
		// CI-203: a request for one call only (another workspace, unlocking a canvas ...) has no Always button
		button('anyagent-permission-always', r.alwaysLabel, r.alwaysTitle, SECONDARY, undefined, () => ({ answer: 'always' }));
	}
	button('anyagent-permission-deny', r.denyLabel ?? 'Don\'t allow', 'Do not run it; the agent goes on without it', SECONDARY, Codicon.close, () => ({ answer: 'deny' }));
	return box;
}

/**
 * CI-217: the buttons of a protected location request and of the 10 s card. Protected: "Allow access…" (the identity
 * check, then the one access panel: duration, scope, level) and "Don't allow". The 10 s card: a countdown, "Run now",
 * "Allow access…" and "Don't ask again in this chat" (this run, on a card); nobody answering runs it with the protected
 * items left out. The panel shows the paths only after the check; the request itself never does.
 */
function renderAccessButtons(box: HTMLElement, sentence: HTMLElement, row: HTMLElement, r: IPermissionRequest, controls: HTMLButtonElement[], setEnabled: (on: boolean) => void, answer: (a: IPermissionAnswer) => void, isAnswered: () => boolean): void {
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
	let countdown: number | undefined;
	const end = permissionRequests.countdownEnd(r.id);
	if (wait && end !== undefined) {
		// the sentence counts down (the request answers itself when it reaches 0)
		const tick = () => {
			if (!box.isConnected || !permissionRequests.isCounting(r.id)) {
				if (countdown !== undefined) {
					mainWindow.clearInterval(countdown);
				}
				return;
			}
			sentence.textContent = `Running in ${Math.max(0, Math.ceil((end - Date.now()) / 1000))} s with them left out.`;
		};
		countdown = mainWindow.setInterval(tick, 250);
		tick();
	} else if (wait && permissionRequests.isWaiting(r.id)) {
		sentence.textContent = 'Waiting for your choice.';
	}
	const stopCountdown = () => {
		if (countdown !== undefined) {
			mainWindow.clearInterval(countdown);
			countdown = undefined;
		}
		permissionRequests.holdCountdown(r.id);
		if (wait) {
			sentence.textContent = 'Waiting for your choice.';
		}
	};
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
export function openPermissionRequestDialog(request: IPermissionRequest): void {
	// CI-233: inside the workbench container (the theme colours are set there, not on the body)
	const overlay = append(overlayHostOf(mainWindow), $('div.anyagent-permission-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': request.heading ?? 'Permission request', style: 'position: fixed; inset: 0; z-index: 2600; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.35);' }));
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

/** CI-231: the last focused control of such a view (the PIN box), focused again after a redraw moved the view. */
const lastFocused = new WeakMap<HTMLElement, HTMLElement>();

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
 * Waits for the first click.
 */
export function askCardPermission(notifications: INotificationService | undefined, request: IPermissionRequest, token: CancellationToken, checkEveryMs = 1500): Promise<IPermissionAnswer> {
	const answered = permissionRequests.ask(request, token);
	if (!notifications) {
		return answered;
	}
	let handle: INotificationHandle | undefined;
	/** the user closed the notification without answering: not shown again (the card still shows the request) */
	let dismissed = false;
	const answer = (a: IPermissionAnswer) => () => permissionRequests.answer(request.id, a);
	const update = () => {
		if (!permissionRequests.isWaiting(request.id)) {
			return;
		}
		const seen = isRequestVisible(request.id) && mainWindow.document.hasFocus();
		if (!seen && !handle && !dismissed) {
			// CI-203: one short sentence (no full paths) so the buttons stay on screen; the full request is in "Details"
			// CI-216: a protected location needs the identity check: "Review" opens the request in a small dialog
			handle = notifications.prompt(Severity.Warning, `${shortRequestSentence(request)} The run waits for your answer.`, request.kind === 'protected' ? [
				{ label: 'Review', run: () => openPermissionRequestDialog(request) },
				{ label: 'Don\'t allow', run: answer({ answer: 'deny' }) }
			] : request.kind === 'wait' ? [
				{ label: 'Run now', run: answer({ answer: 'once' }) },
				{ label: 'Allow access…', run: () => openPermissionRequestDialog(request) }
			] : [
				{ label: request.onceLabel ?? 'Allow once', run: answer({ answer: 'once' }) },
				...(request.alwaysLabel ? [{ label: 'Always allow', run: answer({ answer: 'always' }) }] : []),
				{ label: request.denyLabel ?? 'Don\'t allow', run: answer({ answer: 'deny' }) },
				{ label: 'Details', keepOpen: true, run: () => notifications.info(`${request.sentence}${request.kind === 'folder' || request.kind === 'permission' || request.kind === 'scope' ? ` Always allow: ${request.alwaysLabel}.` : ''} The call: ${request.tool} ${request.args}`) }
			], { priority: NotificationPriority.URGENT });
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
	const first = mainWindow.setTimeout(update, Math.min(800, checkEveryMs));
	void answered.finally(() => {
		drawnViews.delete(request.id);
		mainWindow.clearInterval(timer);
		mainWindow.clearTimeout(first);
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
	const box = append(parent, $('span.anyagent-left-out', { style: 'display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; opacity: 0.85; flex-wrap: wrap;' }));
	append(box, $(`span${ThemeIcon.asCSSSelector(Codicon.lock)}`, { 'aria-hidden': 'true' }));
	append(box, $('span.anyagent-left-out-text', undefined, LEFT_OUT_NOTE));
	const b = append(box, $<HTMLButtonElement>('button.anyagent-left-out-allow', { type: 'button', title: 'See what was left out (after your PIN or Touch ID) and allow access to it', style: `${SECONDARY} font-size: 11.5px; padding: 1px 8px;` }));
	append(b, $('span', undefined, 'Allow access…'));
	b.onclick = e => { e.preventDefault(); e.stopPropagation(); openAllowAccessDialog(key); };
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
	append(panel, $('div', { style: 'line-height: 1.45;' }, `${LEFT_OUT_NOTE} Confirm it is you to see what was left out and allow access to it. ${call.who} sees it only after you allow it and run the call again.`));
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
