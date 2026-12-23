/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { FakeLlmTransport } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketLastRunRecord } from '../../../workspacesExplorer/common/ticketFailure.js';
import { readTicketStatus } from '../../../workspacesExplorer/common/workspaceLifecycle.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketRunLocation } from '../../browser/ticketRunLocation.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-243 (ANYAG-1003) follow-up: a ticket moved or renamed WHILE it runs. The run used to write its results
 * (ticket.md, the card value, last_run.json, the work log) to the place it started in: an empty copy of the old
 * folder appeared there and the moved ticket had no results. Now every write goes where the ticket is at that time.
 */

const ROOT = URI.file('/ws');
const OLD = URI.joinPath(ROOT, 'Plans', 'T-1');
const NEW = URI.joinPath(ROOT, 'Done', 'T-1 renamed');
const LABEL = 'Reader';

const STRUCTURE = {
	id: 'reader', name: 'Freestyle', color: '#2dd4bf', fields: [
		{ id: 'ai_agent_1', label: LABEL, type: 'ai_agent', agentGoal: 'Say hello.', agentTimeLimitSec: 0, agentMaxSteps: 0, agentMaxTokens: 0, targetProvider: 'custom-openai', targetModel: 'gpu-llm', targetCredentialId: 'cred-gpu', agentEffort: 'low', agentAutoModel: false, agentTools: [] }
	]
};

const TICKET_MD = [
	'# T-1', '', '## Overview', '', '- **Workspace ID**: WS-0000', '- **Ticket ID**: T-1', '- **Ticket Type**: freestyle', '',
	'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**: None', '',
	'- **Status**: Todo', '- **Priority**: Medium', ''
].join('\n');

