/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { versionLabel } from '../../customModules/common/templateSnapshot.js';
import { DeletedItemChoice, isDeletedItemRow, mergeRowCounts } from '../../customModules/common/templateMergeRows.js';
import { defaultTicketRowChoice, ticketRowChoices, TicketRowChoice } from '../../customModules/common/ticketVersionCompare.js';
import { AlignedChange, alignedMergeRows, IAlignedCell, IAlignedMergeRow } from '../../customModules/common/templateMergeAlignment.js';
import { MergePanel, MergePanelResult } from './templatePickerUpgrade.js';
import { ITicketVersionPanelInput, TicketVersionPanelResult } from './ticketTemplateUpdateFlow.js';
import { overlayHostOf } from '../../../browser/overlayHost.js';

/*
 * CI-84 / UI-57 / UI-61: the compare panel of the new-ticket type picker (see templatePickerUpgrade.ts), also used for
 * the CI-93 push of a locally changed workspace copy. It is part of the page (not a modal dialog) so it sits above the
 * new-ticket dialog.
 * - A read-only, aligned comparison (like Beyond Compare): "This workspace (v1)" left, "New version (v3)" right, one line
 *   per component / status / changed setting (templateMergeAlignment.ts). An item on one side only has a hatched
 *   placeholder on the other. Changed lines are tinted (green new, red deleted, amber modified / renamed) and carry the
 *   badges (New / Modified / Renamed / Deleted) and what changed. Header: "3 new · 4 changed · 1 deleted".
 * - The only choice: each component / status the new version deleted has "Hide" (default) / "Keep visible" in the
 *   middle gutter. Nothing is removed; existing tickets keep their data.
 * - Buttons: "Not Now", "Don't Remind Me for v3", "Update to v3" (this workspace's template becomes v3 plus the deleted
 *   items as chosen; the old copy is kept in Version History, "Use This Version" there rolls back).
 * UI-66: the same aligned table (buildAlignedTable) is the ticket's "Change Template Version" panel
 * (showTicketVersionComparePanel): "This ticket (v1)" left, the target version right, the ticket's choices in the gutter.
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

/** UI-66: a choice in the middle gutter of a line (a small segmented control). */
interface IGutterChoice {
	/** The key `choices` holds the line's choice under (the merge row's key). */
	readonly key: string;
	readonly ariaLabel: string;
	readonly options: readonly { readonly value: string; readonly label: string; readonly tooltip: string }[];
	/** Choices that show the left item italic and dimmed (it leaves the result, e.g. Hide). */
	readonly dimLeft?: readonly string[];
}

interface IAlignedTableSpec {
	readonly leftTitle: string;
	readonly rightTitle: string;
	/** The middle column's width (CSS grid track), default `minmax(112px, 150px)`. */
	readonly gutterWidth?: string;
	/** The choice of a line, if it has one. */
	readonly choiceOf?: (line: IAlignedMergeRow) => IGutterChoice | undefined;
	/** The current choice per key (changed by the gutter controls). */
	readonly choices: Map<string, string>;
}

/**
 * UI-61 / UI-66: the aligned two-column table (like Beyond Compare) shared by the template merge panel and the ticket's
 * "Change Template Version" panel: one line per item, hatched placeholders where a side has no item, tints and badges
 * per change, a section caption per kind (Components / Statuses / Settings), optional choices in the middle gutter.
 */
