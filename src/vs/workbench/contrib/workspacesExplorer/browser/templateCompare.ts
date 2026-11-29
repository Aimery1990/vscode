/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { isLegacyComponent, matchTemplateFields, structuralFields, templateUpdateSteps } from '../../customModules/common/templateSnapshot.js';

/*
 * CI-83: "Preview new template" puts the new template (a read-only ticket-like preview) in a side editor group next to
 * the ticket. Both pages mark their cards from one compare session:
 * - template side: "New" on added components, "Modified" (with "Renamed from <old>") on changed ones, and the
 *   deleted components' old cards at their old place, greyed out, title struck through, "Deleted";
 * - ticket side: "Modified" (with "Renamed to <new>") / "Deleted" on its cards and an empty slot where a new component will go.
 * While "Update to latest template" walks through the steps, the step's cards are highlighted on both sides.
 * Legacy cards (deleted components kept "as Legacy") are always marked on the ticket page, read-only.
 */

export type TemplateCompareBadge = 'New' | 'Deleted' | 'Modified';

export interface ITemplateCompareMark {
	readonly badge: TemplateCompareBadge;
	readonly stepKey: string;
	readonly detail?: string;
}

export interface ITemplateCompareSession {
	/** The ticket folder URI (string). */
	readonly ticketUri: string;
	/** Marks by component id of the preview's fields. */
	readonly templateSide: ReadonlyMap<string, ITemplateCompareMark>;
	/** Marks by component id of the ticket's structure. */
	readonly ticketSide: ReadonlyMap<string, ITemplateCompareMark>;
	/** Empty slots on the ticket side for new components: before the card with `anchorId` (none: after the last card). */
	readonly placeholders: readonly { readonly anchorId?: string; readonly label: string; readonly stepKey: string }[];
	/** The step being confirmed (its cards are highlighted). */
	highlight?: string;
}

class TemplateCompareSessions {
	private readonly _sessions = new Map<string, ITemplateCompareSession>();
	private readonly _onDidChange = new Emitter<string>();
	/** Fires with the ticket URI whose session changed. */
	readonly onDidChange: Event<string> = this._onDidChange.event;

	get(ticketUri: string): ITemplateCompareSession | undefined {
		return this._sessions.get(ticketUri);
	}

	set(session: ITemplateCompareSession): void {
		this._sessions.set(session.ticketUri, session);
		this._onDidChange.fire(session.ticketUri);
	}

	setHighlight(ticketUri: string, stepKey: string | undefined): void {
		const s = this._sessions.get(ticketUri);
		if (s && s.highlight !== stepKey) {
			s.highlight = stepKey;
			this._onDidChange.fire(ticketUri);
		}
	}

	clear(ticketUri: string): void {
		if (this._sessions.delete(ticketUri)) {
			this._onDidChange.fire(ticketUri);
		}
	}
}

export const templateCompareSessions = new TemplateCompareSessions();

/**
 * The compare session of a ticket and the preview's fields: the new template's components with the deleted ones'
 * old cards placed after the nearest earlier component.
 */
export function buildTemplateCompareSession(ticketUri: string, snapshotFields: readonly ICustomField[], liveFields: readonly ICustomField[]): { session: ITemplateCompareSession; previewFields: ICustomField[] } {
	const oldFields = structuralFields(snapshotFields);
	const steps = templateUpdateSteps(snapshotFields, liveFields);
	const { pairs } = matchTemplateFields(oldFields, liveFields);
	const templateSide = new Map<string, ITemplateCompareMark>();
	const ticketSide = new Map<string, ITemplateCompareMark>();
	const placeholders: { anchorId?: string; label: string; stepKey: string }[] = [];
	const newOf = new Map(pairs.map(p => [p.old, p.new]));
	const oldOfNewIndex = new Map(pairs.map(p => [p.newIndex, p.old]));
	for (const step of steps) {
		if (step.kind === 'added' && step.newField) {
			templateSide.set(step.newField.id, { badge: 'New', stepKey: step.key });
			const idx = liveFields.indexOf(step.newField);
			let anchorId: string | undefined;
			for (let i = idx + 1; i < liveFields.length; i++) {
				const o = oldOfNewIndex.get(i);
				if (o) {
					anchorId = o.id;
					break;
				}
			}
			placeholders.push({ anchorId, label: step.label, stepKey: step.key });
		} else if (step.kind === 'modified' && step.newField && step.oldField) {
			// each side names the other name: the template card has the new name, the ticket card still the old one
			templateSide.set(step.newField.id, { badge: 'Modified', stepKey: step.key, detail: step.renamedFrom ? `Renamed from ${step.renamedFrom}` : undefined });
			ticketSide.set(step.oldField.id, { badge: 'Modified', stepKey: step.key, detail: step.renamedFrom ? `Renamed to ${step.label}` : undefined });
		} else if (step.kind === 'deleted' && step.oldField) {
			templateSide.set(step.oldField.id, { badge: 'Deleted', stepKey: step.key });
			ticketSide.set(step.oldField.id, { badge: 'Deleted', stepKey: step.key });
		}
	}
	const previewFields: ICustomField[] = liveFields.map(f => JSON.parse(JSON.stringify(f)));
	let lastNew: ICustomField | undefined;
	for (const o of oldFields) {
		const n = newOf.get(o);
		if (n) {
			lastNew = previewFields[liveFields.indexOf(n)];
			continue;
		}
		const copy: ICustomField = JSON.parse(JSON.stringify(o));
		previewFields.splice(lastNew ? previewFields.indexOf(lastNew) + 1 : 0, 0, copy);
		lastNew = copy;
	}
	return { session: { ticketUri, templateSide, ticketSide, placeholders }, previewFields };
}

