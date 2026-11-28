/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import {
	CheckCriteriaKind, describeNumberRange, ICheckCriteria, INormalizedCheckCriteria, INormalizedNumberCriteria, readCheckCriteriaOf, TEXT_CONDITION_OPS,
	TextConditionOp, toStoredCheckCriteria
} from '../common/checkCriteria.js';

/**
 * The condition editor of a Check component (CI-71, CI-72): text conditions (equals / contains / matches pattern,
 * ignore case, any of several) or a number (equals / range with open or closed bounds), plus a plain-language summary.
 */

const INPUT_STYLE = 'padding: 3px 6px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: rgba(0, 0, 0, 0.3); color: inherit;';
const SELECT_STYLE = 'padding: 3px 6px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: #1a1a1a; color: inherit; cursor: pointer;';
const ICON_BTN_STYLE = 'background: transparent; border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 4px; padding: 2px 5px; cursor: pointer; color: inherit; font-size: 12px; display: inline-flex; align-items: center; gap: 4px;';

/** The criteria a Check starts with in a mode when none is stored. */
function defaultCriteria(kind: CheckCriteriaKind): ICheckCriteria {
	return kind === 'number' ? { min: 0, minInclusive: true } : { conditions: [{ op: 'equals', value: '', ignoreCase: true }] };
}

export interface ICheckCriteriaEditorOptions {
	/** Heading above the editor. */
	readonly heading: string;
	/** The summary under the editor, read after every edit. */
	readonly summary: () => string;
}

/**
 * Renders the editor into `parent` for `kind` and the stored `initial` criteria (the mode's default when missing);
 * `onChange` gets the stored shape after every edit.
 */
export function renderCheckCriteriaEditor(parent: HTMLElement, kind: CheckCriteriaKind, initial: ICheckCriteria | undefined, onChange: (criteria: ICheckCriteria) => void, options: ICheckCriteriaEditorOptions): void {
	const row = append(parent, $('div.check-criteria-row', {
		style: 'display: flex; flex-direction: column; gap: 6px; background: rgba(0, 0, 0, 0.2); padding: 8px 10px; border-radius: 6px; border: 1px solid rgba(34, 197, 94, 0.18);'
	}));
	let stored: ICheckCriteria = initial ?? defaultCriteria(kind);
	const update = (criteria: INormalizedCheckCriteria) => {
		stored = toStoredCheckCriteria(criteria);
		onChange(stored);
		render();
	};
	const render = () => {
		clearNode(row);
		const criteria = readCheckCriteriaOf(kind, stored) ?? readCheckCriteriaOf(kind, defaultCriteria(kind))!;
		const body = append(row, $('div.check-criteria-body', { style: 'display: flex; flex-direction: column; gap: 6px; padding-left: 4px;' }));
		append(body, $('div', { style: 'font-size: 10.5px; font-weight: 700; text-transform: uppercase; opacity: 0.75; letter-spacing: 0.04em;' }, options.heading));
		if (criteria.kind === 'text') {
			renderText(body, criteria, update);
		} else {
			renderNumber(body, criteria, update);
		}
		append(row, $('div.check-criteria-summary', { style: 'font-size: 11px; opacity: 0.8; line-height: 1.45;' }, options.summary()));
	};
	render();
}

function iconButton(parent: HTMLElement, icon: ThemeIcon, tooltip: string, text?: string, cls = ''): HTMLButtonElement {
	const btn = append(parent, $<HTMLButtonElement>(`button.check-criteria-btn${cls}`, { type: 'button', title: tooltip, 'aria-label': tooltip, style: ICON_BTN_STYLE }));
	append(btn, $('span' + ThemeIcon.asCSSSelector(icon)));
	if (text) {
		append(btn, $('span', undefined, text));
	}
	return btn;
}

