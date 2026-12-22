/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { AccessLevel, onceMark, ProtectedGrantLength } from '../common/agentProtection.js';
import { IAgentPermissionsService } from './agentPermissionsService.js';
import { renderIdentityCheck } from './identityCheckView.js';

/*
 * CI-217 (ANYAG-0931): the one "Allow access…" panel, opened from the direct-access request, the 10 s card before a
 * command, the step note "Some protected items were left out of this result." and Settings. First the identity check
 * (PIN or Touch ID); then the protected items (shown only now), and:
 * - Duration: Once / 15 minutes / 1 hour / Today / Until a date / Always;
 * - Scope: This project (folder) or This workspace (<code>);
 * - Level: Read / Read and change.
 * Defaults: Once, This workspace (when the run has one), the level the call needs. One check covers the choice, so
 * "Always in this workspace" takes one verification. Every stored grant is listed in Settings with Revoke.
 */

const BTN = 'font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 2px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vscode-button-border, transparent);';
const PRIMARY = `${BTN} background: var(--vscode-button-background); color: var(--vscode-button-foreground);`;
const SECONDARY = `${BTN} background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);`;

export type AccessDuration = 'once' | '15m' | '1h' | 'today' | 'until' | 'always';

export interface IAccessPanelOptions {
	/** The protected entries (ids) to offer. */
	readonly entries: readonly string[];
	/** The project folder of the call (the "This project" scope). */
	readonly project?: string;
	/** The workspace of the run (the "This workspace" scope), e.g. "DEMOW". */
	readonly workspace?: string;
	/** The level the call needs (the default). */
	readonly level?: AccessLevel;
	/** Settings: no call (no "Once"); the scopes can be typed / picked. */
	readonly settings?: { readonly workspaces: readonly string[]; readonly where?: 'workspace' | 'project' };
	/** Who the access is for (the private log). */
	readonly who: string;
	/** What the check is for ("allow this protected location"). */
	readonly reason: string;
}

export interface IAccessPanelResult {
	/** The marks for the call now (the chosen entries; `<id>:change` with Read and change). */
	readonly marks: string[];
	readonly level: AccessLevel;
	readonly duration: AccessDuration;
	readonly scope: { readonly workspace?: string; readonly project?: string };
}

function untilOf(date: string): number | undefined {
	const d = new Date(`${date}T23:59:59`);
	return isNaN(d.getTime()) ? undefined : d.getTime();
}

/**
 * Draws the panel in `parent`; resolves with what was allowed (the grants are stored already), or undefined when the
 * user cancelled or the check was not passed.
 */
