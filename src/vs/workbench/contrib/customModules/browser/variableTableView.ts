/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, DisposableResizeObserver, getWindow } from '../../../../base/browser/dom.js';
import { formatShellEnvRows, IShellEnvRow, parseShellEnvRows } from '../common/shellComponent.js';

/*
 * UI-75 / UI-76: the one "name = value" variable table of the component editors (Shell environment, Browser credentials),
 * the same in the template designer and on the ticket card:
 * - one row per variable: name input, "=", the value field (the shared credential field in plain-text-allowed mode: a
 *   typed value, or the key icon -> Title -> item, shown as the chip) and a remove button; all rows share one grid so
 *   the name and value columns line up; below {@link VARIABLE_TABLE_STACK_WIDTH} px the rows stack (name on top, value
 *   below; UI-70);
 * - a secret-looking name holding plain text shows only a hint icon inside the value field; nothing is blocked;
 * - "+ Add variable" adds an empty row; "Manage Credentials" sits right next to it; "Edit as text" switches to
 *   NAME=value lines and back.
 * Class names are `<prefix>-section / -table / -row / -name / -value / -remove / -row-problem / -actions / -add-btn /
 * -text-toggle` plus the shared `anyagent-var-*` names.
 */

/** Below this width (px) the rows stack: name on top, value below (UI-70 narrow layout). */
export const VARIABLE_TABLE_STACK_WIDTH = 420;

const INPUT_STYLE = 'width: 100%; box-sizing: border-box; padding: 5px 8px; font-size: 12px; font-family: inherit; border-radius: 4px; border: 1px solid var(--vscode-input-border, rgba(255, 255, 255, 0.15)); background: var(--vscode-input-background); color: var(--vscode-input-foreground);';
const LABEL_STYLE = 'font-size: 11px; font-weight: 600; opacity: 0.85;';
const MONO = 'font-family: var(--vscode-editor-font-family, monospace);';
const ICON_BTN = 'display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; margin: 0; border: none; border-radius: 3px; background: transparent; color: inherit; opacity: 0.7; cursor: pointer;';
const LINK = 'display: inline-flex; align-items: center; gap: 4px; padding: 0; margin: 0; border: none; background: transparent; font-size: 11px; font-family: inherit; cursor: pointer; white-space: nowrap; flex: 0 0 auto;';

/** What the table needs of an attached credential picker. */
export interface IVariablePickerHandle {
	/** Opens the Title / item selection right away. */
	startPicking(): void;
	/** The name of the variable changed to / from a secret-looking one. */
	setSecret?(secret: boolean): void;
	/** The picker element (its `data-field` follows the variable name). */
	readonly element?: HTMLElement;
}

export interface IVariableTableOptions {
	/** Class prefix of the elements (e.g. `shell-env`, `browser-var`). */
	readonly classPrefix: string;
	/** Heading of the section (e.g. "Environment (optional)", "Variables"). */
	readonly heading: string;
	/** Help shown as the tooltip of an info icon next to the heading. */
	readonly headingTooltip: string;
	/** `data-field` of each value field: `${fieldLabelPrefix} ${name}` (e.g. "Environment API_TOKEN"). */
	readonly fieldLabelPrefix: string;
	readonly rows: readonly IShellEnvRow[];
	/** The rows come from the template (a ticket without its own rows): shown with a note until the first edit. */
	readonly inherited?: boolean;
	readonly readOnly?: boolean;
	/** Called after every edit with all rows (rows without a name included; the caller decides what to store). */
	readonly onChange: (rows: readonly IShellEnvRow[]) => void;
	/** Text mode edits: when given, the raw text is passed here instead of parsed rows (e.g. to keep comments). */
	readonly onTextChange?: (text: string) => void;
	/** Raw text shown when switching to "Edit as text" (default: the rows as NAME=value lines). */
	readonly toText?: (rows: readonly IShellEnvRow[]) => string;
	/** Problems by row index (invalid / duplicate names ...). */
	readonly problems: (rows: readonly IShellEnvRow[]) => Map<number, string>;
	/** A secret-looking name: plain text then shows the hint icon. */
	readonly isSecretName: (name: string) => boolean;
	/** Wraps a value input in the shared credential field (plain-text-allowed mode). */
	readonly attachCredentialPicker?: (input: HTMLInputElement, container: HTMLElement, label: string, secret: boolean) => IVariablePickerHandle | void;
	/** The one "Manage Credentials" link of the section (placed next to "+ Add variable"). */
	readonly manageCredentialsLink?: () => HTMLElement;
	/** Extra classes of the section element. */
	readonly sectionClass?: string;
	/**
	 * UI-83: what one row is called in the visible text ("+ Add credential", "Remove this credential", "Credential
	 * name"...). Default: variable / variables (the Shell environment). Class names and stored data do not change.
	 */
	readonly rowNoun?: { readonly one: string; readonly many: string };
	/** UI-83: tooltip of the add button (default: "Add a <one> (a plain value, a {variable} or a credential)"). */
	readonly addTitle?: string;
}

