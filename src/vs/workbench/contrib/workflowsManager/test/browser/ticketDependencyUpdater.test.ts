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
import { CanonicalStatusCategory, IWorkspacesExplorerService, IWorkspaceStatusesInfo } from '../../../workspacesExplorer/common/workspacesExplorer.js';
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

suite('TicketDependencyUpdater — CI-72: field values are never judged', () => {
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

	function createUpdater(): TicketDependencyUpdater {
		const lifecycle: IWorkspaceStatusesInfo = {
			statuses: Object.keys(MAPPING),
			mapping: MAPPING,
			removedStatus: 'Removed',
			initialStatus: 'Todo',
			labels: [{ name: 'Needs Human', color: '#f59e0b' }],
			getCategory: (s?: string) => (s && MAPPING[s.trim()]) || 'Todo'
		};
		const workspacesExplorerService = {
			findWorkspaceRootUri: async () => root,
			getWorkspaceStatuses: async () => lifecycle
		} as unknown as IWorkspacesExplorerService;
		const customModulesService = { getCustomModules: async () => templates } as unknown as ICustomModulesService;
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

	async function write(id: string, text: string): Promise<void> {
		await fileService.writeFile(mdUri(id), VSBuffer.fromString(text));
	}

	async function change(updater: TicketDependencyUpdater, id: string, text: string): Promise<void> {
		await write(id, text);
		await updater.onTicketChanged(folder(id));
		await updater.whenIdle();
	}

	/** Primes an updater with `id` at `before`, then changes it to `after`; returns the resulting ticket.md. */
	async function react(id: string, before: string, after: string): Promise<string> {
		await write(id, before);
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, id, after);
		return read(id);
	}

	test('changing a select to "Error" / "Pass" changes nothing, even with legacy runOutcome / successCriteria in the template', async () => {
		assert.strictEqual(await react('T-1', ticketMd('T-1', 'In Progress', 'Not Run'), ticketMd('T-1', 'In Progress', 'Error')), ticketMd('T-1', 'In Progress', 'Error'));
		assert.strictEqual(await react('T-2', ticketMd('T-2', 'In Progress', 'Not Run'), ticketMd('T-2', 'In Progress', 'Pass')), ticketMd('T-2', 'In Progress', 'Pass'));
		assert.strictEqual(await worklogText('T-1'), '', 'no automatic change is recorded');
		templates = [];
		assert.strictEqual(await react('T-3', ticketMd('T-3', 'In Progress', 'Not Run'), ticketMd('T-3', 'In Progress', 'Fail')), ticketMd('T-3', 'In Progress', 'Fail'));
	});

	test('Follow Children follows the children\'s statuses only; the parent\'s fields are never written', async () => {
		await write('S-1', ticketMd('S-1', 'In Progress', 'Not Run', '', 'Test Case', 'On'));
		await write('S-1/C-1', ticketMd('C-1', 'In Progress', 'Not Run'));
		await write('S-1/C-2', ticketMd('C-2', 'In Progress', 'Not Run'));
		const updater = createUpdater();
		await updater.prime([root]);
		// a child's Result value alone means nothing
		await change(updater, 'S-1/C-1', ticketMd('C-1', 'In Progress', 'Pass'));
		assert.strictEqual(await read('S-1'), ticketMd('S-1', 'In Progress', 'Not Run', '', 'Test Case', 'On'));
		await change(updater, 'S-1/C-1', ticketMd('C-1', 'Done', 'Error'));
		assert.ok((await read('S-1')).includes('- **Status**: In Progress\n'), 'C-2 still unfinished');
		await change(updater, 'S-1/C-2', ticketMd('C-2', 'Done', 'Fail'));
		assert.ok((await read('S-1')).includes('- **Status**: In Progress\n'), 'UI-52: S-1 never ran: it waits');
		// S-1's own run passes: Done
		await fileService.writeFile(URI.joinPath(folder('S-1'), '.agents', 'last_run.json'), VSBuffer.fromString(JSON.stringify({ status: 'Completed', at: new Date().toISOString(), runBy: 'User' })));
		await updater.onOutcome(folder('S-1'));
		await updater.whenIdle();
		let parent = await read('S-1');
		assert.ok(parent.includes('- **Status**: Done\n'), parent);
		assert.ok(parent.includes('  - **Result**: Not Run\n'), 'the parent\'s field is untouched');
		// a Blocked child → the parent's "on unsuccessful run" status
		await change(updater, 'S-1/C-2', ticketMd('C-2', 'Blocked', 'Pass'));
		parent = await read('S-1');
		assert.ok(parent.includes('- **Status**: Blocked\n'), parent);
		assert.ok(parent.includes('  - **Result**: Not Run\n'), parent);
	});
});