export function renderAccessPanel(parent: HTMLElement, service: IAgentPermissionsService, o: IAccessPanelOptions): Promise<IAccessPanelResult | undefined> {
	const box = append(parent, $('div.anyagent-access-panel', { role: 'group', 'aria-label': 'Allow access', style: 'display: flex; flex-direction: column; gap: 8px; padding-top: 6px; font-size: 12px;' }));
	return new Promise<IAccessPanelResult | undefined>(resolve => {
		const finish = (r: IAccessPanelResult | undefined) => { box.remove(); resolve(r); };
		void renderIdentityCheck(box, service, o.reason).then(async ok => {
			if (!ok) {
				finish(undefined);
				return;
			}
			const plain = await service.revealSome(o.entries);
			if (!plain || plain.size === 0) {
				append(box, $('div', undefined, 'Nothing to allow.'));
				const close = append(box, $<HTMLButtonElement>('button.anyagent-access-cancel', { type: 'button', style: SECONDARY }, 'Close'));
				close.onclick = () => finish(undefined);
				return;
			}
			append(box, $('div', { style: 'font-weight: 600;' }, 'Allow access to'));
			const boxes: { id: string; input: HTMLInputElement; path: string }[] = [];
			for (const [id, path] of plain) {
				const label = append(box, $('label', { style: 'display: flex; align-items: center; gap: 6px; cursor: pointer; word-break: break-all;' }));
				const input = append(label, $<HTMLInputElement>('input.anyagent-access-item', { type: 'checkbox', 'data-entry': id }));
				input.checked = true;
				append(label, $('span.anyagent-access-path', { style: 'font-family: var(--monaco-monospace-font);' }, path));
				boxes.push({ id, input, path });
			}
			const line = (title: string) => {
				const row = append(box, $('div', { style: 'display: flex; flex-wrap: wrap; gap: 10px; align-items: center;' }));
				append(row, $('span', { style: 'min-width: 70px; opacity: 0.85;' }, title));
				return row;
			};
			// duration
			const durRow = line('For');
			const duration = append(durRow, $<HTMLSelectElement>('select.anyagent-access-duration', { 'aria-label': 'For how long' }));
			const durations: [AccessDuration, string][] = [['once', 'Once'], ['15m', '15 minutes'], ['1h', '1 hour'], ['today', 'Today'], ['until', 'Until a date'], ['always', 'Always']];
			for (const [v, t] of durations.filter(([v]) => !o.settings || v !== 'once')) {
				duration.appendChild($<HTMLOptionElement>('option', { value: v }, t));
			}
			const date = append(durRow, $<HTMLInputElement>('input.anyagent-access-until', { type: 'date', 'aria-label': 'Until', style: 'display: none;' }));
			duration.onchange = () => { date.style.display = duration.value === 'until' ? '' : 'none'; };
			// scope
			const scopeRow = line('Where');
			let scope: 'workspace' | 'project' = o.settings ? o.settings.where ?? 'workspace' : o.workspace ? 'workspace' : 'project';
			const radio = (value: 'workspace' | 'project', text: string) => {
				const label = append(scopeRow, $('label', { style: 'display: inline-flex; align-items: center; gap: 4px; cursor: pointer;' }));
				const input = append(label, $<HTMLInputElement>(`input.anyagent-access-scope-${value}`, { type: 'radio', name: `access-scope-${Date.now()}`, value }));
				input.checked = scope === value;
				input.onchange = () => { if (input.checked) { scope = value; } };
				append(label, $('span', undefined, text));
				return label;
			};
			let wsPick: HTMLSelectElement | undefined;
			let projectInput: HTMLInputElement | undefined;
			if (o.settings) {
				const ws = radio('workspace', 'A workspace');
				wsPick = append(ws, $<HTMLSelectElement>('select.anyagent-access-workspace', { 'aria-label': 'Workspace' }));
				for (const w of o.settings.workspaces) {
					wsPick.appendChild($<HTMLOptionElement>('option', { value: w }, w));
				}
				const pr = radio('project', 'A project folder');
				projectInput = append(pr, $<HTMLInputElement>('input.acc-input.anyagent-access-project', { type: 'text', placeholder: 'Full path of the project folder', 'aria-label': 'Project folder', style: 'width: 220px;' }));
				projectInput.value = o.project ?? '';
			} else {
				if (o.workspace) {
					radio('workspace', `This workspace (${o.workspace})`);
				}
				if (o.project) {
					radio('project', 'This project').title = o.project;
				}
			}
			// level
			const levelRow = line('Level');
			let level: AccessLevel = o.level ?? 'read';
			for (const [value, text] of [['read', 'Read'], ['change', 'Read and change']] as const) {
				const label = append(levelRow, $('label', { style: 'display: inline-flex; align-items: center; gap: 4px; cursor: pointer;' }));
				const input = append(label, $<HTMLInputElement>(`input.anyagent-access-level-${value}`, { type: 'radio', name: `access-level-${Date.now()}`, value }));
				input.checked = level === value;
				input.onchange = () => { if (input.checked) { level = value; } };
				append(label, $('span', undefined, text));
			}
			const buttons = append(box, $('div', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
			const allow = append(buttons, $<HTMLButtonElement>('button.anyagent-access-allow', { type: 'button', style: PRIMARY }));
			append(allow, $(`span${ThemeIcon.asCSSSelector(Codicon.check)}`, { 'aria-hidden': 'true' }));
			append(allow, $('span', undefined, 'Allow'));
			const cancel = append(buttons, $<HTMLButtonElement>('button.anyagent-access-cancel', { type: 'button', style: SECONDARY }, 'Cancel'));
			const message = append(box, $('div.anyagent-access-message', { role: 'alert', style: 'color: var(--vscode-errorForeground);' }));
			cancel.onclick = e => { e.stopPropagation(); finish(undefined); };
			allow.onclick = async e => {
				e.stopPropagation();
				const chosen = boxes.filter(b => b.input.checked);
				if (chosen.length === 0) {
					message.textContent = 'Pick at least one item.';
					return;
				}
				const d = duration.value as AccessDuration;
				const until = d === 'until' ? untilOf(date.value) : undefined;
				if (d === 'until' && (!until || until < Date.now())) {
					message.textContent = 'Pick a date that is not in the past.';
					return;
				}
				const workspace = scope === 'workspace' ? (wsPick?.value || o.workspace) : undefined;
				const project = scope === 'project' ? (projectInput?.value.trim() || o.project) : undefined;
				if (!workspace && !project) {
					message.textContent = 'Pick where the access counts.';
					return;
				}
				const length: ProtectedGrantLength | 'once' = d === 'always' ? 'project' : d;
				allow.disabled = true;
				const ok2 = await service.allowProtectedMany(chosen.map(b => ({ entry: b.id, path: b.path, ...(project ? { project } : {}) })), length, o.who, level, { ...(workspace ? { workspace } : {}), ...(until ? { until } : {}) });
				if (!ok2) {
					allow.disabled = false;
					message.textContent = 'Nothing was allowed: confirm it is you again.';
					return;
				}
				finish({ marks: chosen.map(b => onceMark(b.id, level)), level, duration: d, scope: { ...(workspace ? { workspace } : {}), ...(project ? { project } : {}) } });
			};
		});
	});
}
