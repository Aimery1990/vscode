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
import { flushTicketChangeRecorder, writeTicketFile } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { evaluateCompletion } from '../../../workspacesExplorer/common/ticketCompletionRule.js';
import {
	decideStatusProvenance, describeWaitingWhileBlocked, isAutomaticBlockActorName, latestStatusChange, parseStatusProvenance, serializeStatusProvenance,
	STATUS_PROVENANCE_FILE_NAME
} from '../../../workspacesExplorer/common/ticketStatusProvenance.js';
import { CanonicalStatusCategory, IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { buildTicketStatusInfo, ITicketStatusInfo } from '../../../workspacesExplorer/common/templateStatuses.js';
import { IRunCompletionStatusDeps } from '../../browser/runCompletionStatus.js';
import { TicketDependencyUpdater } from '../../browser/ticketDependencyUpdater.js';
import { defaultInProgressStatus } from '../../common/runCompletionStatus.js';

const MAPPING: { [status: string]: CanonicalStatusCategory } = { 'Todo': 'Todo', 'Doing': 'In Progress', 'Done': 'Done', 'Blocked': 'Blocked', 'Error': 'Error', 'Removed': 'Removed' };

function ticketMd(id: string, status: string, extra = ''): string {
	return `# ${id}\n\n## Overview\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: plain\n- **Status**: ${status}\n${extra}`;
}

const PLAIN: ICustomModule = { id: 'plain', name: 'plain', color: '#06b6d4', fields: [{ id: 'notes', label: 'Notes', type: 'text' } as ICustomField] };

suite('CI-86: status provenance (pure)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('automatic actor names: the completion rule\'s Blocked summaries only', () => {
		assert.ok(isAutomaticBlockActorName('Children ANYAG-0006, ANYAG-0007 failed → Blocked'));
		assert.ok(isAutomaticBlockActorName('Blocked by child C-2. → Blocked'));
		assert.ok(isAutomaticBlockActorName('Blocked: last run failed at "Result Is Pass". → Blocked'));
		assert.ok(!isAutomaticBlockActorName('Ticket Run'));
		assert.ok(!isAutomaticBlockActorName('Daily Report'));
		assert.ok(!isAutomaticBlockActorName(undefined));
	});

	test('marker, then the latest logged status change; unknown → manual', () => {
		const t0 = Date.parse('2026-11-28T07:07:19.000Z');
		const marker = parseStatusProvenance(serializeStatusProvenance('Blocked', 'Completion rule', new Date(t0)));
		assert.strictEqual(marker?.status, 'Blocked');
		assert.strictEqual(parseStatusProvenance('{"status":"Blocked"}'), undefined);
		// the marker of the current status, its own log record
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked', marker, latestLogged: { actor: 'Workflow', actorName: 'x', newStatus: 'Blocked', at: t0 } }), 'automatic');
		// a person changed the status later (Blocked → Todo → Blocked)
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked', marker, latestLogged: { actor: 'User', newStatus: 'Blocked', at: t0 + 60000 } }), 'manual');
		// the marker is for another status
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked', marker: parseStatusProvenance(serializeStatusProvenance('Doing', 'Completion rule', new Date(t0))) }), 'manual');
		// work log fallback
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked', latestLogged: { actor: 'Workflow', actorName: 'Children A-1 failed → Blocked', newStatus: 'Blocked', at: t0 } }), 'automatic');
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked', latestLogged: { actor: 'AI Agent', actorName: 'Coder', newStatus: 'Blocked', at: t0 } }), 'manual');
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked', latestLogged: { actor: 'Workflow', actorName: 'Ticket Run', newStatus: 'Blocked', at: t0 } }), 'manual');
		assert.strictEqual(decideStatusProvenance({ currentStatus: 'Blocked' }), 'manual');
	});

	test('latestStatusChange reads the change records of the log entries', () => {
		const entry = (actorName: string, at: string, to: string) => `---\nupdate_by: Workflow\n---\n### Change Records\n\`\`\`json\n${JSON.stringify([{ field: 'status', label: 'Status', source: 'ticket.md', actor: 'Workflow', actorName, at, kind: 'inline', old: 'Todo', new: to }])}\n\`\`\``;
		const latest = latestStatusChange([entry('B → Blocked', '2026-11-28T07:00:00.000Z', 'Doing'), entry('Children A failed → Blocked', '2026-11-28T08:00:00.000Z', 'Blocked'), 'no records']);
		assert.deepStrictEqual(latest, { actor: 'Workflow', actorName: 'Children A failed → Blocked', newStatus: 'Blocked', at: Date.parse('2026-11-28T08:00:00.000Z') });
	});

	test('the completion text while waiting and Blocked', () => {
		const waiting = evaluateCompletion({ ownRun: { state: 'notRun' }, followChildren: true, followDependencies: false, children: [{ id: 'C-1', outcome: 'unfinished' }], dependencies: [] });
		assert.match(describeWaitingWhileBlocked(waiting, 'automatic', 'Doing').tooltip, /^No child or dependency is blocked any more; the automatic Blocked is cleared to Doing \(Waiting: not run yet; C-1 not Done yet\)$/);
		assert.match(describeWaitingWhileBlocked(waiting, 'manual', 'Doing').tooltip, /^Blocked by a person/);
		assert.strictEqual(defaultInProgressStatus(undefined), 'In Progress');
	});
});

