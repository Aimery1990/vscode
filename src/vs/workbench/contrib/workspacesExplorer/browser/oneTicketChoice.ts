/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { isEqual } from '../../../../base/common/resources.js';
import type { ITicketChoiceHost } from '../../customModules/browser/aiAgentComponentView.js';
import { ITicketPopover, showTicketRelationEditor } from './ticketRelationEditor.js';
import { TicketRelationOps } from './ticketRelationOps.js';

/**
 * CI-313: chooses one ticket of a workspace with the ticket picker of the relation lists. `where`: the workspace, and the
 * ticket that is not offered (it is "This ticket" already). `show`: opens the picker (a page that closes its own).
 */
export function oneTicketChoice(ops: TicketRelationOps, where: () => Promise<{ readonly root: URI | undefined; readonly self?: URI }>, field: string, show: (open: () => ITicketPopover) => void = open => { open(); }): ITicketChoiceHost {
	const find = async (ref: string) => {
		const { root, self } = await where();
		const found = root ? (await ops.resolveRelationRefs(root, [ref]))[0]?.ticket : undefined;
		return { root, self, ticket: found && root && isEqual(found.workspaceRoot, root) ? found : undefined };
	};
	return {
		titleOf: async ref => {
			// (the title the picker shows)
			const { root, ticket } = await find(ref);
			const here = root && ticket && !ticket.removed ? (await ops.listPickWorkspaces(root)).find(w => w.isCurrent) : undefined;
			return (await here?.loadTickets())?.tickets.find(t => isEqual(t.folderUri, ticket!.folderUri))?.title;
		},
		open: (anchor, current, picked) => show(() => showTicketRelationEditor({
			anchor, field, className: 'ai-agent-other-problems-picker', one: true, text: current, placeholder: 'e.g. ANYAG-0120', inputLabel: 'The ID of the ticket',
			loadPicker: async () => {
				const { root, self } = await where();
				const workspaces = root ? await ops.listPickWorkspaces(root) : [];
				return { self, pathForSharedIds: true, current: workspaces.find(w => w.isCurrent), others: [] };
			},
			save: async text => {
				const ref = text.trim();
				if (!ref) {
					return 'Choose a ticket in the list, or close this box.';
				}
				if (/[,\s]/.test(ref)) {
					return 'Only one ticket can be chosen.';
				}
				const { root, self, ticket } = await find(ref);
				if (!root) {
					return 'There is no workspace to choose a ticket from.';
				}
				if (!ticket || ticket.removed || ticket.isWorkspaceRoot) {
					return `${ref} is not a ticket of this workspace.`;
				}
				if (self && isEqual(ticket.folderUri, self)) {
					return `${ref} is the ticket of this card: choose "This ticket" in the list instead.`;
				}
				picked(ref.includes('/') ? ticket.ticketPath : ticket.id);
				return undefined;
			}
		}))
	};
}