suite('CI-243 a ticket moved while it runs gets its results in the new place', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let provider: InMemoryFileSystemProvider;
	let runtime: TicketWorkflowRuntime;
	/** What happens to the ticket while the model "thinks" (once, on the first model call). */
	let duringRun: (() => Promise<void>) | undefined;

	setup(async () => {
		ticketChangeCoalescer.clear();
		duringRun = undefined;
		fileService = disposables.add(new FileService(new NullLogService()));
		provider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(Schemas.file, provider));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		await fileService.createFolder(URI.joinPath(ROOT, 'Done'));
		await fileService.writeFile(URI.joinPath(OLD, '.agents', 'freestyle_schema.json'), VSBuffer.fromString(JSON.stringify(STRUCTURE, null, 2)));
		await fileService.writeFile(URI.joinPath(OLD, '.agents', 'ticket.md'), VSBuffer.fromString(TICKET_MD));
		const services = new Map<unknown, unknown>([
			[IAgentCredentialService, {
				getCredentials: async () => [{ id: 'cred-gpu', name: 'GPU server', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['gpu-llm'] }],
				getDefaultModel: () => undefined,
				getApiKey: async () => 'k'
			}],
			[ILanguageModelToolsService, { getTool: () => undefined, invokeTool: async () => ({ content: [] }) }]
		]);
		const accessor: ServicesAccessor = {
			get: <T>(id: unknown): T => {
				if (!services.has(id)) {
					throw new Error('service not available in the test');
				}
				return services.get(id) as T;
			}
		};
		const instantiation = { invokeFunction: <R>(fn: (a: ServicesAccessor) => R): R => fn(accessor) } as unknown as IInstantiationService;
		const entity = { getAllSnapshots: () => [], getSnapshot: () => undefined, saveSnapshot: async () => { } } as unknown as IEntityPersistenceService;
		const customModules = { getCustomModules: async () => [], getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type') } as unknown as ICustomModulesService;
		const explorer = { findWorkspaceRootUri: async () => ROOT, getWorkspaces: async () => [], getStatusInfoForTicket: async () => undefined } as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, instantiation, new NullLogService(), explorer, {} as ITerminalService);
		const fake = new FakeLlmTransport(() => ({ text: 'Hello from the moved ticket.' }));
		runtime.aiAgentTransportForTests = {
			request: async (o: IRequestOptions, t: CancellationToken) => {
				const step = duringRun;
				duringRun = undefined;
				await step?.();
				return fake.request(o, t);
			}
		};
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const text = async (uri: URI) => (await fileService.readFile(uri)).value.toString();

	async function run() {
		const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: OLD.fsPath, runBy: 'User' });
		await flushTicketChangeRecorder();
		return res;
	}

	/** The card's value as stored in the ticket at `folder` (ticket.md, or its field file). */
	async function cardOutput(folder: URI): Promise<unknown> {
		const value = (await runtime.getTicket(ROOT, folder.fsPath)).customMetadata?.[LABEL];
		const card = typeof value === 'string' ? JSON.parse(value) : value as Record<string, unknown> | undefined;
		return card?.output;
	}

	async function assertResultsIn(folder: URI): Promise<void> {
		assert.strictEqual(await cardOutput(folder), 'Hello from the moved ticket.', 'the card value is in the ticket');
		assert.strictEqual(readTicketStatus(await text(URI.joinPath(folder, '.agents', 'ticket.md'))), 'Todo', 'ticket.md keeps its structure');
		const last = await readTicketLastRunRecord(fileService, folder);
		assert.strictEqual(last?.status, 'Completed', 'last_run.json is in the ticket');
		const logs = (await fileService.resolve(URI.joinPath(folder, '.agents', 'Worklogs'))).children ?? [];
		assert.ok(logs.length > 0, 'the work log entry is in the ticket');
	}

	async function assertResultsInNewPlace(): Promise<void> {
		assert.strictEqual(await fileService.exists(OLD), false, 'no copy of the old folder');
		await assertResultsIn(NEW);
	}

	test('moved and renamed in the app (a file service move) during the run', async () => {
		duringRun = async () => { await fileService.move(OLD, NEW); };
		const res = await run();
		assert.strictEqual(res.success, true, res.error);
		await assertResultsInNewPlace();
	});

	test('its parent folder moved in the app during the run', async () => {
		const parentNew = URI.joinPath(ROOT, 'Done', 'Plans');
		duringRun = async () => { await fileService.move(URI.joinPath(ROOT, 'Plans'), parentNew); };
		const res = await run();
		assert.strictEqual(res.success, true, res.error);
		const moved = URI.joinPath(parentNew, 'T-1');
		assert.strictEqual(await fileService.exists(URI.joinPath(ROOT, 'Plans')), false, 'no copy of the old parent folder');
		await assertResultsIn(moved);
	});

	test('moved outside the app (no move event): found by its Ticket ID', async () => {
		duringRun = async () => { await provider.rename(OLD, NEW, { overwrite: false }); };
		const res = await run();
		assert.strictEqual(res.success, true, res.error);
		await assertResultsInNewPlace();
	});

	test('deleted during the run: nothing is written, the old folder is not created again', async () => {
		duringRun = async () => { await fileService.del(OLD, { recursive: true }); };
		await run();
		assert.strictEqual(await fileService.exists(OLD), false);
		assert.strictEqual(await fileService.exists(URI.joinPath(ROOT, 'Plans')), true, 'the parent stays as it was');
		assert.deepStrictEqual(((await fileService.resolve(URI.joinPath(ROOT, 'Plans'))).children ?? []).map(c => c.name), []);
	});

	test('a run without a move still writes to its ticket', async () => {
		const res = await run();
		assert.strictEqual(res.success, true, res.error);
		await assertResultsIn(OLD);
	});

	test('TicketRunLocation follows moves of the ticket and of its parents, ignores others', async () => {
		const loc = new TicketRunLocation(fileService, URI.joinPath(OLD, '.agents', 'ticket.md'), 'T-1', ROOT);
		try {
			await fileService.createFolder(URI.joinPath(ROOT, 'Other'));
			await fileService.move(URI.joinPath(ROOT, 'Other'), URI.joinPath(ROOT, 'Other 2'));
			assert.strictEqual(loc.folder.path, OLD.path, 'an unrelated move changes nothing');
			await fileService.move(OLD, NEW);
			assert.strictEqual(loc.folder.path, NEW.path);
			assert.strictEqual(loc.current.path, URI.joinPath(NEW, '.agents', 'ticket.md').path, 'the same kind of URI as at the start');
			await fileService.move(URI.joinPath(ROOT, 'Done'), URI.joinPath(ROOT, 'Archive'));
			assert.strictEqual(loc.folder.path, URI.joinPath(ROOT, 'Archive', 'T-1 renamed').path);
			assert.strictEqual((await loc.resolve())?.path, URI.joinPath(ROOT, 'Archive', 'T-1 renamed', '.agents', 'ticket.md').path);
			await fileService.del(URI.joinPath(ROOT, 'Archive'), { recursive: true });
			assert.strictEqual(await loc.resolve(), undefined, 'gone: nowhere to write');
		} finally {
			loc.dispose();
		}
	});
});
