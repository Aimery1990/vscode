/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { versionLabel } from '../../customModules/common/templateSnapshot.js';
import { DeletedItemChoice, isDeletedItemRow, ITemplateMergeRow, mergeRowCounts } from '../../customModules/common/templateMergeRows.js';
import { AlignedChange, alignedMergeRows, IAlignedCell, IAlignedMergeRow } from '../../customModules/common/templateMergeAlignment.js';
import { MergePanel, MergePanelResult } from './templatePickerUpgrade.js';

/*
 * CI-84 / UI-57 / UI-61: the compare panel of the new-ticket type picker (see templatePickerUpgrade.ts), also used for
 * the CI-93 push of a locally changed workspace copy. It is part of the page (not a modal dialog) so it sits above the
 * new-ticket dialog.
 * - A read-only, aligned comparison (like Beyond Compare): "This workspace (v1)" left, "Global (v3)" right, one line
 *   per component / status / changed setting (templateMergeAlignment.ts). An item on one side only has a hatched
 *   placeholder on the other. Changed lines are tinted (green new, red deleted, amber modified / renamed) and carry the
 *   badges (New / Modified / Renamed / Deleted) and what changed. Header: "3 new · 4 changed · 1 deleted".
 * - The only choice: each component / status the new version deleted has "Hide" (default) / "Keep visible" in the
 *   middle gutter. Nothing is removed; existing tickets keep their data.
 * - Buttons: "Not Now", "Don't Remind Me for v3", "Update to v3" (this workspace's template becomes v3 plus the deleted
 *   items as chosen; the old copy is kept in Version History, "Use This Version" there rolls back).
 */

const BTN = 'padding: 5px 12px; font-size: 12px; border-radius: 5px; cursor: pointer;';
const PRIMARY = `${BTN} background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); border: 1px solid transparent;`;
const SECONDARY = `${BTN} background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.2));`;
/** UI-61: the diff colors of the theme (git decorations), readable in dark and light themes. */
const BADGE_COLORS: Record<Badge, string> = {
	New: 'var(--vscode-gitDecoration-addedResourceForeground, #81b88b)',
	Modified: 'var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d)',
	Renamed: 'var(--vscode-gitDecoration-renamedResourceForeground, #73c991)',
	Deleted: 'var(--vscode-gitDecoration-deletedResourceForeground, #c74e39)'
};
/** UI-61: the row tint per kind (like Beyond Compare): green new, red deleted, amber modified. */
const TINT: Record<AlignedChange, string> = {
	same: 'transparent',
	added: `color-mix(in srgb, ${BADGE_COLORS.New} 14%, transparent)`,
	removed: `color-mix(in srgb, ${BADGE_COLORS.Deleted} 14%, transparent)`,
	modified: `color-mix(in srgb, ${BADGE_COLORS.Modified} 14%, transparent)`
};
/** A placeholder cell: the item is not on that side. */
const HATCH = 'repeating-linear-gradient(135deg, transparent 0 6px, rgba(128,128,128,0.16) 6px 7px)';
const GRID = 'display: grid; grid-template-columns: minmax(0, 1fr) minmax(112px, 150px) minmax(0, 1fr); align-items: stretch; min-height: 26px;';
const CELL = 'display: flex; align-items: center; gap: 6px; min-width: 0; padding: 2px 8px; overflow: hidden;';
const GUTTER = 'display: flex; align-items: center; justify-content: center; padding: 2px 4px; min-width: 0; border-left: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.25)); border-right: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.25));';
const ELLIPSIS = 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;';
const BORDER = 'var(--vscode-widget-border, rgba(128,128,128,0.35))';

/** The toggle of a deleted item: label and tooltip per choice. */
const CHOICE_TEXT: Record<DeletedItemChoice, [string, string]> = {
	hide: ['Hide', 'Keep it in this workspace\'s template, hidden / disabled: existing tickets keep its data, new tickets do not show it'],
	keep: ['Keep visible', 'Keep it in this workspace\'s template as it is']
};

type Badge = 'New' | 'Modified' | 'Renamed' | 'Deleted';

/** The CI-83 badge style. */
function badge(text: Badge): HTMLElement {
	const color = BADGE_COLORS[text];
	return $('span.template-compare-badge', {
		'data-badge': text,
		style: `display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 4px; font-size: 10.5px; font-weight: 600; color: ${color}; border: 1px solid ${color}; background: transparent; flex-shrink: 0;`
	}, text);
}

function lineBadges(line: IAlignedMergeRow): Badge[] {
	return line.change === 'added' ? ['New'] : line.change === 'removed' ? ['Deleted'] : line.change === 'modified' ? [...(line.badges ?? ['Modified'])] : [];
}

