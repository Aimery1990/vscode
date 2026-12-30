/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { getSubWorkflowTicketVisual } from '../../customModules/common/subWorkflowType.js';
import { FREESTYLE_TICKET_COLOR, FREESTYLE_TICKET_TYPE } from '../../customModules/common/freestyleTicket.js';
import { getDefaultCustomModuleColor, ICustomModule, resolveCustomModuleIcon } from '../../entityPersistence/common/entityPersistence.js';
import { getLabelColor, ITicketLabelDefinition } from '../common/ticketLabels.js';
import { STATUS_CATEGORY_COLORS } from '../common/workspaceLifecycle.js';
import { CanonicalStatusCategory } from '../common/workspacesExplorer.js';
import { WORKFLOW_ICON } from '../../workflowsManager/common/workflowIcon.js';

/**
 * The pieces of a Workspaces tree ticket row (UI-48: shared by the tree and the "Run Ticket and Its Children" tab):
 * the type icon and its colour, the label chips (UI-13), the status chip (UI-15), the ID chip and the small markers
 * (UI-20 / UI-23 test result).
 */

/** Template id / name (lower case) → its icon and colour. */
export type CustomModulesVisualMap = Map<string, { color: string; icon: ThemeIcon }>;

export function hexToRgba(hex: string | undefined, alpha: number): string {
	if (!hex) {
		return `rgba(56, 189, 248, ${alpha})`;
	}
	let r = 0, g = 0, b = 0;
	if (hex.length === 4) {
		r = parseInt(hex[1] + hex[1], 16);
		g = parseInt(hex[2] + hex[2], 16);
		b = parseInt(hex[3] + hex[3], 16);
	} else if (hex.length === 7) {
		r = parseInt(hex.substring(1, 3), 16);
		g = parseInt(hex.substring(3, 5), 16);
		b = parseInt(hex.substring(5, 7), 16);
	}
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function buildCustomModulesVisualMap(mods: readonly ICustomModule[]): CustomModulesVisualMap {
	const map: CustomModulesVisualMap = new Map();
	for (const m of mods) {
		const keyId = (m.id || '').toLowerCase();
		const keyName = (m.name || '').toLowerCase();
		if (!keyId && !keyName) { continue; }

		// Use the persisted icon and color directly so they remain permanently stable
		const icon = resolveCustomModuleIcon(m.icon, keyId || keyName);
		const color = m.color || getDefaultCustomModuleColor(keyName || keyId);

		const visual = { color, icon };
		if (keyId) { map.set(keyId, visual); }
		if (keyName) { map.set(keyName, visual); }
	}
	// Freestyle tickets have no template; they always use the Freestyle look
	map.set(FREESTYLE_TICKET_TYPE, { color: FREESTYLE_TICKET_COLOR, icon: Codicon.edit });
	return map;
}

/** A ticket type's icon, colour and badge (the type's name in capitals; the tree's ID chip uses its colours). */
export interface ITicketTypeVisual {
	readonly icon: ThemeIcon;
	readonly color: string;
	readonly badgeText: string;
	readonly badgeBg: string;
	readonly badgeFg: string;
}

const BUILT_IN_TYPE_VISUALS: { readonly [type: string]: { readonly icon: ThemeIcon; readonly color: string } } = {
	job: { icon: Codicon.rocket, color: '#fbbf24' },
	project: { icon: Codicon.project, color: '#60a5fa' },
	task: { icon: Codicon.checklist, color: '#a78bfa' },
	case: { icon: Codicon.beaker, color: '#f472b6' },
	issue: { icon: Codicon.bug, color: '#ef4444' },
	analysis: { icon: Codicon.graph, color: '#34d399' },
	workflow: { icon: WORKFLOW_ICON, color: '#0d9488' },
	note: { icon: Codicon.book, color: '#2dd4bf' },
};

/**
 * The visual of a ticket type, exactly as the Workspaces tree draws it: a Sub-Workflow ticket or a template (custom
 * module) first, then the built-in types, else the template-name fallback icon and colour.
 */
export function resolveTicketTypeVisual(type: string | undefined, customModulesMap: CustomModulesVisualMap | undefined): ITicketTypeVisual {
	const raw = type || 'task';
	const typeLower = raw.toLowerCase();
	const make = (icon: ThemeIcon, color: string): ITicketTypeVisual => ({ icon, color, badgeText: raw.toUpperCase(), badgeBg: hexToRgba(color, 0.2), badgeFg: color });
	const configured = getSubWorkflowTicketVisual(typeLower) || customModulesMap?.get(typeLower);
	if (configured) {
		return make(configured.icon, configured.color);
	}
	const builtIn = BUILT_IN_TYPE_VISUALS[typeLower];
	if (builtIn) {
		return make(builtIn.icon, builtIn.color);
	}
	return make(resolveCustomModuleIcon(undefined, raw), getDefaultCustomModuleColor(raw));
}

/** The type icon (coloured). */
export function appendTicketTypeIcon(container: HTMLElement, visual: ITicketTypeVisual): HTMLElement {
	const icon = append(container, $('span.ticket-type-icon' + ThemeIcon.asCSSSelector(visual.icon)));
	icon.style.color = visual.color;
	icon.style.flexShrink = '0';
	return icon;
}

/** UI-13: the label chips after the title (the title keeps priority when space is short). */
export function appendTicketLabelChips(container: HTMLElement, labels: readonly string[], defs: readonly ITicketLabelDefinition[] | undefined): HTMLElement | undefined {
	if (labels.length === 0) {
		return undefined;
	}
	const labelsEl = append(container, $('span.ticket-label-chips', {
		style: 'display: inline-flex; align-items: center; gap: 3px; flex: 1 1 0; min-width: 0; overflow: hidden; white-space: nowrap;'
	}));
	labelsEl.title = `Labels: ${labels.join(', ')}`;
	for (const label of labels) {
		const color = getLabelColor(defs, label);
		append(labelsEl, $('span', {
			style: `flex-shrink: 1; min-width: 14px; max-width: 72px; overflow: hidden; text-overflow: ellipsis; font-size: 8.5px; line-height: 12px; padding: 0 4px; border-radius: 6px; color: ${color}; background: ${hexToRgba(color, 0.16)}; border: 1px solid ${hexToRgba(color, 0.4)};`
		}, label));
	}
	return labelsEl;
}

/**
 * UI-15: the status as a compact chip coloured by its category (UI-60: always the category colour, never the
 * template's colour of the status; the category comes from the ticket's template).
 */
export function appendTicketStatusChip(container: HTMLElement, status: string, category: CanonicalStatusCategory): HTMLElement {
	const catColor = STATUS_CATEGORY_COLORS[category];
	const chip = append(container, $('span.ticket-status-chip', {
		style: `display: inline-flex; align-items: center; gap: 3px; max-width: 76px; font-size: 8.5px; line-height: 12px; padding: 0 5px 0 4px; border-radius: 6px; color: ${catColor.text}; background: ${catColor.bg}; border: 1px solid ${catColor.border}; white-space: nowrap;`
	}));
	append(chip, $('span', { style: `width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; background: ${catColor.text};` }));
	append(chip, $('span', { style: 'overflow: hidden; text-overflow: ellipsis;' }, status));
	chip.title = `Status: ${status} (${category})`;
	return chip;
}

/** UI-65: the chip of a ticket without a Status line: an explicit muted "No status" (dashed border), never no chip. */
export function appendTicketNoStatusChip(container: HTMLElement, text: string, tooltip: string): HTMLElement {
	const chip = append(container, $('span.ticket-status-chip.ticket-status-unknown', {
		style: 'display: inline-flex; align-items: center; max-width: 76px; font-size: 8.5px; line-height: 12px; padding: 0 5px; border-radius: 6px; color: var(--vscode-descriptionForeground); border: 1px dashed var(--vscode-descriptionForeground); white-space: nowrap; font-style: italic; opacity: 0.85;'
	}));
	append(chip, $('span', { style: 'overflow: hidden; text-overflow: ellipsis;' }, text));
	chip.title = tooltip;
	return chip;
}

/** The ID chip in the type's colours (the text is filled by the caller when it highlights a match). */
export function appendTicketIdChip(container: HTMLElement, visual: ITicketTypeVisual, text?: string): HTMLElement {
	const chip = append(container, $('span.ticket-id-chip', { style: `flex-shrink: 0; font-size: 8px; padding: 1px 5px; border-radius: 3px; background: ${visual.badgeBg}; color: ${visual.badgeFg}; font-weight: 600; text-transform: uppercase; white-space: nowrap;` }));
	if (text !== undefined) {
		chip.textContent = text;
		chip.title = `Ticket ID: ${text} · Type: ${visual.badgeText}`;
	}
	return chip;
}

/** A small icon marker after the title (failure, test result, independent…), with its text as tooltip / label. */
export function appendTicketMarker(container: HTMLElement, selector: string, icon: ThemeIcon, color: string, text: string, fontSize = '11px'): HTMLElement {
	const marker = append(container, $(selector + ThemeIcon.asCSSSelector(icon), {
		style: `flex-shrink: 0; font-size: ${fontSize}; color: ${color};`
	}));
	marker.title = text;
	marker.setAttribute('role', 'img');
	marker.setAttribute('aria-label', text);
	return marker;
}

/** The signature {@link appendTicketResultMarker} returns, without building anything. */
export function ticketResultMarkerSignature(failureText: string | undefined, checkRun: { readonly state: 'passed' | 'failed' | 'notRun'; readonly tooltip: string } | undefined): string {
	return failureText ? `fail:${failureText}` : !checkRun || checkRun.state === 'failed' ? '' : `check:${checkRun.state}:${checkRun.tooltip}`;
}

/** UI-20 / UI-23: the failure marker, else the Check result (passed check / not-run circle). Returns a signature. */
export function appendTicketResultMarker(container: HTMLElement, failureText: string | undefined, checkRun: { readonly state: 'passed' | 'failed' | 'notRun'; readonly tooltip: string } | undefined): string {
	if (failureText) {
		appendTicketMarker(container, 'span.ticket-failing-marker', Codicon.error, 'var(--vscode-errorForeground)', failureText);
		return `fail:${failureText}`;
	}
	if (!checkRun || checkRun.state === 'failed') {
		return '';
	}
	if (checkRun.state === 'passed') {
		appendTicketMarker(container, 'span.ticket-test-result-marker.ticket-test-passed', Codicon.pass, 'var(--vscode-testing-iconPassed, #22c55e)', checkRun.tooltip);
	} else {
		appendTicketMarker(container, 'span.ticket-test-result-marker.ticket-test-not-run', Codicon.circleLargeOutline, 'var(--vscode-disabledForeground, var(--vscode-descriptionForeground))', checkRun.tooltip, '9.5px');
	}
	return `check:${checkRun.state}:${checkRun.tooltip}`;
}

/** UI-50: what a live run chip needs (see ILiveTicketRun in workflowsManager/common/ticketRunActivity.ts). */
export interface ITicketLiveRunChipInput {
	readonly state: 'running' | 'waiting';
	/** "Running", "Running · step 3 of 8" or "Waiting for a person" (the tree's short form: "Running 3/8", "Waiting"). */
	readonly text: string;
	/** "Running since 01:30:12 (started by User). Previous status: Blocked". */
	readonly tooltip: string;
}

/**
 * UI-50: the chip a ticket shows instead of its status while it runs: a small spinner (theme colours, the codicon spin
 * animation) and "Running · step i of n", or a person icon and "Waiting for a person". `large` is the ticket page's
 * Attributes size. It is live, in-memory state: nothing is written into ticket.md.
 */
export function appendTicketRunningChip(container: HTMLElement, run: ITicketLiveRunChipInput, size: 'compact' | 'large' = 'compact'): HTMLElement {
	const waiting = run.state === 'waiting';
	const color = waiting ? 'var(--vscode-editorWarning-foreground, #d97706)' : 'var(--vscode-progressBar-background, #0e70c0)';
	const box = size === 'large'
		? 'gap: 5px; font-size: 0.88em; font-weight: 700; padding: 3px 10px; border-radius: 5px; max-width: 100%;'
		: 'gap: 2px; font-size: 8.5px; line-height: 12px; padding: 0 4px 0 3px; border-radius: 6px; max-width: 104px;';
	const chip = append(container, $(`span.ticket-running-chip.${waiting ? 'waiting' : 'running'}`, {
		style: `display: inline-flex; align-items: center; ${box} color: ${color}; background: color-mix(in srgb, ${color} 13%, transparent); border: 1px solid color-mix(in srgb, ${color} 45%, transparent); white-space: nowrap; flex-shrink: 0; min-width: 0;`,
		role: 'status',
		'data-run-state': run.state
	}));
	const icon = waiting ? Codicon.person : ThemeIcon.modify(Codicon.loading, 'spin');
	append(chip, $('span' + ThemeIcon.asCSSSelector(icon), { 'aria-hidden': 'true', style: `font-size: ${size === 'large' ? '12px' : '9px'}; color: inherit; flex-shrink: 0;` }));
	append(chip, $('span.ticket-running-chip-text', { style: 'overflow: hidden; text-overflow: ellipsis;' }, run.text));
	chip.title = run.tooltip;
	chip.setAttribute('aria-label', run.tooltip);
	return chip;
}
