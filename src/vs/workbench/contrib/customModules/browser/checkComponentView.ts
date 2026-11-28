/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { CheckMode, checkModeOf, criteriaForMode, describeCheckSummary, ICheckComponentConfig, ICheckRunResult } from '../common/checkComponent.js';
import { FAILED_IGNORED_BADGE, IGNORE_ERROR_LABEL, IGNORE_ERROR_TOOLTIP } from '../common/ignoreError.js';
import { renderSuccessCriteriaRow } from './successCriteriaEditor.js';

/**
 * UI of the Check component (CI-71) and of the "Ignore error" switch of runnable cards. Shared by the template designer
 * (also a Freestyle ticket's component settings) and the ticket page.
 */

const INPUT_STYLE = 'padding: 4px 8px; font-size: 12px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: rgba(0, 0, 0, 0.3); color: inherit; font-family: var(--vscode-editor-font-family, monospace);';
const CHIP_STYLE = 'padding: 2px 7px; font-size: 10.5px; font-weight: 500; border-radius: 4px; border: 1px solid rgba(56, 189, 248, 0.3); background: rgba(56, 189, 248, 0.1); color: #38bdf8; cursor: pointer; display: inline-flex; align-items: center; gap: 3px; font-family: var(--vscode-editor-font-family, monospace); white-space: nowrap;';

export interface ICheckConfigFormOptions {
	/** The output variables of the EARLIER cards, offered as Insert Context chips (`{name}`). */
	readonly tokens: readonly string[];
	/** Read-only (no edits). */
	readonly readOnly?: boolean;
}

/**
 * The Check settings: "Value to check" (text with {variables}) + Insert Context chips, Text / Number mode, the
 * success-criteria editor of UI-39 (without its on / off switch) and the plain-language summary. `onChange` gets the
 * whole new config after every edit.
 */