function textButton(cls: string, label: string, style: string, run: () => void): HTMLButtonElement {
	const b = $<HTMLButtonElement>(`button.${cls}`, { type: 'button', style }, label);
	b.onclick = e => { e.preventDefault(); if (!b.disabled) { run(); } };
	return b;
}

/**
 * The compare panel (DOM, above the new-ticket dialog). `themeSource`: an element inside the workbench whose theme
 * colours (CSS variables) the panel takes.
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
		for (const name of ['--vscode-foreground', '--vscode-descriptionForeground', '--vscode-editorWidget-background', '--vscode-widget-border', '--vscode-button-background', '--vscode-button-foreground', '--vscode-font-family', '--vscode-gitDecoration-addedResourceForeground', '--vscode-gitDecoration-modifiedResourceForeground', '--vscode-gitDecoration-renamedResourceForeground', '--vscode-gitDecoration-deletedResourceForeground']) {
			const value = css.getPropertyValue(name);
			if (value) {
				overlay.style.setProperty(name, value);
			}
		}
		overlay.style.fontFamily = 'var(--vscode-font-family)';
	}
	const box = append(overlay, $('.template-merge-panel', {
		role: 'dialog',
		style: 'width: min(940px, 94vw); max-height: 88vh; overflow: auto; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15)); border-radius: 10px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; font-size: 12.5px; box-sizing: border-box;'
	}));
	const done = (r: MergePanelResult) => { overlay.remove(); resolve(r); };
	overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done({ kind: 'cancel' }); } });
	const gv = versionLabel(input.globalVersion);
	const wv = versionLabel(input.workspaceVersion);
	const rows = input.rows;
	const choices = new Map<string, DeletedItemChoice>(rows.filter(isDeletedItemRow).map(r => [r.key, 'hide']));
	const lines = alignedMergeRows(input.workspaceTemplate, input.globalTemplate, rows);
	/** Re-syncs every toggle and row with `choices`. */
	const refreshers: (() => void)[] = [];
	const refresh = () => refreshers.forEach(f => f());
	/** Each cell's name text (italic and dimmed while a deleted item is to be hidden). */
	const cellText = new Map<HTMLElement, HTMLElement>();

	const placeholder = (side: 'left' | 'right') => $(`div.template-merge-cell.${side}.template-merge-placeholder`, { 'aria-hidden': 'true', style: `${CELL} background: ${HATCH};` });
	const cell = (side: 'left' | 'right', line: IAlignedMergeRow, c: IAlignedCell | undefined): HTMLElement => {
		if (!c) {
			return placeholder(side);
		}
		const showBadge = line.change !== 'same' && (side === 'right' ? line.change !== 'removed' : line.change === 'removed');
		const hint = side === 'right' && line.detail ? line.detail : undefined;
		const attrs: Record<string, string> = { title: [line.caption, c.text, hint].filter(Boolean).join(' — ') };
		if (c.id) {
			attrs[line.section === 'statuses' ? 'data-status-id' : 'data-field-id'] = c.id;
		}
		const text = $('span.template-merge-cell-text', { style: `${ELLIPSIS} flex: 0 1 auto;` },
			...(line.caption ? [$('span', { style: 'opacity: 0.7;' }, `${line.caption}: `)] : []), c.text);
		const el = $(`div.template-merge-cell.${side}`, { ...attrs, style: CELL },
			...(c.color ? [$('span', { style: `width: 8px; height: 8px; border-radius: 50%; background: ${c.color}; flex-shrink: 0;` })] : []),
			text,
			...(hint ? [$('span.template-merge-cell-hint', { style: `${ELLIPSIS} flex: 1 1 0; opacity: 0.7; font-size: 11px;` }, hint)] : [$('span', { style: 'flex: 1 1 0;' })]),
			...(showBadge ? lineBadges(line).map(badge) : []));
		cellText.set(el, text);
		return el;
	};
	const deletedToggle = (row: ITemplateMergeRow, r: HTMLElement, left: HTMLElement): HTMLElement => {
		const group = $('div.template-merge-choice', { role: 'radiogroup', 'aria-label': `What to do with ${row.label}`, 'data-row-key': row.key, style: `display: inline-flex; max-width: 100%; min-width: 0; border: 1px solid ${BORDER}; border-radius: 5px; overflow: hidden;` });
		const buttons = (['hide', 'keep'] as const).map(o => {
			const [label, tip] = CHOICE_TEXT[o];
			const b = append(group, $<HTMLButtonElement>('button.template-merge-choice-btn', { type: 'button', role: 'radio', 'data-choice': o, title: tip, style: `${ELLIPSIS} padding: 1px 7px; font-size: 10.5px; border: none; cursor: pointer; flex: 1 1 auto;` }, label));
			b.onclick = e => { e.preventDefault(); choices.set(row.key, o); refresh(); };
			return b;
		});
		refreshers.push(() => {
			const c = choices.get(row.key);
			r.setAttribute('data-choice', c ?? '');
			for (const b of buttons) {
				const on = b.getAttribute('data-choice') === c;
				b.setAttribute('aria-checked', on ? 'true' : 'false');
				b.style.background = on ? 'var(--vscode-button-background, #0e639c)' : 'transparent';
				b.style.color = on ? 'var(--vscode-button-foreground, #ffffff)' : 'var(--vscode-foreground)';
				b.style.fontWeight = on ? '600' : '400';
			}
			const text = cellText.get(left);
			if (text) {
				text.style.fontStyle = c === 'hide' ? 'italic' : 'normal';
				text.style.opacity = c === 'hide' ? '0.65' : '1';
			}
		});
		return group;
	};

	const table = (): HTMLElement => {
		const t = $('div.template-merge-table', { role: 'table', style: `display: flex; flex-direction: column; min-width: 0; border: 1px solid ${BORDER}; border-radius: 8px; overflow: hidden;` });
		append(t, $('div.template-merge-arow.template-merge-head', { role: 'row', style: `${GRID} font-weight: 600; border-bottom: 1px solid ${BORDER};` },
			$('div.template-merge-cell.left', { style: CELL }, $('span', { style: ELLIPSIS }, `This workspace (${wv})`)),
			$('div.template-merge-gutter', { style: GUTTER }),
			$('div.template-merge-cell.right', { style: CELL }, $('span', { style: ELLIPSIS }, `Global (${gv})`))));
		let section: string | undefined;
		for (const line of lines) {
			if (line.section !== section) {
				section = line.section;
				append(t, $('div.template-merge-section', { 'data-section': section, style: 'padding: 4px 8px 2px; font-size: 11px; opacity: 0.7; border-top: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.2));' },
					section === 'components' ? 'Components' : section === 'statuses' ? 'Statuses' : 'Settings'));
			}
			const attrs: Record<string, string> = { role: 'row', 'data-change': line.change, 'data-section': line.section };
			if (line.row) {
				attrs['data-row-key'] = line.row.key;
			}
			const r = append(t, $('div.template-merge-arow', { ...attrs, style: `${GRID} background: ${TINT[line.change]};` }));
			const left = append(r, cell('left', line, line.left));
			const gutter = append(r, $('div.template-merge-gutter', { style: GUTTER }));
			append(r, cell('right', line, line.right));
			if (line.row && isDeletedItemRow(line.row)) {
				append(gutter, deletedToggle(line.row, r, left));
			}
		}
		return t;
	};

	const render = () => {
		clearNode(box);
		refreshers.length = 0;
		append(box, $('div.template-merge-title', { style: 'font-size: 14px; font-weight: 600;' }, input.workspaceLabel
			? `${input.workspaceLabel}: "${input.name}" ${wv} → ${gv}`
			: `New template version available: "${input.name}" ${wv} → ${gv}`));
		append(box, $('div', { style: 'opacity: 0.75;' }, `"Update to ${gv}" makes this workspace's template the new version. Items the new version deleted are kept: hidden (existing tickets keep their data, new tickets do not show them) or visible, as you choose. Existing tickets are not changed; data is never deleted.`));
		const n = mergeRowCounts(rows);
		append(box, $('div.template-merge-count', { style: 'font-weight: 600;' }, rows.length ? `${n.added} new · ${n.modified} changed · ${n.removed} deleted` : 'No differences'));
		if (rows.length === 0) {
			append(box, $('div', { style: 'opacity: 0.75;' }, `No difference: "Update to ${gv}" records the new version as the base of this workspace's template.`));
		}
		append(box, table());
		refresh();
		append(box, $('div.template-merge-rollback-note', { style: 'opacity: 0.75; font-size: 11.5px;' }, 'The current version is kept in Version History: open it and choose "Use This Version" to go back.'));

		const footer = append(box, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;' }));
		append(footer, textButton('template-merge-notnow-btn', 'Not Now', SECONDARY, () => done({ kind: 'notNow' })));
		append(footer, textButton('template-merge-skip-btn', `Don't Remind Me for ${gv}`, SECONDARY, () => done({ kind: 'skipVersion' })));
		const main = append(footer, textButton('template-merge-btn', `Update to ${gv}`, PRIMARY, () => done({ kind: 'merge', deleted: new Map(choices), scope: 'thisWorkspace' })));
		main.focus();
	};

	render();
}
