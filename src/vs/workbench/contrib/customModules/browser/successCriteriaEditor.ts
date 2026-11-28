/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import {
	defaultSuccessCriteria, describeNumberRange, describeSuccessCriteriaSummary, INormalizedNumberCriteria, INormalizedSuccessCriteria, ISuccessCriteria,
	LEGACY_RUN_OUTCOME_FIELD_KEY, readSuccessCriteria, SUCCESS_CRITERIA_FIELD_KEY, successCriteriaKindOf, syncSelectCriteriaWithOptions, TEXT_CONDITION_OPS,
	TextConditionOp, toStoredSuccessCriteria
} from '../../workspacesExplorer/common/fieldSuccessCriteria.js';

/**
 * "Success criteria" row of a component in the template designer (UI-39), also shown in a Freestyle ticket's component
 * settings (the designer's embedded mode). Off by default: "Use this field to decide whether a run succeeded". When
 * on: "Successful when:" + the criterion editor of the field's kind (select values, text conditions, number) and a
 * plain-language summary. Only success is defined; any other value is an unsuccessful run, an empty one is not judged.
 */

/** The field as this row edits it (structurally an `ICustomField`). */
export interface ISuccessCriteriaEditableField {
	id?: string;
	label?: string;
	type?: string;
	options?: string[];
	successCriteria?: ISuccessCriteria;
	runOutcome?: unknown;
}

export interface ISuccessCriteriaRow {
	readonly element: HTMLElement;
	/** Re-render after the field's options (or label) changed; select criteria follow the options. */
	refresh(renamed?: { from: string; to: string }): void;
}

const CHIP_STYLE = 'display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 12px; font-size: 11px; cursor: pointer; color: inherit;';
const INPUT_STYLE = 'padding: 3px 6px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: rgba(0, 0, 0, 0.3); color: inherit;';
const SELECT_STYLE = 'padding: 3px 6px; font-size: 11.5px; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.15); background: #1a1a1a; color: inherit; cursor: pointer;';
const ICON_BTN_STYLE = 'background: transparent; border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 4px; padding: 2px 5px; cursor: pointer; color: inherit; font-size: 12px; display: inline-flex; align-items: center; gap: 4px;';
const PASS_COLOR = 'var(--vscode-testing-iconPassed, #22c55e)';

/** Whether the designer shows a Success criteria row for this component (not for the Title / Description root fields). */
export function supportsSuccessCriteria(field: { id?: string; type?: string }): boolean {
	const id = (field.id || '').toLowerCase();
	return !!successCriteriaKindOf(field.type) && id !== 'title' && id !== 'description';
}

function iconButton(parent: HTMLElement, icon: ThemeIcon, tooltip: string, text?: string, cls = ''): HTMLButtonElement {
	const btn = append(parent, $<HTMLButtonElement>(`button.success-criteria-btn${cls}`, { type: 'button', title: tooltip, 'aria-label': tooltip, style: ICON_BTN_STYLE }));
	append(btn, $('span' + ThemeIcon.asCSSSelector(icon)));
	if (text) {
		append(btn, $('span', undefined, text));
	}
	return btn;
}

/** Options of the row (CI-71: the Check component reuses the editor without the on / off switch). */
export interface ISuccessCriteriaRowOptions {
	/** No "Use this field ..." switch: the criteria are always on (missing criteria start with the defaults). */
	readonly alwaysOn?: boolean;
	/** Heading above the editor (default "Successful when:"). */
	readonly heading?: string;
	/** The summary under the editor (default: the field's success-criteria summary). */
	readonly summary?: () => string;
}

