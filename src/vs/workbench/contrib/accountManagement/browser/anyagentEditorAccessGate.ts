/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { AnyAgentIdentityState, decideEditorAccess, EditorAccessDecision, IAnyAgentIdentityService, readOwnerAccount } from '../common/anyagentIdentity.js';
import { shouldShowSignedInSuccess, SignedInSuccessHold } from '../common/signedInSuccess.js';

const OWNER_CACHE_TTL_MS = 30000;
const MAX_OWNER_WALK = 32;
const SIGN_IN_COMMAND = 'anyagent.signInOrLogIn';

/**
 * UI-40: the access gate of an AnyAgent data editor (ticket page / preview / board, template designer, workflow canvas,
 * workflow notebook). Until the signed-in account is confirmed — or when it is not allowed to see the item — the editor
 * shows only a centered placeholder over its (hidden, inert) content and does not load the item's data.
 *
 * Use: `attach(root)` once in createEditor; `await ensureAccess(resource)` before loading data (false: do not load, the
 * gate calls `load` itself once access is granted); `reset()` in clearInput; check `isLocked` before saving. Content
 * already loaded is kept (hidden) when the gate locks again (sign-out), so unsaved edits stay in memory; the write guard
 * refuses the saves meanwhile.
 */
export class AnyAgentEditorAccessGate extends Disposable {
	private static readonly _ownerCache = new Map<string, { owner: string | undefined; at: number }>();

	private _root: HTMLElement | undefined;
	private _overlay: HTMLElement | undefined;
	private readonly _hidden = new Map<HTMLElement, string>();
	private _active = false;
	private _resource: URI | undefined;
	private _loadedKey: string | undefined;
	private _decision: EditorAccessDecision | undefined;
	private _seq = 0;
	/** UI-42: identity state last seen, to detect resolving → signedIn. */
	private _lastIdentityState: AnyAgentIdentityState;
	/** UI-42: keeps "Signed in as <email>" up for a moment before the content is revealed. */
	private readonly _successHold = this._register(new SignedInSuccessHold());

	private readonly _onDidUnlock = this._register(new Emitter<void>());
	/** Fires when the gate opens again for an item whose content was already loaded (e.g. signed in again): saves blocked meanwhile can be retried. */
	readonly onDidUnlock: Event<void> = this._onDidUnlock.event;

	constructor(
		private readonly _load: () => unknown,
		@IAnyAgentIdentityService private readonly _identityService: IAnyAgentIdentityService,
		@IFileService private readonly _fileService: IFileService,
		@ICommandService private readonly _commandService: ICommandService
	) {
		super();
		this._lastIdentityState = this._identityService.identityState;
		this._register(this._identityService.onDidChangeIdentity(e => {
			AnyAgentEditorAccessGate._ownerCache.clear();
			const previous = this._lastIdentityState;
			this._lastIdentityState = e.state;
			if (e.state !== 'signedIn') {
				this._successHold.cancel();
			}
			// UI-42: only when "Confirming sign-in…" is on screen right now
			const showSuccess = shouldShowSignedInSuccess(previous, e.state, this._active && this._decision === 'resolving' && !!this._overlay);
			void this._reevaluate(showSuccess);
		}));
	}

	/** The element whose content the gate hides; the placeholder is added to it. */
	attach(root: HTMLElement): void {
		this._root = root;
		if (!root.style.position) {
			root.style.position = 'relative';
		}
	}

	/** Whether saving must be refused (no confirmed account, or the item is not accessible). */
	get isLocked(): boolean {
		return this._identityService.identityState !== 'signedIn' || (this._active && this._decision !== 'allowed');
	}

