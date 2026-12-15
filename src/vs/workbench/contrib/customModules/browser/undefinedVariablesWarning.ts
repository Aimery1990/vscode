/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ambiguousVariablesSentence, ICardUndefinedVariables, inputCandidateNames, setInCodeSentences, undefinedVariablesWarning } from '../common/selfContainedInputs.js';

/** CSS class of the warning line (template designer and ticket page). */
export const UNDEFINED_VARIABLES_WARNING_CLASS = 'undefined-variables-warning';
/** CSS class of its "Add to Inputs" button. */
export const UNDEFINED_VARIABLES_ADD_CLASS = 'undefined-variables-add-btn';

/**
 * CI-159: the one plain warning a runnable card shows when it uses `{variables}` that no Input or card of its ticket /
 * template defines: a warning icon, the sentence, and the text button "Add to Inputs" (when `onAdd` is given and the
 * card has names an Input can hold), plus an optional `hint` sentence (UI-146: the ticket page says where to fix it). Themed with the editor's warning and button colors (dark and light).
 */
export function renderUndefinedVariablesWarning(card: ICardUndefinedVariables, where: 'ticket' | 'template', onAdd?: (card: ICardUndefinedVariables, button: HTMLButtonElement) => void, hint?: string): HTMLElement {
	const box = $(`div.${UNDEFINED_VARIABLES_WARNING_CLASS}`, {
		role: 'status',
		'data-variables': card.variables.join(','),
		style: 'display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-radius: 6px; font-size: 12px; line-height: 1.5; color: var(--vscode-foreground); background: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 10%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 45%, transparent);'
	});
	append(box, $('span' + ThemeIcon.asCSSSelector(Codicon.warning), { style: 'flex: none; margin-top: 2px; font-size: 14px; color: var(--vscode-editorWarning-foreground, #cca700);' }));
	const sentences: string[] = [];
	if (card.variables.length) {
		sentences.push(undefinedVariablesWarning(card.variables, where));
	}
	// CI-165: a name set only inside a code card is published from that card, never added as an Input
	sentences.push(...setInCodeSentences([card]));
	if (hint) {
		sentences.push(hint);
	}
	if (card.ambiguous.length) {
		sentences.push(ambiguousVariablesSentence(card.fieldLabel, card.ambiguous));
	}
	append(box, $('span.undefined-variables-text', { style: 'flex: 1 1 260px; min-width: 0;' }, sentences.join(' ')));
	const addable = inputCandidateNames([card]);
	if (onAdd && addable.length) {
		const button = append(box, $<HTMLButtonElement>(`button.${UNDEFINED_VARIABLES_ADD_CLASS}`, {
			type: 'button',
			title: `Add ${addable.map(v => `{${v}}`).join(', ')} to the Inputs card (created if there is none)`,
			style: 'flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 2px 10px; border-radius: 4px; font-size: 12px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent);'
		}));
		append(button, $('span' + ThemeIcon.asCSSSelector(Codicon.add), { style: 'font-size: 12px;' }));
		append(button, $('span', undefined, 'Add to Inputs'));
		button.addEventListener('click', e => {
			e.preventDefault();
			e.stopPropagation();
			button.disabled = true;
			onAdd(card, button);
		});
	}
	return box;
}
