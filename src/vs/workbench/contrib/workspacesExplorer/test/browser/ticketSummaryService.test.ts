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
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentCredentialService, IAgentModelReference } from '../../../agentsManager/common/agentsManager.js';
import { flushTicketChangeRecorder, writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { TicketSummaryService } from '../../browser/ticketSummaryService.js';
import { TicketWorklogStorage } from '../../browser/ticketWorklogStorage.js';
import { ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { buildTicketStatusInfo, DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { parseTicketSummary, TICKET_SUMMARY_AUTO_STORAGE_KEY, TICKET_SUMMARY_NO_MODEL_MESSAGE } from '../../common/ticketSummary.js';
import { IOldRunProtection } from '../../../aiAgent/browser/oldRunProtection.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';

const TICKET_MD = '# DEMO-0001\n\n## Overview\n\n- **Workspace ID**: DEMO-0000\n- **Ticket ID**: DEMO-0001\n- **Ticket Type**: task\n\n- **Status**: Todo\n- **Priority**: Medium\n';
const README_MD = '# DEMO-0001\n\n- **Title**: Summary demo\n- **Description**: None\n';
const MODEL_ANSWER = '## Goal\nShip the demo.\n## Current state\nIn progress.\n## Key decisions\n- 2026-12-14 · Use plan B · Ticket_DEMO-0001_20261214_100100_001.log\n## Open items\n- None\n## Recent changes\n- Entries added.';

/*
 * CI-163 (ANYAG-0704): the summary service on an in-memory ticket with a scripted model: no model -> nothing; a request
 * makes the summary with covers_until; the next one gets the old summary and only the new entries; nothing new; a
 * failing model; 10 new entries make one by themselves; a Done status makes one; the AI read gives the entries after it.
 */
suite('CI-163 ticket summary service', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/DEMO-0001' });
	const agents = URI.joinPath(ticket, '.agents');
	let model: IAgentModelReference | undefined;
	let calls: { prompt: string; system?: string; modelId: string }[];
	let reply: { success: boolean; text?: string; error?: string };
	const credentials = {
		getDefaultModel: () => model,
		executePrompt: async (modelId: string, prompt: string, system?: string) => { calls.push({ modelId, prompt, system }); return reply; }
	} as unknown as IAgentCredentialService;
	const statusInfo = buildTicketStatusInfo([{ id: 'todo', label: 'Todo', category: 'Todo' }, { id: 'shipped', label: 'Shipped', category: 'Done' }]);
	const workspaces = { getStatusInfoForTicket: async () => statusInfo ?? DEFAULT_TICKET_STATUS_INFO } as unknown as IWorkspacesExplorerService;
	let service: TicketSummaryService;
	let storage: TicketWorklogStorage;
	let settings: InMemoryStorageService;
	let minute = 0;

	setup(async () => {
		ticketChangeCoalescer.clear();
		TicketSummaryService.debounceMs = 20;
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(agents, 'ticket.md'), VSBuffer.fromString(TICKET_MD));
		await fileService.writeFile(URI.joinPath(agents, 'README.md'), VSBuffer.fromString(README_MD));
		model = { providerId: 'custom-openai', modelId: 'scripted', credentialId: 'c1' };
		calls = [];
		reply = { success: true, text: MODEL_ANSWER };
		minute = 0;
		settings = disposables.add(new InMemoryStorageService());
		service = disposables.add(new TicketSummaryService(fileService, credentials, workspaces, new NullLogService(), settings, { workLog: async (_folder: URI, text: string) => text } as unknown as IOldRunProtection));
		storage = new TicketWorklogStorage(fileService);
	});
	teardown(() => {
		TicketSummaryService.debounceMs = 1500;
		TicketSummaryService.autoPerHour = 20;
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	async function addEntries(n: number, tag = 'E', updateBy = 'User'): Promise<string[]> {
		const files: string[] = [];
		for (let i = 0; i < n; i++) {
			minute++;
			const at = new Date(2026, 11, 14, 10, minute, 0);
			const e = await storage.saveWorklog(ticket, { raw_content: `## Entry ${tag}${minute}\n\nbody ${tag}${minute}`, update_by: updateBy }, { customDate: at });
			files.push(e.meta.partFiles[0]);
		}
		return files;
	}
	const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
	async function waitFor(fn: () => Promise<boolean>, ms = 3000): Promise<boolean> {
		const t = Date.now();
		while (Date.now() - t < ms) {
			if (await fn()) {
				return true;
			}
			await wait(20);
		}
		return false;
	}
	const summaryFile = () => URI.joinPath(agents, 'summary.md');

	test('no model set up: nothing is made, a plain sentence', async () => {
		model = undefined;
		await addEntries(2);
		const r = await service.refresh(ticket, 'manual');
		assert.strictEqual(r.status, 'no-model');
		assert.strictEqual(r.status === 'no-model' && r.message, TICKET_SUMMARY_NO_MODEL_MESSAGE);
		assert.strictEqual(calls.length, 0);
		assert.ok(!await fileService.exists(summaryFile()));
	});

	test('a request makes summary.md with covers_until = the newest entry; the next request is incremental', async () => {
		const first = await addEntries(3, 'A');
		const r1 = await service.refresh(ticket, 'manual');
		assert.strictEqual(r1.status, 'made');
		const s1 = parseTicketSummary((await fileService.readFile(summaryFile())).value.toString())!;
		assert.strictEqual(s1.ticket, 'DEMO-0001');
		assert.strictEqual(s1.coversUntil, first[2]);
		assert.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s1.updated));
		assert.ok(s1.body.startsWith('## Goal\nShip the demo.'));
		assert.strictEqual(calls[0].modelId, 'scripted');
		assert.ok(calls[0].system?.includes('## Key decisions'));
		assert.ok(calls[0].prompt.includes('(none: this is the first summary)'));
		assert.ok(calls[0].prompt.includes('body A1') && calls[0].prompt.includes('body A3'));
		assert.ok(calls[0].prompt.includes('"Summary demo"') && calls[0].prompt.includes('status now: Todo'));

		const second = await addEntries(2, 'B');
		const r2 = await service.refresh(ticket, 'ai');
		assert.strictEqual(r2.status, 'made');
		const p2 = calls[1].prompt;
		assert.ok(p2.includes('Ship the demo.'), 'the old summary is given');
		assert.ok(p2.includes('body B4') && p2.includes('body B5'), 'the new entries are given');
		assert.ok(!p2.includes('body A1') && !p2.includes('body A3'), 'the covered entries are not given again');
		assert.strictEqual(parseTicketSummary((await fileService.readFile(summaryFile())).value.toString())!.coversUntil, second[1]);

		const r3 = await service.refresh(ticket, 'manual');
		assert.strictEqual(r3.status, 'no-new-entries');
		assert.strictEqual(calls.length, 2, 'no model call when nothing is new');
	});

	test('a failing model: status failed with the original error; no file', async () => {
		reply = { success: false, error: 'HTTP 401: Incorrect API key provided' };
		await addEntries(1);
		const r = await service.refresh(ticket, 'manual');
		assert.strictEqual(r.status, 'failed');
		assert.ok(r.status === 'failed' && r.error === 'HTTP 401: Incorrect API key provided' && /Original error: HTTP 401/.test(r.message));
		assert.ok(!await fileService.exists(summaryFile()));
	});

	test('10 new entries make a summary by themselves; 9 do not', async () => {
		await addEntries(9);
		await wait(150);
		assert.strictEqual(calls.length, 0, '9 entries: no summary');
		await addEntries(1);
		assert.ok(await waitFor(() => fileService.exists(summaryFile())), 'the 10th entry makes the summary');
		assert.strictEqual(calls.length, 1);
		const s = parseTicketSummary((await fileService.readFile(summaryFile())).value.toString())!;
		assert.ok(s.coversUntil.endsWith('.log'));
		// 3 more: under the trigger again (counted after covers_until)
		await addEntries(3);
		await wait(150);
		assert.strictEqual(calls.length, 1);
	});

	test('CI-294: a ticket deleted right after its last entry, or while its summary is made, stays deleted', async () => {
		await addEntries(1);
		await fileService.del(ticket, { recursive: true });
		await wait(150);
		assert.strictEqual(await fileService.exists(ticket), false, 'the automatic check does not bring the folder back');

		await fileService.writeFile(URI.joinPath(agents, 'ticket.md'), VSBuffer.fromString(TICKET_MD));
		await addEntries(1, 'E', 'Workflow');
		const real = credentials.executePrompt;
		(credentials as { executePrompt: unknown }).executePrompt = async () => { await fileService.del(ticket, { recursive: true }); return reply; };
		const r = await service.refresh(ticket, 'manual').finally(() => { (credentials as { executePrompt: unknown }).executePrompt = real; });
		assert.strictEqual(r.status, 'failed');
		assert.strictEqual(await fileService.exists(ticket), false);
	});

	test('a status of the Done category makes a closing summary; another status does not', async () => {
		await addEntries(2);
		const md = URI.joinPath(agents, 'ticket.md');
		await writeTicketFile(fileService, md, TICKET_MD.replace('- **Status**: Todo', '- **Status**: Blocked'), 'User');
		await flushTicketChangeRecorder();
		await wait(150);
		assert.strictEqual(calls.length, 0, 'Blocked does not close the ticket');
		await writeTicketFile(fileService, md, TICKET_MD.replace('- **Status**: Todo', '- **Status**: Shipped'), 'User');
		await flushTicketChangeRecorder();
		assert.ok(await waitFor(() => fileService.exists(summaryFile())), 'Shipped (Done category) makes the summary');
		assert.strictEqual(calls.length, 1);
		assert.ok(calls[0].prompt.includes('status now: Shipped'));
	});

	test('workflow runs never start an automatic summary (entries or Done); the AI does', async () => {
		await addEntries(12, 'W', 'Workflow Execution');
		await wait(150);
		assert.strictEqual(calls.length, 0, '12 entries of a run: no summary');
		const md = URI.joinPath(agents, 'ticket.md');
		await writeTicketFile(fileService, md, TICKET_MD.replace('- **Status**: Todo', '- **Status**: Shipped'), { kind: 'Workflow', name: 'Ticket Run' });
		await flushTicketChangeRecorder();
		await wait(150);
		assert.strictEqual(calls.length, 0, 'Done set by a run: no summary');
		await writeTicketFile(fileService, md, TICKET_MD.replace('- **Status**: Todo', '- **Status**: Removed'), 'AI Agent');
		await flushTicketChangeRecorder();
		assert.ok(await waitFor(() => fileService.exists(summaryFile())), 'Removed set by the AI makes the summary');
		assert.strictEqual(calls.length, 1);
	});

	test('the hourly limit of automatic summaries; a request is never limited', async () => {
		TicketSummaryService.autoPerHour = 1;
		await addEntries(10);
		assert.ok(await waitFor(() => fileService.exists(summaryFile())));
		assert.strictEqual(calls.length, 1);
		await addEntries(10);
		await wait(200);
		assert.strictEqual(calls.length, 1, 'the 2nd automatic summary within the hour is skipped');
		assert.strictEqual((await service.refresh(ticket, 'manual')).status, 'made');
		assert.strictEqual(calls.length, 2);
	});

	test('"Make ticket summaries automatically" off: no automatic summary; a request still works', async () => {
		settings.store(TICKET_SUMMARY_AUTO_STORAGE_KEY, false, StorageScope.APPLICATION, StorageTarget.USER);
		await addEntries(10);
		await wait(200);
		assert.strictEqual(calls.length, 0);
		assert.strictEqual((await service.refresh(ticket, 'ai')).status, 'made');
	});

	test('the AI read: the summary and the entries written after it', async () => {
		await addEntries(2, 'C');
		await service.refresh(ticket, 'manual');
		await addEntries(1, 'D');
		const forAi = await service.readForAi(ticket);
		assert.ok(forAi.summary?.startsWith('## Goal'));
		assert.strictEqual(forAi.entries_after_summary, 1);
		assert.ok(forAi.entries_after_summary_shown[0].text.includes('body D3'));
	});
});
