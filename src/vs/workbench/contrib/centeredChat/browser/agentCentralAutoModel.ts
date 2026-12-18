/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { AUTO_MODEL_HELP, AUTO_MODEL_LABEL, IModelPickContext, routingNoOpReason, routingStatusLine } from '../../aiAgent/common/modelRouting.js';

/*
 * CI-193 (ANYAG-0849): the switch "Choose the model automatically by task" in Agent Central's model area: a row at the
 * bottom of the model list (the switch, its help and one line on which model does what now) and a small "Auto" mark on
 * the model button (in the place of its icon) while it is on and there is a Fast model to route to. The switch is the app-wide one (the same as in
 * Settings > AI LLM Providers).
 */

export interface IAutoModelControlHost {
	isOn(): boolean;
	setOn(on: boolean): void;
	/** The key and model Agent Central uses now (undefined: no model is set up). */
	context(): Promise<IModelPickContext | undefined>;
}

export interface IAutoModelControl {
	/** Reads the switch and the model again (call when the model, the key or the switch changed, and when the list opens). */
	refresh(): Promise<void>;
}

export function createAutoModelControl(dropdown: HTMLElement, pickerButton: HTMLElement, host: IAutoModelControlHost): IAutoModelControl {
	const mark = $('span.centered-chat-auto-model-mark', { title: AUTO_MODEL_LABEL }, 'Auto');
	// in the place of the button's model icon (so the model name keeps its room)
	pickerButton.insertBefore(mark, pickerButton.firstElementChild);
	mark.style.display = 'none';

	const box = append(dropdown, $('.centered-chat-auto-model'));
	const row = append(box, $('label.centered-chat-auto-model-row', { title: AUTO_MODEL_HELP }));
	const check = append(row, $<HTMLInputElement>('input.centered-chat-auto-model-check', { type: 'checkbox', 'aria-label': AUTO_MODEL_LABEL }));
	append(row, $('span.centered-chat-auto-model-label', undefined, AUTO_MODEL_LABEL));
	const status = append(box, $('.centered-chat-auto-model-status'));
	// a click in the row must not close the list or pick a model
	box.onmousedown = e => e.stopPropagation();
	box.onclick = e => e.stopPropagation();

	const refresh = async () => {
		const on = host.isOn();
		check.checked = on;
		let ctx: IModelPickContext | undefined;
		try {
			ctx = await host.context();
		} catch {
			ctx = undefined;
		}
		const active = !!ctx && !routingNoOpReason(ctx);
		status.textContent = ctx ? routingStatusLine(ctx) : (on ? 'Pick a model first.' : AUTO_MODEL_HELP);
		status.dataset.fastModel = ctx?.tiers.fast ?? '';
		status.dataset.active = String(active);
		mark.style.display = active ? '' : 'none';
		pickerButton.classList.toggle('auto-model', active);
		mark.title = ctx ? `${AUTO_MODEL_LABEL}: ${routingStatusLine(ctx)}` : AUTO_MODEL_LABEL;
	};
	check.onchange = () => {
		host.setOn(check.checked);
		void refresh();
	};
	void refresh();
	return { refresh };
}
