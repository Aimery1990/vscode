/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';

/** A real ticket.md shape: the top-level keys follow the Self Defined Data section without a new `###` heading. */
const IND = '  ';
const TICKET_MD = `# ANYAG-0042

## Overview

- **Workspace ID**: ANYAG-0000
- **Ticket ID**: ANYAG-0042
- **Ticket Type**: task
- **Type Definition**: A task.

### Profile Data
- **Created By**: User
- **Created At**: 2026-11-27 12:16
- **Last Updated By**: User

### Self Defined Data (If any)
- **Self Defined Data Structure**: .agents/entity_type/task.yaml
- **Self Defined Data Value**:
${IND}- **Notes**: my note
${IND}- **Amount**: 42

- **Current AI Agent**: Coder
- **Status**: Blocked
- **Priority**: High
- **Labels**: Dev, Verify
- **Parent Path**: /ANYAG-0040
- **Ego MDs Paths**:
${IND}- [ticket.md](.agents/ticket.md)

### Link
- **Link To**: ANYAG-0001
- **Linked By**: None
`;

suite('AI tools read a ticket\'s status, priority and custom fields (CI-49)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ws = URI.file('/ws');
	const ticket = URI.joinPath(ws, 'ANYAG-0042');

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ws, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Workspace ID**: ANYAG-0000\n- **Ticket ID**: ANYAG-0000\n- **Ticket Type**: workspace\n'));
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'ticket.md'), VSBuffer.fromString(TICKET_MD));
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'README.md'), VSBuffer.fromString('# ANYAG-0042\n\n- **Title**: CI49 ticket\n'));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('get-ticket: status / priority / agent / parent come from the top-level lines, not the custom fields', async () => {
		const wsService = {
			getWorkspaces: async () => [],
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => ({ source: 'default', statuses: [], options: [], initialStatus: 'Todo', removedStatus: 'Removed' }),
			getWorkspaceLabels: async () => []
		} as unknown as IWorkspacesExplorerService;
		const engine = new TicketDataEngine(
			fileService, wsService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
		const data = await engine.getTicketData('/ws', 'ANYAG-0042') as Record<string, unknown>;
		assert.deepStrictEqual(
			[data.status, data.priority, data.parent_ticket_path, data.parent_ticket_id, (data.links as Record<string, string>).link_to],
			// CI-118 / CI-126: the parent comes from the folder (ANYAG-0042 lies in the workspace root), not the stale Parent Path line
			['Blocked', 'High', '/', 'ANYAG-0000', 'ANYAG-0001']
		);
		assert.strictEqual(data.parent_path, undefined, 'no parent_path field any more');
		// CI-151: the old Current AI Agent line (agent profiles were removed) is not part of the ticket data any more
		assert.strictEqual(data.current_ai_agent, undefined);
		assert.deepStrictEqual(data.self_defined_data, { Notes: 'my note', Amount: '42' }, 'only the indented values are custom fields');
		assert.deepStrictEqual(data.labels, ['Dev', 'Verify']);
		assert.strictEqual(await engine.getTicketData('/ws', 'ANYAG-0042', '/status'), 'Blocked');
	});
	test('CI-151: a ticket of the retired type agent (the old AI Agent template) still reads as a normal ticket', async () => {
		const agentTicket = URI.joinPath(ws, 'ANYAG-0050');
		await fileService.writeFile(URI.joinPath(agentTicket, '.agents', 'ticket.md'), VSBuffer.fromString([
			'# ANYAG-0050', '', '## Overview', '', '- **Workspace ID**: ANYAG-0000', '- **Ticket ID**: ANYAG-0050', '- **Ticket Type**: agent',
			'- **Type Definition**: An AI Agent represents an autonomous role-based assistant entity.', '', '### Profile Data', '- **Created By**: User', '',
			'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**: None', '',
			'- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''
		].join('\n')));
		await fileService.writeFile(URI.joinPath(agentTicket, '.agents', 'README.md'), VSBuffer.fromString('# ANYAG-0050\n\n- **Ticket Type**: agent\n- **Title**: Old helper\n- **Description**: A helper made with the old AI Agent template.\n'));
		const wsService = {
			getWorkspaces: async () => [],
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => ({ source: 'default', statuses: [], options: [], initialStatus: 'Todo', removedStatus: 'Removed' }),
			getWorkspaceLabels: async () => []
		} as unknown as IWorkspacesExplorerService;
		const engine = new TicketDataEngine(
			fileService, wsService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
		const data = await engine.getTicketData('/ws', 'ANYAG-0050') as Record<string, unknown>;
		assert.deepStrictEqual([data.ticket_id, data.ticket_type, data.title, data.description, data.status, data.priority],
			['ANYAG-0050', 'agent', 'Old helper', 'A helper made with the old AI Agent template.', 'Todo', 'Medium']);
		assert.strictEqual(data.current_ai_agent, undefined);
		assert.strictEqual(data.agent_profile, undefined);
	});
});
