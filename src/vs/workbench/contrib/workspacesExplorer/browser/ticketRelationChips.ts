/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { NO_TICKET_MENTIONS_ATTRIBUTE } from './ticketMentionChips.js';

/*
 * UI-106 (ANYAG-0431): the related tickets of the ticket page (Depends On, Link To, Linked By) in one simple style:
 * each entry is the ticket ID as a small link-styled chip (no box, no type badge, no type icon); a click opens the
 * ticket, the tooltip says "ID · Title". A ticket of another workspace gets a small muted workspace code; an invalid
 * entry (CI-130: its ticket was deleted or removed) keeps the chip shape, greyed, not clickable, with "Invalid".
 * The page's ticket mention chips (UI-31) are not applied inside (they would add a second chip style).
 */

export const TICKET_RELATION_CHIPS_CLASS = 'ticket-relation-chips';
export const TICKET_RELATION_CHIP_CLASS = 'ticket-relation-chip';
export const TICKET_RELATION_INVALID_CLASS = 'ticket-relation-invalid';

export interface ITicketRelationChipEntry {
	readonly id: string;
	readonly invalid?: boolean;
	/** The ticket title, when known (tooltip). */
	readonly title?: string;
}

/** The text of a chip's tooltip: `ID · Title`, plus the workspace on a second line when it is another one. */
export function ticketRelationChipTooltip(id: string, title?: string, workspace?: string): string {
	const head = title && title !== id ? `${id} · ${title}` : id;
	return workspace ? `${head}\nIn workspace ${workspace}` : head;
}

/** One chip (see the file comment); `field` names the relation in the invalid entry's tooltip. */
export function buildTicketRelationChip(entry: ITicketRelationChipEntry, field: string): HTMLElement {
	if (entry.invalid) {
		return $(`span.${TICKET_RELATION_CHIP_CLASS}.${TICKET_RELATION_INVALID_CLASS}`, {
			[NO_TICKET_MENTIONS_ATTRIBUTE]: '',
			'data-invalid-ticket-id': entry.id,
			'data-relation-field': field,
			'aria-disabled': 'true',
			title: `${field}: ${entry.id} is invalid (the ticket was deleted or removed). It is no relation any more and is kept only so you can see what was linked.`
		},
			$('span.ticket-relation-chip-id', undefined, entry.id),
			$('span.ticket-relation-invalid-label', undefined, 'Invalid')
		);
	}
	const chip = $(`span.${TICKET_RELATION_CHIP_CLASS}`, {
		[NO_TICKET_MENTIONS_ATTRIBUTE]: '',
		'data-ticket-id': entry.id,
		'data-relation-field': field,
		role: 'link',
		tabindex: '0',
		title: ticketRelationChipTooltip(entry.id, entry.title)
	}, $('span.ticket-relation-chip-id', undefined, entry.id));
	// the page's click handler opens the ticket; Enter / Space do the same
	chip.addEventListener('keydown', e => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			chip.click();
		}
	});
	return chip;
}

/** The chips of one relation list, wrapping on one line; "None" when there are none. */
export function buildTicketRelationChips(entries: readonly ITicketRelationChipEntry[], field: string): { element: HTMLElement; chips: { id: string; chip: HTMLElement }[] } {
	if (entries.length === 0) {
		return { element: $('span.ticket-relation-none', undefined, 'None'), chips: [] };
	}
	const chips: { id: string; chip: HTMLElement }[] = [];
	const element = $(`span.${TICKET_RELATION_CHIPS_CLASS}`, { [NO_TICKET_MENTIONS_ATTRIBUTE]: '', 'data-relation-field': field },
		...entries.map(entry => {
			const chip = buildTicketRelationChip(entry, field);
			if (!entry.invalid) {
				chips.push({ id: entry.id, chip });
			}
			return chip;
		})
	);
	return { element, chips };
}

/** UI-102: marks a chip as naming a ticket of another workspace: the muted code after the ID, the workspace in the tooltip. */
export function markTicketRelationChipOtherWorkspace(chip: HTMLElement, code: string, workspaceLabel: string, title?: string): void {
	chip.setAttribute('data-other-workspace', code);
	chip.title = ticketRelationChipTooltip(chip.getAttribute('data-ticket-id') || '', title, workspaceLabel);
	for (const old of Array.from(chip.children).filter(c => c.classList.contains('ticket-relation-chip-workspace'))) {
		old.remove();
	}
	append(chip, $('span.ticket-relation-chip-workspace', undefined, code));
}

/** The chip style (theme colors, so dark and light both work). */
export const TICKET_RELATION_CHIP_CSS = `
.${TICKET_RELATION_CHIPS_CLASS} {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 4px 5px;
}
.${TICKET_RELATION_CHIP_CLASS} {
	display: inline-flex;
	align-items: baseline;
	gap: 4px;
	padding: 0 6px;
	border-radius: 4px;
	background: color-mix(in srgb, var(--vscode-textLink-foreground) 12%, transparent);
	color: var(--vscode-textLink-foreground);
	font-family: var(--vscode-editor-font-family, monospace);
	font-size: 11px;
	font-weight: 500;
	line-height: 18px;
	white-space: nowrap;
	cursor: pointer;
	user-select: text;
}
.${TICKET_RELATION_CHIP_CLASS}:hover {
	background: color-mix(in srgb, var(--vscode-textLink-foreground) 22%, transparent);
	color: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground));
}
.${TICKET_RELATION_CHIP_CLASS}:not(.${TICKET_RELATION_INVALID_CLASS}):hover .ticket-relation-chip-id {
	text-decoration: underline;
}
.${TICKET_RELATION_CHIP_CLASS}:focus-visible {
	outline: 1px solid var(--vscode-focusBorder);
	outline-offset: 1px;
}
.${TICKET_RELATION_CHIP_CLASS} .ticket-relation-chip-workspace {
	font-family: var(--vscode-font-family);
	font-size: 9.5px;
	color: var(--vscode-descriptionForeground);
	opacity: 0.85;
}
.${TICKET_RELATION_CHIP_CLASS}.${TICKET_RELATION_INVALID_CLASS} {
	background: color-mix(in srgb, var(--vscode-disabledForeground) 12%, transparent);
	color: var(--vscode-disabledForeground);
	cursor: default;
}
.${TICKET_RELATION_CHIP_CLASS}.${TICKET_RELATION_INVALID_CLASS} .ticket-relation-invalid-label {
	font-family: var(--vscode-font-family);
	font-size: 9px;
	font-weight: 600;
	color: var(--vscode-descriptionForeground);
}
.ticket-relation-none {
	font-size: 0.85em;
	font-style: italic;
	color: var(--vscode-descriptionForeground);
}
`;
