/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { createCSSRule } from '../../../../base/browser/domStylesheets.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';
import { ITicketLabelDefinition, LABEL_COLOR_PALETTE, nextLabelColor, normalizeLabelDefinitions, sanitizeLabelName } from '../common/ticketLabels.js';

/**
 * The label definitions editor of a workspace (UI-13), used by the create-workspace dialog and the "Edit Labels" dialog,
 * plus the theme-aware styles shared by the Workspaces dialogs. CI-95: the workspace status lifecycle editor (UI-14) is
 * gone; a ticket's statuses come from its template.
 */

// --- theme-aware styles (UI-24) ---

/**
 * The element popups and dialogs of the Workspaces UI attach to: the workbench container, where the theme's
 * `--vscode-*` colors are defined (they are scoped to `.monaco-workbench`, so on `document.body` every theme color
 * resolves to nothing: black text, transparent buttons).
 */
export function themedOverlayHost(anchor: HTMLElement | undefined): HTMLElement {
	return anchor?.closest<HTMLElement>('.monaco-workbench') ?? (anchor?.ownerDocument ?? mainWindow.document).body;
}

/** Text inputs / selects: the theme's input colors. Use with the `anyag-themed-input` class (placeholder, focus). */
export const THEMED_INPUT_COLORS = 'border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);';
/** Secondary buttons. Use with the `anyag-btn-secondary` class (hover). */
export const THEMED_SECONDARY_BUTTON_COLORS = 'background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 1px solid var(--vscode-button-border, transparent);';
/** Primary buttons. Use with the `anyag-btn-primary` class (hover). */
export const THEMED_PRIMARY_BUTTON_COLORS = 'background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 1px solid var(--vscode-button-border, transparent);';
/** Popup menus (pickers). Rows use the `anyag-menu-row` class (hover). */
export const THEMED_MENU_COLORS = 'background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); color: var(--vscode-menu-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.35))); box-shadow: 0 4px 16px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));';
/** Secondary text (help, captions). */
export const THEMED_DESCRIPTION_COLOR = 'color: var(--vscode-descriptionForeground);';
/** Neutral row / section background that works in dark and light themes. */
const NEUTRAL_FILL = 'rgba(128, 128, 128, 0.08)';
const NEUTRAL_BORDER = 'var(--vscode-widget-border, rgba(128, 128, 128, 0.35))';

let themedRulesCreated = false;
/** Registers the hover / focus / placeholder rules of the themed classes once (inline styles cannot express them). */
export function ensureThemedControlRules(): void {
	if (themedRulesCreated) {
		return;
	}
	themedRulesCreated = true;
	createCSSRule('.anyag-themed-input::placeholder', 'color: var(--vscode-input-placeholderForeground); opacity: 1;');
	createCSSRule('.anyag-themed-input:focus', 'outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px;');
	createCSSRule('.anyag-btn-secondary:hover', 'background: var(--vscode-button-secondaryHoverBackground) !important;');
	createCSSRule('.anyag-btn-primary:hover', 'background: var(--vscode-button-hoverBackground) !important;');
	createCSSRule('.anyag-menu-row:hover', 'background: var(--vscode-list-hoverBackground) !important; color: var(--vscode-list-hoverForeground, inherit);');
}

/** Records a rename in an editor's rename map, following chains (a -> b, then b -> c gives a -> c). */
function recordRename(renames: { [original: string]: string }, from: string, to: string): void {
	const original = Object.keys(renames).find(k => renames[k] === from);
	if (original !== undefined) {
		if (original === to) {
			delete renames[original];
		} else {
			renames[original] = to;
		}
	} else if (from !== to) {
		renames[from] = to;
	}
}

export interface ILabelDefinitionsEditor {
	getLabels(): ITicketLabelDefinition[];
	/** Labels renamed in the editor (original name -> current name). */
	getRenames(): { [original: string]: string };
}

const ICON_BUTTON_STYLE = `display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; padding: 0; border-radius: 4px; cursor: pointer; ${THEMED_SECONDARY_BUTTON_COLORS} font-size: 12px;`;

