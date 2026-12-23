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
import { readFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

/*
 * CI-236 (ANYAG-0995): an AI that writes AI Agent settings into a Freestyle card's ticket value (anyagent_update_ticket)
 * changes the card's one set of settings (its structure); the value keeps only the run's keys, so no copy can differ
 * from what the card's panel shows.
 */
suite('CI-236 a Freestyle AI Agent card value written by an AI', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	const ws = URI.file('/ws');
	const ticket = URI.joinPath(ws, 'FS-0001');
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const LABEL = 'Reader';
	const stale = { targetProvider: 'aliyun', targetModel: 'qwen3.8-max', agentEffort: 'medium', agentTimeLimitSec: 7200, output: 'old answer', stopReason: 'timeout', round: 2 };

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: FS-0000\n- **Ticket ID**: FS-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(ticket, '.agents', 'freestyle_schema.json'), JSON.stringify({
			id: 'freestyle', name: 'Freestyle', fields: [
				{ id: 'title', label: 'Title', type: 'text' },
				{ id: 'reader', label: LABEL, type: 'ai_agent', agentGoal: 'G', targetProvider: 'custom-openai', targetModel: 'gpu-llm', agentEffort: 'high', agentTimeLimitSec: 0, agentTools: ['tickets.read'] }
			]
		}));
		await write(URI.joinPath(ticket, '.agents', 'ticket.md'), [
			'# FS-0001', '', '## Overview', '', '- **Workspace ID**: FS-0000', '- **Ticket ID**: FS-0001', '- **Ticket Type**: freestyle', '',
			'### Self Defined Data (If any)', '- **Self Defined Data Value**:', `  - **${LABEL}**: ${JSON.stringify(stale)}`, '',
			'- **Status**: Todo', '- **Priority**: Medium', ''
		].join('\n'));
		const wsService = {
			getWorkspaces: async () => [{ name: 'FS', code: 'FS', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'FS',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { }
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(fileService, wsService, {} as IInstantiationService, { userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the settings go into the structure; the value keeps only the run keys', async () => {
		await engine.updateTicket({
			workspace_id: 'FS-0000', ticket_id: 'FS-0001', updates: { [`/Custom/${LABEL}`]: JSON.stringify({ agentEffort: 'low', output: 'old answer', stopReason: 'timeout' }) },
			worklog_record: { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' }
		});
		const field = (await readFreestyleSchema(fileService, ticket))?.fields?.find(f => f.id === 'reader') as unknown as Record<string, unknown>;
		// the new setting is saved; the structure's own model and limit stay (the old copy of the value never wins)
		assert.deepStrictEqual([field.agentEffort, field.targetModel, field.targetProvider, field.agentTimeLimitSec, field.agentGoal], ['low', 'gpu-llm', 'custom-openai', 0, 'G']);
		const raw = await engine.getTicketData('FS-0000', 'FS-0001', `/Custom/${LABEL}`);
		const value = typeof raw === 'string' ? JSON.parse(raw) : raw as Record<string, unknown>;
		assert.deepStrictEqual(value, { output: 'old answer', stopReason: 'timeout' });
	});

	test('a model given in the value replaces the model, provider and key together', async () => {
		await engine.updateTicket({
			workspace_id: 'FS-0000', ticket_id: 'FS-0001', updates: { [`/Custom/${LABEL}`]: { targetModel: 'other-model' } },
			worklog_record: { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' }
		});
		const field = (await readFreestyleSchema(fileService, ticket))?.fields?.find(f => f.id === 'reader') as unknown as Record<string, unknown>;
		assert.deepStrictEqual([field.targetModel, field.targetProvider, field.agentEffort], ['other-model', undefined, 'high']);
	});
});
