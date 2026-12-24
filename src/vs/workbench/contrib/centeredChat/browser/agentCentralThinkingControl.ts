/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { AGENT_CENTRAL_THINKING_LEVELS, AgentCentralThinking, THINKING_CONTROL_LABEL, THINKING_LABELS, THINKING_TOOLTIPS } from '../common/agentCentralThinking.js';

/*
 * UI-196 (ANYAG-0943): the "Thinking" control next to Agent Central's model picker. It has the model picker's look (the
 * same chip and the same list), three levels with their tooltips, and the chat's level checked.
 */

export interface IThinkingControlHost {
	/** The level of the chat on screen. */
	get(): AgentCentralThinking;
	/** The user chose `level` for the chat on screen. */
	set(level: AgentCentralThinking): void;
	/** CI-273: the model's own level that `level` uses, e.g. `Deep uses this model's "xhigh".` (undefined: nothing to say). */
	hint?(level: AgentCentralThinking): string | undefined;
}

export interface IThinkingControl extends IDisposable {
	readonly element: HTMLElement;
	/** Shows the level of the chat on screen again (call after the chat changed). */
	refresh(): void;
	close(): void;
}

export function createThinkingControl(parent: HTMLElement, host: IThinkingControlHost): IThinkingControl {
	const store = new DisposableStore();
	const wrapper = append(parent, $('.agent-central-thinking-wrapper'));
	const button = append(wrapper, $<HTMLButtonElement>('button.centered-chat-model-picker-btn.agent-central-thinking-btn', { type: 'button', 'aria-haspopup': 'listbox' }));
	append(button, $('span.codicon.codicon-lightbulb'));
	const label = append(button, $('span.centered-chat-model-picker-label.agent-central-thinking-label'));
	append(button, $('span.codicon.codicon-chevron-down'));

	const list = append(wrapper, $('.centered-chat-model-dropdown.agent-central-thinking-dropdown', { role: 'listbox', 'aria-label': THINKING_CONTROL_LABEL }));
	list.style.display = 'none';
	const items = append(list, $('.centered-chat-model-list-container'));
	let open = false;

	const helpOf = (l: AgentCentralThinking) => [THINKING_TOOLTIPS[l], host.hint?.(l)].filter(t => !!t).join(' ');
	const render = () => {
		const level = host.get();
		// UI-201: "Thinking: " is its own part (a narrow side bar shows only the level; the name is in the tooltip)
		label.textContent = '';
		append(label, $('span.agent-central-thinking-name', undefined, `${THINKING_CONTROL_LABEL}: `));
		label.appendChild(document.createTextNode(THINKING_LABELS[level]));
		button.setAttribute('aria-label', `${THINKING_CONTROL_LABEL}: ${THINKING_LABELS[level]}`);
		button.title = `${THINKING_CONTROL_LABEL}: ${THINKING_LABELS[level]}. ${helpOf(level)}`;
		button.setAttribute('data-level', level);
		items.textContent = '';
		for (const l of AGENT_CENTRAL_THINKING_LEVELS) {
			const item = append(items, $('.centered-chat-model-item.agent-central-thinking-item', { role: 'option', title: helpOf(l), 'data-level': l, 'aria-selected': String(l === level) }));
			if (l === level) {
				item.classList.add('is-active');
			}
			const text = append(item, $('.agent-central-thinking-item-text'));
			append(text, $('.centered-chat-model-name')).textContent = THINKING_LABELS[l];
			append(text, $('.agent-central-thinking-item-help')).textContent = helpOf(l);
			if (l === level) {
				append(item, $('span.codicon.codicon-check.centered-chat-model-check', { 'aria-hidden': 'true' }));
			}
		}
	};
	const close = () => {
		open = false;
		list.style.display = 'none';
		button.setAttribute('aria-expanded', 'false');
	};
	store.add(addDisposableListener(button, 'click', e => {
		e.stopPropagation();
		if (open) {
			close();
			return;
		}
		render();
		open = true;
		list.style.display = 'flex';
		button.setAttribute('aria-expanded', 'true');
	}));
	store.add(addDisposableListener(items, 'click', e => {
		e.stopPropagation();
		const item = (e.target as HTMLElement).closest('.agent-central-thinking-item');
		const level = item?.getAttribute('data-level');
		if (level && (AGENT_CENTRAL_THINKING_LEVELS as readonly string[]).includes(level)) {
			host.set(level as AgentCentralThinking);
			close();
			render();
		}
	}));
	store.add(addDisposableListener(wrapper.ownerDocument, 'click', e => {
		if (open && !wrapper.contains(e.target as Node)) {
			close();
		}
	}));
	store.add(addDisposableListener(wrapper, 'keydown', (e: KeyboardEvent) => {
		if (e.key === 'Escape' && open) {
			e.stopPropagation();
			close();
			button.focus();
		}
	}));
	render();
	return {
		element: wrapper,
		refresh: render,
		close,
		dispose: () => store.dispose()
	};
}