function buildAlignedTable(lines: readonly IAlignedMergeRow[], spec: IAlignedTableSpec): { readonly table: HTMLElement; readonly refresh: () => void } {
	const grid = `display: grid; grid-template-columns: minmax(0, 1fr) ${spec.gutterWidth ?? 'minmax(112px, 150px)'} minmax(0, 1fr); align-items: stretch; min-height: 26px;`;
	const refreshers: (() => void)[] = [];
	const refresh = () => refreshers.forEach(f => f());

	const placeholder = (side: 'left' | 'right') => $(`div.template-merge-cell.${side}.template-merge-placeholder`, { 'aria-hidden': 'true', style: `${CELL} background: ${HATCH};` });
	const cell = (side: 'left' | 'right', line: IAlignedMergeRow, c: IAlignedCell | undefined): { el: HTMLElement; text?: HTMLElement } => {
		if (!c) {
			return { el: placeholder(side) };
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
		return { el, text };
	};
	const choiceGroup = (choice: IGutterChoice, r: HTMLElement, leftText: HTMLElement | undefined): HTMLElement => {
		const group = $('div.template-merge-choice', { role: 'radiogroup', 'aria-label': choice.ariaLabel, 'data-row-key': choice.key, style: `display: inline-flex; max-width: 100%; min-width: 0; border: 1px solid ${BORDER}; border-radius: 5px; overflow: hidden;` });
		const buttons = choice.options.map(o => {
			const b = append(group, $<HTMLButtonElement>('button.template-merge-choice-btn', { type: 'button', role: 'radio', 'data-choice': o.value, title: o.tooltip, style: `${ELLIPSIS} padding: 1px 7px; font-size: 10.5px; border: none; cursor: pointer; flex: 1 1 auto;` }, o.label));
			b.onclick = e => { e.preventDefault(); spec.choices.set(choice.key, o.value); refresh(); };
			return b;
		});
		refreshers.push(() => {
			const c = spec.choices.get(choice.key);
			r.setAttribute('data-choice', c ?? '');
			for (const b of buttons) {
				const on = b.getAttribute('data-choice') === c;
				b.setAttribute('aria-checked', on ? 'true' : 'false');
				b.style.background = on ? 'var(--vscode-button-background, #0e639c)' : 'transparent';
				b.style.color = on ? 'var(--vscode-button-foreground, #ffffff)' : 'var(--vscode-foreground)';
				b.style.fontWeight = on ? '600' : '400';
			}
			if (leftText) {
				const dim = c !== undefined && !!choice.dimLeft?.includes(c);
				leftText.style.fontStyle = dim ? 'italic' : 'normal';
				leftText.style.opacity = dim ? '0.65' : '1';
			}
		});
		return group;
	};

	const t = $('div.template-merge-table', { role: 'table', style: `display: flex; flex-direction: column; min-width: 0; border: 1px solid ${BORDER}; border-radius: 8px; overflow: hidden;` });
	append(t, $('div.template-merge-arow.template-merge-head', { role: 'row', style: `${grid} font-weight: 600; border-bottom: 1px solid ${BORDER};` },
		$('div.template-merge-cell.left', { style: CELL }, $('span', { style: ELLIPSIS }, spec.leftTitle)),
		$('div.template-merge-gutter', { style: GUTTER }),
		$('div.template-merge-cell.right', { style: CELL }, $('span', { style: ELLIPSIS }, spec.rightTitle))));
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
		const r = append(t, $('div.template-merge-arow', { ...attrs, style: `${grid} background: ${TINT[line.change]};` }));
		const left = cell('left', line, line.left);
		append(r, left.el);
		const gutter = append(r, $('div.template-merge-gutter', { style: GUTTER }));
		append(r, cell('right', line, line.right).el);
		const choice = spec.choiceOf?.(line);
		if (choice) {
			append(gutter, choiceGroup(choice, r, left.text));
		}
	}
	return { table: t, refresh };
}