suite('CI-86: an automatic Blocked is cleared when nothing blocks any more', () => {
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
			customModulesService: { getCustomModules: async () => [PLAIN] } as unknown as ICustomModulesService,
			logService: new NullLogService()
		};
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const write = (path: string, text: string) => fileService.writeFile(mdUri(path), VSBuffer.fromString(text));
	const status = async (path: string) => /- \*\*Status\*\*: (.*)/.exec((await fileService.readFile(mdUri(path))).value.toString())?.[1];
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

	async function family(parentStatus = 'Todo'): Promise<void> {
		await write('P-1', ticketMd('P-1', parentStatus));
		await write('P-1/C-1', ticketMd('C-1', 'Todo'));
		await write('P-1/C-2', ticketMd('C-2', 'Done'));
		await write('P-1/C-3', ticketMd('C-3', 'Todo'));
	}

	async function primed(): Promise<TicketDependencyUpdater> {
		const updater = new TicketDependencyUpdater(deps);
		await updater.prime([root]);
		await updater.whenIdle();
		return updater;
	}

	async function change(updater: TicketDependencyUpdater, path: string, text: string): Promise<void> {
		await write(path, text);
		await updater.onTicketChanged(folder(path));
		await updater.whenIdle();
		await flushTicketChangeRecorder();
	}

	/** Sets a status through the change recorder, as `actor` would (a person, or an old automatic entry). */
	async function setStatusAs(path: string, id: string, statusName: string, actor: { kind: 'User' | 'Workflow' | 'AI Agent'; name?: string }): Promise<void> {
		await writeTicketFile(fileService, mdUri(path), ticketMd(id, statusName), actor);
		await flushTicketChangeRecorder();
	}

	test('auto Blocked + the child unblocked → In Progress (workspace status), with a work log entry', async () => {
		await family();
		const updater = await primed();
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Blocked'));
		assert.strictEqual(await status('P-1'), 'Blocked');
		const marker = parseStatusProvenance((await fileService.readFile(URI.joinPath(folder('P-1'), '.agents', STATUS_PROVENANCE_FILE_NAME))).value.toString());
		assert.strictEqual(marker?.status, 'Blocked');
		const blockedState = await updater.describeCompletion(folder('P-1'));
		assert.strictEqual(blockedState?.result.result, 'blocked');
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Todo'));
		assert.strictEqual(await status('P-1'), 'Doing');
		assert.ok((await worklog('P-1')).includes('No child or dependency is blocked any more → Doing'));
		assert.strictEqual(updater.updates.at(-1)?.status, 'Doing');
	});

	test('a Blocked set by a person stays', async () => {
		await family();
		await setStatusAs('P-1', 'P-1', 'Blocked', { kind: 'User' });
		const updater = await primed();
		assert.strictEqual(await status('P-1'), 'Blocked', 'the startup pass leaves it');
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Doing'));
		assert.strictEqual(await status('P-1'), 'Blocked');
		const state = await updater.describeCompletion(folder('P-1'));
		assert.strictEqual(state?.blockedProvenance, 'manual');
		assert.match(state?.result.tooltip ?? '', /^Blocked by a person/);
		// an automatic Blocked (marker), later re-set by a person (via Todo) is the person's
		await setStatusAs('P-1', 'P-1', 'Todo', { kind: 'User' });
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Blocked'));
		assert.strictEqual(await status('P-1'), 'Blocked');
		await fileService.writeFile(URI.joinPath(folder('P-1'), '.agents', STATUS_PROVENANCE_FILE_NAME), VSBuffer.fromString(serializeStatusProvenance('Blocked', 'Completion rule', new Date(Date.now() - 60000))));
		await setStatusAs('P-1', 'P-1', 'Todo', { kind: 'User' });
		await setStatusAs('P-1', 'P-1', 'Blocked', { kind: 'AI Agent', name: 'Coder' });
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Todo'));
		assert.strictEqual(await status('P-1'), 'Blocked');
	});

	test('CI-104: an Error child blocks its parent like Blocked; the parent is unblocked once no child is Blocked or Error', async () => {
		await family();
		const updater = await primed();
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Error'));
		assert.strictEqual(await status('P-1'), 'Blocked', 'an Error child counts as failed');
		assert.strictEqual((await updater.describeCompletion(folder('P-1')))?.result.result, 'blocked');
		await change(updater, 'P-1/C-3', ticketMd('C-3', 'Blocked'));
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Todo'));
		assert.strictEqual(await status('P-1'), 'Blocked', 'C-3 still Blocked');
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Error'));
		await change(updater, 'P-1/C-3', ticketMd('C-3', 'Todo'));
		assert.strictEqual(await status('P-1'), 'Blocked', 'C-1 still Error');
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Doing'));
		assert.strictEqual(await status('P-1'), 'Doing', 'no child is Blocked or Error any more: the automatic Blocked is cleared');
	});

	test('a still-failed child keeps the parent Blocked; all Done + own run passed → Done', async () => {
		await family();
		const updater = await primed();
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Blocked'));
		await change(updater, 'P-1/C-3', ticketMd('C-3', 'Blocked'));
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Todo'));
		assert.strictEqual(await status('P-1'), 'Blocked', 'C-3 still Blocked');
		await change(updater, 'P-1/C-3', ticketMd('C-3', 'Done'));
		assert.strictEqual(await status('P-1'), 'Doing');
		await fileService.writeFile(URI.joinPath(folder('P-1'), '.agents', 'last_run.json'), VSBuffer.fromString(JSON.stringify({ status: 'Completed', at: new Date().toISOString(), runBy: 'User' })));
		await change(updater, 'P-1/C-1', ticketMd('C-1', 'Done'));
		assert.strictEqual(await status('P-1'), 'Done');
	});

	test('work log provenance (no marker) and the startup pass, up the chain', async () => {
		// G-1 ← P-1 ← children; both Blocked automatically before CI-86 (old CI-62 summaries), the children unblocked since
		await write('G-1', ticketMd('G-1', 'Todo'));
		await write('G-1/P-1', ticketMd('P-1', 'Todo'));
		await write('G-1/P-1/C-1', ticketMd('C-1', 'Todo'));
		await write('G-1/P-1/C-2', ticketMd('C-2', 'Done'));
		await write('G-1/H-1', ticketMd('H-1', 'Todo'));
		await setStatusAs('G-1/P-1', 'P-1', 'Blocked', { kind: 'Workflow', name: 'Children C-1 failed → Blocked' });
		await setStatusAs('G-1', 'G-1', 'Blocked', { kind: 'Workflow', name: 'Children P-1 failed → Blocked' });
		// H-1: Blocked by a person, nothing blocks it: stays
		await setStatusAs('G-1/H-1', 'H-1', 'Blocked', { kind: 'User' });
		const updater = await primed();
		await flushTicketChangeRecorder();
		assert.strictEqual(await status('G-1/P-1'), 'Doing');
		assert.ok((await worklog('G-1/P-1')).includes('No child or dependency is blocked any more → Doing'));
		assert.strictEqual(await status('G-1/H-1'), 'Blocked');
		// G-1: its child H-1 is still Blocked (by a person): G-1 stays Blocked
		assert.strictEqual(await status('G-1'), 'Blocked');
		// H-1 unblocked by its person → G-1 clears
		await change(updater, 'G-1/H-1', ticketMd('H-1', 'Todo'));
		assert.strictEqual(await status('G-1'), 'Doing');
	});

	test('the startup pass changes nothing else (Blocked by a failing child, Removed, roots)', async () => {
		await family();
		await write('P-1/C-1', ticketMd('C-1', 'Blocked'));
		await setStatusAs('P-1', 'P-1', 'Blocked', { kind: 'Workflow', name: 'Children C-1 failed → Blocked' });
		await write('R-1', ticketMd('R-1', 'Removed'));
		await write('R-1/K-1', ticketMd('K-1', 'Todo'));
		await primed();
		assert.strictEqual(await status('P-1'), 'Blocked');
		assert.strictEqual(await status('R-1'), 'Removed');
	});
});
