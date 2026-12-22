/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { accSelectWrap } from '../../customModules/browser/componentCardStyles.js';
import { BUILD_WORKFLOWS_BY_SETTING, buildWorkflowsBy } from '../../centeredChat/common/agentCentralBuildMode.js';

/*
 * CI-219 (ANYAG-0933): Settings > Agent Customizations > Building Workflows: "Build workflows by" Canvas edits (default)
 * or Code (the AI writes the whole flow as code and AnyAgent turns it into the canvas).
 */

const CHOICES: readonly { readonly value: 'canvas' | 'code'; readonly label: string }[] = [
	{ value: 'canvas', label: 'Canvas edits' },
	{ value: 'code', label: 'Code' }
];

export function renderWorkflowBuildModeSection(page: HTMLElement, configuration: IConfigurationService, notifications: INotificationService, store: DisposableStore): void {
	const sec = append(page, $('section.aas-section.aas-build-mode-section'));
	append(sec, $('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, 'Building Workflows')));
	const card = append(sec, $('div.aas-card.aas-build-mode-card'));
	const row = append(card, $('div.aas-row'));
	const text = append(row, $('div.aas-row-main'));
	append(text, $('div.aas-name.aas-name-sm', undefined, 'Build workflows by'));
	const desc = append(text, $('div.aas-desc'));
	const select = $<HTMLSelectElement>('select.aas-build-mode-select', { 'aria-label': 'Build workflows by' });
	for (const c of CHOICES) {
		const opt = append(select, $<HTMLOptionElement>('option'));
		opt.value = c.value;
		opt.textContent = c.label;
	}
	const show = () => {
		const mode = buildWorkflowsBy(configuration.getValue(BUILD_WORKFLOWS_BY_SETTING));
		select.value = mode;
		desc.textContent = mode === 'code'
			? 'Agent Central writes the whole workflow as short code (steps, cards, if / else) and saves it in one step; AnyAgent draws the canvas from it.'
			: 'Agent Central builds a workflow by editing the canvas: nodes, links and cards, a few at a time.';
	};
	show();
	select.onchange = async () => {
		const value = buildWorkflowsBy(select.value);
		await configuration.updateValue(BUILD_WORKFLOWS_BY_SETTING, value, ConfigurationTarget.APPLICATION);
		show();
		notifications.status(`Agent Central now builds workflows by ${value === 'code' ? 'code' : 'canvas edits'}.`, { hideAfter: 3000 });
	};
	store.add({ dispose: () => { select.onchange = null; } });
	append(row, $('div.aas-control', undefined, accSelectWrap(select)));
}
