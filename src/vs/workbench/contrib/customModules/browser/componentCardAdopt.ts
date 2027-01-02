/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-80 (group B): moves existing component cards and settings panels onto the shared component card style
 * (componentCardStyles.ts, UI-79) without rebuilding their inner controls. Used for Browser, Check, Data Table,
 * Attachment, MP3 / MP4 Player, Audio / TTS, Voice Note, Call Sub-Workflow, Run / Create Tickets, Get Ticket(s) and
 * Get Outputs.
 *
 *   accAdoptTypeInfo(type)              icon, type pill text and settings title of an adopted component type
 *   accAdoptCardChrome(card, options)   card header (icon, title, type pill, "..." button), subline with the "-> var"
 *                                       slot, divider and footer around the card's existing body
 *   accAdoptSettingsCard(card)          the type's configuration boxes of a settings card become settings panels
 *   ACC_ADOPT_CLASS ('acc-adopt')       scope of media/componentCardAdopt.css: the legacy inline-styled fields,
 *                                       buttons, chips, labels and boxes inside are drawn like the shared controls
 *                                       (theme colors only, so dark and light both work)
 */

import './media/componentCardAdopt.css';
import { $, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { getComponentSpec } from '../common/componentRegistry.js';
import { ACC_CARD_CLASS, ACC_HIDDEN_CLASS, accCardHeader, accCardSubline, accDivider, accIconButton } from './componentCardStyles.js';

export const ACC_ADOPT_CLASS = 'acc-adopt';
/** The "..." button of an adopted card: the one handler of every shared-style card opens its "Component settings..." menu. */
export const ACC_ADOPT_MENU_BUTTON_CLASS = 'acc-card-menu-btn';
/** A button that is drawn as the card's primary action. */
export const ACC_ADOPT_PRIMARY_CLASS = 'acc-adopt-primary';

export interface IAccAdoptTypeInfo {
	readonly icon: ThemeIcon;
	/** Text of the type pill (shown upper case). */
	readonly typeLabel: string;
	/** Title of the settings dialog. */
	readonly settingsTitle: string;
}

const ADOPTED_TYPES: Readonly<Record<string, { typeLabel: string; settingsName: string; icon?: ThemeIcon }>> = {
	browser: { typeLabel: 'Browser', settingsName: 'Browser' },
	check: { typeLabel: 'Check', settingsName: 'Check' },
	table: { typeLabel: 'Data Table', settingsName: 'Data table' },
	attachment: { typeLabel: 'Attachment', settingsName: 'Attachment' },
	media_player: { typeLabel: 'MP3 / MP4 Player', settingsName: 'MP3 / MP4 player' },
	tts: { typeLabel: 'Audio / TTS', settingsName: 'Audio / TTS' },
	voice_note: { typeLabel: 'Voice Note', settingsName: 'Voice note' },
	sub_workflow: { typeLabel: 'Sub-Workflow', settingsName: 'Call sub-workflow' },
	run_tickets: { typeLabel: 'Run Tickets', settingsName: 'Run tickets' },
	create_tickets: { typeLabel: 'Create Tickets', settingsName: 'Create tickets' },
	get_ticket: { typeLabel: 'Get Ticket', settingsName: 'Get ticket' },
	get_tickets: { typeLabel: 'Get Tickets', settingsName: 'Get tickets' },
	get_outputs: { typeLabel: 'Get Outputs', settingsName: 'Get outputs' }
};

/** Icon, type pill text and settings title of an adopted component type; undefined for any other type. */
export function accAdoptTypeInfo(type: string | undefined): IAccAdoptTypeInfo | undefined {
	const entry = type ? ADOPTED_TYPES[type] : undefined;
	if (!entry || !type) {
		return undefined;
	}
	const spec = getComponentSpec(type);
	return {
		icon: entry.icon ?? spec?.icon ?? Codicon.symbolField,
		typeLabel: entry.typeLabel,
		settingsTitle: `${entry.settingsName} component settings`
	};
}

export interface IAccAdoptCardOptions {
	readonly type: string;
	readonly title: string;
	readonly fieldKey: string;
	readonly fieldId: string;
	/** The card's old title row; removed (its `keep` nodes are moved first). */
	readonly oldTitleRow?: HTMLElement;
	/** What the card targets / holds, shown on the subline (text or existing badge elements). */
	readonly target: readonly (Node | string)[];
	/** Shown in the header actions, left of the "..." button (e.g. the run mark of the last ticket run). */
	readonly actions?: readonly Node[];
	/** Kept for existing handlers but not shown (e.g. "Edit with AI"). */
	readonly hidden?: readonly Node[];
}

export interface IAccAdoptCardChrome {
	readonly header: HTMLElement;
	readonly menuButton: HTMLButtonElement;
	readonly targetLine: HTMLElement;
	readonly varSlot: HTMLElement;
	readonly footer: HTMLElement;
}

/**
 * Puts the shared card chrome around the existing body of `card`: header (icon, title, type pill, actions, "..."),
 * subline (target + "-> var" slot), divider, the body, footer ("Ignore errors: On"). The old title row is removed.
 */
export function accAdoptCardChrome(card: HTMLElement, options: IAccAdoptCardOptions): IAccAdoptCardChrome | undefined {
	const info = accAdoptTypeInfo(options.type);
	if (!info) {
		return undefined;
	}
	card.classList.add(ACC_CARD_CLASS, ACC_ADOPT_CLASS, `acc-adopt-${options.type.replace(/_/g, '-')}`);
	const menuButton = accIconButton(Codicon.ellipsis, 'More actions', { 'data-field-key': options.fieldKey, 'data-field-id': options.fieldId }, ACC_ADOPT_MENU_BUTTON_CLASS);
	const header = accCardHeader({
		icon: info.icon,
		title: options.title,
		typeLabel: info.typeLabel,
		className: 'section-title',
		actions: [
			...(options.actions ?? []),
			menuButton,
			...(options.hidden?.length ? [$(`span.${ACC_HIDDEN_CLASS}`, undefined, ...options.hidden)] : [])
		]
	});
	const targetLine = $('span.acc-card-target.acc-adopt-target', undefined, ...options.target.map(node => typeof node === 'string' ? $('span', undefined, node) : node));
	const subline = accCardSubline(targetLine);
	const footer = $('div.acc-card-footer.acc-adopt-footer');
	options.oldTitleRow?.remove();
	card.prepend(header, subline.element, accDivider());
	card.append(footer);
	accAdoptObserveChips(card);
	return { header, menuButton, targetLine, varSlot: subline.varSlot, footer };
}

/** Marks a settings card (template designer / settings dialog) of an adopted type; `accAdoptSettingsCard` finishes it. */
export function accAdoptMarkSettingsCard(card: HTMLElement, type: string): boolean {
	if (!accAdoptTypeInfo(type)) {
		return false;
	}
	card.classList.add('acc-settings-card', ACC_ADOPT_CLASS, `acc-adopt-settings-${type.replace(/_/g, '-')}`);
	card.setAttribute('data-acc-adopt', type);
	accAdoptObserveChips(card);
	return true;
}

/**
 * After a marked settings card was built: each of its configuration boxes (every visible child besides the
 * designer header and the panels it already has) becomes a settings panel.
 */
export function accAdoptSettingsCard(card: HTMLElement): void {
	if (!card.hasAttribute('data-acc-adopt')) {
		return;
	}
	for (const child of Array.from(card.children)) {
		if (!isHTMLElement(child) || child.classList.contains('card-header') || child.classList.contains('acc-run-times') || child.classList.contains('acc-panel') || child.classList.contains(ACC_HIDDEN_CLASS)) {
			continue;
		}
		child.classList.add('acc-panel', 'acc-adopt-panel');
		// the type's introduction line at the top of the box (icon + one long sentence) reads as the panel's subtitle
		const intro = child.firstElementChild;
		const hasControls = isHTMLElement(intro) && descendants(intro).some(el => ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(el.tagName));
		if (isHTMLElement(intro) && intro.firstElementChild?.classList.contains('codicon') && !hasControls && (intro.textContent || '').trim().length > 40) {
			intro.classList.add('acc-adopt-intro');
		}
		splitAtSeparators(child);
	}
}

/**
 * A box whose parts are separated by a top border (e.g. Browser: URL, Variables, test preview) becomes one panel per
 * part, like the sections of the AI Prompt settings. Only rows that are visible are split off.
 */
function splitAtSeparators(panel: HTMLElement): void {
	let current = panel;
	for (const row of Array.from(panel.children)) {
		if (!isHTMLElement(row) || row === panel.firstElementChild || !/border-top:\s*1px/.test(row.getAttribute('style') || '') || row.style.display === 'none') {
			if (current !== panel && isHTMLElement(row)) {
				current.appendChild(row);
			}
			continue;
		}
		row.style.borderTop = 'none';
		row.style.paddingTop = '0';
		row.style.marginTop = '0';
		const next = $('div.acc-panel.acc-adopt-panel.acc-adopt-split-panel', { style: 'display: flex; flex-direction: column;' }, row);
		current.after(next);
		current = next;
	}
}

/** All element descendants of `root` (document order). */
function descendants(root: Element): Element[] {
	const out: Element[] = [];
	const visit = (el: Element) => {
		for (const child of Array.from(el.children)) {
			out.push(child);
			visit(child);
		}
	};
	visit(root);
	return out;
}

const CHIP_TEXT = /^\+\s*(\{[^{}]+\}|\d+ More\.\.\.)$/;
const INSERT_LABEL_TEXT = /^Insert (Output|Field|Context|Reference)s?:$/;

/** The main action of an adopted component (drawn as the primary button), by its label. */
const PRIMARY_TEXT = new Set(['Fetch page', 'Fetch (Silent)', 'Run', 'Run SQL', 'Send & Generate Audio', 'Select File', 'Record Voice']);

/**
 * Marks the "+ {Field}" / "+N More..." insert buttons (built without a class) as chips, the component's main action
 * as the primary button, and hides the "Insert ...:" labels of the chip rows.
 */
function markChips(root: HTMLElement): void {
	const all = descendants(root);
	for (const btn of all.filter(el => el.tagName === 'BUTTON')) {
		if (btn.classList.contains('acc-chip') || btn.classList.contains('acc-adopt-chip') || btn.classList.contains('acc-btn')) {
			continue;
		}
		const text = (btn.textContent || '').trim();
		if (CHIP_TEXT.test(text)) {
			btn.classList.add('acc-adopt-chip');
		} else if (PRIMARY_TEXT.has(text)) {
			btn.classList.add(ACC_ADOPT_PRIMARY_CLASS);
		}
	}
	for (const label of all.filter(el => el.tagName === 'SPAN')) {
		if (!label.childElementCount && !label.classList.contains(ACC_HIDDEN_CLASS) && INSERT_LABEL_TEXT.test((label.textContent || '').trim())) {
			label.classList.add(ACC_HIDDEN_CLASS);
		}
	}
}

/** Keeps `markChips` applied while the component re-renders parts of `root` (hydration, refreshes). */
function accAdoptObserveChips(root: HTMLElement): void {
	markChips(root);
	let scheduled = false;
	const win = getWindow(root);
	const observer = new win.MutationObserver(() => {
		if (scheduled) {
			return;
		}
		scheduled = true;
		win.requestAnimationFrame(() => {
			scheduled = false;
			markChips(root);
		});
	});
	observer.observe(root, { childList: true, subtree: true });
}