/** Renders the row into `parent`; `onChange` runs after every edit of `field.successCriteria`. */
export function renderSuccessCriteriaRow(parent: HTMLElement, field: ISuccessCriteriaEditableField, onChange: () => void, options: ISuccessCriteriaRowOptions = {}): ISuccessCriteriaRow {
	// The UI-38 shape is converted on open, so the next save writes `successCriteria` (same behavior)
	if (field.runOutcome !== undefined && field.successCriteria === undefined) {
		const legacy = readSuccessCriteria(field);
		if (legacy) {
			field.successCriteria = toStoredSuccessCriteria(legacy);
		}
		delete field.runOutcome;
	}
	const row = append(parent, $('div.success-criteria-row', {
		style: 'display: flex; flex-direction: column; gap: 6px; background: rgba(0, 0, 0, 0.2); padding: 8px 10px; border-radius: 6px; border: 1px solid rgba(34, 197, 94, 0.18);'
	}));

	const write = (criteria: ISuccessCriteria | undefined) => {
		const f = field as unknown as Record<string, unknown>;
		delete f[LEGACY_RUN_OUTCOME_FIELD_KEY]; // UI-38 shape: replaced by the new one
		if (criteria) {
			f[SUCCESS_CRITERIA_FIELD_KEY] = criteria;
		} else {
			delete f[SUCCESS_CRITERIA_FIELD_KEY];
		}
		onChange();
	};
	const update = (criteria: INormalizedSuccessCriteria) => {
		write(toStoredSuccessCriteria(criteria));
		render();
	};

	const render = () => {
		clearNode(row);
		if (options.alwaysOn && !readSuccessCriteria(field)) {
			const f = field as unknown as Record<string, unknown>;
			f[SUCCESS_CRITERIA_FIELD_KEY] = defaultSuccessCriteria(field);
		}
		const criteria = readSuccessCriteria(field);
		const on = !!criteria;

		if (options.alwaysOn && criteria) {
			renderBody(criteria);
			return;
		}
		// Toggle: off by default
		const toggleLabel = append(row, $('label.success-criteria-toggle', {
			style: 'display: flex; align-items: center; gap: 6px; font-size: 11.5px; cursor: pointer; user-select: none;',
			title: 'When on, the value of this field decides whether a run of the ticket succeeded: when it changes and when a ticket run ends. The ticket\'s status then follows its After a run settings.'
		}));
		const checkbox = append(toggleLabel, $<HTMLInputElement>('input.success-criteria-enabled', { type: 'checkbox', style: 'margin: 0; cursor: pointer;' }));
		checkbox.checked = on;
		append(toggleLabel, $('span' + ThemeIcon.asCSSSelector(Codicon.passFilled), { style: `color: ${on ? PASS_COLOR : 'var(--vscode-disabledForeground, rgba(255, 255, 255, 0.45))'}; font-size: 13px;` }));
		append(toggleLabel, $('span', { style: 'font-weight: 600;' }, 'Use this field to decide whether a run succeeded'));
		checkbox.onchange = () => {
			write(checkbox.checked ? defaultSuccessCriteria(field) : undefined);
			render();
		};
		if (!criteria) {
			return;
		}
		renderBody(criteria);
	};

	const renderBody = (criteria: INormalizedSuccessCriteria) => {
		const body = append(row, $('div.success-criteria-body', { style: 'display: flex; flex-direction: column; gap: 6px; padding-left: 4px;' }));
		append(body, $('div', { style: 'font-size: 10.5px; font-weight: 700; text-transform: uppercase; opacity: 0.75; letter-spacing: 0.04em;' }, options.heading ?? 'Successful when:'));
		switch (criteria.kind) {
			case 'select': renderSelect(body, field, criteria, update); break;
			case 'text': renderText(body, criteria, update); break;
			case 'number': renderNumber(body, criteria, update); break;
		}
		append(row, $('div.success-criteria-summary', { style: 'font-size: 11px; opacity: 0.8; line-height: 1.45;' }, options.summary ? options.summary() : describeSuccessCriteriaSummary(field)));
	};

	render();
	return {
		element: row,
		refresh: (renamed) => {
			if (field.successCriteria || field.runOutcome) {
				const synced = syncSelectCriteriaWithOptions(field, renamed);
				if (synced && successCriteriaKindOf(field.type) === 'select') {
					write(synced);
				}
			}
			render();
		}
	};
}

