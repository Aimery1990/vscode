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
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { CanonicalStatusCategory, IWorkspacesExplorerService, IWorkspaceStatusesInfo } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketDependencyUpdater } from '../../browser/ticketDependencyUpdater.js';

const MAPPING: { [status: string]: CanonicalStatusCategory } = { 'Todo': 'Todo', 'In Progress': 'In Progress', 'Done': 'Done', 'Blocked': 'Blocked', 'Removed': 'Removed' };

function ticketMd(id: string, status: string, result: string, extra = ''): string {
	return `# ${id}\n\n## Overview\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: Test Case\n- **Status**: ${status}\n${extra}- **Follow Children**: Off\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Result**: ${result}\n`;
}

suite('TicketDependencyUpdater — UI-37 test Result reactions', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let labels: { name: string; color: string }[];
	const root = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folder = (id: string) => URI.joinPath(root, id);
	const mdUri = (id: string) => URI.joinPath(folder(id), '.agents', 'ticket.md');

	setup(async () => {
		ticketChangeCoalescer.clear();
		labels = [{ name: 'Needs Human', color: '#f59e0b' }];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(root, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	function createUpdater(): TicketDependencyUpdater {
		const lifecycle: IWorkspaceStatusesInfo = {
			statuses: Object.keys(MAPPING),
			mapping: MAPPING,
			removedStatus: 'Removed',
			initialStatus: 'Todo',
			labels,
			getCategory: (s?: string) => (s && MAPPING[s.trim()]) || 'Todo'
		};
		const workspacesExplorerService = {
			findWorkspaceRootUri: async () => root,
			getWorkspaceStatuses: async () => lifecycle
		} as unknown as IWorkspacesExplorerService;
		const customModulesService = { getCustomModules: async () => [] } as unknown as ICustomModulesService;
		return new TicketDependencyUpdater({ fileService, workspacesExplorerService, customModulesService, logService: new NullLogService() });
	}

	async function read(id: string): Promise<string> {
		return (await fileService.readFile(mdUri(id))).value.toString();
	}

	async function worklogText(id: string): Promise<string> {
		const dir = URI.joinPath(folder(id), '.agents', 'Worklogs');
		if (!await fileService.exists(dir)) {
			return '';
		}
		const parts: string[] = [];
		for (const child of (await fileService.resolve(dir)).children ?? []) {
			parts.push((await fileService.readFile(child.resource)).value.toString());
		}
		return parts.join('\n');
	}

	async function change(updater: TicketDependencyUpdater, id: string, text: string): Promise<void> {
		await fileService.writeFile(mdUri(id), VSBuffer.fromString(text));
		await updater.onTicketChanged(folder(id));
		await updater.whenIdle();
	}

	test('Result Error moves the status to Blocked, recorded like other automatic status changes', async () => {
		await fileService.writeFile(mdUri('T-1'), VSBuffer.fromString(ticketMd('T-1', 'In Progress', 'Not Run')));
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, 'T-1', ticketMd('T-1', 'In Progress', 'Error'));
		const text = await read('T-1');
		assert.ok(text.includes('- **Status**: Blocked\n'), text);
		assert.ok(text.includes('  - **Result**: Error\n'));
		const log = await worklogText('T-1');
		assert.ok(log.includes('Result Error → Blocked'), log);
	});

	test('legacy Result Blocked reads as Error; a ticket already in the Blocked category is left alone', async () => {
		await fileService.writeFile(mdUri('T-2'), VSBuffer.fromString(ticketMd('T-2', 'Todo', 'Not Run')));
		await fileService.writeFile(mdUri('T-3'), VSBuffer.fromString(ticketMd('T-3', 'Blocked', 'Not Run')));
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, 'T-2', ticketMd('T-2', 'Todo', 'Blocked'));
		assert.ok((await read('T-2')).includes('- **Status**: Blocked\n'));
		await change(updater, 'T-3', ticketMd('T-3', 'Blocked', 'Error'));
		assert.strictEqual(await read('T-3'), ticketMd('T-3', 'Blocked', 'Error'));
	});

	test('Result Inconc keeps the status and adds Needs Human when the workspace defines it', async () => {
		await fileService.writeFile(mdUri('T-4'), VSBuffer.fromString(ticketMd('T-4', 'In Progress', 'Not Run')));
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, 'T-4', ticketMd('T-4', 'In Progress', 'Inconc'));
		const text = await read('T-4');
		assert.ok(text.includes('- **Status**: In Progress\n- **Labels**: Needs Human\n'), text);

		labels = [];
		await fileService.writeFile(mdUri('T-5'), VSBuffer.fromString(ticketMd('T-5', 'In Progress', 'Not Run')));
		const other = createUpdater();
		await other.prime([root]);
		await change(other, 'T-5', ticketMd('T-5', 'In Progress', 'Inconc'));
		assert.strictEqual(await read('T-5'), ticketMd('T-5', 'In Progress', 'Inconc'));
	});

	test('a Result unchanged since the baseline does nothing (no sweep of existing tickets)', async () => {
		await fileService.writeFile(mdUri('T-6'), VSBuffer.fromString(ticketMd('T-6', 'Todo', 'Error')));
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, 'T-6', ticketMd('T-6', 'Todo', 'Error'));
		assert.ok((await read('T-6')).includes('- **Status**: Todo\n'));
	});
});
