/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { INotificationHandle, INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IPermissionAnswer, IPermissionRequest, PermissionAnswerKind, shortRequestSentence } from '../common/permissionRequest.js';
import { agentPermissionsForViews } from './agentPermissionsService.js';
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
			this.pending.set(request.id, {
				request, resolve: a => {
					sub.dispose();
					resolve(a);
				}
			});
			this._onDidChange.fire(request);
		});
	}

	/** The user's answer (a click). False when the request is not waiting any more. */
	answer(id: string, a: IPermissionAnswer): boolean {
		const p = this.pending.get(id);
		if (!p) {
			return false;
		}
		this.pending.delete(id);
		drawnViews.delete(id);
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

/**
 * CI-202: the one permission request view (Agent Central and the AI Agent card): the sentence, the exact call and the
 * buttons Allow once / Always allow ... / Don't allow. `onAnswer` gets the click. CI-216: the title says what kind of
 * request it is ("Outside this project", "Change in this project", "High-risk command", "Protected location"), the AI's
 * reason is shown, and a protected location offers Allow once / for 15 minutes / 1 hour / today / always in this
 * project, each only after the identity check. "Allow all for Agent Central" is in Settings, not here.
 */
export function renderPermissionRequest(parent: HTMLElement, r: IPermissionRequest, onAnswer: (a: IPermissionAnswer) => void): HTMLElement {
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
	const headIcon = r.kind === 'protected' ? Codicon.lock : r.kind === 'risk' ? Codicon.warning : r.outside ? Codicon.folderOpened : Codicon.shield;
	append(head, $(`span${ThemeIcon.asCSSSelector(headIcon)}`, { 'aria-hidden': 'true', style: 'color: var(--vscode-editorWarning-foreground, #cca700);' }));
	append(head, $('span', undefined, r.heading ?? 'Permission needed'));
	append(box, $('div.anyagent-permission-request-sentence', { style: 'line-height: 1.45; word-break: break-word;' }, r.sentence));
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
	/** CI-216: a protected location: the identity check first (Cancel: the buttons work again) */
	const checked = (a: IPermissionAnswer) => {
		const service = agentPermissionsForViews();
		if (r.kind !== 'protected' || a.answer === 'deny') {
			answered = true;
			onAnswer(a);
			return;
		}
		if (!service) {
			answered = true;
			onAnswer({ answer: 'deny' });
			return;
		}
		void renderIdentityCheck(box, service, 'allow this protected location').then(ok => {
			if (ok) {
				answered = true;
				onAnswer(a);
			} else {
				setEnabled(true);
			}
		});
	};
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
			checked(a());
		};
		return b;
	};
	button('anyagent-permission-once', r.onceLabel ?? 'Allow once', r.kind === 'confirm' ? 'Confirm the script (like Confirm on the card) and run this step now' : 'Run this one call now; ask again next time', PRIMARY, Codicon.check, () => ({ answer: 'once' }));
	if (r.kind === 'protected') {
		const timed: [PermissionAnswerKind, string, string][] = [['15m', 'Allow for 15 minutes', 'anyagent-permission-15m'], ['1h', 'Allow for 1 hour', 'anyagent-permission-1h'], ['today', 'Allow for today', 'anyagent-permission-today']];
		for (const [answer, text, cls] of timed) {
			button(cls, text, `Every AI run in this project may use this location ${text.replace(/^Allow /, '')}; you can revoke it in Settings > Workspace Permissions`, SECONDARY, undefined, () => ({ answer }));
		}
	}
	if (r.alwaysLabel) {
		// CI-203: a request for one call only (another workspace, unlocking a canvas ...) has no Always button
		button('anyagent-permission-always', r.alwaysLabel, r.alwaysTitle, SECONDARY, undefined, () => ({ answer: 'always' }));
	}
	button('anyagent-permission-deny', r.denyLabel ?? 'Don\'t allow', 'Do not run it; the agent goes on without it', SECONDARY, Codicon.close, () => ({ answer: 'deny' }));
	return box;
}

/**
 * CI-216: a request shown in a small dialog over the window (a protected location asked from a card nobody looks at:
 * the identity check cannot be done in a notification). Closes when the request is answered.
 */
export function openPermissionRequestDialog(request: IPermissionRequest): void {
	const doc = mainWindow.document;
	const overlay = append(doc.body, $('div.anyagent-permission-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': request.heading ?? 'Permission request', style: 'position: fixed; inset: 0; z-index: 2600; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.35);' }));
	const panel = append(overlay, $('div', { style: 'width: min(560px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; padding: 4px 12px; border-radius: 6px; background: var(--vscode-editorWidget-background); box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);' }));
	const close = append(panel, $<HTMLButtonElement>('button.anyagent-permission-dialog-close', { type: 'button', title: 'Close (the run keeps waiting for your answer)', 'aria-label': 'Close', style: 'float: right; margin-top: 6px; background: none; border: none; color: var(--vscode-foreground); cursor: pointer;' }));
	append(close, $(`span${ThemeIcon.asCSSSelector(Codicon.close)}`, { 'aria-hidden': 'true' }));
	close.onclick = () => overlay.remove();
	renderPermissionRequest(panel, request, a => {
		overlay.remove();
		permissionRequests.answer(request.id, a);
	});
	const gone = permissionRequests.onDidChange(r => {
		if (r.id === request.id && !permissionRequests.isWaiting(request.id)) {
			gone.dispose();
			overlay.remove();
		}
	});
}

/** CI-202: the request views drawn so far, by request id (until the request is answered). */
const drawnViews = new Map<string, Set<HTMLElement>>();

/** CI-202: whether a request view of this request is on screen (a card on a ticket page or in node settings). */
export function isRequestVisible(id: string): boolean {
	// (the views are dropped when the request is answered)
	return [...(drawnViews.get(id) ?? [])].some(el => el.isConnected && el.getClientRects().length > 0);
}

/**
 * CI-202: an AI Agent card's request: shown on the card (aiAgentLiveRuns) and, only while the card's request is not in
 * view (no editor shows that card, or the window is not focused), as a notification with the same answers, so a run
 * started by a workflow with nobody looking at the card still reaches the user. An answer in one place removes the
 * other. Waits for the first click.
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
			] : [
				{ label: request.onceLabel ?? 'Allow once', run: answer({ answer: 'once' }) },
				...(request.alwaysLabel ? [{ label: 'Always allow', run: answer({ answer: 'always' }) }] : []),
				{ label: request.denyLabel ?? 'Don\'t allow', run: answer({ answer: 'deny' }) },
				{ label: 'Details', keepOpen: true, run: () => notifications.info(`${request.sentence}${request.kind === 'folder' || request.kind === 'permission' || request.kind === 'scope' ? ` Always allow: ${request.alwaysLabel}.` : ''} The call: ${request.tool} ${request.args}`) }
			], { sticky: true, priority: NotificationPriority.URGENT });
			const h = handle;
			const closed = h.onDidClose(() => {
				closed.dispose();
				if (handle === h) {
					handle = undefined;
					dismissed = true;
				}
			});
		} else if (seen && handle) {
			const h = handle;
			handle = undefined;
			h.close();
		}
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
