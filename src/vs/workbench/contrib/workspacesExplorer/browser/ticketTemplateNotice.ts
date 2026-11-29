/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { IRemovedValue, versionLabel } from '../../customModules/common/templateSnapshot.js';

/*
 * CI-83: the read-only "Removed components (n)" list of archived values. CI-84: the "Template updated" banner is gone;
 * a ticket on an older template version only shows a quiet hint.
 */

/**
 * CI-84: the quiet hint of a ticket on an older template version (no banner): a small "v4 available" pill; its tooltip
 * says `A newer template version is available (v4). This ticket uses v3.`; clicking it changes the ticket's version.
 */
export function buildTemplateVersionHint(label: string, tooltip: string, onClick: () => void): HTMLElement {
	const hint = $<HTMLButtonElement>('button.ticket-template-version-hint', {
		type: 'button',
		title: tooltip,
		'aria-label': tooltip,
		style: 'display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px; font-size: 11px; border-radius: 10px; cursor: pointer; background: transparent; color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15)); opacity: 0.85;'
	},
		$('span', { style: 'width: 6px; height: 6px; border-radius: 50%; background: #38bdf8; display: inline-block;' }),
		$('span', undefined, label)
	);
	hint.onclick = e => { e.preventDefault(); onClick(); };
	return hint;
}

/** CI-85: "Change Template Version": move the ticket to any version of its template. */
export function buildChangeTemplateVersionButton(ticketVersion: number | undefined, onClick: () => void): HTMLElement {
	const btn = $<HTMLButtonElement>('button.ticket-change-template-version-btn', {
		type: 'button',
		title: `This ticket uses template ${versionLabel(ticketVersion)}. Move it to another version (upgrade or downgrade), component by component.`,
		style: 'padding: 1px 8px; font-size: 11px; border-radius: 10px; cursor: pointer; background: transparent; color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.15));'
	}, 'Change Template Version');
	btn.onclick = e => { e.preventDefault(); onClick(); };
	return btn;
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