/** The overlay (on the body, above dialogs) and its box, with the workbench theme colours of `themeSource`. */
function openOverlay(className: string, themeSource: HTMLElement | undefined): { readonly overlay: HTMLElement; readonly box: HTMLElement } {
	const doc = mainWindow.document;
	const overlay = append(overlayHostOf(doc), $('.template-merge-panel-overlay', {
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
	const box = append(overlay, $(`.${className}`, {
		role: 'dialog',
		style: 'width: min(940px, 94vw); max-height: 88vh; overflow: auto; background: var(--vscode-editorWidget-background, #1e1e1e); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15)); border-radius: 10px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; font-size: 12.5px; box-sizing: border-box;'
	}));
	return { overlay, box };
}

/**
 * The compare panel (DOM, above the new-ticket dialog). `themeSource`: an element inside the workbench whose theme
 * colours (CSS variables) the panel takes.
 */
export function showTemplateMergePanel(input: Parameters<MergePanel>[0], themeSource?: HTMLElement): Promise<MergePanelResult> {
	return new Promise<MergePanelResult>(resolve => openPanel(input, themeSource, resolve));
}

function openPanel(input: Parameters<MergePanel>[0], themeSource: HTMLElement | undefined, resolve: (r: MergePanelResult) => void): void {
	const { overlay, box } = openOverlay('template-merge-panel', themeSource);
	const done = (r: MergePanelResult) => { overlay.remove(); resolve(r); };
	overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done({ kind: 'cancel' }); } });
	const gv = versionLabel(input.globalVersion);
	const wv = versionLabel(input.workspaceVersion);
	const rows = input.rows;
	const choices = new Map<string, string>(rows.filter(isDeletedItemRow).map(r => [r.key, 'hide']));
	const lines = alignedMergeRows(input.workspaceTemplate, input.globalTemplate, rows);
	const choiceOf = (line: IAlignedMergeRow): IGutterChoice | undefined => line.row && isDeletedItemRow(line.row)
		? {
			key: line.row.key, ariaLabel: `What to do with ${line.row.label}`, dimLeft: ['hide'],
			options: (['hide', 'keep'] as const).map(o => ({ value: o, label: CHOICE_TEXT[o][0], tooltip: CHOICE_TEXT[o][1] }))
		}
		: undefined;

	append(box, $('div.template-merge-title', { style: 'font-size: 14px; font-weight: 600;' }, input.workspaceLabel
		? `${input.workspaceLabel}: "${input.name}" ${wv} → ${gv}`
		: `New template version available: "${input.name}" ${wv} → ${gv}`));
	append(box, $('div', { style: 'opacity: 0.75;' }, `"Update to ${gv}" moves this workspace to the new version. Items the new version deleted are kept: hidden (existing tickets keep their data, new tickets do not show them) or visible, as you choose. Existing tickets are not changed; data is never deleted.`));
	const n = mergeRowCounts(rows);
	append(box, $('div.template-merge-count', { style: 'font-weight: 600;' }, rows.length ? `${n.added} new · ${n.modified} changed · ${n.removed} deleted` : 'No differences'));
	if (rows.length === 0) {
		append(box, $('div', { style: 'opacity: 0.75;' }, `No difference: "Update to ${gv}" records that this workspace uses the new version.`));
	}
	const { table, refresh } = buildAlignedTable(lines, { leftTitle: `This workspace (${wv})`, rightTitle: `New version (${gv})`, choiceOf, choices });
	append(box, table);
	refresh();
	append(box, $('div.template-merge-rollback-note', { style: 'opacity: 0.75; font-size: 11.5px;' }, 'The current version is kept in Version History: open it and choose "Use This Version" to go back.'));

	const footer = append(box, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;' }));
	append(footer, textButton('template-merge-notnow-btn', 'Not Now', SECONDARY, () => done({ kind: 'notNow' })));
	append(footer, textButton('template-merge-skip-btn', `Don't Remind Me for ${gv}`, SECONDARY, () => done({ kind: 'skipVersion' })));
	const main = append(footer, textButton('template-merge-btn', `Update to ${gv}`, PRIMARY, () => done({ kind: 'merge', deleted: new Map([...choices].map(([k, v]) => [k, v as DeletedItemChoice])), scope: 'thisWorkspace' })));
	main.focus();
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-66: the ticket's "Change Template Version" panel
// ---------------------------------------------------------------------------------------------------------------------

/**
 * UI-66: the ticket's "Change Template Version" as the same aligned comparison: "This ticket (v1)" (its snapshot's
 * components and the statuses of its version) left, the target version right. The choices are the ones the ticket
 * update has: a changed component "Replace" / "Keep current", a component the target does not have "Hide (archived)" /
 * "Keep as Legacy" / "Skip"; new components are added. Upgrades and downgrades alike. When the components already
 * match, only "This ticket already matches vN" and "OK".
 */
export function showTicketVersionComparePanel(input: ITicketVersionPanelInput, themeSource?: HTMLElement): Promise<TicketVersionPanelResult> {
	return new Promise<TicketVersionPanelResult>(resolve => {
		const { overlay, box } = openOverlay('ticket-version-compare-panel', themeSource);
		box.setAttribute('data-mode', input.compare.matches ? 'matches' : 'compare');
		const done = (r: TicketVersionPanelResult) => { overlay.remove(); resolve(r); };
		const to = versionLabel(input.toVersion);
		const from = versionLabel(input.fromVersion);
		if (input.compare.matches) {
			box.style.width = 'min(560px, 94vw)';
			overlay.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done({ kind: 'ok' }); } });
			append(box, $('div.template-merge-title', { style: 'font-size: 14px; font-weight: 600;' }, `This ticket already matches ${to}`));
			append(box, $('div.ticket-version-compare-message', { style: 'opacity: 0.8;' }, `${input.ticketId} has the same components as "${input.name}" ${to}. Nothing to update.`));
			const footer = append(box, $('div', { style: 'display: flex; gap: 8px; justify-content: flex-end;' }));
			append(footer, textButton('ticket-version-compare-ok-btn', 'OK', PRIMARY, () => done({ kind: 'ok' }))).focus();
			return;
		}
		overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); done({ kind: 'cancel' }); } });
		const choices = new Map<string, string>();
		for (const row of input.compare.rows) {
			const d = defaultTicketRowChoice(row);
			if (d) {
				choices.set(row.key, d);
			}
		}
		const choiceOf = (line: IAlignedMergeRow): IGutterChoice | undefined => {
			const options = line.row ? ticketRowChoices(line.row) : [];
			return line.row && options.length
				? {
					key: line.row.key, ariaLabel: `What to do with ${line.row.label}`, dimLeft: ['hide'],
					options: options.map(o => {
						const [label, tip] = o === 'skip' && line.row?.change === 'removed' ? SKIP_DELETED_TEXT : TICKET_CHOICE_TEXT[o];
						return { value: o, label, tooltip: tip.replace('{to}', to) };
					})
				}
				: undefined;
		};
		const verb = input.direction === 'upgrade' ? 'Upgrade' : input.direction === 'downgrade' ? 'Downgrade' : 'Change';
		append(box, $('div.template-merge-title', { style: 'font-size: 14px; font-weight: 600;' }, `${verb} ${input.ticketId} from ${from} to "${input.name}" ${to}`));
		append(box, $('div', { style: 'opacity: 0.75;' }, `Left: this ticket now. Right: ${to}. New components are added (an archived value comes back when the ticket has one). For a changed component choose Replace or Keep current; for a component ${to} does not have, Hide (its value is archived), Keep as Legacy or Skip. Values are never deleted.`));
		const n = mergeRowCounts(input.compare.rows);
		append(box, $('div.template-merge-count', { style: 'font-weight: 600;' }, `${n.added} new · ${n.modified} changed · ${n.removed} deleted`));
		const { table, refresh } = buildAlignedTable(input.compare.lines, { leftTitle: `This ticket (${from})`, rightTitle: `"${input.name}" ${to}`, gutterWidth: 'minmax(150px, 236px)', choiceOf, choices });
		append(box, table);
		refresh();
		append(box, $('div.template-merge-rollback-note', { style: 'opacity: 0.75; font-size: 11.5px;' }, 'Statuses and settings come from the workspace\'s template; they are shown for reference. "Change Template Version" can move the ticket back later.'));
		const footer = append(box, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;' }));
		append(footer, textButton('ticket-version-compare-cancel-btn', 'Cancel', SECONDARY, () => done({ kind: 'cancel' })));
		append(footer, textButton('ticket-version-compare-update-btn', `${verb} to ${to}`, PRIMARY, () => done({ kind: 'update', choices: new Map([...choices].map(([k, v]) => [k, v as TicketRowChoice])) }))).focus();
	});
}

/** UI-66: the gutter labels and tooltips of the ticket's choices (`{to}`: the target version). */
const TICKET_CHOICE_TEXT: Record<TicketRowChoice, [string, string]> = {
	apply: ['Replace', 'Replace with the {to} version: settings this ticket never changed take the template\'s value, settings it changed are kept'],
	skip: ['Keep current', 'Keep this ticket\'s version of the component'],
	hide: ['Hide (archived)', 'The card is no longer shown and its value is archived and runs ignore it (it comes back if the ticket moves to a version that has the component again)'],
	legacy: ['Keep as Legacy', 'The card stays visible and read-only with a "Legacy" badge; its value is kept but runs ignore it']
};
/** A component the target lacks: "Skip" keeps it as it is for now. */
const SKIP_DELETED_TEXT: [string, string] = ['Skip', 'Keep the component as it is for now'];
