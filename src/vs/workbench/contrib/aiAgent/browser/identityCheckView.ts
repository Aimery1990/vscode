/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { PIN_LENGTH, PIN_RECOVERY_TEXT } from '../common/identityPin.js';
import { IAgentPermissionsService } from './agentPermissionsService.js';

/*
 * CI-216 (ANYAG-0927): the identity check, drawn inside a permission request or a settings row: the PIN (set the first
 * time it is needed: two boxes), or Touch ID where the computer has it. The PIN is never kept here after the check.
 */

const BTN = 'font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 2px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vscode-button-border, transparent);';
const PRIMARY = `${BTN} background: var(--vscode-button-background); color: var(--vscode-button-foreground);`;
const SECONDARY = `${BTN} background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);`;
const INPUT = 'font: inherit; font-size: 13px; padding: 3px 6px; width: 120px; letter-spacing: 3px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.4))); border-radius: 2px;';

function pinInput(cls: string, label: string): HTMLInputElement {
	const input = $<HTMLInputElement>(`input.${cls}`, { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: String(PIN_LENGTH), 'aria-label': label, placeholder: label, style: INPUT, spellcheck: 'false' });
	input.oninput = () => { input.value = input.value.replace(/\D/g, '').slice(0, PIN_LENGTH); };
	return input;
}

function button(parent: HTMLElement, cls: string, text: string, style: string, icon?: ThemeIcon, title?: string): HTMLButtonElement {
	const b = append(parent, $<HTMLButtonElement>(`button.${cls}`, { type: 'button', style, ...(title ? { title } : {}) }));
	if (icon) {
		append(b, $(`span${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }));
	}
	append(b, $('span', undefined, text));
	return b;
}

/**
 * Draws the identity check in `parent` and resolves with true once the user passed it (PIN or Touch ID), false when
 * they pressed Cancel. `reason`: what it is for ("allow a protected location"), shown to the user and by Touch ID.
 */
export function renderIdentityCheck(parent: HTMLElement, service: IAgentPermissionsService, reason: string): Promise<boolean> {
	const box = append(parent, $('div.anyagent-identity-check', { role: 'group', 'aria-label': 'Identity check', style: 'display: flex; flex-direction: column; gap: 6px; padding: 8px 0 2px; border-top: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.3)); font-size: 12px;' }));
	return new Promise<boolean>(resolve => {
		let done = false;
		const finish = (ok: boolean) => {
			if (done) {
				return;
			}
			done = true;
			box.remove();
			resolve(ok);
		};
		const draw = async (mode?: 'change') => {
			box.textContent = '';
			const status = await service.identityStatus();
			const head = append(box, $('div', { style: 'display: flex; align-items: center; gap: 6px; font-weight: 600;' }));
			append(head, $(`span${ThemeIcon.asCSSSelector(Codicon.lock)}`, { 'aria-hidden': 'true' }));
			const setting = !status.hasPin || status.resetAllowed || mode === 'change';
			append(head, $('span', undefined, setting ? (status.hasPin && !status.resetAllowed ? 'Change your PIN' : 'Set a 6-digit PIN') : 'Confirm it is you'));
			append(box, $('div', { style: 'opacity: 0.85; line-height: 1.4;' }, setting
				? `${status.hasPin && status.resetAllowed ? 'You signed in again, so you can set a new PIN without the old one. ' : ''}You use this PIN on this computer to ${reason} and to show your protected locations. AnyAgent keeps only a scrambled form of it.`
				: `Enter your PIN to ${reason}.`));
			const row = append(box, $('div', { style: 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center;' }));
			const message = append(box, $('div.anyagent-identity-message', { role: 'alert', 'aria-live': 'polite', style: 'color: var(--vscode-errorForeground); min-height: 0;' }));
			const show = (text: string) => { message.textContent = text; };
			if (status.waitText) {
				show(status.waitText);
			}
			if (setting) {
				const old = status.hasPin && !status.resetAllowed ? append(row, pinInput('anyagent-identity-old', 'Current PIN')) : undefined;
				const pin = append(row, pinInput('anyagent-identity-new', 'New PIN'));
				const repeat = append(row, pinInput('anyagent-identity-repeat', 'Repeat PIN'));
				const ok = button(row, 'anyagent-identity-set', 'Set PIN and continue', PRIMARY, Codicon.check);
				const submit = async () => {
					ok.disabled = true;
					const problem = await service.setPin(pin.value, repeat.value, old?.value);
					pin.value = repeat.value = '';
					if (old) {
						old.value = '';
					}
					ok.disabled = false;
					if (problem) {
						show(problem);
						return;
					}
					finish(true);
				};
				ok.onclick = e => { e.stopPropagation(); void submit(); };
				repeat.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } };
				(old ?? pin).focus();
			} else {
				const pin = append(row, pinInput('anyagent-identity-pin', 'PIN'));
				const ok = button(row, 'anyagent-identity-confirm', 'Confirm', PRIMARY, Codicon.check);
				pin.disabled = ok.disabled = status.locked;
				const submit = async () => {
					ok.disabled = true;
					const problem = await service.verifyPin(pin.value);
					pin.value = '';
					if (problem) {
						const now = await service.identityStatus();
						ok.disabled = pin.disabled = now.locked;
						show(problem);
						if (!now.locked) {
							pin.focus();
						}
						return;
					}
					finish(true);
				};
				ok.onclick = e => { e.stopPropagation(); void submit(); };
				pin.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } };
				if (status.platform) {
					const tid = button(row, 'anyagent-identity-platform', `Use ${status.platform}`, SECONDARY, Codicon.key, `Confirm with ${status.platform} instead of the PIN`);
					tid.onclick = async e => {
						e.stopPropagation();
						tid.disabled = true;
						const passed = await service.verifyPlatform(reason);
						tid.disabled = false;
						if (passed) {
							finish(true);
						} else {
							show(`${status.platform} was not confirmed. Use your PIN instead.`);
						}
					};
				}
				if (!status.locked) {
					pin.focus();
				}
			}
			const cancel = button(row, 'anyagent-identity-cancel', 'Cancel', SECONDARY, Codicon.close);
			cancel.onclick = e => { e.stopPropagation(); finish(false); };
			const forgot = append(box, $<HTMLDetailsElement>('details.anyagent-identity-forgot', { style: 'font-size: 11.5px; opacity: 0.85;' }));
			append(forgot, $('summary', { style: 'cursor: pointer;' }, 'Forgot your PIN?'));
			append(forgot, $('div', { style: 'padding-top: 4px; line-height: 1.4;' }, PIN_RECOVERY_TEXT));
		};
		void draw();
	});
}
