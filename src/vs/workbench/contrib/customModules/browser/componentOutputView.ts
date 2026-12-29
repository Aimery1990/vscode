/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { IComponentOutputModel } from '../common/componentOutputModel.js';
import { accIconButton, accOutputPlaceholder, accPill, accSection, accSectionHeader, accShortenedHint, setShortenedText } from './componentCardStyles.js';
import { IOutputFormatHost, OutputFormatView, plainOutput } from './outputFormatView.js';

/*
 * CI-168: the shared Output area (see componentOutputModel.ts): the AI Prompt / AI Agent card's output style (section
 * header with the status pill and Copy, the value box), then a failure's plain sentence and "Original error:", then the
 * run log collapsed with Copy log. Copy always copies the full text, also when the box shows it shortened.
 */

const HINT_STYLE = 'font-size: 11px; opacity: 0.7; line-height: 1.4;';
const MONO = 'font-family: var(--monaco-monospace-font, var(--vscode-editor-font-family, monospace));';

/**
 * UI-256: what a failure says. Its first lines have the colour of an error. Of an error of several parts, the last one (what
 * to do next) is always seen; the lists between them scroll in a box of their own, so what stands below is not far away.
 */
export function errorWords(sentence: string): HTMLElement {
	const [head, ...more] = sentence.split('\n\n');
	const last = more.pop();
	return $('div.acc-error-words', undefined, $('div', undefined, head),
		...(more.length ? [$('div.acc-error-list', { tabindex: '0' }, more.join('\n\n'))] : []),
		...(last ? [$('div.acc-error-next', undefined, last)] : []));
}

/** A failure: one plain sentence (error icon), then "Original error:" with the error as it came (secrets masked). */
export function renderPlainError(parent: HTMLElement, sentence: string, original: string | undefined, classPrefix = 'component-output'): HTMLElement {
	const box = append(parent, $(`div.${classPrefix}-error`, { role: 'alert', style: 'display: flex; flex-direction: column; gap: 4px; font-size: 12px;' }));
	append(box, $(`div.${classPrefix}-error-sentence`, { style: 'display: flex; gap: 6px; align-items: flex-start; color: var(--vscode-errorForeground);' },
		$(`span${ThemeIcon.asCSSSelector(Codicon.error)}`, { 'aria-hidden': 'true', style: 'margin-top: 1px; color: inherit;' }), errorWords(sentence)));
	if (original) {
		append(box, $(`div.${classPrefix}-error-original-label`, { style: HINT_STYLE }, 'Original error:'));
		append(box, $(`pre.${classPrefix}-error-original`, { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 0; max-height: 200px; overflow: auto; opacity: 0.9;` }, maskSecretsInTextForWeb(original)));
	}
	return box;
}

/** A collapsed run log with a Copy log button (copies the full log). */
export function renderRunLog(parent: HTMLElement, logText: string, onCopy: (text: string) => void, classPrefix = 'component-output'): HTMLDetailsElement {
	const details = append(parent, $(`details.${classPrefix}-log`)) as HTMLDetailsElement;
	const summary = append(details, $('summary', { style: 'cursor: pointer; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 8px;' }));
	append(summary, $('span', undefined, 'Run log'));
	// UI-175: the copy icon only, like every copy button of the cards (the tooltip says what it copies)
	const copyLog = append(summary, accIconButton(Codicon.copy, 'Copy log', { title: 'Copy log (the whole run log)' }, `${classPrefix}-copy-log acc-icon-btn-small`));
	copyLog.onmousedown = ev => ev.stopPropagation();
	copyLog.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); onCopy(logText); };
	const pre = append(details, $(`pre.${classPrefix}-log-text`, { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 4px 0 0; max-height: 280px; overflow: auto;` }));
	const hint = append(details, accShortenedHint());
	setShortenedText(pre, maskSecretsInTextForWeb(logText), hint);
	return details;
}

export interface IComponentOutputViewOptions {
	readonly onCopy: (text: string) => void;
	/** Section title (default "Output"). */
	readonly title?: string;
	/** UI-217: a text value may be shown as formatted Markdown (a component whose value can be an AI's text). */
	readonly format?: { readonly host: IOutputFormatHost; readonly card: string };
}

/** Renders the Output area into `parent` (replaces its content). */
export function renderComponentOutputView(parent: HTMLElement, model: IComponentOutputModel, options: IComponentOutputViewOptions): HTMLElement {
	clearNode(parent);
	const pill = model.state === 'succeeded'
		? accPill(model.statusLabel, 'success', Codicon.check, { 'data-role': 'component-output-status', 'data-state': model.state })
		: model.state === 'failed'
			? accPill(model.statusLabel, 'warning', Codicon.error, { 'data-role': 'component-output-status', 'data-state': model.state })
			: accPill(model.statusLabel, 'neutral', undefined, { 'data-role': 'component-output-status', 'data-state': model.state });
	const format = options.format && !model.valueIsJson ? new OutputFormatView(options.format.host, options.format.card) : undefined;
	const aside: HTMLElement[] = format ? [format.button] : [];
	if (model.copyText) {
		const copy = accIconButton(Codicon.copy, 'Copy output', undefined, 'component-output-copy');
		copy.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); options.onCopy(model.copyText); };
		aside.push(copy);
	}
	const section = append(parent, accSection('acc-output-section component-output-view', ...accSectionHeader(options.title ?? 'Output', { titleExtras: [pill], aside })));
	section.setAttribute('data-output-state', model.state);
	section.setAttribute('data-output-format', model.valueIsJson ? 'json' : 'text');
	if (model.meta) {
		append(section, $('div.component-output-meta', { style: HINT_STYLE }, model.meta));
	}
	if (model.errorSentence) {
		renderPlainError(section, model.errorSentence, model.originalError);
	}
	const box = append(section, $(`div.acc-output.component-output-value${model.valueIsJson ? '.component-output-json' : ''}`, { style: 'white-space: pre-wrap; word-break: break-word;' }));
	if (model.valueText) {
		const hint = accShortenedHint();
		if (format) {
			format.show(box, plainOutput(model.valueText, hint));
		} else {
			setShortenedText(box, model.valueText, hint);
		}
		append(section, hint);
	} else {
		append(box, accOutputPlaceholder(model.emptyHint)).classList.add('component-output-empty');
	}
	if (model.logText && model.logText !== model.valueText) {
		renderRunLog(section, model.logText, options.onCopy);
	}
	return section;
}