/** Renders the label definitions editor (add / remove / rename, color from a small palette) into `parent`. */
export function renderLabelDefinitionsEditor(parent: HTMLElement, initial: readonly ITicketLabelDefinition[], onChange?: () => void): ILabelDefinitionsEditor {
	const labels: { name: string; color: string }[] = normalizeLabelDefinitions(initial).map(l => ({ ...l }));
	const renames: { [original: string]: string } = {};
	/** Index of the label whose color is being picked; -1 = the new label; undefined = palette closed. */
	let colorTarget: number | undefined;
	let newColor = nextLabelColor(labels);
	ensureThemedControlRules();

	const chipsEl = append(parent, $('div', { style: 'display: flex; flex-wrap: wrap; gap: 5px; align-items: center;' }));
	const paletteEl = append(parent, $('div', { style: `display: none; align-items: center; gap: 5px; flex-wrap: wrap; padding: 4px 6px; border-radius: 5px; background: ${NEUTRAL_FILL}; border: 1px solid ${NEUTRAL_BORDER};` }));
	const addRow = append(parent, $('div', { style: 'display: flex; align-items: center; gap: 5px;' }));

	const exists = (name: string, exceptIdx?: number) => labels.some((l, i) => i !== exceptIdx && l.name.toLowerCase() === name.toLowerCase());

	const newSwatch = append(addRow, $<HTMLButtonElement>('button.monaco-button', { type: 'button', title: 'Color of the new label', style: `width: 16px; height: 16px; padding: 0; border-radius: 50%; cursor: pointer; border: 1px solid ${NEUTRAL_BORDER}; flex-shrink: 0;` }));
	const newInput = append(addRow, $<HTMLInputElement>('input.monaco-inputbox.anyag-themed-input', {
		placeholder: '+ Add label...',
		style: `padding: 2px 6px; font-size: 10.5px; border-radius: 4px; ${THEMED_INPUT_COLORS} width: 150px; height: 22px; box-sizing: border-box;`
	}));
	const addBtn = append(addRow, $<HTMLButtonElement>('button.monaco-button.anyag-btn-secondary', { type: 'button', title: 'Add label', style: ICON_BUTTON_STYLE }));
	append(addBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.add)));

	const doAdd = () => {
		const name = sanitizeLabelName(newInput.value);
		if (!name || exists(name)) {
			newInput.select();
			return;
		}
		labels.push({ name, color: newColor });
		newInput.value = '';
		newColor = nextLabelColor(labels);
		colorTarget = undefined;
		render();
		onChange?.();
	};
	addBtn.onclick = (e) => {
		e.preventDefault();
		doAdd();
	};
	newInput.onkeydown = (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			doAdd();
		}
	};
	newSwatch.onclick = (e) => {
		e.preventDefault();
		colorTarget = colorTarget === -1 ? undefined : -1;
		render();
	};

	const startRename = (nameEl: HTMLElement, idx: number) => {
		const oldName = labels[idx].name;
		const input = $<HTMLInputElement>('input.monaco-inputbox.anyag-themed-input', {
			style: `padding: 0 4px; font-size: 10.5px; border-radius: 3px; ${THEMED_INPUT_COLORS} width: 100px; height: 17px; box-sizing: border-box;`
		});
		input.value = oldName;
		nameEl.replaceWith(input);
		input.focus();
		input.select();
		let done = false;
		const commit = (save: boolean) => {
			if (done) {
				return;
			}
			done = true;
			const next = sanitizeLabelName(input.value);
			if (save && next && next !== oldName && !exists(next, idx)) {
				labels[idx].name = next;
				recordRename(renames, oldName, next);
				onChange?.();
			}
			render();
		};
		input.onkeydown = (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				commit(true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				commit(false);
			}
		};
		input.onblur = () => commit(true);
	};

	const render = () => {
		clearNode(chipsEl);
		if (labels.length === 0) {
			append(chipsEl, $('span', { style: `font-size: 10.5px; font-style: italic; ${THEMED_DESCRIPTION_COLOR}` }, 'No labels defined yet.'));
		}
		labels.forEach((label, idx) => {
			const chip = append(chipsEl, $('span', {
				style: `display: inline-flex; align-items: center; gap: 5px; padding: 1px 4px 1px 5px; border-radius: 10px; font-size: 10.5px; font-weight: 600; color: ${label.color}; background: ${label.color}22; border: 1px solid ${label.color}66;${colorTarget === idx ? ' outline: 1px solid var(--vscode-focusBorder, var(--vscode-foreground));' : ''}`
			}));
			const swatch = append(chip, $<HTMLButtonElement>('button', { type: 'button', title: 'Change color', style: `width: 10px; height: 10px; padding: 0; border-radius: 50%; cursor: pointer; background: ${label.color}; border: 1px solid ${NEUTRAL_BORDER};` }));
			swatch.onclick = (e) => {
				e.preventDefault();
				colorTarget = colorTarget === idx ? undefined : idx;
				render();
			};
			const nameEl = append(chip, $('span', { title: 'Double-click to rename', style: 'cursor: text;' }, label.name));
			nameEl.ondblclick = (e) => {
				e.preventDefault();
				startRename(nameEl, idx);
			};
			const removeBtn = append(chip, $<HTMLButtonElement>('button', { type: 'button', title: 'Remove label', style: 'display: inline-flex; align-items: center; padding: 0; background: transparent; border: none; cursor: pointer; color: inherit; opacity: 0.6; font-size: 10px;' }));
			append(removeBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
			removeBtn.onclick = (e) => {
				e.preventDefault();
				labels.splice(idx, 1);
				colorTarget = undefined;
				render();
				onChange?.();
			};
		});

		newSwatch.style.background = newColor;

		clearNode(paletteEl);
		if (colorTarget === undefined || (colorTarget >= 0 && !labels[colorTarget])) {
			paletteEl.style.display = 'none';
			colorTarget = undefined;
			return;
		}
		paletteEl.style.display = 'flex';
		const target = colorTarget;
		const current = target === -1 ? newColor : labels[target].color;
		append(paletteEl, $('span', { style: 'font-size: 10px; opacity: 0.7; margin-right: 2px;' }, target === -1 ? 'Color for the new label:' : `Color for "${labels[target].name}":`));
		for (const color of LABEL_COLOR_PALETTE) {
			const dot = append(paletteEl, $<HTMLButtonElement>('button', { type: 'button', title: color, style: `width: 14px; height: 14px; padding: 0; border-radius: 50%; cursor: pointer; background: ${color}; border: 2px solid ${color.toLowerCase() === current.toLowerCase() ? 'var(--vscode-focusBorder, var(--vscode-foreground))' : 'transparent'};` }));
			dot.onclick = (e) => {
				e.preventDefault();
				if (target === -1) {
					newColor = color;
				} else {
					labels[target].color = color;
					onChange?.();
				}
				colorTarget = undefined;
				render();
			};
		}
	};

	render();

	return {
		getLabels: () => normalizeLabelDefinitions(labels),
		getRenames: () => ({ ...renames })
	};
}

