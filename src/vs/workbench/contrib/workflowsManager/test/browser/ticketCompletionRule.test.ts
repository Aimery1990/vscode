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

suite('CI-75 / UI-52 completion rule — updater, "After a run" precedence, Run Ticket and Its Children', () => {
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
	const worklog = async (path: string) => {
		const dir = URI.joinPath(folder(path), '.agents', 'Worklogs');
		if (!await fileService.exists(dir)) {
			return '';
		}
		const parts: string[] = [];
		for (const c of (await fileService.resolve(dir)).children ?? []) {
			parts.push((await fileService.readFile(c.resource)).value.toString());
		}
		return parts.join('\n');
	};
	const at = () => new Date().toISOString();

	async function family(parentStatus = 'In Progress', parentType: 'checked' | 'plain' = 'checked'): Promise<void> {
		await write('P-1', ticketMd('P-1', parentStatus, parentType, '- **Follow Children**: On\n'));
		await write('P-1/C-1', ticketMd('C-1', 'Done', 'checked'));
		await write('P-1/C-2', ticketMd('C-2', 'Done', 'checked'));
	}

	async function ownRun(updater: ReturnType<typeof getTicketDependencyUpdater>, path: string, record: object): Promise<void> {
		await lastRun(path, { at: at(), runBy: 'User', ...record });
		await updater.onOutcome(folder(path));
		await updater.whenIdle();
	}

	async function changeChild(updater: ReturnType<typeof getTicketDependencyUpdater>, path: string, text: string): Promise<void> {
		await write(path, text);
		await updater.onTicketChanged(folder(path));
		await updater.whenIdle();
	}

	test('the four cases with Follow Children, and re-evaluation when either side changes', async () => {
		await family();
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		await updater.prime([root]);
		// 1. both fine → Done
		await ownRun(updater, 'P-1', { status: 'Completed' });
		assert.strictEqual(await status('P-1'), 'Done');
		assert.ok((await worklog('P-1')).includes('Done: last run passed and all children are Done. → Done'));
		// 2. a later child failure makes the Done parent Blocked without a re-run
		await lastRun('P-1/C-2', { status: 'Failed', at: at(), failedStep: 'Result Is Pass' });
		await changeChild(updater, 'P-1/C-2', ticketMd('C-2', 'In Progress', 'checked'));
		assert.strictEqual(await status('P-1'), 'Blocked');
		assert.ok((await worklog('P-1')).includes('Blocked by child C-2. → Blocked'));
		const tooltip = JSON.parse((await fileService.readFile(URI.joinPath(folder('P-1'), '.agents', 'dependency_outcome.json'))).value.toString()).reason;
		assert.strictEqual(tooltip, 'Blocked by child C-2');
		// 4. both failing
		await ownRun(updater, 'P-1', { status: 'Failed', failedStep: 'Result Is Pass' });
		const state4 = await updater.describeCompletion(folder('P-1'));
		assert.deepStrictEqual(state4?.result.reasons, ['Blocked by child C-2; its last run failed at "Result Is Pass".']);
		// 3. children fine again, own run failed: stays Blocked until re-run
		await lastRun('P-1/C-2', { status: 'Completed', at: at() });
		await changeChild(updater, 'P-1/C-2', ticketMd('C-2', 'Done', 'checked'));
		assert.strictEqual(await status('P-1'), 'Blocked');
		assert.match(updater.updates.at(-1)?.summary ?? '', /^Blocked: last run failed at "Result Is Pass"\. → no change/);
		// re-run passes → Done
		await ownRun(updater, 'P-1', { status: 'Completed' });
		assert.strictEqual(await status('P-1'), 'Done');
	});

	test('CI-88: an Archived child counts like Done for its parent (even with an old failed run), never as failed or blocking', async () => {
		await family();
		await lastRun('P-1/C-2', { status: 'Failed', at: at(), failedStep: 'Result Is Pass' });
		await write('P-1/C-2', ticketMd('C-2', 'Archived', 'checked'));
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		await updater.prime([root]);
		await ownRun(updater, 'P-1', { status: 'Completed' });
		assert.strictEqual(await status('P-1'), 'Done');
		const state = await updater.describeCompletion(folder('P-1'));
		assert.strictEqual(state?.result.result, 'done');
		// an Archived ticket itself is never changed automatically
		await write('P-1', ticketMd('P-1', 'Archived', 'checked', '- **Follow Children**: On\n'));
		await lastRun('P-1/C-1', { status: 'Failed', at: at(), failedStep: 'Result Is Pass' });
		await changeChild(updater, 'P-1/C-1', ticketMd('C-1', 'Blocked', 'checked'));
		assert.strictEqual(await status('P-1'), 'Archived');
	});

	test('waiting: the own run passed but a child is in progress → no change, and dependents see no success', async () => {
		await family('In Progress');
		await write('P-1/C-2', ticketMd('C-2', 'In Progress', 'checked'));
		await write('D-1', ticketMd('D-1', 'In Progress', 'plain', '- **Depends On**: P-1\n- **Follow Children**: On\n'));
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		await updater.prime([root]);
		await ownRun(updater, 'P-1', { status: 'Completed' });
		assert.strictEqual(await status('P-1'), 'In Progress');
		assert.strictEqual(await status('D-1'), 'In Progress', 'the dependent does not read the passed run as Done');
		const state = await updater.describeCompletion(folder('P-1'));
		assert.strictEqual(state?.result.result, 'waiting');
		assert.deepStrictEqual(state?.result.reasons, ['Waiting: C-2 not Done yet.']);
		// the child finishes: the parent and then its dependent become Done
		await changeChild(updater, 'P-1/C-2', ticketMd('C-2', 'Done', 'checked'));
		assert.strictEqual(await status('P-1'), 'Done');
		// UI-52: D-1 (only a text card) has its own run too: it never ran, so it waits (its status is kept)
		assert.strictEqual(await status('D-1'), 'In Progress');
		assert.deepStrictEqual((await updater.describeCompletion(folder('D-1')))?.result.reasons, ['Waiting: not run yet.']);
		await ownRun(updater, 'D-1', { status: 'Completed' });
		assert.strictEqual(await status('D-1'), 'Done');
	});

	test('Depends On: a failed dependency → Blocked with the precise reason', async () => {
		await write('A-1', ticketMd('A-1', 'Done', 'plain'));
		await write('B-1', ticketMd('B-1', 'In Progress', 'checked', '- **Depends On**: A-1\n- **Follow Children**: Off\n'));
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		await updater.prime([root]);
		await ownRun(updater, 'B-1', { status: 'Completed' });
		assert.strictEqual(await status('B-1'), 'In Progress', 'A-1 never ran: waiting');
		await ownRun(updater, 'A-1', { status: 'Failed', failedStep: 'x' });
		assert.strictEqual(await status('B-1'), 'Blocked');
		assert.ok((await worklog('B-1')).includes('Blocked by dependency A-1. → Blocked'));
		await ownRun(updater, 'A-1', { status: 'Completed' });
		assert.strictEqual(await status('B-1'), 'Done');
	});

	test('UI-52: a ticket without runnable cards has its own run too; nothing flips at startup or without a change', async () => {
		await family('In Progress', 'plain');
		await write('P-1/C-2', ticketMd('C-2', 'In Progress', 'checked'));
		await write('Q-1', ticketMd('Q-1', 'Done', 'plain', '- **Follow Children**: On\n'));
		await write('Q-1/K-1', ticketMd('K-1', 'Done', 'checked'));
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		await updater.prime([root]);
		assert.deepStrictEqual([await status('P-1'), await status('Q-1')], ['In Progress', 'Done'], 'the startup baseline changes nothing');
		assert.strictEqual((await updater.describeCompletion(folder('Q-1')))?.result.result, 'waiting', 'Q-1 never ran: its rule waits, but its Done status stays');
		// all children Done, the parent never ran → waiting, its status is kept
		await changeChild(updater, 'P-1/C-2', ticketMd('C-2', 'Done', 'checked'));
		assert.strictEqual(await status('P-1'), 'In Progress');
		assert.deepStrictEqual((await updater.describeCompletion(folder('P-1')))?.result.reasons, ['Waiting: not run yet.']);
		// a child of a Done parent that never ran changes → waiting, the parent stays Done
		await changeChild(updater, 'Q-1/K-1', ticketMd('K-1', 'In Progress', 'checked'));
		assert.strictEqual(await status('Q-1'), 'Done');
		// its run (it has nothing to execute, so it succeeds) → Done
		await ownRun(updater, 'P-1', { status: 'Completed' });
		assert.strictEqual(await status('P-1'), 'Done');
		assert.ok((await worklog('P-1')).includes('Done: last run passed and all children are Done. → Done'));
	});

	test('UI-52: no CI-62 guard: one failed child blocks the parent while the others are not Done', async () => {
		await write('P-1', ticketMd('P-1', 'In Progress', 'plain', '- **Follow Children**: On\n'));
		await write('P-1/C-1', ticketMd('C-1', 'In Progress', 'checked'));
		await write('P-1/C-2', ticketMd('C-2', 'In Progress', 'checked'));
		await write('P-1/C-3', ticketMd('C-3', 'In Progress', 'checked'));
		const updater = getTicketDependencyUpdater(deps);
		updater.invalidate();
		await updater.prime([root]);
		await ownRun(updater, 'P-1/C-1', { status: 'Failed', failedStep: 'Result Is Pass' });
		assert.strictEqual(await status('P-1'), 'Blocked');
		assert.ok((await worklog('P-1')).includes('Blocked by child C-1. → Blocked'));
	});

	test('"After a run" precedence: the rule decides, a status set by the run wins, a stopped run changes nothing', async () => {
		await family('In Progress');
		await write('P-1/C-2', ticketMd('C-2', 'In Progress', 'checked'));
		await write('S-1', ticketMd('S-1', 'In Progress', 'checked', '- **Follow Children**: On\n'));
		getTicketDependencyUpdater(deps).invalidate();
		const decide = (path: string, outcome: 'success' | 'failed' | 'stopped', explicitStatus?: string, statusAtStart = 'In Progress') => decideTicketRunStatus(deps, { ticketFolder: folder(path), schema: CHECKED, outcome, statusAtStart, explicitStatus });
		const ruled = await decide('P-1', 'success');
		assert.deepStrictEqual([ruled.action, ruled.completionRule], ['keep', 'decides'], 'a passed run alone does not set Done while a child is not Done');
		assert.strictEqual((await decide('P-1', 'failed')).completionRule, 'decides');
		const explicit = await decide('P-1', 'success', 'Done');
		assert.deepStrictEqual([explicit.action, explicit.completionRule], ['keep', 'skipped']);
		const stopped = await decide('P-1', 'stopped');
		assert.deepStrictEqual([stopped.action, stopped.completionRule], ['keep', undefined]);
		// no children: the plain setting follows the own run
		const plain = await decide('S-1', 'success');
		assert.deepStrictEqual([plain.action, plain.action === 'set' ? plain.status : '', plain.completionRule], ['set', 'Done', undefined]);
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