function renderSelect(body: HTMLElement, field: ISuccessCriteriaEditableField, criteria: { kind: 'select'; values: string[]; notJudged: string[] }, update: (c: INormalizedSuccessCriteria) => void): void {
	const options = (field.options ?? []).map(o => String(o)).filter(o => o.trim());
	const has = (list: readonly string[], o: string) => list.some(v => v.trim().toLowerCase() === o.trim().toLowerCase());

	const valueLine = append(body, $('div.success-criteria-values', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }));
	append(valueLine, $('span', { style: 'font-size: 11.5px;' }, 'value is'));
	for (const o of options) {
		const picked = has(criteria.values, o);
		const tip = picked ? `'${o}' counts as a successful run. Click to remove it.` : `Click to count '${o}' as a successful run.`;
		const chip = append(valueLine, $<HTMLButtonElement>('button.success-criteria-value', {
			type: 'button', title: tip, 'aria-label': tip, 'aria-pressed': String(picked), 'data-option': o,
			style: `${CHIP_STYLE} border: 1px solid ${picked ? 'rgba(34, 197, 94, 0.6)' : 'rgba(255, 255, 255, 0.15)'}; background: ${picked ? 'rgba(34, 197, 94, 0.18)' : 'transparent'};`
		}));
		append(chip, $('span' + ThemeIcon.asCSSSelector(picked ? Codicon.check : Codicon.add), { style: `font-size: 11px; ${picked ? `color: ${PASS_COLOR};` : 'opacity: 0.6;'}` }));
		append(chip, $('span', undefined, o));
		chip.onclick = (e) => {
			e.preventDefault();
			e.stopPropagation();
			const values = picked ? criteria.values.filter(v => !has([v], o)) : options.filter(x => has(criteria.values, x) || x === o);
			update({ kind: 'select', values, notJudged: criteria.notJudged.filter(v => !has(values, v)) });
		};
	}
	if (options.length === 0) {
		append(valueLine, $('span', { style: 'font-size: 11px; opacity: 0.6; font-style: italic;' }, 'Add options to the field first.'));
	}

	// Values that mean "no run yet": neither success nor unsuccessful (e.g. Not Run)
	const others = options.filter(o => !has(criteria.values, o));
	if (others.length > 0) {
		const njLine = append(body, $('div.success-criteria-not-judged', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }));
		append(njLine, $('span', {
			style: 'font-size: 11px; opacity: 0.8;',
			title: 'Optional. A value picked here means "no result yet" (for example Not Run): like an empty value it is not judged, so it neither succeeds nor fails a run.'
		}, 'Not judged (no result yet):'));
		for (const o of others) {
			const picked = has(criteria.notJudged, o);
			const tip = picked ? `'${o}' is not judged (like an empty value). Click to make it an unsuccessful run again.` : `'${o}' means an unsuccessful run. Click to make it "not judged" (no result yet).`;
			const chip = append(njLine, $<HTMLButtonElement>('button.success-criteria-not-judged-value', {
				type: 'button', title: tip, 'aria-label': tip, 'aria-pressed': String(picked), 'data-option': o,
				style: `${CHIP_STYLE} border: 1px ${picked ? 'solid rgba(148, 163, 184, 0.6)' : 'dashed rgba(255, 255, 255, 0.15)'}; background: ${picked ? 'rgba(148, 163, 184, 0.18)' : 'transparent'}; ${picked ? '' : 'opacity: 0.7;'}`
			}));
			append(chip, $('span' + ThemeIcon.asCSSSelector(picked ? Codicon.circleSlash : Codicon.add), { style: 'font-size: 11px;' }));
			append(chip, $('span', undefined, o));
			chip.onclick = (e) => {
				e.preventDefault();
				e.stopPropagation();
				const notJudged = picked ? criteria.notJudged.filter(v => !has([v], o)) : options.filter(x => has(criteria.notJudged, x) || x === o);
				update({ kind: 'select', values: criteria.values, notJudged });
			};
		}
	}
}

