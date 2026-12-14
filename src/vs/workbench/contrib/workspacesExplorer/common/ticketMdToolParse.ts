/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { decodeTicketFieldText } from './ticketFieldStore.js';
import { readTicketLabels } from './workspaceLifecycle.js';

/**
 * Top-level keys of ticket.md that never belong to Profile Data. `Parent Path` is a legacy line of old tickets (kept in
 * the files, never read: CI-126, the parent is the folder that contains the ticket); listed so it ends Profile Data.
 */
const TOP_LEVEL_KEYS = new Set(['Current AI Agent', 'Status', 'Priority', 'Labels', 'Parent Path', 'Ticket Path', 'Ego MDs Paths']);

/** A ticket.md as the AI ticket tools read it (anyagent_get_ticket_data and the other TicketDataEngine paths). */
export interface IParsedTicketMd {
	profileData: Record<string, string>;
	selfDefinedData: Record<string, string>;
	attachments: string[];
	status?: string;
	priority?: string;
	labels: string[];
	currentAiAgent?: string;
	/** CI-118: the recorded `Ticket Path` (the folder wins when they differ). */
	ticketPath?: string;
	linkTo?: string;
	linkedBy?: string;
}

/**
 * Parses ticket.md for the AI ticket tools. CI-49: the "Self Defined Data" section holds only its Structure / Value
 * lines and the indented `  - **X**:` values; the top-level keys after it (`- **Status**:`, `- **Priority**:`, ...,
 * not under a new `###` heading) end the section.
 */
export function parseTicketMdForTools(content: string): IParsedTicketMd {
	const result: IParsedTicketMd = {
		profileData: {},
		selfDefinedData: {},
		attachments: [],
		labels: readTicketLabels(content)
	};
	const lines = content.split(/\r?\n/);
	let currentSection = 'overview';

	for (const line of lines) {
		if (line.startsWith('### Profile Data')) { currentSection = 'profile'; continue; }
		if (line.startsWith('### Self Defined Data')) { currentSection = 'self_defined'; continue; }
		if (line.startsWith('### Link')) { currentSection = 'link'; continue; }
		if (line.startsWith('### Attachments Links')) { currentSection = 'attachments'; continue; }
		if (line.startsWith('## ') || (line.startsWith('### ') && !line.includes('Profile') && !line.includes('Self') && !line.includes('Link') && !line.includes('Attachments'))) {
			currentSection = 'overview';
		}

		const match = line.match(/^\s*-\s*\*\*([^*]+)\*\*:\s*(.*)$/);
		if (match) {
			const k = match[1].trim();
			const v = match[2].trim();
			// CI-49: only the indented values under "Self Defined Data Value" (and the Structure / Value lines) belong
			// to the section; a top-level key (`- **Status**:`, `- **Priority**:`, ...) ends it
			if (currentSection === 'self_defined' && !/^\s/.test(line)) {
				if (k === 'Self Defined Data Structure' || k === 'Self Defined Data Value') {
					continue;
				}
				currentSection = 'overview';
			}
			// the same for the ticket's own top-level keys after "Profile Data" (a ticket without Self Defined Data)
			if (currentSection === 'profile' && !/^\s/.test(line) && TOP_LEVEL_KEYS.has(k)) {
				currentSection = 'overview';
			}
			if (k === 'Labels' && !/^\s/.test(line)) {
				continue;
			}
			if (currentSection === 'profile') {
				result.profileData[k] = v;
			} else if (currentSection === 'self_defined') {
				// CI-158: a value in its exact one line form (a resolved read with `form: 'exact'`) is the full value
				result.selfDefinedData[k] = decodeTicketFieldText(v) ?? v;
			} else if (k === 'Status') {
				result.status = v;
			} else if (k === 'Priority') {
				result.priority = v;
			} else if (k === 'Current AI Agent') {
				result.currentAiAgent = v;
			} else if (k === 'Ticket Path') {
				result.ticketPath = v;
			} else if (k === 'Link To') {
				result.linkTo = v;
			} else if (k === 'Linked By') {
				result.linkedBy = v;
			}
		} else if (currentSection === 'attachments' && line.trim().startsWith('- [')) {
			result.attachments.push(line.trim().slice(2));
		}
	}
	return result;
}
