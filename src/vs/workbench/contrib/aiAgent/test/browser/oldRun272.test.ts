/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { setTicketChangeGuard, writeTicketFile } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { gunzip } from '../../../workspacesExplorer/browser/ticketFieldFiles.js';
import { TicketWorklogStorage } from '../../../workspacesExplorer/browser/ticketWorklogStorage.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { AgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { ICodingToolsService } from '../../browser/codingToolsService.js';
import { OldRunProtection } from '../../browser/oldRunProtection.js';
import { hiddenTextMask } from '../../common/oldRunRecords.js';

/* CI-272 (ANYAG-1074): an AI Agent result from before CI-264 leaves nothing protected in the change log or on the phone. */
suite('CI-272 old AI Agent results', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => { setTicketChangeGuard(undefined); resetCurrentAnyAgentAccountForTests(); });
	const ticket = URI.file('/ws/T-0001');
	const agents = URI.joinPath(ticket, '.agents');
	const MARKER = 'Protected content, not recorded.';
	const SECRET = 'ZZblueharbour';

	function setup() {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		const guard = store.add(new OldRunProtection(files, store.add(inst.createInstance(AgentPermissionsService)), { mayShowProtected: async (_t: string, a: Record<string, unknown>) => String(a.command ?? '').includes('grep -r') } as unknown as ICodingToolsService));
		return { files, guard };
	}
	const read = async (files: IFileService, uri: URI) => (await files.readFile(uri)).value.toString();
	const step = (tool: string, args: Record<string, unknown>, text: string) => ({ step: 1, kind: 'tool', tool, args: JSON.stringify(args), text });
	const run = (o: Record<string, unknown>) => ({ agentGoal: 'Sum up the project', output: 'The project is a shop.', trace: [step('anyagent_read_file', { path: '/p/readme.md' }, 'A shop')], usage: { input: 1, output: 1, total: 2 }, stopReason: 'done', notices: [], lastExecuted: '2026-12-20T10:00:00.000Z', steps: 2, toolCalls: 1, durationMs: 1000, ...o });
	const secretRun = run({ output: `The password is ${SECRET}`, trace: [step('anyagent_read_file', { path: '/p/.env' }, `PASSWORD=${SECRET}`)] });
	const ticketMd = (value: unknown, more = '') => `# T-0001\n\n- **Ticket ID**: T-0001\n- **Status**: Todo\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Reader**: ${JSON.stringify(value)}\n${more}`;
	/** Everything under .agents except the ticket itself. */
	async function kept(files: IFileService): Promise<string> {
		const texts: string[] = [];
		const walk = async (dir: URI): Promise<void> => {
			for (const f of (await files.resolve(dir)).children ?? []) {
				if (f.isDirectory) {
					await walk(f.resource);
				} else if (f.name !== 'ticket.md') {
					texts.push(f.name.endsWith('.gz') ? await gunzip((await files.readFile(f.resource)).value.buffer) : await read(files, f.resource));
				}
			}
		};
		await walk(agents);
		return texts.join('\n');
	}
	async function replace(old: unknown, next: unknown, guarded = true, more: [string, string] = ['', '']) {
		const { files, guard } = setup();
		setTicketChangeGuard(guarded ? guard : undefined);
		ticketChangeCoalescer.invalidate(URI.joinPath(agents, 'Worklogs').toString());
		const md = URI.joinPath(agents, 'ticket.md');
		await files.writeFile(md, VSBuffer.fromString(ticketMd(old, more[0])));
		await writeTicketFile(files, md, ticketMd(next, more[1]), 'Workflow');
		return { files, guard, log: await kept(files) };
	}

	test('a replaced result that read a protected file: only markers in the log, its summary and its versions; numbers and settings stay', async () => {
		for (const long of ['', 'an ordinary line of the notes\n'.repeat(200)]) {
			const { log } = await replace({ ...secretRun, whatWasDone: long }, run({}));
			assert.ok(!log.includes(SECRET), log);
			assert.ok(log.includes(MARKER) && log.includes('Sum up the project') && log.includes('The project is a shop.'), log);
		}
	});

	test('an ordinary old result stays readable', async () => {
		const { log } = await replace(run({}), run({ output: 'The project is a farm.' }));
		assert.ok(log.includes('The project is a shop.') && !log.includes(MARKER), log);
	});

	test('nobody can say where it comes from (an earlier round, a step without its arguments, a wide search): the texts of that result alone', async () => {
		for (const o of [{ toolCalls: 690, trace: [] }, { round: 2 }, { trace: [{ step: 1, kind: 'tool', tool: 'anyagent_read_file', args: '{"path": "/p/rea' }] }, { trace: [step('anyagent_run_command', { command: 'grep -r PASS .', cwd: '/p' }, 'x')] }]) {
			const { log } = await replace(run({ ...o, output: 'something from somewhere' }), run({}), true, ['  - **Note**: my own words\n', '  - **Note**: my other words\n']);
			assert.ok(!log.includes('something from somewhere') && log.includes('my own words') && log.includes('The project is a shop.'), log);
		}
	});

	test('a result saved after CI-264 is kept as it is; without the guard every unmarked one is left out', async () => {
		assert.ok((await replace(run({ toolCalls: 9, protectedLeftOut: true }), run({ output: 'b' }))).log.includes('The project is a shop.'));
		const { log } = await replace(secretRun, run({ output: 'NEW', protectedLeftOut: true }), false);
		assert.ok(!log.includes(SECRET) && log.includes('NEW'), log);
	});

	test('another card that shows the same answer', async () => {
		const { log } = await replace(secretRun, run({}), true, [`  - **Shown**: The password is ${SECRET}\n`, '  - **Shown**: The project is a shop.\n']);
		assert.ok(!log.includes(SECRET), log);
	});

	/** A ticket whose log was written before this change. */
	async function oldTicket(value: unknown, long: boolean) {
		const { files, guard } = setup();
		// (as it was: nothing was left out)
		setTicketChangeGuard({ changes: async (_f, c) => [...c], value: async (_f, t) => t });
		ticketChangeCoalescer.invalidate(URI.joinPath(agents, 'Worklogs').toString());
		const md = URI.joinPath(agents, 'ticket.md');
		const pad = long ? { whatWasDone: 'an ordinary line of the notes\n'.repeat(200) } : {};
		await files.writeFile(md, VSBuffer.fromString(ticketMd({ ...value as object, ...pad })));
		await writeTicketFile(files, md, ticketMd({ ...run({}), ...pad }).replace('Todo', 'Done'), 'Workflow');
		const storage = new TicketWorklogStorage(files);
		await storage.saveWorklog(ticket, { execution_status: 'Completed', output_summary: `The password is ${SECRET}`, update_by: 'Workflow Execution' });
		await storage.saveWorklog(ticket, { raw_content: 'Checked the shop with the user.', update_by: 'User' });
		const entries = await Promise.all((await storage.listWorklogMetas(ticket)).map(m => storage.readWorklogEntry(ticket, m)));
		return { files, guard, entries, worklogMd: await read(files, URI.joinPath(agents, 'worklog.md')) };
	}

	test('what is in a work log already: masked when it is shown, the file stays; the rest of the entry stays', async () => {
		for (const long of [false, true]) {
			const { files, guard, entries, worklogMd } = await oldTicket(secretRun, long);
			const before = await kept(files);
			assert.ok(before.includes(SECRET));
			const shown = (await Promise.all(entries.map(e => guard.workLog(ticket, e.bodyText)))).join('\n=====\n');
			assert.ok(!shown.includes(SECRET), shown);
			assert.ok(shown.includes('Checked the shop with the user.') && shown.includes('**Status**: `Todo` → `Done`') && shown.includes(MARKER) && shown.includes('Execution Status'), shown);
			const md = await guard.workLog(ticket, worklogMd);
			assert.ok(!md.includes(SECRET) && !md.includes('The pass'), md);
			assert.strictEqual(await kept(files), before);
		}
	});

	test('the versions of a value are gone: only the parts about that result become the marker', async () => {
		const { files, guard, entries } = await oldTicket(secretRun, true);
		for (const f of (await files.resolve(URI.joinPath(agents, 'fields'))).children!.filter(x => x.isDirectory)) {
			await files.del(f.resource, { recursive: true });
		}
		const entry = entries.find(e => e.bodyText.includes('### Field Changes'))!;
		const shown = await guard.workLog(ticket, entry.bodyText);
		assert.ok(!shown.includes(SECRET) && shown.includes('**Status**: `Todo` → `Done`'), shown);
	});

	test('an ordinary log is shown as it is', async () => {
		const { guard, entries } = await oldTicket(run({ output: 'The project is a farm.' }), true);
		const entry = entries.find(e => e.bodyText.includes('### Field Changes'))!;
		assert.strictEqual(await guard.workLog(ticket, entry.bodyText), entry.bodyText);
	});

	test('answers of tools: a result that holds protected content and copies of it, inside JSON texts too; others stay', async () => {
		const { guard } = setup();
		const answer = { data: { Reader: JSON.stringify(secretRun), Other: run({ toolCalls: 9 }), Shown: `The password is ${SECRET}` }, ticket_json: JSON.stringify({ fields: { Reader: secretRun } }, null, 2) };
		const text = JSON.stringify(await guard.answer(answer));
		assert.ok(!text.includes(SECRET) && text.includes('The project is a shop.') && text.includes('Sum up the project'), text);
		const same = { a: 1, b: run({}) };
		assert.strictEqual(JSON.stringify(await guard.answer(same)), JSON.stringify(same));
	});

	test('a work log file read by a tool', async () => {
		const { files, guard } = await oldTicket(secretRun, true);
		const path = '/ws/T-0001/.agents/worklog.md';
		const log = (await files.resolve(URI.joinPath(agents, 'Worklogs'))).children![0].resource;
		const text = JSON.stringify({ path: log.fsPath, content: (await read(files, log)).split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n') });
		assert.ok(!(await guard.answer(text, { path })).includes(SECRET));
		// (a step of a card that read it: the call and the result in one text)
		assert.ok(!(await guard.answer({ rows: [{ text: `anyagent_read_file\n{"path":"${log.fsPath}"}\n${await read(files, log)}` }] })).rows[0].text.includes(SECRET));
	});

	test('the mask finds a line that was wrapped or cut, and leaves other words', () => {
		const long = 'the agreed price of the company is four million dollars and it is paid in the month of May';
		const mask = hiddenTextMask([`${long}\nyes`]);
		assert.deepStrictEqual([mask(`- x: "${long.slice(20, 70)}…"`), mask(long), mask('yes, the company is fine')], [`- x: "[${MARKER}]`, `[${MARKER}]`, 'yes, the company is fine']);
	});
});
