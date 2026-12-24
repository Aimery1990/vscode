/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, reset } from '../../../../base/browser/dom.js';
import { markAsSingleton } from '../../../../base/common/lifecycle.js';
import { isThinkingKnown, thinkingApiOf, thinkingHint, thinkingHints } from '../common/agentEffort.js';
import { parseThinkingStrength, THINKING_STRENGTH_LABELS, THINKING_STRENGTHS, ThinkingStrength } from '../common/thinkingLevels.js';
import { IThinkingTarget, thinkingMemory } from '../common/thinkingMemory.js';

/*
 * CI-273: the options, value and tooltip of a card's "Thinking strength" select, the same on the AI Agent card and the
 * AI Prompt card, on a ticket, in a workflow node and in the designer. A model whose levels are not known: the select is
 * greyed out and shows "Model default"; the saved strength stays saved and is shown again for a known model.
 */

export interface IThinkingSelectHost {
	/** The saved strength (`default`, or undefined on an older card: "Model default"). */
	value(): string | undefined;
	/** The model that runs; undefined: none. */
	target(): IThinkingTarget | undefined;
	/** The card sends tools with the request (AI Agent). */
	readonly withTools: boolean;
	readonly readOnly?: boolean;
	set(value: ThinkingStrength): void;
}

export interface IThinkingSelect {
	/** Shows the saved strength for the model that is picked now. */
	refresh(): void;
}

/** The selects on the screen (weak: a page drawn again leaves its old select to the garbage collector). */
const shown = new Set<WeakRef<HTMLSelectElement>>();
const refreshOf = new WeakMap<HTMLSelectElement, () => void>();
let listening = false;

function refreshWhenLevelsChange(select: HTMLSelectElement, refresh: () => void): void {
	if (!listening) {
		listening = true;
		markAsSingleton(thinkingMemory.onDidChange(() => {
			for (const ref of [...shown]) {
				const one = ref.deref();
				if (one) {
					refreshOf.get(one)?.();
				} else {
					shown.delete(ref);
				}
			}
		}));
	}
	refreshOf.set(select, refresh);
	shown.add(new WeakRef(select));
}

export function bindThinkingSelect(select: HTMLSelectElement, hint: HTMLElement, host: IThinkingSelectHost): IThinkingSelect {
	const refresh = () => {
		const target = host.target();
		const api = thinkingApiOf(target?.providerId, host.withTools);
		const saved = parseThinkingStrength(host.value()) ?? 'default';
		const known = isThinkingKnown(target, api);
		const strength = known ? saved : 'default';
		// "Model default" is only there while it is the value of an older card, or for a model that is not known
		reset(select,
			...(strength === 'default' ? [$('option', { value: 'default' }, THINKING_STRENGTH_LABELS.default)] : []),
			...(known ? THINKING_STRENGTHS.map(s => $('option', { value: s, title: thinkingHint(target, s, api) ?? '' }, THINKING_STRENGTH_LABELS[s])) : []));
		select.value = strength;
		select.disabled = !known || !!host.readOnly;
		select.setAttribute('data-thinking-known', String(known));
		select.style.cursor = select.disabled ? 'default' : 'pointer';
		select.style.opacity = known ? '' : '0.5';
		select.title = known ? thinkingHints(target, api) ?? '' : '';
		hint.textContent = !known ? '' : strength === 'default' ? 'The model decides how long it thinks.' : thinkingHint(target, strength, api) ?? '';
		hint.style.display = known ? '' : 'none';
	};
	select.onchange = () => {
		const value = parseThinkingStrength(select.value);
		if (value && value !== 'default' && !host.readOnly) {
			host.set(value);
			refresh();
		}
	};
	refresh();
	refreshWhenLevelsChange(select, refresh);
	return { refresh };
}
