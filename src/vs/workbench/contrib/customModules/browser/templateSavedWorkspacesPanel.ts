/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { versionLabel, templateVersionOf } from '../common/templateSnapshot.js';
import { IWorkspaceTemplateCopy } from '../common/templateWorkspaceCopies.js';
import { SavedWorkspacesPanel } from './templateSavedWorkspaces.js';
import { overlayHostOf } from '../../../browser/overlayHost.js';

/*
 * CI-93: the panel after "Save Module Schema" made a new global version: a card at the top right of the window (the
 * designer stays usable). Every workspace that has the template is a row, none checked: name, the version it uses
 * (UI-204: no "based on global"), "Unchanged" or "Changed locally". "Select all unchanged", "Later", "Update Selected (n)".
 */

const BTN = 'padding: 5px 12px; font-size: 12px; border-radius: 5px; cursor: pointer;';
const PRIMARY = `${BTN} background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); border: 1px solid transparent;`;
const SECONDARY = `${BTN} background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.2));`;

/** `themeSource`: an element inside the workbench whose theme colours (CSS variables) the card takes. */
export function createSavedWorkspacesPanel(themeSource?: HTMLElement): SavedWorkspacesPanel {
	return input => new Promise<readonly IWorkspaceTemplateCopy[] | undefined>(resolve => {
		const doc = mainWindow.document;
		const card = append(overlayHostOf(doc), $('.template-saved-workspaces-panel', {
			role: 'dialog',
			style: 'position: fixed; right: 24px; top: 56px; z-index: 2600; width: min(560px, 92vw); max-height: 70vh; overflow: auto; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15)); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; font-size: 12.5px; box-shadow: 0 8px 24px rgba(0,0,0,0.35);'
		}));
		if (themeSource) {
			const css = mainWindow.getComputedStyle(themeSource);
			for (const name of ['--vscode-foreground', '--vscode-descriptionForeground', '--vscode-editorWidget-background', '--vscode-widget-border', '--vscode-button-background', '--vscode-button-foreground', '--vscode-font-family', '--vscode-textLink-foreground']) {
				const value = css.getPropertyValue(name);
				if (value) {
					card.style.setProperty(name, value);
				}
			}
			card.style.fontFamily = 'var(--vscode-font-family)';
		}
		const done = (r: readonly IWorkspaceTemplateCopy[] | undefined) => { card.remove(); resolve(r); };
		const t = input.template;
		append(card, $('div.template-saved-title', { style: 'font-size: 13.5px; font-weight: 600;' }, `"${t.name || t.id}" ${versionLabel(templateVersionOf(t))} saved. Workspaces using this template:`));
		append(card, $('div', { style: 'opacity: 0.75;' }, 'Pick the workspaces that should use the new version for their new tickets. Workspaces you leave unchecked keep the version they use; the "+" button there will offer the new version later. Existing tickets are not changed.'));
		const checked = new Set<IWorkspaceTemplateCopy>();
		const boxes: { copy: IWorkspaceTemplateCopy; cb: HTMLInputElement }[] = [];
		const list = append(card, $('div.template-saved-rows', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
		for (const copy of input.copies) {
			const row = append(list, $('label.template-saved-row', { 'data-workspace': copy.label, style: 'display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 4px; border-radius: 4px;' }));
			const cb = append(row, $<HTMLInputElement>('input.template-saved-ws-check', { type: 'checkbox' }));
			cb.onchange = () => { if (cb.checked) { checked.add(copy); } else { checked.delete(copy); } update(); };
			boxes.push({ copy, cb });
			append(row, $('span', { style: 'flex: 1; min-width: 0; display: flex; flex-direction: column;' },
				$('span.template-saved-ws-name', { style: 'font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, copy.label),
				$('span', { style: 'opacity: 0.7; font-size: 11.5px;' }, `uses ${versionLabel(copy.version)}`)));
			const color = copy.unchanged ? '#34d399' : '#fbbf24';
			append(row, $('span.template-saved-ws-state', {
				title: copy.unchanged ? `Not changed in this workspace since ${versionLabel(copy.basedOnGlobalVersion)}: it can take the new version as it is.` : 'Changed in this workspace: updating opens the comparison, change by change.',
				style: `font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 4px; color: ${color}; border: 1px solid ${color}; flex-shrink: 0;`
			}, copy.unchanged ? 'Unchanged' : 'Changed locally'));
		}
		const footer = append(card, $('div', { style: 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;' }));
		const selectUnchanged = append(footer, $<HTMLButtonElement>('button.template-saved-select-unchanged', {
			type: 'button', style: 'background: none; border: none; padding: 0; cursor: pointer; color: var(--vscode-textLink-foreground, #3794ff); font-size: 12px; text-decoration: underline;'
		}, 'Select all unchanged'));
		selectUnchanged.onclick = e => {
			e.preventDefault();
			for (const b of boxes) {
				if (b.copy.unchanged) {
					b.cb.checked = true;
					checked.add(b.copy);
				}
			}
			update();
		};
		append(footer, $('span', { style: 'flex: 1;' }));
		const later = append(footer, $<HTMLButtonElement>('button.template-saved-later-btn', { type: 'button', style: SECONDARY }, 'Later'));
		later.onclick = e => { e.preventDefault(); done(undefined); };
		const updateBtn = append(footer, $<HTMLButtonElement>('button.template-saved-update-btn', { type: 'button', style: PRIMARY }, ''));
		updateBtn.onclick = e => { e.preventDefault(); if (!updateBtn.disabled) { done(input.copies.filter(c => checked.has(c))); } };
		const update = () => {
			updateBtn.textContent = `Update Selected (${checked.size})`;
			updateBtn.disabled = checked.size === 0;
			updateBtn.style.opacity = checked.size === 0 ? '0.45' : '1';
			updateBtn.style.cursor = checked.size === 0 ? 'not-allowed' : 'pointer';
			selectUnchanged.style.display = input.copies.some(c => c.unchanged) ? '' : 'none';
		};
		update();
	});
}
