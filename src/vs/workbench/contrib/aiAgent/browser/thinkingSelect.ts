/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, reset } from '../../../../base/browser/dom.js';
import { markAsSingleton } from '../../../../base/common/lifecycle.js';
import { isThinkingKnown, thinkingApiOf, thinkingHint, thinkingHints } from '../common/agentEffort.js';
import { CARD_MODES, CardEffort, cardEffortLabel, CardMode, isCardMode, ONE_AI_MODE, parseCardEffort, strengthOf, THINKING_STRENGTHS, ThinkingStrength, THOROUGH } from '../common/thinkingLevels.js';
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
	/** CI-292: the card also has the modes (AI Agent), for every model: they are ways of working. */
	readonly modes?: boolean;
	set(value: ThinkingStrength | CardMode): void;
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

const MODE_HINTS: Readonly<Record<CardMode, string>> = {
	[THOROUGH]: 'Splits the work into tasks, checks each one and the whole at the end. Slow, can take hours.',
	[ONE_AI_MODE]: 'One AI does the whole job, and another AI tries the result once at the end. New, for trying it out.'
};

export function bindThinkingSelect(select: HTMLSelectElement, hint: HTMLElement, host: IThinkingSelectHost): IThinkingSelect {
	const refresh = () => {
		const target = host.target();
		const api = thinkingApiOf(target?.providerId, host.withTools);
		const read = parseCardEffort(host.value()) ?? 'default';
		const saved: CardEffort = host.modes ? read : strengthOf(read);
		const known = isThinkingKnown(target, api);
		const shownNow: CardEffort = known || isCardMode(saved) ? saved : 'default';
		// "Model default" is only there while it is the value of an older card, or for a model that is not known
		reset(select,
			...(shownNow === 'default' || !known ? [$('option', { value: 'default' }, cardEffortLabel('default'))] : []),
			...(known ? THINKING_STRENGTHS.map(s => $('option', { value: s, title: thinkingHint(target, s, api) ?? '' }, cardEffortLabel(s))) : []),
			...(host.modes ? CARD_MODES.map(m => $('option', { value: m, title: MODE_HINTS[m] }, cardEffortLabel(m))) : []));
		const usable = known || !!host.modes;
		select.value = shownNow;
		select.disabled = !usable || !!host.readOnly;
		select.setAttribute('data-thinking-known', String(known));
		select.style.cursor = select.disabled ? 'default' : 'pointer';
		select.style.opacity = usable ? '' : '0.5';
		select.title = known ? thinkingHints(target, api) ?? '' : '';
		hint.textContent = isCardMode(shownNow) ? MODE_HINTS[shownNow] : !known ? '' : shownNow === 'default' ? 'The model decides how long it thinks.' : thinkingHint(target, shownNow, api) ?? '';
		hint.style.display = hint.textContent ? '' : 'none';
	};
	select.onchange = () => {
		// (a model whose levels are not known has only "Model default" beside the modes: the usual strength is stored for it)
		const value = select.value === 'default' && isCardMode(parseCardEffort(host.value()) ?? 'default') ? 'medium' : parseCardEffort(select.value);
		if (value && value !== 'default' && !host.readOnly) {
			host.set(value);
			refresh();
		}
	};
	refresh();
	refreshWhenLevelsChange(select, refresh);
	return { refresh };
}