function renderText(body: HTMLElement, criteria: { kind: 'text'; conditions: { op: TextConditionOp; value: string; ignoreCase: boolean }[] }, update: (c: INormalizedSuccessCriteria) => void): void {
	const conditions = criteria.conditions.length ? criteria.conditions.map(c => ({ ...c })) : [{ op: 'equals' as TextConditionOp, value: '', ignoreCase: true }];
	const commit = () => update({ kind: 'text', conditions });
	const opsHelp = TEXT_CONDITION_OPS.map(o => `${o.label}: ${o.description}`).join('\n');
	conditions.forEach((c, idx) => {
		const line = append(body, $('div.success-criteria-condition', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }));
		append(line, $('span', { style: 'font-size: 11.5px; min-width: 34px;' }, idx === 0 ? 'value' : 'or value'));
		const opSelect = append(line, $<HTMLSelectElement>('select.success-criteria-op', { title: opsHelp, style: SELECT_STYLE }));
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
		const valueInput = append(line, $<HTMLInputElement>('input.success-criteria-text', {
			type: 'text', placeholder: c.op === 'like' ? 'e.g. OK*' : 'text', style: `${INPUT_STYLE} width: 160px;`,
			title: c.op === 'like' ? 'Pattern: * = any characters, ? = one character' : 'Text to compare with'
		}));
		valueInput.value = c.value;
		valueInput.onchange = () => {
			c.value = valueInput.value;
			commit();
		};
		const caseLabel = append(line, $('label', { style: 'display: inline-flex; align-items: center; gap: 4px; font-size: 11px; cursor: pointer;', title: 'When checked, upper and lower case letters count as the same ("pass" = "PASS")' }));
		const caseBox = append(caseLabel, $<HTMLInputElement>('input.success-criteria-ignore-case', { type: 'checkbox', style: 'margin: 0;' }));
		caseBox.checked = c.ignoreCase;
		append(caseLabel, $('span', undefined, 'Ignore case'));
		caseBox.onchange = () => {
			c.ignoreCase = caseBox.checked;
			commit();
		};
		if (conditions.length > 1) {
			const remove = iconButton(line, Codicon.trash, 'Remove this condition', undefined, '.success-criteria-remove-condition');
			remove.onclick = (e) => {
				e.preventDefault();
				conditions.splice(idx, 1);
				commit();
			};
		}
	});
	const addLine = append(body, $('div', { style: 'display: flex; align-items: center; gap: 8px;' }));
	const add = iconButton(addLine, Codicon.add, 'Add another condition: the run succeeds if ANY condition matches', 'Add condition', '.success-criteria-add-condition');
	add.onclick = (e) => {
		e.preventDefault();
		conditions.push({ op: 'equals', value: '', ignoreCase: true });
		commit();
	};
	if (conditions.length > 1) {
		append(addLine, $('span', { style: 'font-size: 11px; opacity: 0.7;' }, 'Successful if any condition matches.'));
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

function renderNumber(body: HTMLElement, criteria: INormalizedNumberCriteria, update: (c: INormalizedSuccessCriteria) => void): void {
	const line = append(body, $('div.success-criteria-number', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px;' }));
	append(line, $('span', { style: 'font-size: 11.5px;' }, 'value'));
	const modeSelect = append(line, $<HTMLSelectElement>('select.success-criteria-number-mode', { title: 'equals: exactly one number. is in range: between a minimum and a maximum (either may be left empty).', style: SELECT_STYLE }));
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
		const input = append(line, $<HTMLInputElement>('input.success-criteria-equals', { type: 'text', inputmode: 'decimal', placeholder: 'number', style: `${INPUT_STYLE} width: 90px;`, title: 'The number a successful run has' }));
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
		const tip = inclusive ? `${text} = the ${which} itself counts as successful. Click to exclude it.` : `${text} = the ${which} itself does not count. Click to include it.`;
		const btn = append(line, $<HTMLButtonElement>(`button.success-criteria-${side}-inclusive`, {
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
		const input = append(line, $<HTMLInputElement>(`input.success-criteria-${side}`, {
			type: 'text', inputmode: 'decimal', placeholder: side === 'min' ? 'no minimum' : 'no maximum', style: `${INPUT_STYLE} width: 84px;`,
			title: side === 'min' ? 'Lowest successful value (empty: no lower limit)' : 'Highest successful value (empty: no upper limit)'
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
	append(line, $('span.success-criteria-range-text', { style: 'font-size: 11px; opacity: 0.7; font-family: var(--vscode-editor-font-family, monospace);', title: '[ ] = the bound counts, ( ) = it does not' }, describeNumberRange(range)));
}
