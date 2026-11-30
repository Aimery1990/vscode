/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { describeTemplateStep, ITemplateUpdateStep, TemplateStepDecision, versionLabel } from '../../customModules/common/templateSnapshot.js';
import { mergeAllDecisions } from '../../customModules/common/templateVersions.js';
import { MergePanel, MergePanelResult } from './templatePickerUpgrade.js';

/*
 * CI-84: the compare / merge panel of the new-ticket type picker (see templatePickerUpgrade.ts). It is part of the page
 * (not a modal dialog) so it sits above the new-ticket dialog.
 */

const BTN = 'padding: 5px 12px; font-size: 12px; border-radius: 5px; cursor: pointer;';
const PRIMARY = `${BTN} background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); border: 1px solid transparent;`;
const SECONDARY = `${BTN} background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.2));`;
const BADGE_COLORS: Record<string, string> = { New: '#34d399', Modified: '#fbbf24', Deleted: '#f87171' };

function badgeFor(step: ITemplateUpdateStep | undefined, side: 'workspace' | 'global'): string | undefined {
	if (!step) {
		return undefined;
	}
	if (step.kind === 'added') {
		return side === 'global' ? 'New' : undefined;
	}
	if (step.kind === 'deleted') {
		return side === 'workspace' ? 'Deleted' : undefined;
	}
	return 'Modified';
}

function textButton(cls: string, label: string, style: string, run: () => void): HTMLButtonElement {
	const b = $<HTMLButtonElement>(`button.${cls}`, { type: 'button', style }, label);
	b.onclick = e => { e.preventDefault(); run(); };
	return b;
}

/**
 * The compare / merge panel (DOM, above the new-ticket dialog). `themeSource`: an element inside the workbench whose
 * theme colours (CSS variables) the panel takes.
 */
export function showTemplateMergePanel(input: Parameters<MergePanel>[0], themeSource?: HTMLElement): Promise<MergePanelResult> {
	return new Promise<MergePanelResult>(resolve => openPanel(input, themeSource, resolve));
}

