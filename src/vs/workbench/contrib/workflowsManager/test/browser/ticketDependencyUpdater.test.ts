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
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { CanonicalStatusCategory, IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { buildTicketStatusInfo, ITicketStatusInfo } from '../../../workspacesExplorer/common/templateStatuses.js';
import { TicketDependencyUpdater } from '../../browser/ticketDependencyUpdater.js';

const MAPPING: { [status: string]: CanonicalStatusCategory } = { 'Todo': 'Todo', 'In Progress': 'In Progress', 'In Review': 'In Progress', 'Done': 'Done', 'Blocked': 'Blocked', 'Removed': 'Removed' };

function ticketMd(id: string, status: string, result: string, extra = '', type = 'Test Case', follow = 'Off'): string {
	return `# ${id}\n\n## Overview\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: ${type}\n- **Status**: ${status}\n${extra}- **Follow Children**: ${follow}\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Result**: ${result}\n`;
}

/**
 * A user template with a select field, written before CI-72: it still carries the UI-38 `runOutcome` and the UI-39
 * `successCriteria` keys (typed loosely, as a YAML file can hold anything). They must be ignored.
 */
function legacyTestCaseTemplate(settings: Partial<ICustomModule> = {}): ICustomModule {
	const result = { id: 'result', label: 'Result', type: 'select', options: ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc'], runOutcome: { success: ['Pass'], unsuccessful: ['Fail', 'Error', 'Inconc'] }, successCriteria: { values: ['Pass'], notJudged: ['Not Run'] } };
	return { id: 'test-case', name: 'Test Case', color: '#06b6d4', fields: [result as unknown as ICustomField], ...settings };
}

suite('TicketDependencyUpdater — ticket index and read-only completion check (CI-131)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let templates: ICustomModule[];
	const root = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folder = (id: string) => URI.joinPath(root, ...id.split('/'));
	const mdUri = (id: string) => URI.joinPath(folder(id), '.agents', 'ticket.md');

	setup(async () => {
		ticketChangeCoalescer.clear();
		templates = [legacyTestCaseTemplate()];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(root, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	function createUpdater(statusInfoOf?: (ticketFolder: URI) => Promise<ITicketStatusInfo>): TicketDependencyUpdater {
		// CI-95: the tickets' template defines these statuses
		const lifecycle: ITicketStatusInfo = buildTicketStatusInfo(Object.entries(MAPPING).map(([label, category]) => ({ label, category })));
		const workspacesExplorerService = {
			findWorkspaceRootUri: async () => root,
			getStatusInfoForTicket: statusInfoOf ?? (async () => lifecycle), getWorkspaceLabels: async () => [{ name: 'Needs Human', color: '#f59e0b' }]
		} as unknown as IWorkspacesExplorerService;
		const customModulesService = { getCustomModules: async () => templates } as unknown as ICustomModulesService;
		return new TicketDependencyUpdater({ fileService, workspacesExplorerService, customModulesService, logService: new NullLogService() });
	}

	async function write(id: string, text: string): Promise<void> {
		await fileService.writeFile(mdUri(id), VSBuffer.fromString(text));
	}

	const passedRun = (id: string) => fileService.writeFile(URI.joinPath(folder(id), '.agents', 'last_run.json'), VSBuffer.fromString(JSON.stringify({ status: 'Completed', at: new Date().toISOString(), runBy: 'User' })));

	test('the index finds nested tickets by ID (the run order of "Run Ticket and Its Children" uses it)', async () => {
		await write('S-1', ticketMd('S-1', 'In Progress', 'Not Run', '', 'Test Case', 'On'));
		await write('S-1/C-1', ticketMd('C-1', 'In Progress', 'Not Run'));
		const folders = await createUpdater().ticketFoldersById(folder('S-1'));
		assert.deepStrictEqual([...folders.keys()].sort(), ['C-1', 'S-1']);
		assert.strictEqual(folders.get('C-1')?.toString(), folder('S-1/C-1').toString());
	});

	test('CI-72 / CI-95 / CI-64: the completion check reads children\'s statuses by their own template, never field values; Independent children are left out', async () => {
		// the Bug template calls its Done-category status "Review" (the name alone would guess In Progress)
		const bug = buildTicketStatusInfo([{ label: 'Open', category: 'Todo' }, { label: 'Review', category: 'Done' }, { label: 'Stuck', category: 'Blocked' }]);
		const testCase = buildTicketStatusInfo(Object.entries(MAPPING).map(([label, category]) => ({ label, category })));
		const byTemplate = async (ticketFolder: URI) => /\*\*Ticket Type\*\*: Bug/.test((await fileService.readFile(URI.joinPath(ticketFolder, '.agents', 'ticket.md'))).value.toString()) ? bug : testCase;
		await write('S-1', ticketMd('S-1', 'In Progress', 'Not Run', '', 'Test Case', 'On'));
		await write('S-1/C-1', ticketMd('C-1', 'Review', 'Error', '', 'Bug'));
		await write('S-1/C-2', ticketMd('C-2', 'Done', 'Fail'));
		await write('S-1/C-3', ticketMd('C-3', 'Stuck', 'Pass', '- **Independent from Parent**: Yes\n', 'Bug'));
		await passedRun('S-1');
		const before = (await fileService.readFile(mdUri('S-1'))).value.toString();
		const state = await createUpdater(byTemplate).describeCompletion(folder('S-1'));
		assert.deepStrictEqual([state?.result.result, state?.input.children.map(c => c.id)], ['done', ['C-1', 'C-2']]);
		assert.strictEqual((await fileService.readFile(mdUri('S-1'))).value.toString(), before, 'read only');
	});
});
