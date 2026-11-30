/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ICustomField, IStatusDefinition } from '../../entityPersistence/common/entityPersistence.js';
import { versionLabel } from '../../customModules/common/templateSnapshot.js';
import { ITemplateMergeRow, removedComponentRows, templateStatuses } from '../../customModules/common/templateMergeRows.js';
import { MergePanel, MergePanelResult, WorkspaceUpdateScope } from './templatePickerUpgrade.js';

/*
 * CI-84 / UI-57: the compare / merge panel of the new-ticket type picker (see templatePickerUpgrade.ts). It is part of
 * the page (not a modal dialog) so it sits above the new-ticket dialog.
 * - Two columns, "This workspace (v1)" and "Global (v2)", each with its components and its statuses; the differences
 *   carry the CI-83 badges (New / Modified / Deleted).
 * - "Changes (N)": every difference is a row with a checkbox, all checked.
 * - "Apply Selected (n)" applies the checked rows (disabled when none is checked); "Merge All" applies everything.
 *   With one change (or none to choose) there is a single "Merge" / "Update" button.
 * - A checked removed component asks Keep / Remove (data is never deleted); otherwise the choice applies directly to
 *   the scope picked on the panel (this workspace, or all workspaces with a copy).
 */

const BTN = 'padding: 5px 12px; font-size: 12px; border-radius: 5px; cursor: pointer;';
const PRIMARY = `${BTN} background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); border: 1px solid transparent;`;
const SECONDARY = `${BTN} background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.2));`;
const BADGE_COLORS: Record<string, string> = { New: '#34d399', Modified: '#fbbf24', Deleted: '#f87171' };
const BOX = 'flex: 1; min-width: 0; border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.12)); border-radius: 8px; padding: 8px 10px;';

type Badge = 'New' | 'Modified' | 'Deleted';

/** The CI-83 badge style. */
function badge(text: Badge): HTMLElement {
	const color = BADGE_COLORS[text];
	return $('span.template-compare-badge', {
		'data-badge': text,
		style: `display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 4px; font-size: 10.5px; font-weight: 600; color: ${color}; border: 1px solid ${color}; background: transparent; flex-shrink: 0;`
	}, text);
}

function rowBadge(row: ITemplateMergeRow): Badge {
	return row.change === 'added' ? 'New' : row.change === 'removed' ? 'Deleted' : 'Modified';
}

function textButton(cls: string, label: string, style: string, run: () => void): HTMLButtonElement {
	const b = $<HTMLButtonElement>(`button.${cls}`, { type: 'button', style }, label);
	b.onclick = e => { e.preventDefault(); if (!b.disabled) { run(); } };
	return b;
}

