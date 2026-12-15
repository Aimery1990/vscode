/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { DELETED_COMPONENT_NOTICE, marketInstalledState, OPEN_IN_MARKET_LABEL } from '../common/marketInstalled.js';

/** CSS class of the line (template designer, ticket page, workflow node cards). */
export const DELETED_COMPONENT_NOTICE_CLASS = 'anyag-deleted-component';

/**
 * UI-153: the one small line a card shows when its component was deleted from the Market: the card still opens and
 * runs; "Open in Market" shows the component, where Get brings it back. Returns undefined when the component is
 * installed (or unknown). The line removes itself once the component is installed again.
 */
export function renderDeletedComponentNotice(type: string | undefined, openInMarket: (type: string) => void): HTMLElement | undefined {
	if (!type || marketInstalledState.isComponentInstalled(type)) {
		return undefined;
	}
	const line = $(`div.${DELETED_COMPONENT_NOTICE_CLASS}`, {
		role: 'note',
		'data-component-type': type,
		style: 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; line-height: 1.45; color: var(--vscode-descriptionForeground); padding: 2px 0;'
	});
	append(line, $(ThemeIcon.asCSSSelector(Codicon.info), { style: 'flex: none; font-size: 13px;' }));
	append(line, $('span.anyag-deleted-component-text', { style: 'flex: 1 1 220px; min-width: 0;' })).textContent = DELETED_COMPONENT_NOTICE;
	const button = append(line, $<HTMLButtonElement>('button.anyag-deleted-component-open', {
		type: 'button',
		title: 'Show this component in the Market (Get brings it back)',
		style: 'flex: none; font: inherit; font-size: 11.5px; padding: 1px 8px; border-radius: 4px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent);'
	}));
	button.textContent = OPEN_IN_MARKET_LABEL;
	button.addEventListener('click', e => {
		e.preventDefault();
		e.stopPropagation();
		openInMarket(type);
	});
	button.addEventListener('mousedown', e => e.stopPropagation());
	const listener = marketInstalledState.onDidChange(() => {
		if (!line.isConnected && line.dataset.shown === 'true') {
			listener.dispose();
			return;
		}
		line.style.display = marketInstalledState.isComponentInstalled(type) ? 'none' : 'flex';
	});
	line.dataset.shown = 'true';
	return line;
}
