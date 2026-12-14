/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { INodeText, INodeTextPatch, nodePanelName } from '../../workflowsManager/common/workflowNodeText.js';
import { CustomModuleSchemaEditorInput } from './customModuleSchemaEditorInput.js';

/** UI-134: how and when the "Node text" boxes save, in the panel's own words. */
export const NODE_TEXT_SAVE_HINT = 'Saved as soon as you press Enter or click outside the box (Shift+Enter: new line, Esc: put back the saved text). Cancel does not undo it; press Cmd+Z / Ctrl+Z on the canvas to undo.';
export const NODE_TEXT_CANVAS_HINT = 'On the canvas you can also double-click the title to edit it, or right-click the node and pick "Edit Description..." for the second line.';
export const NODE_TEXT_STYLE_HINT = 'Bold, italic, underline, alignment and colour from the styling strip apply to the whole node and stay as they are.';

/**
 * UI-134 (ANYAG-0685): the "Node text" section at the top of a workflow node's panel: every line of text the node shows
 * on the canvas (the title and the line under it) in plain text boxes. An edit is written to the node at once (not with
 * "Save Node Components"), so the canvas, the file and Undo on the canvas follow it right away.
 * `onNameChange` keeps the panel heading on the node's title.
 */
export function renderNodeTextSection(parent: HTMLElement, input: CustomModuleSchemaEditorInput, onNameChange: (name: string) => void): IDisposable {
	const store = new DisposableStore();
	const section = append(parent, $('section.node-text-section', {
		'data-role': 'node-text-section',
		style: 'display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: 8px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-editorWidget-background, transparent); color: var(--vscode-foreground); flex-shrink: 0;'
	}));
	const head = append(section, $('div', { style: 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;' }));
	append(head, $('span' + ThemeIcon.asCSSSelector(Codicon.symbolText), { style: 'font-size: 14px; opacity: 0.85;', 'aria-hidden': 'true' }));
	append(head, $('span', { style: 'font-size: 13px; font-weight: 600;' }, 'Node text'));
	append(head, $('span', { style: 'font-size: 11.5px; color: var(--vscode-descriptionForeground);' }, 'What this node shows on the canvas.'));
	const status = append(head, $('span.node-text-status', {
		'data-role': 'node-text-status',
		'aria-live': 'polite',
		style: 'margin-left: auto; font-size: 11.5px; color: var(--vscode-descriptionForeground); display: inline-flex; align-items: center; gap: 4px;'
	}));

	const boxStyle = 'width: 100%; box-sizing: border-box; resize: vertical; padding: 5px 8px; font-family: inherit; font-size: 12.5px; line-height: 1.4; border-radius: 4px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.35))); outline: none;';
	const makeField = (key: keyof INodeTextPatch, labelText: string, placeholder: string, rows: number): HTMLTextAreaElement => {
		const id = `node-text-${key}-${input.nodeId ?? 'node'}`;
		const row = append(section, $('div', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
		append(row, $('label', { for: id, style: 'font-size: 12px; font-weight: 500;' }, labelText));
		const box = append(row, $('textarea', {
			id,
			rows: String(rows),
			placeholder,
			spellcheck: 'false',
			'data-role': `node-text-${key}`,
			style: boxStyle
		})) as HTMLTextAreaElement;
		return box;
	};
	const titleBox = makeField('title', 'Title (first line on the node)', 'No title', 1);
	const secondBox = makeField('secondLine', 'Second line (shown under the title)', 'None. Type here to show a smaller line under the title.', 2);
	append(section, $('div', { style: 'font-size: 11.5px; line-height: 1.45; color: var(--vscode-descriptionForeground);' }, `${NODE_TEXT_SAVE_HINT} ${NODE_TEXT_STYLE_HINT}`));
	append(section, $('div', { 'data-role': 'node-text-canvas-hint', style: 'font-size: 11.5px; line-height: 1.45; color: var(--vscode-descriptionForeground);' }, NODE_TEXT_CANVAS_HINT));

	let shown: INodeText | undefined = input.nodeText;
	// a box the person typed in since it was last filled; only such a box is saved, and only such a box keeps its value
	// when the node text changes elsewhere (otherwise a stale focused box would overwrite an AI edit or an undo)
	const dirty = new Set<HTMLTextAreaElement>();
	const fill = (text: INodeText | undefined, force: boolean) => {
		shown = text;
		if (force || !dirty.has(titleBox)) {
			titleBox.value = text?.title ?? '';
			dirty.delete(titleBox);
		}
		if (force || !dirty.has(secondBox)) {
			secondBox.value = text?.secondLine ?? '';
			dirty.delete(secondBox);
		}
	};
	fill(shown, true);

	let statusTimer: ReturnType<typeof setTimeout> | undefined;
	store.add(toDisposable(() => { if (statusTimer) { clearTimeout(statusTimer); } }));
	const showSaved = () => {
		status.textContent = '';
		append(status, $('span' + ThemeIcon.asCSSSelector(Codicon.check), { 'aria-hidden': 'true' }));
		append(status, $('span', {}, 'Saved to the node'));
		if (statusTimer) { clearTimeout(statusTimer); }
		statusTimer = setTimeout(() => { status.textContent = ''; }, 2500);
	};

	const commit = (key: keyof INodeTextPatch, box: HTMLTextAreaElement) => {
		const current = key === 'title' ? shown?.title ?? '' : shown?.secondLine ?? '';
		if (!dirty.has(box)) {
			return;
		}
		dirty.delete(box);
		if (box.value.trim() === current.trim()) {
			return;
		}
		if (!input.onNodeTextChange) {
			status.textContent = 'Not saved: open this node again from its workflow canvas.';
			return;
		}
		input.onNodeTextChange({ [key]: box.value });
		fill(input.nodeText, false);
		showSaved();
	};
	const wire = (key: keyof INodeTextPatch, box: HTMLTextAreaElement) => {
		box.addEventListener('keydown', e => {
			if (e.isComposing || e.keyCode === 229) {
				return;
			}
			if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				commit(key, box);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				box.value = key === 'title' ? shown?.title ?? '' : shown?.secondLine ?? '';
				dirty.delete(box);
			}
		});
		box.addEventListener('input', () => dirty.add(box));
		box.addEventListener('blur', () => commit(key, box));
	};
	wire('title', titleBox);
	wire('secondLine', secondBox);

	store.add(input.onDidChangeNodeText(text => {
		fill(text, false);
		onNameChange(nodePanelName(text));
	}));
	store.add(toDisposable(() => section.remove()));
	return store;
}