function openPanel(input: Parameters<MergePanel>[0], themeSource: HTMLElement | undefined, resolve: (r: MergePanelResult) => void): void {
	const doc = mainWindow.document;
	const overlay = append(doc.body, $('.template-merge-panel-overlay', {
		style: 'position: fixed; inset: 0; z-index: 100001; background: rgba(0,0,0,0.45); display: flex; align-items: center; justify-content: center;'
	}));
	// above the new-ticket dialog (on the body): take the theme colours (CSS variables) of the workbench
	if (themeSource) {
		const css = mainWindow.getComputedStyle(themeSource);
		for (const name of ['--vscode-foreground', '--vscode-editorWidget-background', '--vscode-widget-border', '--vscode-button-background', '--vscode-button-foreground', '--vscode-font-family']) {
			const value = css.getPropertyValue(name);
			if (value) {
				overlay.style.setProperty(name, value);
			}
		}
		overlay.style.fontFamily = 'var(--vscode-font-family)';
	}
	const box = append(overlay, $('.template-merge-panel', {
		role: 'dialog',
		style: 'width: min(860px, 94vw); max-height: 88vh; overflow: auto; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15)); border-radius: 10px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; font-size: 12.5px;'
	}));
	const done = (r: MergePanelResult) => { overlay.remove(); resolve(r); };
	overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done({ kind: 'cancel' }); } });
	const gv = versionLabel(input.globalVersion);
	const wv = versionLabel(input.workspaceVersion);
	const choice = new Map<string, TemplateStepDecision>(input.steps.map(s => [s.key, s.kind === 'deleted' ? 'skip' : 'apply']));

	const stepOfField = (side: 'workspace' | 'global', f: ICustomField) => input.steps.find(s => side === 'global'
		? (s.newField && s.newField.id === f.id)
		: (s.oldField && s.oldField.id === f.id));
	const column = (cls: string, title: string, side: 'workspace' | 'global', fields: readonly ICustomField[]) => $(`div.${cls}`, { style: 'flex: 1; min-width: 0; border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.12)); border-radius: 8px; padding: 8px 10px;' },
		$('div', { style: 'font-weight: 600; margin-bottom: 6px;' }, title),
		...fields.map(f => {
			const badge = badgeFor(stepOfField(side, f), side);
			return $('div.template-merge-field', { 'data-field-id': f.id, style: 'display: flex; justify-content: space-between; gap: 8px; padding: 3px 0;' },
				$('span', { style: badge === 'Deleted' ? 'opacity: 0.6; text-decoration: line-through;' : '' }, `${f.label || f.id}${f.type ? ` (${f.type})` : ''}`),
				...(badge ? [$('span.template-compare-badge', { style: `font-size: 10.5px; font-weight: 600; color: ${BADGE_COLORS[badge]};` }, badge)] : []));
		}));

	const renderCompare = () => {
		clearNode(box);
		append(box, $('div', { style: 'font-size: 14px; font-weight: 600;' }, `New template version available: "${input.name}" ${wv} → ${gv}`));
		append(box, $('div', { style: 'opacity: 0.75;' }, 'Choose what this workspace\'s template takes from the new version. Existing tickets are not changed; data is never deleted.'));
		append(box, $('div', { style: 'display: flex; gap: 10px;' },
			column('template-merge-left', `This workspace (${wv})`, 'workspace', input.workspaceFields),
			column('template-merge-right', `Global (${gv})`, 'global', input.globalFields)));
		const list = append(box, $('div.template-merge-steps', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
		append(list, $('div', { style: 'font-weight: 600;' }, `Changes (${input.steps.length})`));
		if (input.otherChanges?.length) {
			append(list, $('div.template-merge-other-changes', { style: 'opacity: 0.85;' }, `Also changed: ${input.otherChanges.join(', ')} (merged in with the new version)`));
		}
		for (const step of input.steps) {
			const row = append(list, $('div.template-merge-step', { 'data-step-key': step.key, style: 'display: flex; align-items: center; justify-content: space-between; gap: 8px;' }));
			append(row, $('span', undefined, describeTemplateStep(step)));
			const toggles = append(row, $('span', { style: 'display: inline-flex; gap: 4px;' }));
			const options: [string, TemplateStepDecision][] = step.kind === 'deleted' ? [['Keep', 'skip'], ['Remove', 'hide']] : [['Apply', 'apply'], ['Skip', 'skip']];
			const paint = () => {
				clearNode(toggles);
				for (const [label, d] of options) {
					append(toggles, textButton('template-merge-toggle', label, choice.get(step.key) === d ? PRIMARY : SECONDARY, () => { choice.set(step.key, d); paint(); }));
				}
			};
			paint();
		}
		const mergeAll = textButton('template-merge-all-btn', 'Merge All', PRIMARY, () => askDeleted(0, mergeAllDecisions(input.steps, () => 'keep')));
		append(box, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;' },
			textButton('template-merge-notnow-btn', 'Not Now', SECONDARY, () => done({ kind: 'notNow' })),
			textButton('template-merge-skip-btn', `Don't Remind Me for ${gv}`, SECONDARY, () => done({ kind: 'skipVersion' })),
			textButton('template-merge-selected-btn', 'Apply Selected', SECONDARY, () => renderConfirm(new Map(choice))),
			mergeAll
		));
		mergeAll.focus();
	};

	// "Merge All": one question per deleted component
	const deleted = input.steps.filter(s => s.kind === 'deleted');
	const askDeleted = (i: number, decisions: Map<string, TemplateStepDecision>) => {
		if (i >= deleted.length) {
			renderConfirm(decisions);
			return;
		}
		const step = deleted[i];
		clearNode(box);
		append(box, $('div.template-merge-question', { style: 'font-size: 14px; font-weight: 600;' }, `${gv} no longer has "${step.label}". Keep it in this workspace's template?`));
		append(box, $('div', { style: 'opacity: 0.75;' }, `Keep: new tickets keep the component. Remove: new tickets won't have it. Existing tickets keep their data either way. (${i + 1} of ${deleted.length})`));
		append(box, $('div', { style: 'display: flex; gap: 8px; justify-content: flex-end;' },
			textButton('template-merge-back-btn', 'Back', SECONDARY, renderCompare),
			textButton('template-merge-remove-btn', 'Remove', SECONDARY, () => { decisions.set(step.key, 'hide'); askDeleted(i + 1, decisions); }),
			textButton('template-merge-keep-btn', 'Keep', PRIMARY, () => { decisions.set(step.key, 'skip'); askDeleted(i + 1, decisions); })
		));
	};

	const renderConfirm = (decisions: Map<string, TemplateStepDecision>) => {
		clearNode(box);
		const applied = input.steps.filter(s => s.kind !== 'deleted' && decisions.get(s.key) === 'apply').length;
		const removed = input.steps.filter(s => s.kind === 'deleted' && decisions.get(s.key) === 'hide').length;
		append(box, $('div.template-merge-question', { style: 'font-size: 14px; font-weight: 600;' }, `Save the merged "${input.name}" template (${gv})?`));
		append(box, $('div', { style: 'opacity: 0.75;' }, `${applied} change(s) taken, ${removed} component(s) removed, ${input.steps.length - applied - removed} kept as they are. The current version is kept in Version History. Existing tickets are not changed. Then the new ticket is created with it.`));
		append(box, $('div', { style: 'display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap;' },
			textButton('template-merge-cancel-btn', 'Cancel', SECONDARY, renderCompare),
			textButton('template-merge-all-workspaces-btn', 'Update All Workspaces', SECONDARY, () => done({ kind: 'merge', decisions, scope: 'allWorkspaces' })),
			textButton('template-merge-this-workspace-btn', 'Update This Workspace', PRIMARY, () => done({ kind: 'merge', decisions, scope: 'thisWorkspace' }))
		));
	};

	renderCompare();
}