	/**
	 * Before loading `resource` (an item folder or file; undefined: no workspace item, e.g. a global template). True: load
	 * now. False: the placeholder is shown and `load` is called once access is granted for this resource.
	 */
	async ensureAccess(resource: URI | undefined): Promise<boolean> {
		const key = keyOf(resource);
		if (!this._active || keyOf(this._resource) !== key) {
			this._loadedKey = undefined;
		}
		this._active = true;
		this._resource = resource;
		const seq = ++this._seq;
		const decision = await this._decide(resource);
		if (seq !== this._seq || !this._active || keyOf(this._resource) !== key) {
			return false;
		}
		this._apply(decision);
		if (decision === 'allowed') {
			this._loadedKey = key;
			return true;
		}
		return false;
	}

	/** The editor has no input any more. */
	reset(): void {
		this._seq++;
		this._active = false;
		this._resource = undefined;
		this._loadedKey = undefined;
		this._decision = undefined;
		this._successHold.cancel();
		this._showContent();
	}

	private async _reevaluate(showSuccess = false): Promise<void> {
		if (!this._active) {
			return;
		}
		const key = keyOf(this._resource);
		const seq = ++this._seq;
		const decision = await this._decide(this._resource);
		if (seq !== this._seq || !this._active || keyOf(this._resource) !== key) {
			return;
		}
		const wasLocked = this._decision !== 'allowed';
		if (decision === 'allowed' && showSuccess && this._identityService.identity) {
			// UI-42: "Signed in as <email>" for a moment; the item loads meanwhile (below), behind the overlay
			this._showPlaceholder('signedIn');
			this._successHold.start(() => {
				if (this._active && this._decision === 'allowed') {
					this._showContent();
				}
			});
		}
		this._apply(decision);
		if (decision === 'allowed' && this._loadedKey === key && wasLocked) {
			this._onDidUnlock.fire();
		}
		if (decision === 'allowed' && this._loadedKey !== key) {
			// Never loaded for this item: load now (content loaded before a sign-out is kept as it is)
			this._loadedKey = key;
			try {
				await this._load();
			} catch (err) {
				console.error('[AnyAgentEditorAccessGate] Failed to load after access was granted:', err);
			}
		}
	}

	private async _decide(resource: URI | undefined): Promise<EditorAccessDecision> {
		if (this._identityService.identityState !== 'signedIn') {
			return decideEditorAccess(this._identityService.identityState, this._identityService.identity, undefined);
		}
		const owner = resource ? await this._workspaceOwner(resource) : undefined;
		return decideEditorAccess(this._identityService.identityState, this._identityService.identity, owner);
	}

	/**
	 * `Owner Account` of the workspace holding `resource`: the ticket.md of the nearest enclosing workspace root, else of
	 * the outermost enclosing ticket folder. Undefined when none names an owner.
	 */
	private async _workspaceOwner(resource: URI): Promise<string | undefined> {
		const cacheKey = resource.toString();
		const cached = AnyAgentEditorAccessGate._ownerCache.get(cacheKey);
		if (cached && Date.now() - cached.at < OWNER_CACHE_TTL_MS) {
			return cached.owner;
		}
		let owner: string | undefined;
		let dir = resource;
		for (let i = 0; i < MAX_OWNER_WALK; i++) {
			const text = await this._readTicketMd(dir);
			if (text !== undefined) {
				owner = readOwnerAccount(text) ?? owner;
				if (/^[ \t]*-[ \t]+\*\*Ticket Type\*\*:[ \t]*workspace[ \t]*$/mi.test(text)) {
					break;
				}
			}
			const parent = dirname(dir);
			if (parent.path === dir.path) {
				break;
			}
			dir = parent;
		}
		AnyAgentEditorAccessGate._ownerCache.set(cacheKey, { owner, at: Date.now() });
		return owner;
	}

	private async _readTicketMd(dir: URI): Promise<string | undefined> {
		for (const name of ['ticket.md', 'workspace.md']) {
			try {
				return (await this._fileService.readFile(joinPath(dir, '.agents', name), { length: 8192 })).value.toString();
			} catch {
				// not there
			}
		}
		return undefined;
	}

	private _apply(decision: EditorAccessDecision): void {
		this._decision = decision;
		if (decision === 'allowed') {
			if (!this._successHold.isActive) {
				this._showContent();
			}
		} else {
			this._successHold.cancel();
			this._showPlaceholder(decision);
		}
	}