export interface IWorkspaceLabelsDialogOptions {
	readonly workspacesExplorerService: IWorkspacesExplorerService;
	readonly notificationService: INotificationService;
	/** The workspace root (or any folder inside it). */
	readonly workspaceUri: URI;
	readonly workspaceName?: string;
	/** Called after a successful save. */
	readonly onSaved?: () => void;
	/** An element of the page opening the dialog (the dialog joins its workbench window, see {@link themedOverlayHost}). */
	readonly anchor?: HTMLElement;
}

const SECTION_STYLE = `background: ${NEUTRAL_FILL}; border: 1px solid ${NEUTRAL_BORDER}; border-radius: 6px; padding: 8px 12px; display: flex; flex-direction: column; gap: 8px;`;
const SECTION_TITLE_STYLE = 'font-size: 11.5px; font-weight: 600; color: var(--vscode-foreground);';
const HELP_TEXT_STYLE = `font-size: 10.5px; line-height: 1.4; ${THEMED_DESCRIPTION_COLOR}`;
const BUTTON_STYLE = `padding: 6px 14px; font-size: 12px; border-radius: 6px; cursor: pointer; ${THEMED_SECONDARY_BUTTON_COLORS}`;
const PRIMARY_BUTTON_STYLE = `padding: 6px 16px; font-size: 12px; font-weight: 600; border-radius: 6px; cursor: pointer; ${THEMED_PRIMARY_BUTTON_COLORS}`;

/**
 * The "Edit Labels" dialog of a workspace (UI-13). Saving writes the label definitions to the workspace ticket.md;
 * renamed labels are migrated on all tickets. CI-95: statuses are not edited here (they come from the templates).
 */
