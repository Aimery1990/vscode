/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { filterModelPickerItems, IModelPickerItem, moveModelPickerIndex } from '../common/modelPickerFilter.js';

/*
 * UI-172: the model picker of a settings form (AI Agent card settings in the template designer and on the ticket page).
 * A button showing the chosen model; opened, it lists EVERY model of the chosen credential (the current one marked), a
 * filter box on top (typing narrows the list; a name that is not in the list can still be used), arrow keys / Enter /
 * Escape. The list scrolls and opens below or above the button, whichever has room, so it never runs off the window.
 * (The earlier `<input list>` showed only the models matching the text already in the box, i.e. only the current one.)
 * Same look as the other component selects (acc-select) and the AI Prompt card's model dropdown.
 */

export interface IModelPickerFieldState {
	readonly models: readonly string[];
	readonly value: string | undefined;
	/** Shown when no model is chosen. */
	readonly placeholder: string;
	readonly disabled: boolean;
}

export interface IModelPickerField {
	readonly element: HTMLElement;
	update(state: IModelPickerFieldState): void;
	/** Opens the list (tests / keyboard). */
	open(): void;
	close(): void;
}

const ITEM_SELECTED = 'background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground);';
const ITEM_ACTIVE = 'background: var(--vscode-list-hoverBackground); outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px;';

