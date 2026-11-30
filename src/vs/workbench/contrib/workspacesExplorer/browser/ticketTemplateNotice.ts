/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IRemovedValue, versionLabel } from '../../customModules/common/templateSnapshot.js';

/*
 * CI-83: the read-only "Removed components (n)" list of archived values. CI-84: the "Template updated" banner is gone;
 * a ticket on an older template version only shows a quiet hint.
 */

/**
 * CI-84: the quiet hint of a ticket on an older template version (no banner): a small "v4 available" pill; its tooltip
 * says `A newer template version is available (v4). This ticket uses v3.`; clicking it changes the ticket's version.
 * CI-99: a soft purple pill (noticeable, not alarming; readable in dark and light themes, see
 * {@link TEMPLATE_VERSION_HINT_CSS}) with a small "×" (`dismissTooltip`, e.g. "Dismiss: keep using v1") that hides it
 * for this workspace version. Without `onDismiss` there is no "×".
 */
export function buildTemplateVersionHint(label: string, tooltip: string, onClick: () => void, onDismiss?: () => void, dismissTooltip?: string): HTMLElement {
	const hint = $<HTMLButtonElement>('button.ticket-template-version-hint', { type: 'button', title: tooltip, 'aria-label': tooltip },
		$('span.ticket-template-version-hint-dot'),
		$('span', undefined, label)
	);
	hint.onclick = e => { e.preventDefault(); onClick(); };
	const pill = $('span.ticket-template-version-pill', undefined, hint);
	if (onDismiss) {
		const tip = dismissTooltip ?? 'Dismiss';
		const close = $<HTMLButtonElement>('button.ticket-template-version-hint-dismiss', { type: 'button', title: tip, 'aria-label': tip }, '\u00d7');
		close.onclick = e => { e.preventDefault(); e.stopPropagation(); onDismiss(); };
		pill.appendChild(close);
	}
	return pill;
}

const LIGHT = ['.monaco-workbench.vs', '.monaco-workbench.hc-light'];
const sel = (inner: string, scopes: readonly string[] = ['']) => scopes.map(s => `${s ? `${s} ` : ''}.entity-detail-editor ${inner}`).join(', ');

/** CI-99: the hint's soft purple style: violet-300 text on a faint violet tint in dark themes, violet-700 in light ones. */
export const TEMPLATE_VERSION_HINT_CSS = `
${sel('.ticket-template-version-pill')} {
	display: inline-flex; align-items: stretch; border-radius: 10px; overflow: hidden;
	background: rgba(167, 139, 250, 0.12); border: 1px solid rgba(167, 139, 250, 0.40); color: #c4b5fd;
}
${sel('.ticket-template-version-hint')} {
	display: inline-flex; align-items: center; gap: 5px; padding: 1px 6px 1px 8px; font-size: 11px; font-weight: 500;
	cursor: pointer; background: transparent; border: none; color: inherit;
}
${sel('.ticket-template-version-hint-dot')} { width: 6px; height: 6px; border-radius: 50%; background: #a78bfa; display: inline-block; }
${sel('.ticket-template-version-hint-dismiss')} {
	padding: 0 7px 0 4px; font-size: 12px; line-height: 1; cursor: pointer; background: transparent; border: none;
	color: inherit; opacity: 0.6;
}
${sel('.ticket-template-version-hint:hover')} { text-decoration: underline; }
${sel('.ticket-template-version-hint-dismiss:hover')} { opacity: 1; background: rgba(167, 139, 250, 0.18); }
${sel('.ticket-template-version-controls')} {
	display: inline-flex; align-items: center; gap: 6px; margin-left: 4px; flex: none; white-space: nowrap;
}
${sel('.ticket-template-version-controls .ticket-template-version-hint')} { padding: 0 6px 0 7px; font-size: 10.5px; line-height: 16px; }
${sel('.ticket-change-template-version-icon')} {
	display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; margin: 0;
	border: none; border-radius: 4px; background: transparent; cursor: pointer; opacity: 0.8;
	color: var(--vscode-descriptionForeground);
}
${sel('.ticket-change-template-version-icon .codicon')} { font-size: 12px; }
${sel('.ticket-change-template-version-icon:hover')} {
	opacity: 1; color: var(--vscode-foreground); background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.15));
}
${sel('.ticket-change-template-version-icon:focus-visible')} { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
${sel('.ticket-template-version-pill', LIGHT)} { background: rgba(124, 58, 237, 0.07); border-color: rgba(124, 58, 237, 0.35); color: #6d28d9; }
${sel('.ticket-template-version-hint-dot', LIGHT)} { background: #7c3aed; }
${sel('.ticket-template-version-hint-dismiss:hover', LIGHT)} { background: rgba(124, 58, 237, 0.12); }
`;

/**
 * CI-85: "Change Template Version": move the ticket to any version of its template.
 * UI-69: a very small plain grey icon at the end of the breadcrumb row (no pill, no colored background or border; a
 * subtle hover), tooltip "Change Template Version" (see {@link TEMPLATE_VERSION_HINT_CSS}).
 */
export function buildChangeTemplateVersionButton(ticketVersion: number | undefined, onClick: () => void): HTMLElement {
	const label = 'Change Template Version';
	const btn = $<HTMLButtonElement>('button.ticket-change-template-version-icon', {
		type: 'button',
		title: label,
		'aria-label': `${label} (this ticket uses template ${versionLabel(ticketVersion)})`,
		'data-ticket-version': versionLabel(ticketVersion)
	}, $(`span${ThemeIcon.asCSSSelector(Codicon.versions)}`));
	btn.onclick = e => { e.preventDefault(); e.stopPropagation(); onClick(); };
	return btn;
}

/**
 * UI-69: the template version controls at the end of the breadcrumb row: the purple "vN available" hint (CI-99, only
 * when given) next to the small "Change Template Version" icon; kept on one line.
 */
export function buildTemplateVersionControls(changeButton: HTMLElement, hint?: HTMLElement): HTMLElement {
	return $('span.ticket-template-version-controls', undefined, ...(hint ? [hint] : []), changeButton);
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
