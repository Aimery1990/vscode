/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import {
	PYTHON_TIME_LIMIT_LABEL, PYTHON_TIME_LIMIT_NO_LIMIT, PYTHON_TIME_LIMIT_NO_LIMIT_LABEL, describePythonTimeLimit, parsePythonTimeLimitSec,
	pythonScriptNeedsHostRpc, pythonTimeLimitTooltip, resolvePythonTimeLimit
} from '../../workflowsManager/common/pythonScriptLimit.js';

/*
 * CI-77: the "Time limit" setting of a Python card, shared by the template / node designer and the ticket card.
 * One compact, text-labelled row: "Time limit [ 300 ] s  [ ] No limit". While the box is empty the value that applies is
 * shown in it (grey) and named after it: "Time limit [ 120 ] s (default)" or "... (template)". "No limit" (stored as 0)
 * disables the box and says that the script runs until it ends or Stop is pressed.
 */

export interface IPythonTimeLimitRowOptions {
	/** This card's own value (the ticket's stored value on a ticket card, the definition's value in the designer). */
	readonly value: unknown;
	/** The template's value (ticket card only): applies while the card's own value is empty. */
	readonly templateValue?: unknown;
	/** The current script: the default is 600 s instead of 120 s when it calls the app. */
	readonly code: () => string;
	readonly readOnly?: boolean;
	/** Called after an edit with the new own value: seconds (0 = no limit), or undefined when emptied. Not called while invalid. */
	readonly onChange: (seconds: number | undefined) => void;
}

export interface IPythonTimeLimitRow {
	readonly element: HTMLElement;
	readonly input: HTMLInputElement;
	readonly noLimit: HTMLInputElement;
	/** Updates the shown default (e.g. after the script changed). */
	refresh(): void;
}

/** The own value a row holds: '0' when "No limit" is ticked, else the typed text ('' when empty). */
export function pythonTimeLimitRowValue(input: HTMLInputElement | undefined, noLimit: HTMLInputElement | undefined): string {
	if (noLimit?.checked) {
		return String(PYTHON_TIME_LIMIT_NO_LIMIT);
	}
	return input?.value.trim() ?? '';
}

export function createPythonTimeLimitRow(options: IPythonTimeLimitRowOptions): IPythonTimeLimitRow {
	const element = $('div.python-time-limit-row', { style: 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11px;' });
	const label = append(element, $('label.python-time-limit-label', { style: 'font-size: 11px; font-weight: 600; opacity: 0.85; color: inherit; white-space: nowrap;' }, PYTHON_TIME_LIMIT_LABEL));
	const input = append(element, $('input.python-time-limit-input.monaco-inputbox', {
		type: 'number',
		min: '1',
		step: 'any',
		'aria-label': PYTHON_TIME_LIMIT_LABEL,
		style: 'width: 80px; padding: 3px 6px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: rgba(0, 0, 0, 0.25); color: inherit; box-sizing: border-box;'
	})) as HTMLInputElement;
	const unit = append(element, $('span', { style: 'opacity: 0.75;' }, 's'));
	const hint = append(element, $('span.python-time-limit-hint', { style: 'font-size: 10.5px; opacity: 0.7;' }));
	const noLimitLabel = append(element, $('label.python-time-limit-no-limit', { style: 'display: inline-flex; align-items: center; gap: 4px; margin-left: 6px; cursor: pointer; white-space: nowrap;' }));
	const noLimit = append(noLimitLabel, $('input', { type: 'checkbox', style: 'margin: 0;' })) as HTMLInputElement;
	append(noLimitLabel, $('span', undefined, PYTHON_TIME_LIMIT_NO_LIMIT_LABEL));
	const noLimitHint = append(element, $('span.python-time-limit-no-limit-hint', { style: 'font-size: 10.5px; opacity: 0.9;' }));

	const own = parsePythonTimeLimitSec(options.value);
	noLimit.checked = own.seconds === PYTHON_TIME_LIMIT_NO_LIMIT;
	input.value = noLimit.checked || options.value === undefined || options.value === null ? '' : String(options.value).trim();
	input.readOnly = !!options.readOnly;
	noLimit.disabled = !!options.readOnly;
	label.title = pythonTimeLimitTooltip();
	input.title = pythonTimeLimitTooltip();
	noLimitLabel.title = 'Run the script until it ends or you press Stop';

	const refresh = () => {
		const limit = resolvePythonTimeLimit(pythonTimeLimitRowValue(input, noLimit), options.templateValue, pythonScriptNeedsHostRpc(options.code()));
		const unlimited = !limit.error && limit.seconds === PYTHON_TIME_LIMIT_NO_LIMIT;
		input.disabled = noLimit.checked;
		input.style.opacity = noLimit.checked ? '0.45' : '1';
		unit.style.opacity = noLimit.checked ? '0.35' : '0.75';
		input.placeholder = limit.source === 'card' || unlimited ? '' : String(limit.seconds);
		element.title = describePythonTimeLimit(limit);
		noLimitHint.textContent = unlimited ? `${limit.source === 'template' ? 'Template: no limit. ' : ''}Runs until it ends or you press Stop` : '';
		if (limit.error) {
			hint.textContent = 'Use a positive number of seconds';
			hint.style.color = 'var(--vscode-errorForeground, #f87171)';
			hint.style.opacity = '1';
			input.style.borderColor = 'var(--vscode-inputValidation-errorBorder, #f87171)';
			return;
		}
		hint.style.color = '';
		hint.style.opacity = '0.7';
		input.style.borderColor = 'rgba(255, 255, 255, 0.15)';
		const source = limit.source === 'default' ? '(default)' : limit.source === 'template' ? '(template)' : '';
		hint.textContent = unlimited ? '' : source;
	};
	const commit = () => {
		refresh();
		const parsed = parsePythonTimeLimitSec(pythonTimeLimitRowValue(input, noLimit));
		if (!parsed.error) {
			options.onChange(parsed.seconds);
		}
	};
	input.oninput = () => refresh();
	input.onchange = () => {
		// typing 0 is the same as ticking "No limit"
		if (parsePythonTimeLimitSec(input.value).seconds === PYTHON_TIME_LIMIT_NO_LIMIT) {
			noLimit.checked = true;
			input.value = '';
		}
		commit();
	};
	noLimit.onchange = () => {
		if (noLimit.checked) {
			input.value = '';
		}
		commit();
	};
	refresh();
	return { element, input, noLimit, refresh };
}