export function createModelPickerField(parent: HTMLElement, options: { readonly className?: string; readonly ariaLabel: string; onPick(model: string): void; /** The model that is already chosen was picked again. */ onPickSame?(): void }): IModelPickerField {
	let state: IModelPickerFieldState = { models: [], value: undefined, placeholder: '', disabled: true };
	let items: IModelPickerItem[] = [];
	let active = -1;
	let isOpen = false;

	const wrapper = append(parent, $(`div.anyagent-model-picker${options.className ? '.' + options.className : ''}`, { style: 'position: relative; flex: 1 1 180px; min-width: 0; display: flex;' }));
	const button = append(wrapper, $('button.acc-select.anyagent-model-picker-btn', { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': options.ariaLabel, style: 'width: 100%;' })) as HTMLButtonElement;
	const label = append(button, $('span.anyagent-model-picker-value', { style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; font-family: var(--monaco-monospace-font, var(--vscode-editor-font-family, monospace));' }));
	append(button, $(`span${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true', style: 'font-size: 14px; opacity: 0.8; flex-shrink: 0;' }));

	const dropdown = append(wrapper, $('div.anyagent-model-picker-dropdown', {
		style: 'display: none; position: absolute; left: 0; right: 0; z-index: 1200; flex-direction: column; gap: 4px; padding: 6px; box-sizing: border-box; border-radius: 6px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-focusBorder)); box-shadow: 0 6px 20px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.35));'
	}));
	const searchRow = append(dropdown, $('div', { style: 'display: flex; align-items: center; gap: 6px; padding: 0 4px 4px; border-bottom: 1px solid var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.25));' }));
	append(searchRow, $(`span${ThemeIcon.asCSSSelector(Codicon.search)}`, { 'aria-hidden': 'true', style: 'font-size: 12px; opacity: 0.6;' }));
	const search = append(searchRow, $('input.anyagent-model-picker-search-input', { type: 'text', spellcheck: 'false', placeholder: 'Filter or type a model ID', 'aria-label': 'Filter the models or type a model ID', style: 'flex: 1; min-width: 0; background: transparent; border: none; outline: none; color: inherit; font-size: 12px; padding: 4px 2px;' })) as HTMLInputElement;
	const count = append(searchRow, $('span.anyagent-model-picker-count', { style: 'font-size: 11px; opacity: 0.7; white-space: nowrap;' }));
	const list = append(dropdown, $('div.anyagent-model-picker-list', { role: 'listbox', 'aria-label': options.ariaLabel, style: 'overflow-y: auto; display: flex; flex-direction: column; gap: 1px;' }));

	const render = () => {
		clearNode(list);
		items = filterModelPickerItems(state.models, search.value, state.value);
		const total = new Set(state.models).size;
		count.textContent = search.value.trim() ? `${items.filter(i => !i.custom).length} of ${total}` : `${total} model${total === 1 ? '' : 's'}`;
		if (items.length === 0) {
			append(list, $('div.anyagent-model-picker-empty', { style: 'padding: 6px 8px; font-size: 12px; opacity: 0.7;' }, 'This credential has no model list. Type a model ID.'));
		}
		items.forEach((item, i) => {
			const row = append(list, $('div.anyagent-model-picker-item', {
				role: 'option', 'data-model': item.id, 'aria-selected': item.current ? 'true' : 'false',
				style: `padding: 5px 8px; font-size: 12px; border-radius: 4px; cursor: pointer; display: flex; align-items: center; gap: 6px; min-width: 0; ${item.current ? ITEM_SELECTED : ''} ${i === active ? ITEM_ACTIVE : ''}`
			}));
			append(row, $(`span${ThemeIcon.asCSSSelector(item.current ? Codicon.check : item.custom ? Codicon.edit : Codicon.blank)}`, { 'aria-hidden': 'true', style: 'font-size: 12px; flex-shrink: 0;' }));
			append(row, $('span', { style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--monaco-monospace-font, var(--vscode-editor-font-family, monospace));' }, item.custom ? `Use "${item.id}"` : item.id));
			if (item.custom) {
				append(row, $('span', { style: 'font-size: 11px; opacity: 0.7; white-space: nowrap;' }, 'not in the list'));
			}
			row.onmousedown = e => { e.preventDefault(); pick(item.id); };
			row.onmousemove = () => { if (active !== i) { active = i; render(); } };
		});
		(list.children[active] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
	};

	/** Below the button when there is room, else above; the list scrolls inside the room there is. */
	const place = () => {
		const win = getWindow(wrapper);
		const rect = button.getBoundingClientRect();
		const below = win.innerHeight - rect.bottom - 12;
		const above = rect.top - 12;
		const up = below < 220 && above > below;
		dropdown.style.top = up ? '' : 'calc(100% + 4px)';
		dropdown.style.bottom = up ? 'calc(100% + 4px)' : '';
		list.style.maxHeight = `${Math.max(96, Math.min(320, (up ? above : below) - 48))}px`;
	};

	const onOutside = (e: MouseEvent) => {
		if (!wrapper.contains(e.target as Node)) {
			close();
		}
	};

	function open(): void {
		if (isOpen || state.disabled) {
			return;
		}
		isOpen = true;
		search.value = '';
		items = filterModelPickerItems(state.models, '', state.value);
		active = items.findIndex(i => i.current);
		dropdown.style.display = 'flex';
		button.setAttribute('aria-expanded', 'true');
		place();
		render();
		getWindow(wrapper).document.addEventListener('mousedown', onOutside, true);
		search.focus();
	}

	function close(): void {
		if (!isOpen) {
			return;
		}
		isOpen = false;
		dropdown.style.display = 'none';
		button.setAttribute('aria-expanded', 'false');
		getWindow(wrapper).document.removeEventListener('mousedown', onOutside, true);
	}

	function pick(model: string): void {
		const value = model.trim();
		close();
		button.focus();
		if (value && value !== state.value) {
			state = { ...state, value };
			showValue();
			options.onPick(value);
		} else if (value) {
			options.onPickSame?.();
		}
	}

	const showValue = () => {
		label.textContent = state.value || state.placeholder;
		label.style.opacity = state.value ? '1' : '0.65';
		button.title = state.value ? `Model: ${state.value}` : state.placeholder;
	};

	button.onclick = e => { e.preventDefault(); if (isOpen) { close(); } else { open(); } };
	button.onkeydown = e => {
		if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			open();
		}
	};
	search.oninput = () => {
		items = filterModelPickerItems(state.models, search.value, state.value);
		// typed text: the first item (the exact typed name, or the first match) is the one Enter takes
		active = items.length ? 0 : -1;
		render();
	};
	search.onkeydown = e => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			active = moveModelPickerIndex(active, e.key === 'ArrowDown' ? 1 : -1, items.length);
			render();
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const item = items[active] ?? items[0];
			if (item) {
				pick(item.id);
			} else if (search.value.trim()) {
				pick(search.value);
			}
		} else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
			button.focus();
		} else if (e.key === 'Tab') {
			close();
		}
	};

	return {
		element: wrapper,
		update(next: IModelPickerFieldState): void {
			state = next;
			button.disabled = next.disabled;
			showValue();
			if (isOpen) {
				if (next.disabled) {
					close();
				} else {
					render();
				}
			}
		},
		open,
		close
	};
}

/** A suggestion of {@link attachInputSuggestions}. */
export interface IInputSuggestion {
	readonly value: string;
	/** Shown after the value, dimmed (e.g. where it comes from). */
	readonly detail?: string;
}

/**
 * UI-172: suggestions under a free-text input (replaces `<input list>`, which only shows the entries matching the text
 * already in the box). Focused, the input shows EVERY suggestion (the current value marked); typing narrows them; arrow
 * keys / Enter take one (the input's `change` event fires as if typed); anything else typed stays allowed. Returns a
 * function that removes the listeners and the list.
 */
export function attachInputSuggestions(input: HTMLInputElement, getSuggestions: () => readonly IInputSuggestion[]): () => void {
	const host = input.parentElement!;
	if (getWindow(host).getComputedStyle(host).position === 'static') {
		host.style.position = 'relative';
	}
	const dropdown = append(host, $('div.anyagent-input-suggestions-dropdown', {
		role: 'listbox',
		style: 'display: none; position: absolute; left: 0; right: 0; z-index: 1200; overflow-y: auto; padding: 4px; box-sizing: border-box; border-radius: 6px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-focusBorder)); box-shadow: 0 6px 20px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.35));'
	}));
	let items: { id: string; current?: boolean; detail?: string }[] = [];
	let active = -1;
	let typed = false;
	const render = () => {
		const all = getSuggestions();
		const details = new Map(all.map(s => [s.value, s.detail]));
		// not typed yet (just focused): everything, the current value marked; typed: the matches
		items = filterModelPickerItems(all.map(s => s.value), typed ? input.value : '', input.value)
			.filter(i => !i.custom && details.has(i.id))
			.map(i => ({ ...i, detail: details.get(i.id) }));
		clearNode(dropdown);
		if (!items.length) {
			dropdown.style.display = 'none';
			return;
		}
		const win = getWindow(host);
		const rect = input.getBoundingClientRect();
		const below = win.innerHeight - rect.bottom - 12;
		const above = rect.top - 12;
		const up = below < 180 && above > below;
		dropdown.style.top = up ? '' : 'calc(100% + 2px)';
		dropdown.style.bottom = up ? 'calc(100% + 2px)' : '';
		dropdown.style.maxHeight = `${Math.max(80, Math.min(260, up ? above : below))}px`;
		dropdown.style.display = 'block';
		items.forEach((item, i) => {
			const row = append(dropdown, $('div.anyagent-input-suggestion', {
				role: 'option', 'data-value': item.id, 'aria-selected': item.current ? 'true' : 'false',
				style: `padding: 4px 8px; font-size: 12px; border-radius: 4px; cursor: pointer; display: flex; gap: 8px; min-width: 0; ${item.current ? ITEM_SELECTED : ''} ${i === active ? ITEM_ACTIVE : ''}`
			}));
			append(row, $('span', { style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, item.id));
			if (item.detail) {
				append(row, $('span', { style: 'opacity: 0.65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, item.detail));
			}
			row.onmousedown = e => { e.preventDefault(); take(item.id); };
		});
		(dropdown.children[active] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
	};
	const close = () => { dropdown.style.display = 'none'; active = -1; typed = false; };
	const take = (value: string) => {
		close();
		if (input.value !== value) {
			input.value = value;
			input.dispatchEvent(new Event('change'));
		}
	};
	const onFocus = () => { typed = false; active = -1; render(); };
	const onInput = () => { typed = true; active = -1; render(); };
	const onBlur = () => close();
	const onKey = (e: KeyboardEvent) => {
		if (dropdown.style.display === 'none') {
			if (e.key === 'ArrowDown') { e.preventDefault(); render(); }
			return;
		}
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			active = moveModelPickerIndex(active, e.key === 'ArrowDown' ? 1 : -1, items.length);
			render();
		} else if (e.key === 'Enter' && active >= 0 && items[active]) {
			e.preventDefault();
			take(items[active].id);
		} else if (e.key === 'Escape') {
			e.stopPropagation();
			close();
		}
	};
	input.addEventListener('focus', onFocus);
	input.addEventListener('input', onInput);
	input.addEventListener('blur', onBlur);
	input.addEventListener('keydown', onKey);
	return () => {
		input.removeEventListener('focus', onFocus);
		input.removeEventListener('input', onInput);
		input.removeEventListener('blur', onBlur);
		input.removeEventListener('keydown', onKey);
		dropdown.remove();
	};
}