/** Renders the variable table into `parent`. */
export function renderVariableTable(parent: HTMLElement, options: IVariableTableOptions): void {
	const p = options.classPrefix;
	const readOnly = !!options.readOnly;
	const attach = readOnly ? undefined : options.attachCredentialPicker;
	const one = options.rowNoun?.one ?? 'variable';
	const many = options.rowNoun?.many ?? 'variables';
	const One = one.charAt(0).toUpperCase() + one.slice(1);
	const section = append(parent, $(`div.${p}-section.anyagent-var-section${options.sectionClass ? `.${options.sectionClass}` : ''}`, { style: 'display: flex; flex-direction: column; gap: 6px; min-width: 0;' }));
	const head = append(section, $('div', { style: 'display: flex; align-items: center; gap: 6px;' }));
	append(head, $(`label.${p}-heading`, { style: LABEL_STYLE }, options.heading));
	append(head, $('span.codicon.codicon-info', { style: 'font-size: 12px; opacity: 0.6; cursor: help;', title: options.headingTooltip, 'aria-label': options.headingTooltip }));
	let rows: IShellEnvRow[] = [...options.rows];
	let inherited = !!options.inherited;
	let textMode = false;
	const note = append(section, $(`div.${p}-template-note`, { style: 'display: none; font-size: 11px; opacity: 0.65;' }, 'From the template. Editing a row makes these this ticket\'s own.'));
	const table = append(section, $(`div.${p}-table.anyagent-var-table`, { style: 'display: flex; flex-direction: column; gap: 6px; min-width: 0;' }));
	const textArea = append(section, $(`textarea.${p}-input`, { rows: '3', spellcheck: 'false', style: `${INPUT_STYLE} ${MONO} resize: vertical; display: none;` })) as HTMLTextAreaElement;
	textArea.placeholder = 'NAME=value, one per line';
	textArea.title = 'One NAME=value per line; a credential value is written as NAME={{credential:Title/item}}';
	textArea.readOnly = readOnly;
	const toText = options.toText ?? ((r: readonly IShellEnvRow[]) => formatShellEnvRows(r));

	const changed = () => {
		inherited = false;
		note.style.display = 'none';
		options.onChange(rows);
	};

	let stacked = false;
	const rowEls: { row: HTMLElement; name: HTMLInputElement; eq: HTMLElement; value: HTMLElement; remove?: HTMLElement; problem: HTMLElement }[] = [];
	const layoutRow = (r: typeof rowEls[number]) => {
		r.row.style.gridTemplateColumns = stacked ? 'minmax(0, 1fr) 22px' : 'minmax(96px, 32%) 10px minmax(0, 1fr) 22px';
		r.name.style.gridColumn = '1';
		r.name.style.gridRow = '1';
		r.eq.style.display = stacked ? 'none' : '';
		r.value.style.gridColumn = stacked ? '1' : '3';
		r.value.style.gridRow = stacked ? '2' : '1';
		if (r.remove) {
			r.remove.style.gridColumn = stacked ? '2' : '4';
			r.remove.style.gridRow = '1';
		}
		r.problem.style.gridColumn = '1 / -1';
	};
	const showProblems = () => {
		const problems = options.problems(rows);
		rowEls.forEach((r, idx) => {
			const text = problems.get(idx);
			r.problem.textContent = text ?? '';
			r.problem.style.display = text ? 'block' : 'none';
			r.name.style.borderColor = text ? 'var(--vscode-inputValidation-errorBorder, #f87171)' : '';
		});
	};

	const renderRows = () => {
		clearNode(table);
		rowEls.length = 0;
		if (readOnly && !rows.length) {
			append(table, $('div', { style: 'font-size: 11px; opacity: 0.6;' }, 'None'));
		}
		rows.forEach((rowData, idx) => {
			const row = append(table, $(`div.${p}-row.anyagent-var-row`, { style: 'display: grid; align-items: center; gap: 4px 6px; min-width: 0;' }));
			row.setAttribute('data-env', rowData.name);
			row.setAttribute('data-var', rowData.name);
			const name = append(row, $(`input.${p}-name.anyagent-var-name`, { type: 'text', spellcheck: 'false', placeholder: 'NAME', 'aria-label': `${One} name`, style: `${INPUT_STYLE} ${MONO} height: 28px; min-width: 0;` })) as HTMLInputElement;
			name.value = rowData.name;
			name.readOnly = readOnly;
			const eq = append(row, $(`span.${p}-eq`, { style: 'opacity: 0.6; font-size: 12px; text-align: center;' }, '='));
			const valueHost = append(row, $(`div.${p}-value.anyagent-var-value`, { style: 'display: flex; min-width: 0;' }));
			const valueInput = append(valueHost, $('input', { type: 'text', spellcheck: 'false', 'aria-label': `Value of ${rowData.name || `the ${one}`}`, style: `${INPUT_STYLE} ${MONO} height: 28px;` })) as HTMLInputElement;
			valueInput.value = rowData.value;
			valueInput.placeholder = attach ? 'value or choose a credential' : 'value';
			valueInput.readOnly = readOnly;
			const handle = attach ? attach(valueInput, valueHost, `${options.fieldLabelPrefix} ${rowData.name}`, options.isSecretName(rowData.name)) || undefined : undefined;
			let remove: HTMLElement | undefined;
			if (!readOnly) {
				remove = append(row, $(`button.${p}-remove.anyagent-var-remove`, { type: 'button', title: `Remove this ${one}`, 'aria-label': `Remove ${rowData.name || one}`, style: ICON_BTN },
					$('span.codicon.codicon-close', { style: 'font-size: 13px;' })));
				remove.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					rows = rows.filter((_, i) => i !== idx);
					changed();
					renderRows();
				};
			}
			const problem = append(row, $(`div.${p}-row-problem`, { style: 'display: none; font-size: 11px; color: var(--vscode-errorForeground, #f87171);' }));
			name.oninput = () => {
				rows[idx] = { ...rows[idx], name: name.value };
				const key = name.value.trim();
				row.setAttribute('data-env', key);
				row.setAttribute('data-var', key);
				handle?.element?.setAttribute('data-field', `${options.fieldLabelPrefix} ${key}`);
				handle?.setSecret?.(options.isSecretName(key));
				valueInput.setAttribute('aria-label', `Value of ${key || `the ${one}`}`);
				changed();
				showProblems();
			};
			valueInput.addEventListener('input', () => {
				rows[idx] = { ...rows[idx], value: valueInput.value };
				changed();
				showProblems();
			});
			const r = { row, name, eq, value: valueHost, remove, problem };
			rowEls.push(r);
			layoutRow(r);
		});
		showProblems();
	};

	// actions under the table: "+ Add variable", "Manage Credentials" right next to it, "Edit as text" at the end
	if (!readOnly) {
		const actions = append(section, $(`div.${p}-actions.anyagent-var-actions`, { style: 'display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-height: 22px;' }));
		const addBtn = append(actions, $(`button.${p}-add-btn.anyagent-var-add-btn`, {
			type: 'button',
			title: options.addTitle ?? `Add a ${one} (a plain value, a {variable} or a credential)`,
			style: 'display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font-size: 11px; font-family: inherit; padding: 2px 8px; border-radius: 4px; border: 1px solid var(--vscode-button-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.15)); color: var(--vscode-button-secondaryForeground, inherit); white-space: nowrap; flex: 0 0 auto;'
		}, $('span.codicon.codicon-add', { style: 'font-size: 12px;' }), `Add ${one}`)) as HTMLButtonElement;
		addBtn.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			if (textMode) {
				return;
			}
			rows = [...rows, { name: '', value: '' }];
			renderRows();
			rowEls[rowEls.length - 1]?.name.focus();
		};
		if (attach && options.manageCredentialsLink) {
			const link = options.manageCredentialsLink();
			link.style.marginLeft = '0';
			actions.appendChild(link);
		}
		const toggle = append(actions, $(`button.${p}-text-toggle`, { type: 'button', title: `Edit the ${many} as NAME=value lines`, style: `${LINK} margin-left: auto; opacity: 0.75; color: inherit;` }, 'Edit as text')) as HTMLButtonElement;
		let textAtOpen = '';
		toggle.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			textMode = !textMode;
			if (textMode) {
				textArea.value = textAtOpen = toText(rows);
			} else {
				rows = parseShellEnvRows(textArea.value);
				if (textArea.value !== textAtOpen) {
					changed();
				}
				renderRows();
			}
			toggle.textContent = textMode ? 'Edit as table' : 'Edit as text';
			toggle.title = textMode ? `Back to the ${one} table` : `Edit the ${many} as NAME=value lines`;
			table.style.display = textMode ? 'none' : 'flex';
			textArea.style.display = textMode ? 'block' : 'none';
			addBtn.disabled = textMode;
			addBtn.style.opacity = textMode ? '0.5' : '';
			note.style.display = inherited && !textMode ? 'block' : 'none';
		};
		textArea.oninput = () => {
			inherited = false;
			if (options.onTextChange) {
				options.onTextChange(textArea.value);
			} else {
				rows = parseShellEnvRows(textArea.value);
				options.onChange(rows);
			}
		};
	}
	note.style.display = inherited ? 'block' : 'none';
	renderRows();

	// UI-70 narrow layout: rows stack (name on top, value below) when the table is narrow
	const observer = new DisposableResizeObserver('anyagentVariableTable', entries => {
		if (!table.isConnected) {
			observer.dispose();
			return;
		}
		const width = entries[0]?.contentRect.width ?? table.clientWidth;
		const next = width > 0 && width < VARIABLE_TABLE_STACK_WIDTH;
		if (next !== stacked) {
			stacked = next;
			table.classList.toggle('stacked', stacked);
			rowEls.forEach(layoutRow);
		}
	}, getWindow(parent));
	observer.observe(table);
}