	private _showContent(): void {
		this._overlay?.remove();
		this._overlay = undefined;
		for (const [el, visibility] of this._hidden) {
			el.style.visibility = visibility;
			el.removeAttribute('inert');
		}
		this._hidden.clear();
	}

	private _showPlaceholder(decision: 'resolving' | 'denied' | 'signedIn'): void {
		const root = this._root;
		if (!root) {
			return;
		}
		// Hide (not remove) the content: it can neither be seen nor focused nor edited, and nothing loaded is lost
		for (const child of Array.from(root.children)) {
			if (child === this._overlay || !isHTMLElement(child) || this._hidden.has(child)) {
				continue;
			}
			this._hidden.set(child, child.style.visibility);
			child.style.visibility = 'hidden';
			child.setAttribute('inert', '');
		}
		this._overlay?.remove();
		const overlay = this._overlay = $('div.anyagent-access-gate');
		overlay.setAttribute('role', 'status');
		overlay.style.cssText = 'position: absolute; inset: 0; z-index: 100; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; box-sizing: border-box; text-align: center; background: var(--vscode-editor-background); color: var(--vscode-descriptionForeground); font-size: 13px;';
		const icon = decision === 'resolving' ? ThemeIcon.modify(Codicon.loading, 'spin') : decision === 'signedIn' ? Codicon.passFilled : Codicon.lock;
		const iconEl = append(overlay, $('span'));
		iconEl.className = ThemeIcon.asClassName(icon);
		iconEl.style.fontSize = '24px';
		const messageEl = append(overlay, $('div.anyagent-access-gate-message', undefined, decision === 'resolving'
			? localize('anyagent.accessGate.resolving', "Confirming sign-in…")
			: decision === 'signedIn'
				? localize('anyagent.accessGate.signedIn', "Signed in as {0}", this._identityService.identity?.email ?? '')
				: localize('anyagent.accessGate.denied', "You don't have access to this item. Sign in with the account that owns it.")));
		if (decision === 'signedIn') {
			// UI-42: green check, in the same spot as the spinner, faded in
			iconEl.style.color = 'var(--vscode-testing-iconPassed, #73c991)';
			messageEl.style.color = 'var(--vscode-foreground)';
			fadeIn(iconEl, messageEl);
		}
		if (decision === 'denied') {
			const button = append(overlay, $('button.anyagent-access-gate-signin'));
			const tooltip = localize('anyagent.accessGate.signInTooltip', "Sign in with the account that owns this item");
			button.title = tooltip;
			button.setAttribute('aria-label', tooltip);
			button.style.cssText = 'display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-size: 12px;';
			const buttonIcon = append(button, $('span'));
			buttonIcon.className = ThemeIcon.asClassName(Codicon.account);
			append(button, $('span', undefined, localize('anyagent.accessGate.signIn', "Sign In")));
			button.addEventListener('click', () => {
				this._commandService.executeCommand(SIGN_IN_COMMAND).catch(err => console.error('[AnyAgentEditorAccessGate] Sign-in failed:', err));
			});
		}
		root.appendChild(overlay);
	}

	override dispose(): void {
		this._showContent();
		super.dispose();
	}
}

/** UI-42: a short fade-in (skipped where the Web Animations API is missing). */
export function fadeIn(...elements: HTMLElement[]): void {
	for (const el of elements) {
		if (typeof el.animate === 'function') {
			el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
		}
	}
}

/** UI-54: a short fade-out, then the element is removed (removed right away where the Web Animations API is missing). */
export function fadeOutAndRemove(element: HTMLElement): void {
	if (typeof element.animate !== 'function') {
		element.remove();
		return;
	}
	element.style.pointerEvents = 'none';
	const animation = element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-in', fill: 'forwards' });
	animation.onfinish = animation.oncancel = () => element.remove();
}

function keyOf(resource: URI | undefined): string {
	return resource ? resource.toString() : '';
}