export function renderCheckConfigForm(container: HTMLElement, initial: ICheckComponentConfig, onChange: (next: ICheckComponentConfig) => void, options: ICheckConfigFormOptions): void {
	const config: ICheckComponentConfig = { ...initial };
	const root = append(container, $('div.check-config-form', { style: 'display: flex; flex-direction: column; gap: 8px;' }));

	const valueRow = append(root, $('div', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
	append(valueRow, $('label', { style: 'font-size: 11px; font-weight: 600; opacity: 0.85;', title: 'The value this card checks. Use {variable} to check the output of an earlier card.' }, 'Value to check'));
	const valueInput = append(valueRow, $<HTMLInputElement>('input.check-value-input', {
		type: 'text', placeholder: 'e.g. {checkout_nope}', style: INPUT_STYLE, 'aria-label': 'Value to check',
		title: 'Text with {variables}; resolved when the card runs'
	}));
	valueInput.value = config.checkValue ?? '';
	valueInput.disabled = !!options.readOnly;
	let lastSelection = valueInput.value.length;
	valueInput.onselect = valueInput.onkeyup = valueInput.onclick = () => { lastSelection = valueInput.selectionStart ?? valueInput.value.length; };
	const commitValue = () => {
		if ((config.checkValue ?? '') === valueInput.value) {
			return;
		}
		config.checkValue = valueInput.value;
		onChange({ ...config });
		renderCriteria();
	};
	valueInput.onchange = commitValue;
	valueInput.onblur = commitValue;

	if (options.tokens.length && !options.readOnly) {
		const chipBar = append(valueRow, $('div.check-insert-context', { style: 'display: flex; flex-wrap: wrap; gap: 5px; align-items: center;' }));
		append(chipBar, $('span', { style: 'font-size: 10.5px; opacity: 0.65;' }, 'Insert Context:'));
		for (const token of options.tokens) {
			const ref = `{${token}}`;
			const chip = append(chipBar, $<HTMLButtonElement>('button.check-insert-chip', { type: 'button', style: CHIP_STYLE, title: `Insert ${ref} (the output of an earlier card)`, 'aria-label': `Insert ${ref}` }, `+ ${ref}`));
			chip.onmousedown = e => e.preventDefault();
			chip.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				const v = valueInput.value;
				const at = Math.min(lastSelection, v.length);
				valueInput.value = v.slice(0, at) + ref + v.slice(at);
				lastSelection = at + ref.length;
				commitValue();
			};
		}
	}

	const modeRow = append(root, $('div', { style: 'display: flex; align-items: center; gap: 8px; font-size: 11.5px;' }));
	append(modeRow, $('span', { style: 'font-weight: 600; opacity: 0.85;' }, 'Compare as'));
	const modeSelect = append(modeRow, $<HTMLSelectElement>('select.check-mode', {
		title: 'Text: equals / contains / matches pattern. Number: the value must be a number (equals or in a range).',
		'aria-label': 'Compare as',
		style: 'padding: 3px 6px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: #1a1a1a; color: inherit;'
	}));
	append(modeSelect, $<HTMLOptionElement>('option', { value: 'text' }, 'Text'));
	append(modeSelect, $<HTMLOptionElement>('option', { value: 'number' }, 'Number'));
	modeSelect.value = checkModeOf(config);
	modeSelect.disabled = !!options.readOnly;
	modeSelect.onchange = () => {
		const mode: CheckMode = modeSelect.value === 'number' ? 'number' : 'text';
		config.checkCriteria = criteriaForMode(config, mode);
		config.checkMode = mode;
		onChange({ ...config });
		renderCriteria();
	};

	const criteriaMount = append(root, $('div.check-criteria'));
	const renderCriteria = () => {
		clearNode(criteriaMount);
		if (options.readOnly) {
			append(criteriaMount, $('div.success-criteria-summary', { style: 'font-size: 11px; opacity: 0.8; line-height: 1.45;' }, describeCheckSummary(config)));
			return;
		}
		// The UI-39 editor edits `successCriteria` of a text / number field: a proxy mapped onto checkCriteria
		const proxy = { id: 'check', label: 'value', type: checkModeOf(config), successCriteria: config.checkCriteria ? JSON.parse(JSON.stringify(config.checkCriteria)) : undefined };
		renderSuccessCriteriaRow(criteriaMount, proxy, () => {
			config.checkCriteria = proxy.successCriteria;
			onChange({ ...config });
		}, { alwaysOn: true, heading: 'Passes when the value:', summary: () => describeCheckSummary({ ...config, checkCriteria: proxy.successCriteria }) });
	};
	renderCriteria();
}

export interface ICheckResultViewOptions {
	readonly running?: boolean;
	readonly emptyText?: string;
}

/** The last result: green "Passed" + the value, or red "Expected …, got …". */
export function renderCheckResultView(container: HTMLElement, result: ICheckRunResult | undefined, options: ICheckResultViewOptions = {}): void {
	clearNode(container);
	if (options.running) {
		append(container, $('div', { style: 'font-size: 11.5px; opacity: 0.75; display: flex; align-items: center; gap: 6px;' },
			$(`span${ThemeIcon.asCSSSelector(ThemeIcon.modify(Codicon.loading, 'spin'))}`),
			$('span', undefined, 'Checking…')));
		return;
	}
	if (!result) {
		append(container, $('div.check-result-empty', { style: 'font-size: 11.5px; opacity: 0.6; font-style: italic;' }, options.emptyText ?? 'Not run yet.'));
		return;
	}
	const color = result.passed ? 'var(--vscode-testing-iconPassed, #22c55e)' : 'var(--vscode-errorForeground, #f87171)';
	const box = append(container, $(`div.check-result.${result.passed ? 'passed' : 'failed'}`, {
		style: `display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: 6px; border: 1px solid ${result.passed ? 'rgba(34, 197, 94, 0.4)' : 'rgba(239, 68, 68, 0.45)'}; background: ${result.passed ? 'rgba(34, 197, 94, 0.08)' : 'rgba(239, 68, 68, 0.08)'};`
	}));
	append(box, $('div.check-result-verdict', { style: `display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 12px; color: ${color};` },
		$(`span${ThemeIcon.asCSSSelector(result.passed ? Codicon.passFilled : Codicon.error)}`),
		$('span', undefined, result.passed ? 'Passed' : 'Failed')));
	if (!result.passed && result.error) {
		append(box, $('div.check-result-reason', { style: `font-size: 11.5px; color: ${color}; word-break: break-word;` }, result.error));
	}
	append(box, $('div', { style: 'font-size: 11px; opacity: 0.75;' }, 'Checked value:'));
	append(box, $('pre.check-result-actual', { style: 'margin: 0; padding: 4px 6px; max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: 11px; background: rgba(0, 0, 0, 0.25); border-radius: 4px;' }, result.actual === '' ? '(empty)' : result.actual));
	append(box, $('div.check-result-output', { style: 'font-size: 11px; opacity: 0.8;', title: 'What this card\'s output variable holds' }, `Output: ${result.output}`));
}

export interface IIgnoreErrorToggleOptions {
	readonly checked: boolean;
	/** Absent: read-only (the tooltip says where to change it). */
	readonly onChange?: (on: boolean) => void;
	/** Read-only: why / where it can be changed. */
	readonly readOnlyHint?: string;
}

/** The "Ignore error" switch of a runnable card: checkbox + icon + label, tooltip with the rule. */
export function renderIgnoreErrorToggle(options: IIgnoreErrorToggleOptions): HTMLElement {
	const tooltip = options.onChange ? IGNORE_ERROR_TOOLTIP : `${IGNORE_ERROR_TOOLTIP}${options.readOnlyHint ? ` ${options.readOnlyHint}` : ''}`;
	const label = $<HTMLLabelElement>(`label.anyagent-ignore-error-toggle${options.checked ? '.on' : ''}`, {
		title: tooltip,
		style: `display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 10px; font-size: 10.5px; font-weight: 600; cursor: ${options.onChange ? 'pointer' : 'default'}; user-select: none; border: 1px solid ${options.checked ? 'rgba(245, 158, 11, 0.55)' : 'rgba(255, 255, 255, 0.14)'}; background: ${options.checked ? 'rgba(245, 158, 11, 0.14)' : 'transparent'}; color: ${options.checked ? '#fbbf24' : 'var(--vscode-descriptionForeground, rgba(255, 255, 255, 0.6))'};`
	});
	const box = append(label, $<HTMLInputElement>('input.anyagent-ignore-error-checkbox', { type: 'checkbox', 'aria-label': IGNORE_ERROR_LABEL, style: 'margin: 0; width: 11px; height: 11px; cursor: inherit;' }));
	box.checked = options.checked;
	box.disabled = !options.onChange;
	append(label, $(`span${ThemeIcon.asCSSSelector(Codicon.debugContinue)}`, { style: 'font-size: 11px;', 'aria-hidden': 'true' }));
	append(label, $('span', undefined, IGNORE_ERROR_LABEL));
	label.onclick = e => e.stopPropagation();
	box.onchange = () => options.onChange?.(box.checked);
	return label;
}

/** The note under a card whose failure was ignored (amber, not red). */
export function renderIgnoredFailureNote(text: string): HTMLElement {
	return $('div.anyagent-ignored-failure-note', {
		style: 'display: flex; align-items: flex-start; gap: 6px; margin: 6px 0 2px; padding: 5px 9px; border-radius: 5px; font-size: 11.5px; line-height: 1.45; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.4); color: #fbbf24; word-break: break-word;',
		title: FAILED_IGNORED_BADGE
	}, $(`span${ThemeIcon.asCSSSelector(Codicon.debugContinue)}`, { style: 'margin-top: 2px;' }), $('span', undefined, text));
}

/** The note on a card whose failure was NOT ignored although the switch is on (an exception). */
export function renderNotIgnoredNote(text: string): HTMLElement {
	return $('div.anyagent-not-ignored-note', {
		style: 'display: flex; align-items: center; gap: 6px; margin: 6px 0 2px; padding: 5px 9px; border-radius: 5px; font-size: 11.5px; background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.45); color: #f87171;',
		title: IGNORE_ERROR_TOOLTIP
	}, $(`span${ThemeIcon.asCSSSelector(Codicon.error)}`), $('span', undefined, text));
}
