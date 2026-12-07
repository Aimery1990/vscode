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
import { decideTicketRunStatus, IRunCompletionStatusDeps } from '../../browser/runCompletionStatus.js';
import { runTicketWithChildren } from '../../browser/runTicketWithChildren.js';
import { getTicketDependencyUpdater } from '../../browser/ticketDependencyUpdater.js';
import { ITicketRunOptions, ITicketRunResult, ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';

const MAPPING: { [status: string]: CanonicalStatusCategory } = { 'Todo': 'Todo', 'In Progress': 'In Progress', 'Done': 'Done', 'Blocked': 'Blocked', 'Archived': 'Archived', 'Removed': 'Removed' };

/** A ticket.md; `type` "checked" has a Check card, "plain" has only a text card (UI-52: it runs too). */
function ticketMd(id: string, status: string, type: 'checked' | 'plain', extra = ''): string {
	return `# ${id}\n\n## Overview\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: ${type}\n- **Status**: ${status}\n${extra}`;
}

const CHECKED: ICustomModule = { id: 'checked', name: 'checked', color: '#06b6d4', fields: [{ id: 'notes', label: 'Notes', type: 'text' } as ICustomField, { id: 'chk', label: 'Result Is Pass', type: 'check' } as ICustomField] };
const PLAIN: ICustomModule = { id: 'plain', name: 'plain', color: '#06b6d4', fields: [{ id: 'notes', label: 'Notes', type: 'text' } as ICustomField] };

suite('CI-75 / UI-52 completion check (read only), "After a run", Run Ticket and Its Children', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let deps: IRunCompletionStatusDeps;
	const root = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folder = (path: string) => URI.joinPath(root, ...path.split('/'));
	const mdUri = (path: string) => URI.joinPath(folder(path), '.agents', 'ticket.md');

	setup(async () => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(root, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		// CI-95: the tickets' template defines these statuses
		const lifecycle: ITicketStatusInfo = buildTicketStatusInfo(Object.entries(MAPPING).map(([label, category]) => ({ label, category })));
		deps = {
			fileService,
			workspacesExplorerService: { findWorkspaceRootUri: async () => root, getStatusInfoForTicket: async () => lifecycle, getWorkspaceLabels: async () => [] } as unknown as IWorkspacesExplorerService,
			customModulesService: { getCustomModules: async () => [CHECKED, PLAIN] } as unknown as ICustomModulesService,
			logService: new NullLogService()
		};
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const write = (path: string, text: string) => fileService.writeFile(mdUri(path), VSBuffer.fromString(text));
	const status = async (path: string) => /- \*\*Status\*\*: (.*)/.exec((await fileService.readFile(mdUri(path))).value.toString())?.[1];
	const lastRun = (path: string, record: object) => fileService.writeFile(URI.joinPath(folder(path), '.agents', 'last_run.json'), VSBuffer.fromString(JSON.stringify(record)));
	const at = () => new Date().toISOString();

	async function family(parentStatus = 'In Progress', parentType: 'checked' | 'plain' = 'checked'): Promise<void> {
		await write('P-1', ticketMd('P-1', parentStatus, parentType, '- **Follow Children**: On\n'));
		await write('P-1/C-1', ticketMd('C-1', 'Done', 'checked'));
		await write('P-1/C-2', ticketMd('C-2', 'Done', 'checked'));
	}

	test('CI-131: the completion check describes done / blocked / waiting but never changes a status', async () => {
		await family();
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		assert.strictEqual((await updater.describeCompletion(folder('P-1')))?.result.result, 'waiting', 'P-1 never ran');
		await lastRun('P-1', { status: 'Completed', at: at(), runBy: 'User' });
		const done = await updater.describeCompletion(folder('P-1'));
		assert.deepStrictEqual([done?.result.result, done?.result.reasons], ['done', ['Done: last run passed and all children are Done.']]);
		assert.strictEqual(await status('P-1'), 'In Progress', 'nothing writes the status');
		await lastRun('P-1/C-2', { status: 'Failed', at: at(), failedStep: 'Result Is Pass' });
		await write('P-1/C-2', ticketMd('C-2', 'In Progress', 'checked'));
		const blocked = await updater.describeCompletion(folder('P-1'));
		assert.deepStrictEqual([blocked?.result.result, blocked?.result.failedIds], ['blocked', ['C-2']]);
		assert.strictEqual(await status('P-1'), 'In Progress');
		assert.strictEqual(await fileService.exists(URI.joinPath(folder('P-1'), '.agents', 'dependency_outcome.json')), false, 'no rule record is written');
	});

	test('CI-88: an Archived child counts like Done for its parent (even with an old failed run)', async () => {
		await family();
		await lastRun('P-1/C-2', { status: 'Failed', at: at(), failedStep: 'Result Is Pass' });
		await write('P-1/C-2', ticketMd('C-2', 'Archived', 'checked'));
		await lastRun('P-1', { status: 'Completed', at: at(), runBy: 'User' });
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		assert.strictEqual((await updater.describeCompletion(folder('P-1')))?.result.result, 'done');
	});

	test('CI-131: "After a run" follows the ticket\'s own run only, also with Follow Children and Depends On', async () => {
		await family('In Progress');
		await write('P-1/C-2', ticketMd('C-2', 'Blocked', 'checked'));
		await write('D-1', ticketMd('D-1', 'In Progress', 'checked', '- **Depends On**: P-1\n'));
		getTicketDependencyUpdater(deps).invalidate();
		const decide = (path: string, outcome: 'success' | 'failed' | 'stopped', explicitStatus?: string, statusAtStart = 'In Progress') => decideTicketRunStatus(deps, { ticketFolder: folder(path), schema: CHECKED, outcome, statusAtStart, explicitStatus });
		const passed = await decide('P-1', 'success');
		assert.deepStrictEqual([passed.action, passed.action === 'set' ? passed.status : ''], ['set', 'Done'], 'a Blocked child does not hold the parent back');
		const failed = await decide('P-1', 'failed');
		assert.deepStrictEqual([failed.action, failed.action === 'set' ? failed.status : ''], ['set', 'Blocked']);
		const dependent = await decide('D-1', 'success');
		assert.deepStrictEqual([dependent.action, dependent.action === 'set' ? dependent.status : ''], ['set', 'Done'], 'P-1 never ran: Depends On does not matter');
		assert.strictEqual((await decide('P-1', 'success', 'Done')).action, 'keep', 'a status set by the run wins');
		assert.strictEqual((await decide('P-1', 'stopped')).action, 'keep');
	});

	test('Run Ticket and Its Children: post-order, a failing child still lets the parent run, a waiting child does not block', async () => {
		await write('P-1', ticketMd('P-1', 'In Progress', 'checked', '- **Follow Children**: On\n'));
		await write('P-1/C-1', ticketMd('C-1', 'Todo', 'checked'));
		await write('P-1/C-1/G-1', ticketMd('G-1', 'Todo', 'checked'));
		await write('P-1/C-2', ticketMd('C-2', 'Todo', 'checked'));
		await write('P-1/C-3', ticketMd('C-3', 'Todo', 'plain'));
		await write('P-1/C-4', ticketMd('C-4', 'Removed', 'checked'));
		await write('P-1/C-5', ticketMd('C-5', 'Todo', 'checked', '- **Independent from Parent**: Yes\n'));
		getTicketDependencyUpdater(deps).invalidate();
		const ran: string[] = [];
		const runtime = {
			runTicket: (options: ITicketRunOptions) => {
				const id = options.ticketIdOrPath.split('/').pop()!;
				ran.push(`${id}:${options.runBy}`);
				if (id === 'C-2') {
					options.onStepMessage?.({ fieldId: 'gate', fieldLabel: 'Approve', fieldType: 'button_group', message: 'Waiting for your decision' });
					return new Promise<ITicketRunResult>(() => { /* waits for a person */ });
				}
				const fail = id === 'C-1';
				return Promise.resolve({ success: !fail, ticketId: id, ticketName: id, ticketType: 'checked', entityUri: options.ticketIdOrPath, status: fail ? 'failed' : 'success', output: undefined, stepResults: [{ fieldId: 'chk', fieldLabel: 'Result Is Pass', fieldType: 'check', status: fail ? 'failed' : 'success', durationMs: 1, ...(fail ? { error: 'nope' } : {}) }], contextVariables: {}, durationMs: 1 } satisfies ITicketRunResult);
			}
		} as unknown as ITicketWorkflowRuntimeService;
		const progress: string[] = [];
		const summary = await runTicketWithChildren(runtime, deps, { workspaceUri: root, folder: folder('P-1'), runBy: 'User', onProgress: (i, n, id) => progress.push(`${i}/${n} ${id}`) });
		assert.deepStrictEqual(ran, ['G-1:User', 'C-1:User', 'C-2:User', 'C-3:User', 'C-5:User', 'P-1:User']);
		assert.deepStrictEqual(progress, ['1/6 G-1', '2/6 C-1', '3/6 C-2', '4/6 C-3', '5/6 C-5', '6/6 P-1']);
		assert.deepStrictEqual([summary.succeeded, summary.failed, summary.waiting], [['G-1', 'C-3', 'C-5', 'P-1'], ['C-1'], ['C-2']]);
		assert.deepStrictEqual(summary.skipped, [{ id: 'C-4', reason: 'Removed' }], 'UI-52: C-3 (only a text card) runs too');
		assert.deepStrictEqual(summary.plan.map(e => e.id), ['G-1', 'C-1', 'C-2', 'C-3', 'C-5', 'P-1']);
		assert.strictEqual(summary.items.find(i => i.id === 'C-2')?.waitingAt, 'Approve');
		assert.strictEqual(summary.items.find(i => i.id === 'C-1')?.failedStep, 'Result Is Pass');
		// UI-49: the Check result of tickets with Check cards (the template has one); a waiting run has none yet
		assert.deepStrictEqual(summary.items.find(i => i.id === 'G-1')?.checks, { total: 1, passed: 1 });
		assert.deepStrictEqual(summary.items.find(i => i.id === 'C-1')?.checks, { total: 1, passed: 0, failed: 'Result Is Pass' });
		assert.strictEqual(summary.items.find(i => i.id === 'C-2')?.checks, undefined);
	});

	test('Run Ticket and Its Children: cancelling stops the queue', async () => {
		await write('P-1', ticketMd('P-1', 'In Progress', 'checked'));
		await write('P-1/C-1', ticketMd('C-1', 'Todo', 'checked'));
		await write('P-1/C-2', ticketMd('C-2', 'Todo', 'checked'));
		let cancelled = false;
		const ran: string[] = [];
		const runtime = {
			runTicket: async (options: ITicketRunOptions) => {
				const id = options.ticketIdOrPath.split('/').pop()!;
				ran.push(id);
				cancelled = true;
				return { success: true, ticketId: id, ticketName: id, ticketType: 'checked', entityUri: '', status: 'success', output: undefined, stepResults: [], contextVariables: {}, durationMs: 1 } satisfies ITicketRunResult;
			}
		} as unknown as ITicketWorkflowRuntimeService;
		const summary = await runTicketWithChildren(runtime, deps, { workspaceUri: root, folder: folder('P-1'), runBy: 'User', isCancelled: () => cancelled });
		assert.deepStrictEqual(ran, ['C-1']);
		assert.deepStrictEqual(summary.cancelled, ['C-2', 'P-1']);
	});
	test('ANYAG-0349: Run Ticket and Its Children passes rootInputParams to the named ticket\'s run only', async () => {
		await write('P-1', ticketMd('P-1', 'In Progress', 'plain'));
		await write('P-1/C-1', ticketMd('C-1', 'Todo', 'plain'));
		const params: { [id: string]: unknown } = {};
		const runtime = {
			runTicket: async (options: ITicketRunOptions) => {
				const id = options.ticketIdOrPath.split('/').pop()!;
				params[id] = options.inputParams;
				return { success: true, ticketId: id, ticketName: id, ticketType: 'plain', entityUri: '', status: 'success', output: undefined, stepResults: [], contextVariables: {}, durationMs: 1 } satisfies ITicketRunResult;
			}
		} as unknown as ITicketWorkflowRuntimeService;
		await runTicketWithChildren(runtime, deps, { workspaceUri: root, folder: folder('P-1'), runBy: 'AI Agent', rootInputParams: { x: 1 } });
		assert.deepStrictEqual(params, { 'C-1': undefined, 'P-1': { x: 1 } });
	});
});