export async function openWorkspaceLabelsDialog(options: IWorkspaceLabelsDialogOptions): Promise<void> {
	const { workspacesExplorerService: service, notificationService } = options;
	const labels = await service.getWorkspaceLabels(options.workspaceUri);
	const doc = mainWindow.document;
	ensureThemedControlRules();

	const overlay = $('.workspace-labels-dialog-overlay', { style: 'position: fixed; inset: 0; background: rgba(0, 0, 0, 0.65); backdrop-filter: blur(6px); display: flex; align-items: center; justify-content: center; z-index: 10000; padding: 20px;' });
	const modal = append(overlay, $('div', { role: 'dialog', style: `width: 100%; max-width: 680px; max-height: 86vh; background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background)); color: var(--vscode-foreground); border: 1px solid ${NEUTRAL_BORDER}; border-radius: 12px; padding: 20px 24px; box-shadow: 0 20px 50px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.6)); display: flex; flex-direction: column; overflow: hidden; gap: 12px;` }));

	const header = append(modal, $('div', { style: 'display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;' }));
	const titleEl = append(header, $('div', { style: 'font-weight: 600; font-size: 14px; color: #38bdf8; display: flex; align-items: center; gap: 8px;' }));
	append(titleEl, $('span' + ThemeIcon.asCSSSelector(Codicon.tag)));
	append(titleEl, $('span', {}, options.workspaceName ? `Edit Labels - ${options.workspaceName}` : 'Edit Labels'));
	const closeBtn = append(header, $<HTMLButtonElement>('button', { type: 'button', title: 'Close', style: 'display: inline-flex; background: transparent; border: none; cursor: pointer; color: var(--vscode-icon-foreground, var(--vscode-foreground)); padding: 2px;' }));
	append(closeBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));

	const body = append(modal, $('div', { style: 'flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; padding-right: 6px;' }));

	const labelSection = append(body, $('div', { style: SECTION_STYLE }));
	append(labelSection, $('div', { style: SECTION_TITLE_STYLE }, 'Ticket Labels'));
	append(labelSection, $('div', { style: HELP_TEXT_STYLE }, 'Labels tickets of this workspace can carry. Click a color dot to change its color, double-click a name to rename it (tickets follow the rename). Removing a label keeps it on tickets, shown in a neutral color. Ticket statuses come from each ticket\'s template (edit them in Custom Modules).'));
	const labelsEditor = renderLabelDefinitionsEditor(labelSection, labels);

	const errorEl = append(modal, $('div', { style: 'display: none; font-size: 11.5px; color: #f87171; background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.35); padding: 6px 10px; border-radius: 6px; flex-shrink: 0;' }));

	const footer = append(modal, $('div', { style: 'display: flex; align-items: center; justify-content: flex-end; gap: 10px; flex-shrink: 0;' }));
	const cancelBtn = append(footer, $<HTMLButtonElement>('button.anyag-btn-secondary', { type: 'button', title: 'Discard the changes', style: BUTTON_STYLE }, 'Cancel'));
	const saveBtn = append(footer, $<HTMLButtonElement>('button.anyag-btn-primary', { type: 'button', title: 'Save the labels', style: PRIMARY_BUTTON_STYLE }, 'Save'));

	const showError = (message: string | undefined) => {
		errorEl.textContent = message || '';
		errorEl.style.display = message ? 'block' : 'none';
	};

	const close = () => {
		doc.removeEventListener('keydown', onKeyDown, true);
		overlay.remove();
	};
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === 'Escape') {
			e.stopPropagation();
			close();
		}
	};
	doc.addEventListener('keydown', onKeyDown, true);
	closeBtn.onclick = close;
	cancelBtn.onclick = close;
	overlay.onclick = (e) => {
		if (e.target === overlay) {
			close();
		}
	};

	let saving = false;
	saveBtn.onclick = async () => {
		if (saving) {
			return;
		}
		showError(undefined);
		saving = true;
		saveBtn.disabled = true;
		try {
			const newLabels = labelsEditor.getLabels();
			const labelRenames: { [from: string]: string } = {};
			for (const [from, to] of Object.entries(labelsEditor.getRenames())) {
				if (newLabels.some(l => l.name === to)) {
					labelRenames[from] = to;
				}
			}
			const result = await service.updateWorkspaceLabels(options.workspaceUri, { labels: newLabels, labelRenames });
			close();
			notificationService.info(result.migratedTickets > 0
				? `Workspace labels saved. ${result.migratedTickets} ticket${result.migratedTickets === 1 ? '' : 's'} updated.`
				: 'Workspace labels saved.');
			options.onSaved?.();
		} catch (err) {
			showError(`Failed to save: ${(err as Error | undefined)?.message || err}`);
		} finally {
			saving = false;
			saveBtn.disabled = false;
		}
	};

	themedOverlayHost(options.anchor).appendChild(overlay);
}