function renderText(body: HTMLElement, criteria: { kind: 'text'; conditions: { op: TextConditionOp; value: string; ignoreCase: boolean }[] }, update: (c: INormalizedCheckCriteria) => void): void {
	const conditions = criteria.conditions.length ? criteria.conditions.map(c => ({ ...c })) : [{ op: 'equals' as TextConditionOp, value: '', ignoreCase: true }];
	const commit = () => update({ kind: 'text', conditions });
	const opsHelp = TEXT_CONDITION_OPS.map(o => `${o.label}: ${o.description}`).join('\n');
	conditions.forEach((c, idx) => {
		const line = append(body, $('div.check-criteria-condition', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }));
		append(line, $('span', { style: 'font-size: 11.5px; min-width: 34px;' }, idx === 0 ? 'value' : 'or value'));
		const opSelect = append(line, $<HTMLSelectElement>('select.check-criteria-op', { title: opsHelp, style: SELECT_STYLE }));
		for (const o of TEXT_CONDITION_OPS) {
			const opt = append(opSelect, $<HTMLOptionElement>('option', { value: o.op, title: o.description }, o.label));
			opt.selected = o.op === c.op;
		}
		opSelect.onchange = () => {
			c.op = opSelect.value as TextConditionOp;
			commit();
		};
		if (c.op === 'like') {
			append(line, $('span' + ThemeIcon.asCSSSelector(Codicon.info), { title: TEXT_CONDITION_OPS.find(o => o.op === 'like')!.description, style: 'font-size: 12px; opacity: 0.75; cursor: help;' }));
		}
		const valueInput = append(line, $<HTMLInputElement>('input.check-criteria-text', {
			type: 'text', placeholder: c.op === 'like' ? 'e.g. OK*' : 'text', style: `${INPUT_STYLE} width: 160px;`,
			title: c.op === 'like' ? 'Pattern: * = any characters, ? = one character' : 'Text to compare with'
		}));
		valueInput.value = c.value;
		valueInput.onchange = () => {
			c.value = valueInput.value;
			commit();
		};
		const caseLabel = append(line, $('label', { style: 'display: inline-flex; align-items: center; gap: 4px; font-size: 11px; cursor: pointer;', title: 'When checked, upper and lower case letters count as the same ("pass" = "PASS")' }));
		const caseBox = append(caseLabel, $<HTMLInputElement>('input.check-criteria-ignore-case', { type: 'checkbox', style: 'margin: 0;' }));
		caseBox.checked = c.ignoreCase;
		append(caseLabel, $('span', undefined, 'Ignore case'));
		caseBox.onchange = () => {
			c.ignoreCase = caseBox.checked;
			commit();
		};
		if (conditions.length > 1) {
			const remove = iconButton(line, Codicon.trash, 'Remove this condition', undefined, '.check-criteria-remove-condition');
			remove.onclick = (e) => {
				e.preventDefault();
				conditions.splice(idx, 1);
				commit();
			};
		}
	});
	const addLine = append(body, $('div', { style: 'display: flex; align-items: center; gap: 8px;' }));
	const add = iconButton(addLine, Codicon.add, 'Add another condition: the Check passes if ANY condition matches', 'Add condition', '.check-criteria-add-condition');
	add.onclick = (e) => {
		e.preventDefault();
		conditions.push({ op: 'equals', value: '', ignoreCase: true });
		commit();
	};
	if (conditions.length > 1) {
		append(addLine, $('span', { style: 'font-size: 11px; opacity: 0.7;' }, 'Passes if any condition matches.'));
	}
}

function parseBound(text: string): number | undefined {
	const t = text.trim().replace(/,/g, '');
	if (!t) {
		return undefined;
	}
	const n = Number(t);
	return isFinite(n) ? n : undefined;
}

