/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';

/**
 * UI-135: one look for every canvas toolbox button that switches something on or off (Run Folders, Logs). On: an
 * accent border, a tinted background and a small check badge on the corner; off: the normal look. The state is also
 * in aria-pressed, data-toggle-state and the tooltip ("<Name>: On" plus one plain line). Call it again whenever the
 * state changes: the button updates in place.
 */

export interface IToolboxToggleState {
	readonly on: boolean;
	/** The first tooltip line, e.g. "Run folders: On". */
	readonly title: string;
	/** One plain line on what that means. */
	readonly detail: string;
}

/** Buttons that already have their corner badge. */
const toggleBadges = new WeakSet<HTMLElement>();

export function setToolboxToggleState(btn: HTMLElement, state: IToolboxToggleState): void {
	btn.classList.add('wf-toolbox-toggle');
	btn.classList.toggle('is-on', state.on);
	btn.setAttribute('role', 'button');
	btn.setAttribute('aria-pressed', String(state.on));
	btn.setAttribute('data-toggle-state', state.on ? 'on' : 'off');
	btn.setAttribute('aria-label', `${state.title}. ${state.detail}`);
	// read by the toolbox's instant tooltip each time it shows, so an open tooltip text follows the state too
	btn.dataset.tipTitle = state.title;
	btn.dataset.tipDetail = state.detail;
	if (!toggleBadges.has(btn)) {
		toggleBadges.add(btn);
		append(btn, $('span.wf-toolbox-toggle-badge' + ThemeIcon.asCSSSelector(Codicon.check), { 'aria-hidden': 'true' }));
	}
}
