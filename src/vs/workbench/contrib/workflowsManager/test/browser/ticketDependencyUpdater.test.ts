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
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { CanonicalStatusCategory, IWorkspacesExplorerService, IWorkspaceStatusesInfo } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketDependencyUpdater } from '../../browser/ticketDependencyUpdater.js';

const MAPPING: { [status: string]: CanonicalStatusCategory } = { 'Todo': 'Todo', 'In Progress': 'In Progress', 'In Review': 'In Progress', 'Done': 'Done', 'Blocked': 'Blocked', 'Removed': 'Removed' };

function ticketMd(id: string, status: string, result: string, extra = '', type = 'Test Case', follow = 'Off'): string {
	return `# ${id}\n\n## Overview\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: ${type}\n- **Status**: ${status}\n${extra}- **Follow Children**: ${follow}\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Result**: ${result}\n`;
}

/** A user template with a select field; `runOutcome` is only what the template declares (nothing is built in). */
function testCaseTemplate(runOutcome?: { success?: string[]; unsuccessful?: string[] }, settings: Partial<ICustomModule> = {}): ICustomModule {
	return {
		id: 'test-case', name: 'Test Case', color: '#06b6d4',
		fields: [{ id: 'result', label: 'Result', type: 'select', options: ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc'], runOutcome }],
		...settings
	};
}

const DECLARED = { success: ['Pass'], unsuccessful: ['Fail', 'Error', 'Inconc'] };

suite('TicketDependencyUpdater — UI-38 template-declared run outcomes', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let templates: ICustomModule[];
	const root = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folder = (id: string) => URI.joinPath(root, ...id.split('/'));
	const mdUri = (id: string) => URI.joinPath(folder(id), '.agents', 'ticket.md');

	setup(async () => {
		ticketChangeCoalescer.clear();
		templates = [testCaseTemplate(DECLARED)];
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

	test('an option declared unsuccessful applies the "on unsuccessful run" status (default Blocked), recorded in the worklog', async () => {
		const text = await react('T-1', ticketMd('T-1', 'In Progress', 'Not Run'), ticketMd('T-1', 'In Progress', 'Error'));
		assert.ok(text.includes('- **Status**: Blocked\n'), text);
		assert.ok(text.includes('  - **Result**: Error\n'));
		assert.ok(!text.includes('Needs Human'), 'no label is added any more');
		const log = await worklogText('T-1');
		assert.ok(log.includes('Result Error → unsuccessful run → Blocked'), log);
	});

	test('an option declared success applies the "on successful run" status (default Done)', async () => {
		const text = await react('T-2', ticketMd('T-2', 'In Progress', 'Not Run'), ticketMd('T-2', 'In Progress', 'Pass'));
		assert.ok(text.includes('- **Status**: Done\n'), text);
		assert.ok((await worklogText('T-2')).includes('Result Pass → successful run → Done'));
	});

	test('Inconc is just another declared unsuccessful option; an option without outcome changes nothing', async () => {
		assert.ok((await react('T-3', ticketMd('T-3', 'In Progress', 'Pass'), ticketMd('T-3', 'In Progress', 'Inconc'))).includes('- **Status**: Blocked\n'));
		assert.strictEqual(await react('T-4', ticketMd('T-4', 'In Progress', 'Fail'), ticketMd('T-4', 'In Progress', 'Not Run')), ticketMd('T-4', 'In Progress', 'Not Run'));
	});

	test('without a declaration the select field has no effect (also no template)', async () => {
		templates = [testCaseTemplate(undefined)];
		assert.strictEqual(await react('T-5', ticketMd('T-5', 'In Progress', 'Not Run'), ticketMd('T-5', 'In Progress', 'Fail')), ticketMd('T-5', 'In Progress', 'Fail'));
		templates = [];
		assert.strictEqual(await react('T-6', ticketMd('T-6', 'In Progress', 'Not Run'), ticketMd('T-6', 'In Progress', 'Error')), ticketMd('T-6', 'In Progress', 'Error'));
	});

	test('UI-39 successCriteria: only success defined, any other value unsuccessful, notJudged / empty change nothing', async () => {
		templates = [{ ...testCaseTemplate(undefined), fields: [{ id: 'result', label: 'Result', type: 'select', options: ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc'], successCriteria: { values: ['Pass'], notJudged: ['Not Run'] } }] }];
		assert.ok((await react('C-1', ticketMd('C-1', 'In Progress', 'Not Run'), ticketMd('C-1', 'In Progress', 'Error'))).includes('- **Status**: Blocked\n'));
		assert.ok((await react('C-2', ticketMd('C-2', 'In Progress', 'Not Run'), ticketMd('C-2', 'In Progress', 'Pass'))).includes('- **Status**: Done\n'));
		assert.strictEqual(await react('C-3', ticketMd('C-3', 'In Progress', 'Fail'), ticketMd('C-3', 'In Progress', 'Not Run')), ticketMd('C-3', 'In Progress', 'Not Run'));
		assert.strictEqual(await react('C-4', ticketMd('C-4', 'In Progress', 'Fail'), ticketMd('C-4', 'In Progress', '')), ticketMd('C-4', 'In Progress', ''));
	});

	test('UI-39 successCriteria on a text field (any condition) and a number field (range)', async () => {
		templates = [{ ...testCaseTemplate(undefined), fields: [{ id: 'result', label: 'Result', type: 'text', successCriteria: { conditions: [{ op: 'like', value: 'ok*', ignoreCase: true }, { op: 'contains', value: 'passed' }] } }] }];
		assert.ok((await react('X-1', ticketMd('X-1', 'In Progress', ''), ticketMd('X-1', 'In Progress', 'OK - done'))).includes('- **Status**: Done\n'));
		assert.ok((await react('X-2', ticketMd('X-2', 'In Progress', ''), ticketMd('X-2', 'In Progress', 'Not ok'))).includes('- **Status**: Blocked\n'));
		templates = [{ ...testCaseTemplate(undefined), fields: [{ id: 'result', label: 'Result', type: 'number', successCriteria: { min: 0, minInclusive: true, max: 100, maxInclusive: false } }] }];
		assert.ok((await react('N-1', ticketMd('N-1', 'In Progress', ''), ticketMd('N-1', 'In Progress', '99'))).includes('- **Status**: Done\n'));
		assert.ok((await react('N-2', ticketMd('N-2', 'In Progress', ''), ticketMd('N-2', 'In Progress', '100'))).includes('- **Status**: Blocked\n'));
		assert.ok((await react('N-3', ticketMd('N-3', 'In Progress', ''), ticketMd('N-3', 'In Progress', 'abc'))).includes('- **Status**: Blocked\n'), 'invalid number: unsuccessful');
	});

	test('precedence: ticket setting > template setting > default; "Don\'t change" honored; legacy "Status On Failed Run" line read', async () => {
		templates = [testCaseTemplate(DECLARED, { statusOnFailedRun: 'In Review', statusOnSuccessfulRun: '__dont_change__' })];
		assert.ok((await react('P-1', ticketMd('P-1', 'In Progress', 'Not Run'), ticketMd('P-1', 'In Progress', 'Fail'))).includes('- **Status**: In Review\n'), 'template setting');
		assert.strictEqual(await react('P-2', ticketMd('P-2', 'In Progress', 'Not Run'), ticketMd('P-2', 'In Progress', 'Pass')), ticketMd('P-2', 'In Progress', 'Pass'), 'template "Don\'t change"');
		const own = '- **Status On Unsuccessful Run**: Blocked\n';
		assert.ok((await react('P-3', ticketMd('P-3', 'In Progress', 'Not Run', own), ticketMd('P-3', 'In Progress', 'Fail', own))).includes('- **Status**: Blocked\n'), 'ticket setting wins');
		const legacy = '- **Status On Failed Run**: Don\'t change\n';
		assert.strictEqual(await react('P-4', ticketMd('P-4', 'In Progress', 'Not Run', legacy), ticketMd('P-4', 'In Progress', 'Fail', legacy)), ticketMd('P-4', 'In Progress', 'Fail', legacy), 'legacy line, "Don\'t change"');
	});

	test('never back to a Todo status; a Removed ticket is never changed', async () => {
		templates = [testCaseTemplate(DECLARED, { statusOnSuccessfulRun: 'Todo' })];
		assert.strictEqual(await react('Q-1', ticketMd('Q-1', 'In Progress', 'Not Run'), ticketMd('Q-1', 'In Progress', 'Pass')), ticketMd('Q-1', 'In Progress', 'Pass'));
		templates = [testCaseTemplate(DECLARED)];
		assert.strictEqual(await react('Q-2', ticketMd('Q-2', 'Removed', 'Not Run'), ticketMd('Q-2', 'Removed', 'Fail')), ticketMd('Q-2', 'Removed', 'Fail'));
	});

	test('a value unchanged since the baseline does nothing (no sweep of existing tickets)', async () => {
		assert.ok((await react('T-7', ticketMd('T-7', 'Todo', 'Error'), ticketMd('T-7', 'Todo', 'Error'))).includes('- **Status**: Todo\n'));
	});

	test('Follow Children uses the declared outcomes; a parent with a declared field gets its first option of that outcome', async () => {
		// a test-case parent following its two test-case children
		await write('S-1', ticketMd('S-1', 'In Progress', 'Not Run', '', 'Test Case', 'On'));
		await write('S-1/C-1', ticketMd('C-1', 'In Progress', 'Not Run'));
		await write('S-1/C-2', ticketMd('C-2', 'In Progress', 'Not Run'));
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, 'S-1/C-1', ticketMd('C-1', 'In Progress', 'Pass'));
		assert.ok((await read('S-1')).includes('- **Status**: In Progress\n'), 'C-2 still unfinished');
		await change(updater, 'S-1/C-2', ticketMd('C-2', 'In Progress', 'Pass'));
		let parent = await read('S-1');
		assert.ok(parent.includes('- **Status**: Done\n'), parent);
		assert.ok(parent.includes('  - **Result**: Pass\n'), parent);
		// one child unsuccessful (Inconc, a declared unsuccessful option) → parent Blocked and its first unsuccessful option
		await change(updater, 'S-1/C-2', ticketMd('C-2', 'Done', 'Inconc'));
		parent = await read('S-1');
		assert.ok(parent.includes('- **Status**: Blocked\n'), parent);
		assert.ok(parent.includes('  - **Result**: Fail\n'), parent);
	});

	test('Follow Children without a declaration: a child select value means nothing, its status counts', async () => {
		templates = [testCaseTemplate(undefined)];
		await write('S-2', ticketMd('S-2', 'In Progress', 'Not Run', '', 'Task', 'On'));
		await write('S-2/C-3', ticketMd('C-3', 'In Progress', 'Not Run'));
		const updater = createUpdater();
		await updater.prime([root]);
		await change(updater, 'S-2/C-3', ticketMd('C-3', 'In Progress', 'Fail'));
		assert.ok((await read('S-2')).includes('- **Status**: In Progress\n'));
		await change(updater, 'S-2/C-3', ticketMd('C-3', 'Done', 'Fail'));
		const parent = await read('S-2');
		assert.ok(parent.includes('- **Status**: Done\n'), parent);
		assert.ok(parent.includes('  - **Result**: Not Run\n'), 'the parent\'s undeclared field is untouched');
	});
});