function setDisabled(b: HTMLButtonElement, disabled: boolean): void {
	b.disabled = disabled;
	b.style.opacity = disabled ? '0.45' : '1';
	b.style.cursor = disabled ? 'not-allowed' : 'pointer';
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
		for (const name of ['--vscode-foreground', '--vscode-descriptionForeground', '--vscode-editorWidget-background', '--vscode-widget-border', '--vscode-button-background', '--vscode-button-foreground', '--vscode-font-family']) {
			const value = css.getPropertyValue(name);
			if (value) {
				overlay.style.setProperty(name, value);
			}
		}
		overlay.style.fontFamily = 'var(--vscode-font-family)';
	}
	const box = append(overlay, $('.template-merge-panel', {
		role: 'dialog',
		style: 'width: min(900px, 94vw); max-height: 88vh; overflow: auto; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15)); border-radius: 10px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; font-size: 12.5px;'
	}));
	const done = (r: MergePanelResult) => { overlay.remove(); resolve(r); };
	overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done({ kind: 'cancel' }); } });
	const gv = versionLabel(input.globalVersion);
	const wv = versionLabel(input.workspaceVersion);
	const rows = input.rows;
	const checked = new Set(rows.map(r => r.key));
	let scope: WorkspaceUpdateScope = 'thisWorkspace';

	// ---------- the two columns ----------
	const componentBadge = (side: 'workspace' | 'global', f: ICustomField): Badge | undefined => {
		const row = rows.find(r => r.kind === 'component' && r.step && (side === 'global' ? r.step.newField?.id === f.id : r.step.oldField?.id === f.id));
		if (!row) {
			return undefined;
		}
		if (row.change === 'added') {
			return side === 'global' ? 'New' : undefined;
		}
		if (row.change === 'removed') {
			return side === 'workspace' ? 'Deleted' : undefined;
		}
		return 'Modified';
	};
	const statusBadge = (side: 'workspace' | 'global', s: IStatusDefinition): Badge | undefined => {
		const row = rows.find(r => r.kind === 'status' && (r.target || '').toLowerCase() === (s.id || '').toLowerCase());
		if (!row) {
			return undefined;
		}
		if (row.change === 'added') {
			return side === 'global' ? 'New' : undefined;
		}
		if (row.change === 'removed') {
			return side === 'workspace' ? 'Deleted' : undefined;
		}
		return 'Modified';
	};
	const item = (cls: string, attr: Record<string, string>, text: string, b: Badge | undefined, dot?: string) =>
		$(`div.${cls}`, { ...attr, style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 2px 0;' },
			$('span', { style: `display: inline-flex; align-items: center; gap: 6px; min-width: 0;${b === 'Deleted' ? ' opacity: 0.6; text-decoration: line-through;' : ''}` },
				...(dot ? [$('span', { style: `width: 8px; height: 8px; border-radius: 50%; background: ${dot}; flex-shrink: 0;` })] : []),
				$('span', { style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, text)),
			...(b ? [badge(b)] : []));
	const column = (cls: string, title: string, side: 'workspace' | 'global') => {
		const fields = side === 'workspace' ? input.workspaceFields : input.globalFields;
		const statuses = templateStatuses(side === 'workspace' ? input.workspaceTemplate : input.globalTemplate);
		return $(`div.${cls}`, { style: BOX },
			$('div', { style: 'font-weight: 600; margin-bottom: 6px;' }, title),
			$('div', { style: 'font-size: 11px; opacity: 0.7; margin: 4px 0 2px;' }, 'Components'),
			...fields.map(f => item('template-merge-field', { 'data-field-id': f.id }, `${f.label || f.id}${f.type ? ` (${f.type})` : ''}`, componentBadge(side, f))),
			$('div', { style: 'font-size: 11px; opacity: 0.7; margin: 8px 0 2px;' }, 'Statuses'),
			...statuses.map(s => item('template-merge-status', { 'data-status-id': s.id }, s.label === s.category ? s.label : `${s.label} · ${s.category}`, statusBadge(side, s), s.color)));
	};

	const renderCompare = () => {
		clearNode(box);
		append(box, $('div.template-merge-title', { style: 'font-size: 14px; font-weight: 600;' }, input.workspaceLabel
			? `${input.workspaceLabel}: "${input.name}" ${wv} → ${gv}`
			: `New template version available: "${input.name}" ${wv} → ${gv}`));
		append(box, $('div', { style: 'opacity: 0.75;' }, 'Pick what this workspace\'s template takes from the new version. Unchecked changes keep the workspace\'s version. Existing tickets are not changed; data is never deleted.'));
		append(box, $('div', { style: 'display: flex; gap: 10px;' },
			column('template-merge-left', `This workspace (${wv})`, 'workspace'),
			column('template-merge-right', `Global (${gv})`, 'global')));

		const list = append(box, $('div.template-merge-rows', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
		append(list, $('div.template-merge-rows-title', { style: 'font-weight: 600;' }, `Changes (${rows.length})`));
		if (rows.length === 0) {
			append(list, $('div', { style: 'opacity: 0.75;' }, 'No difference to choose: "Update" records the new version as the base of this workspace\'s template.'));
		}
		for (const row of rows) {
			const label = append(list, $('label.template-merge-row', { 'data-row-key': row.key, style: 'display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 3px 4px; border-radius: 4px;' }));
			const cb = append(label, $<HTMLInputElement>('input.template-merge-row-check', { type: 'checkbox' }));
			cb.checked = checked.has(row.key);
			cb.onchange = () => {
				if (cb.checked) {
					checked.add(row.key);
				} else {
					checked.delete(row.key);
				}
				updateButtons();
			};
			append(label, badge(rowBadge(row)));
			append(label, $('span', { style: 'min-width: 0;' },
				$('span.template-merge-row-label', undefined, row.label),
				...(row.detail ? [$('span', { style: 'opacity: 0.65; margin-left: 6px;' }, `(${row.detail})`)] : [])));
		}

		// scope (CI-93: a merge for one named workspace is for that workspace only)
		const scopeRow = append(input.workspaceLabel ? $('div') : box, $('div.template-merge-scope', { style: 'display: flex; gap: 14px; align-items: center; flex-wrap: wrap;' }));
		append(scopeRow, $('span', { style: 'opacity: 0.75;' }, 'Update:'));
		for (const [value, text] of [['thisWorkspace', 'This workspace'], ['allWorkspaces', 'All workspaces with a copy of this template']] as const) {
			const l = append(scopeRow, $('label', { style: 'display: inline-flex; align-items: center; gap: 5px; cursor: pointer;' }));
			const r = append(l, $<HTMLInputElement>(`input.template-merge-scope-${value === 'thisWorkspace' ? 'this' : 'all'}`, { type: 'radio', name: 'template-merge-scope' }));
			r.checked = scope === value;
			r.onchange = () => { if (r.checked) { scope = value; } };
			append(l, $('span', undefined, text));
		}

		// buttons
		const footer = append(box, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;' }));
		append(footer, textButton('template-merge-notnow-btn', 'Not Now', SECONDARY, () => done({ kind: 'notNow' })));
		append(footer, textButton('template-merge-skip-btn', `Don't Remind Me for ${gv}`, SECONDARY, () => done({ kind: 'skipVersion' })));
		let main: HTMLButtonElement;
		let applySelected: HTMLButtonElement | undefined;
		if (rows.length <= 1) {
			main = append(footer, textButton('template-merge-single-btn', rows.length ? 'Merge' : 'Update', PRIMARY, () => apply(new Set(checked))));
		} else {
			applySelected = append(footer, textButton('template-merge-selected-btn', '', SECONDARY, () => apply(new Set(checked))));
			main = append(footer, textButton('template-merge-all-btn', 'Merge All', PRIMARY, () => apply(new Set(rows.map(r => r.key)))));
		}
		const updateButtons = () => {
			if (applySelected) {
				applySelected.textContent = `Apply Selected (${checked.size})`;
				setDisabled(applySelected, checked.size === 0);
			} else if (rows.length === 1) {
				setDisabled(main, checked.size === 0);
			}
		};
		updateButtons();
		main.focus();
	};

	// a checked removed component: Keep or Remove, one at a time (only when there is one)
	const apply = (selected: Set<string>) => {
		const deleted = removedComponentRows(rows).filter(r => selected.has(r.key));
		const remove = new Set<string>();
		const ask = (i: number) => {
			if (i >= deleted.length) {
				done({ kind: 'merge', selected, removeComponents: remove, scope });
				return;
			}
			const row = deleted[i];
			const name = row.step?.label ?? row.label;
			clearNode(box);
			append(box, $('div.template-merge-question', { style: 'font-size: 14px; font-weight: 600;' }, `${gv} no longer has "${name}". Keep it in this workspace's template?`));
			append(box, $('div', { style: 'opacity: 0.75;' }, `Keep: new tickets keep the component. Remove: new tickets won't have it. Existing tickets keep their data either way. (${i + 1} of ${deleted.length})`));
			append(box, $('div', { style: 'display: flex; gap: 8px; justify-content: flex-end;' },
				textButton('template-merge-back-btn', 'Back', SECONDARY, renderCompare),
				textButton('template-merge-remove-btn', 'Remove', SECONDARY, () => { remove.add(row.key); ask(i + 1); }),
				textButton('template-merge-keep-btn', 'Keep', PRIMARY, () => ask(i + 1))
			));
		};
		ask(0);
	};

	renderCompare();
}
