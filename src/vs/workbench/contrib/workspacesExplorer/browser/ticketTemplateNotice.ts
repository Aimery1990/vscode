/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IRemovedValue, templateChangedMessage } from '../../customModules/common/templateSnapshot.js';

/*
 * CI-83: the "Template updated" notice of a ticket page (no modal, no textual diff) and the read-only
 * "Removed components (n)" list of archived values.
 */

export interface ITemplateNoticeActions {
	readonly onPreview: () => void;
	readonly onUpdate: () => void;
	readonly onIgnore: () => void;
}

const BUTTON_STYLE = 'display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; font-size: 12px; border-radius: 5px; cursor: pointer;';
const SECONDARY = `${BUTTON_STYLE} background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.18));`;

function button(cls: string, label: string, title: string, style: string, run: () => void): HTMLButtonElement {
	const btn = $<HTMLButtonElement>(`button.${cls}`, { type: 'button', style, title }, label);
	btn.onclick = e => { e.preventDefault(); run(); };
	return btn;
}

/** `Template "<name>" has been updated.` with "Preview new template", "Update to latest template" and "Ignore". */
export function buildTemplateChangedNotice(templateName: string, actions: ITemplateNoticeActions): HTMLElement {
	return $('div.section-card.ticket-template-notice', {
		role: 'status',
		style: 'border: 1px solid rgba(251, 191, 36, 0.55); background: rgba(251, 191, 36, 0.08); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;'
	},
		$('div', { style: 'display: flex; align-items: center; gap: 8px; font-weight: 600;' },
			$(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`, { style: 'color: var(--vscode-editorWarning-foreground, #fbbf24);' }),
			$('span.ticket-template-notice-message', undefined, templateChangedMessage(templateName))
		),
		$('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap;' },
			button('ticket-template-preview-btn', 'Preview new template', 'Open the new template beside this ticket, component by component', SECONDARY, actions.onPreview),
			button('ticket-template-update-btn', 'Update to latest template', 'Confirm the changed components one at a time; nothing is written until the end',
				`${BUTTON_STYLE} background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 1px solid transparent;`, actions.onUpdate),
			button('ticket-template-ignore-btn', 'Ignore', 'Hide this notice until the template changes again', SECONDARY, actions.onIgnore)
		)
	);
}

function preview(value: string): string {
	const v = value.trim();
	return v.length > 300 ? `${v.slice(0, 300)}…` : v;
}

/** "Removed components (n)": values archived by template updates, read-only (not cards, not run). */
export function buildRemovedComponentsDisclosure(entries: readonly IRemovedValue[]): HTMLElement {
	return $('details.section-card.ticket-removed-components', { style: 'font-size: 12px;' },
		$('summary', { style: 'cursor: pointer; opacity: 0.8;' }, `Removed components (${entries.length})`),
		$('div', { style: 'opacity: 0.7; margin: 6px 0;' }, 'Values of components removed from the template. They are not shown as cards and not used in runs.'),
		$('ul', { style: 'margin: 0; padding-left: 22px; line-height: 1.6;' },
			...entries.map(e => $('li', undefined,
				$('strong', undefined, e.label),
				e.type ? ` (${e.type})` : '',
				': ',
				$('span', { style: 'font-family: var(--monaco-monospace-font); word-break: break-all;' }, preview(e.value) || '(empty)'),
				$('span', { style: 'opacity: 0.6;' }, `  · removed ${e.removedAt.slice(0, 10)}`)
			))
		)
	);
}