const BADGE_COLORS: Record<TemplateCompareBadge | 'Legacy', string> = {
	New: '#34d399',
	Deleted: '#f87171',
	Modified: '#fbbf24',
	Legacy: '#94a3b8'
};

function badge(text: TemplateCompareBadge | 'Legacy', detail?: string): HTMLElement {
	const color = BADGE_COLORS[text];
	return $('span.template-compare-badge', {
		'data-badge': text,
		style: `display: inline-flex; align-items: center; gap: 4px; margin-left: 8px; padding: 1px 7px; border-radius: 4px; font-size: 10.5px; font-weight: 600; color: ${color}; border: 1px solid ${color}; background: transparent; text-decoration: none;`
	}, detail ? `${text} · ${detail}` : text);
}

export const LEGACY_COMPONENT_NOTE = 'This component was removed from the template. Its data is kept. It is not used in runs and can\'t be referenced as {variable}.';

/**
 * Marks the cards of one page (see the file comment). Returns the function that removes every mark again.
 * `titleOf` gives a card's title row.
 */
export function decorateTemplateCompare(cards: readonly HTMLElement[], side: 'template' | 'ticket', session: ITemplateCompareSession | undefined, legacyIds: ReadonlySet<string>, titleOf: (card: HTMLElement) => HTMLElement | undefined): () => void {
	const undo: (() => void)[] = [];
	const marks = session ? (side === 'template' ? session.templateSide : session.ticketSide) : undefined;
	const byId = new Map<string, HTMLElement>();
	for (const card of cards) {
		const id = card.getAttribute('data-field-id');
		if (id && !byId.has(id)) {
			byId.set(id, card);
		}
	}
	const setStyle = (el: HTMLElement, prop: 'opacity' | 'textDecoration' | 'outline' | 'outlineOffset', value: string) => {
		const before = el.style[prop];
		el.style[prop] = value;
		undo.push(() => { el.style[prop] = before; });
	};
	const add = (parent: HTMLElement, el: HTMLElement, before?: Node | null) => {
		parent.insertBefore(el, before ?? null);
		undo.push(() => el.remove());
	};
	const highlight = (el: HTMLElement) => {
		setStyle(el, 'outline', '2px solid #fbbf24');
		setStyle(el, 'outlineOffset', '2px');
		el.scrollIntoView({ block: 'center' });
	};
	for (const [id, card] of byId) {
		const title = titleOf(card) ?? card;
		const mark = marks?.get(id);
		if (mark) {
			add(title, badge(mark.badge, mark.detail));
			card.setAttribute('data-template-compare', mark.badge);
			undo.push(() => card.removeAttribute('data-template-compare'));
			if (mark.badge === 'Deleted' && side === 'template') {
				setStyle(card, 'opacity', '0.45');
				setStyle(title, 'textDecoration', 'line-through');
			}
			if (session?.highlight === mark.stepKey) {
				highlight(card);
			}
		}
		if (side === 'ticket' && legacyIds.has(id)) {
			add(title, badge('Legacy'));
			add(card, $('div.template-legacy-note', { style: 'font-size: 11.5px; opacity: 0.8; margin-top: 6px; font-style: italic;' }, LEGACY_COMPONENT_NOTE));
			setStyle(card, 'opacity', '0.75');
			card.setAttribute('inert', '');
			card.setAttribute('data-template-legacy', 'true');
			undo.push(() => { card.removeAttribute('inert'); card.removeAttribute('data-template-legacy'); });
		}
	}
	if (side === 'ticket' && session) {
		const ordered = [...byId.values()];
		const last = ordered[ordered.length - 1];
		for (const ph of session.placeholders) {
			const anchor = ph.anchorId ? byId.get(ph.anchorId) : undefined;
			const parent = (anchor ?? last)?.parentElement;
			if (!parent) {
				continue;
			}
			const slot = $('div.section-card.template-compare-placeholder', {
				'data-template-compare': 'placeholder',
				style: 'border: 1px dashed rgba(52, 211, 153, 0.6); background: transparent; opacity: 0.8; font-size: 12px; min-height: 36px; display: flex; align-items: center;'
			}, badge('New'), $('span', { style: 'margin-left: 8px;' }, `"${ph.label}" is new in the template (not in this ticket yet)`));
			add(parent, slot, anchor ?? last?.nextSibling ?? null);
			if (session.highlight === ph.stepKey) {
				highlight(slot);
			}
		}
	}
	return () => { for (const u of undo.reverse()) { u(); } };
}

/** Component ids of a snapshot's Legacy cards. */
export function legacyComponentIds(fields: readonly ICustomField[]): Set<string> {
	return new Set(fields.filter(isLegacyComponent).map(f => f.id));
}