function renderNumber(body: HTMLElement, criteria: INormalizedNumberCriteria, update: (c: INormalizedCheckCriteria) => void): void {
	const line = append(body, $('div.check-criteria-number', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }));
	append(line, $('span', { style: 'font-size: 11.5px;' }, 'value'));
	const modeSelect = append(line, $<HTMLSelectElement>('select.check-criteria-number-mode', { title: 'equals: exactly one number. is in range: between a minimum and a maximum (either may be left empty).', style: SELECT_STYLE }));
	append(modeSelect, $<HTMLOptionElement>('option', { value: 'equals' }, 'equals'));
	append(modeSelect, $<HTMLOptionElement>('option', { value: 'range' }, 'is in range'));
	modeSelect.value = criteria.mode;
	modeSelect.onchange = () => {
		if (modeSelect.value === 'equals') {
			update({ kind: 'number', mode: 'equals', equals: criteria.mode === 'range' ? (criteria.min ?? criteria.max ?? 0) : criteria.equals });
		} else {
			update({ kind: 'number', mode: 'range', min: criteria.mode === 'equals' ? criteria.equals : undefined, minInclusive: true, maxInclusive: true });
		}
	};

	if (criteria.mode === 'equals') {
		const input = append(line, $<HTMLInputElement>('input.check-criteria-equals', { type: 'text', inputmode: 'decimal', placeholder: 'number', style: `${INPUT_STYLE} width: 90px;`, title: 'The number the value must equal' }));
		input.value = String(criteria.equals);
		input.onchange = () => {
			const n = parseBound(input.value);
			if (n !== undefined) {
				update({ kind: 'number', mode: 'equals', equals: n });
			} else {
				input.value = String(criteria.equals);
			}
		};
		return;
	}

	const range = { min: criteria.min, minInclusive: criteria.minInclusive, max: criteria.max, maxInclusive: criteria.maxInclusive };
	const commit = () => update({ kind: 'number', mode: 'range', ...range });
	const bracketBtn = (side: 'min' | 'max') => {
		const inclusive = side === 'min' ? range.minInclusive : range.maxInclusive;
		const text = side === 'min' ? (inclusive ? '[' : '(') : (inclusive ? ']' : ')');
		const which = side === 'min' ? 'minimum' : 'maximum';
		const tip = inclusive ? `${text} = the ${which} itself passes. Click to exclude it.` : `${text} = the ${which} itself does not pass. Click to include it.`;
		const btn = append(line, $<HTMLButtonElement>(`button.check-criteria-${side}-inclusive`, {
			type: 'button', title: tip, 'aria-label': tip, 'aria-pressed': String(inclusive),
			style: 'background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 4px; padding: 0 6px; cursor: pointer; color: inherit; font-family: var(--vscode-editor-font-family, monospace); font-size: 13px; font-weight: 700;'
		}, text));
		btn.onclick = (e) => {
			e.preventDefault();
			if (side === 'min') {
				range.minInclusive = !range.minInclusive;
			} else {
				range.maxInclusive = !range.maxInclusive;
			}
			commit();
		};
	};
	const boundInput = (side: 'min' | 'max') => {
		const input = append(line, $<HTMLInputElement>(`input.check-criteria-${side}`, {
			type: 'text', inputmode: 'decimal', placeholder: side === 'min' ? 'no minimum' : 'no maximum', style: `${INPUT_STYLE} width: 84px;`,
			title: side === 'min' ? 'Lowest passing value (empty: no lower limit)' : 'Highest passing value (empty: no upper limit)'
		}));
		const current = side === 'min' ? range.min : range.max;
		input.value = current !== undefined ? String(current) : '';
		input.onchange = () => {
			const n = parseBound(input.value);
			if (input.value.trim() && n === undefined) {
				input.value = current !== undefined ? String(current) : '';
				return;
			}
			if (side === 'min') {
				range.min = n;
			} else {
				range.max = n;
			}
			commit();
		};
	};
	bracketBtn('min');
	boundInput('min');
	append(line, $('span', undefined, ','));
	boundInput('max');
	bracketBtn('max');
	append(line, $('span.check-criteria-range-text', { style: 'font-size: 11px; opacity: 0.7; font-family: var(--vscode-editor-font-family, monospace);', title: '[ ] = the bound counts, ( ) = it does not' }, describeNumberRange(range)));
}
