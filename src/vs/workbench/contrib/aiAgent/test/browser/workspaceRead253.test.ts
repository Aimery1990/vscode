/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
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
import { codingGuidance, ICodingToolContext } from '../../common/codingTools.js';
import { grantFor, IPermissionAnswer, IPermissionRequest, requestFolders, runAskingPermission } from '../../common/permissionRequest.js';
import { parseAccessRefusal } from '../../common/aiAgentAccessRefusal.js';
import { aiAgentAllowedFolders, aiAgentReadFolders } from '../../common/aiAgentConfig.js';
import { classifyCommand } from '../../common/commandKind.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, requestForAsk } from '../../browser/codingToolsService.js';

/*
 * CI-253 (ANYAG): a card can always read the workspace of its ticket without asking; changing anything there still
 * needs the folder; protected locations, secret files and private memories stay closed; one call asks once.
 */
suite('CI-253 a card reads the workspace of its ticket; one request names every folder', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

	/** what the stub shell prints for a script (it records the script it got) */
	let outputFor: (script: string) => string = () => 'ok\n';

	async function setup(s: Pick<DisposableStore, 'add'>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		// the ticket's workspace, and two folders the card may use
		await write('/ws/T-1/ticket.md', 'TICKET-253\n');
		await write('/ws/T-1/.agents/notes.md', 'notes\n');
		await write('/ws/.env', 'SECRET-253\n');
		await write('/ws/Vault/plan.txt', 'VAULT-253\n');
		await write('/ws/.agents/memory/open.md', '---\nname: open\n---\nOPEN-253\n');
		await write('/a/a.txt', 'a\n');
		await write('/b/b.txt', 'b\n');
		await write('/x/x.txt', 'x\n');
		await write('/y/y.txt', 'y\n');
		await write('/home/u/n.txt', 'n');
		const storage = s.add(new TestStorageService());
		const secrets = new TestSecretStorageService();
		const config = new TestConfigurationService();
		const identity = s.add(new Emitter<IAnyAgentIdentityChange>());
		const ran: IShellExecRequest[] = [];
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, storage);
		inst.stub(ISecretStorageService, secrets);
		inst.stub(IConfigurationService, config);
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req); return { exitCode: 0, stdout: outputFor(req.script), stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const svc = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, svc);
		const coding = inst.createInstance(CodingToolsService);
		return { files, write, storage, secrets, config, identity, ran, svc, coding };
	}

	const off = { agentFolders: ['/a', '/b'], agentUseWorkspaceFolder: false };

	/** a card with "The workspace folder of the ticket" off and two other folders */
	const card = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({
		allowedFolders: aiAgentAllowedFolders(off, '/ws'), readFolders: aiAgentReadFolders(off, '/ws'),
		permissions: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w', ...o
	});

	const PRIVATE = '---\nname: mine\nprivate: true\n---\nMARK-PRIVATE-253\n';

	type Coding = Awaited<ReturnType<typeof setup>>['coding'];
	const call = (coding: Coding, tool: string, args: Record<string, unknown>, c: ICodingToolContext) => coding.run(tool, args, c, CancellationToken.None);
	const command = (coding: Coding, text: string, c = card(), cwd?: string) => call(coding, 'anyagent_run_command', { command: text, ...(cwd ? { cwd } : {}) }, c);

	/** a call the way the card runs it: what the user was asked, and the end result */
	async function asking(coding: Coding, tool: string, args: Record<string, unknown>, answer: IPermissionAnswer, start = card()) {
		const asked: IPermissionRequest[] = [];
		let base = start;
		const o = { id: 'r', key: 'k', asker: 'card' as const, who: 'AI Agent "Reader"', tool, args };
		const result = await runAskingPermission<ICodingToolContext, Awaited<ReturnType<Coding['run']>>>({
			tool, args, context: async () => base, run: c => call(coding, tool, args, c), parse: parseAccessRefusal,
			special: async r => requestForAsk(r, o),
			request: async () => undefined,
			ask: async r => { asked.push(r); return answer; },
			persist: async r => { base = { ...base, allowedFolders: [...base.allowedFolders, ...requestFolders(r)] }; }
		});
		return { asked, result, folders: base.allowedFolders };
	}

	const INCIDENT = 'ls "/ws/T-1" "/ws/T-1/.agents"; find "/ws" -name "*.md"';

	test('the workspace is read without asking, with the option off: list, read, search, read-only commands', async () => {
		const { coding, ran } = await setup(store);
		assert.deepStrictEqual(card().allowedFolders, ['/a', '/b']);
		assert.deepStrictEqual(card().readFolders, ['/ws']);
		const list = await call(coding, 'anyagent_list_files', { folder: '/ws' }, card());
		assert.ok(!list.isError && /T-1/.test(list.text), list.text);
		assert.match((await call(coding, 'anyagent_read_file', { path: '/ws/T-1/ticket.md' }, card())).text, /TICKET-253/);
		assert.match((await call(coding, 'anyagent_search_files', { query: 'TICKET-253', folder: '/ws' }, card())).text, /ticket\.md/);
		const run = await command(coding, INCIDENT);
		assert.deepStrictEqual([run.isError, run.ask, ran.length], [false, undefined, 1], run.text);
		assert.strictEqual((await command(coding, 'ls', card(), '/ws/T-1')).isError, false, 'in the workspace');
		assert.strictEqual((await command(coding, 'git -C /ws status')).isError, false);
	});

	test('it still needs "Read files", and "Run commands" for a command', async () => {
		const { coding, ran } = await setup(store);
		const noRead = await call(coding, 'anyagent_read_file', { path: '/ws/T-1/ticket.md' }, card({ permissions: ['commands.run'] }));
		assert.deepStrictEqual([noRead.isError, parseAccessRefusal(noRead.text)?.missing], [true, 'files.read']);
		const noTools = await command(coding, INCIDENT, card({ permissions: [], commandsConsent: false }));
		assert.ok(noTools.isError, noTools.text);
		assert.strictEqual(ran.length, 0);
	});

	test('changing anything in the workspace still needs the folder', async () => {
		const { coding, files, ran } = await setup(store);
		for (const [tool, args] of [
			['anyagent_write_file', { path: '/ws/T-1/new.md', content: 'x' }],
			['anyagent_edit_file', { path: '/ws/T-1/ticket.md', old_text: 'TICKET-253', new_text: 'x' }],
			['anyagent_delete_file', { path: '/ws/T-1/ticket.md' }]
		] as const) {
			const r = await call(coding, tool, args, card());
			assert.ok(r.isError, tool);
			assert.strictEqual(parseAccessRefusal(r.text)?.kind, 'folder', `${tool}: ${r.text}`);
		}
		assert.match((await files.readFile(URI.file('/ws/T-1/ticket.md'))).value.toString(), /TICKET-253/);
		assert.strictEqual(await files.exists(URI.file('/ws/T-1/new.md')), false);
		const plain = card({ commandsConsent: false });
		for (const c of ['rm /ws/T-1/ticket.md', 'ls /ws > /ws/list.txt', 'touch /ws/n', 'sed -i "" s/a/b/ /ws/T-1/ticket.md', 'find /ws -delete']) {
			const r = await command(coding, c, plain);
			assert.ok(r.isError, `${c}: ${r.text}`);
		}
		assert.ok((await command(coding, 'npm test', card(), '/ws')).isError, 'a command that is not clearly read-only does not run in the workspace');
		assert.strictEqual(ran.length, 0);
	});

	test('commands that can write are not read-only ones', () => {
		for (const c of ['sed -n "1w/ws/x" a', 'sed -n "s/a/b/w /ws/x" a', 'sed "1e rm x" a', 'sed -f s.sed a', 'git grep -Orm x', 'git diff --no-index a b', 'sort -o /ws/a b', 'find /ws -fprint /ws/x', 'git log --output=/ws/x', 'ls | tee /ws/x', 'awk 1 a']) {
			assert.strictEqual(classifyCommand(c, false).kind === 'read', false, c);
		}
		for (const c of ['sed -n "1,5p" a', 'sed "s/w/e/g" a', 'sed -n "/write/p" a', INCIDENT, 'git grep x']) {
			assert.strictEqual(classifyCommand(c, false).kind, 'read', c);
		}
	});

	test('secret files and the user\'s protected locations in the workspace stay closed', async function () {
		this.timeout(30000);
		const { coding, svc, ran } = await setup(store);
		await svc.setPin('482913', '482913');
		await svc.addEntry('/ws/Vault');
		for (const path of ['/ws/.env', '/ws/Vault/plan.txt']) {
			const r = await call(coding, 'anyagent_read_file', { path }, card());
			assert.deepStrictEqual([r.isError, r.ask?.kind], [true, 'protected'], path);
			assert.ok(!/SECRET-253|VAULT-253|protect/i.test(r.text), r.text);
			assert.strictEqual((await command(coding, `cat ${path}`)).ask?.kind, 'protected', path);
		}
		const list = await call(coding, 'anyagent_list_files', { folder: '/ws' }, card());
		assert.ok(!/\.env|Vault/.test(JSON.stringify(JSON.parse(list.text).entries)), list.text);
		for (const query of ['SECRET-253', 'VAULT-253']) {
			assert.strictEqual(JSON.parse((await call(coding, 'anyagent_search_files', { query, folder: '/ws' }, card())).text).total_matches, 0);
		}
		assert.strictEqual(ran.length, 0);
	});

	test('private memories stay closed: named, listed, searched, and in the output of commands', async () => {
		const { coding, write, ran } = await setup(store);
		await write('/ws/.agents/memory/mine.md', PRIVATE);
		await write('/ws/.anyagent/index.json', 'mine.md MARK-PRIVATE-253');
		const direct = await call(coding, 'anyagent_read_file', { path: '/ws/.agents/memory/mine.md' }, card());
		assert.strictEqual(parseAccessRefusal(direct.text)?.kind, 'folder', direct.text);
		assert.ok(!/MARK-PRIVATE/.test(direct.text));
		assert.match((await call(coding, 'anyagent_read_file', { path: '/ws/.agents/memory/open.md' }, card())).text, /OPEN-253/, 'the others can be read');
		assert.ok(!/mine\.md/.test((await call(coding, 'anyagent_list_files', { folder: '/ws/.agents/memory' }, card())).text));
		assert.strictEqual(JSON.parse((await call(coding, 'anyagent_search_files', { query: 'MARK-PRIVATE', folder: '/ws' }, card())).text).total_matches, 0);
		for (const c of ['cat /ws/.agents/memory/mine.md', 'head -3 /ws/.agents/memory/*', 'cat /ws/.agents/memory/*.md', 'diff -r /ws /a', 'cat /ws/.anyagent/index.json']) {
			const before = ran.length;
			const r = await command(coding, c);
			assert.ok(r.isError && ran.length === before, `${c}: ${r.text}`);
			assert.strictEqual(r.ask?.kind, 'outside', c);
			assert.ok(!/closed:private/.test(r.text), r.text);
		}
		// a listing or a recursive search leaves them out
		outputFor = () => 'mine.md\nopen.md\n';
		const ls = await command(coding, 'ls /ws/.agents/memory');
		assert.ok(!ls.isError && /open\.md/.test(ls.text) && !/mine\.md/.test(ls.text), ls.text);
		assert.deepStrictEqual(ls.leftOut ?? [], [], 'nothing internal is offered to the user');
		outputFor = () => 'ok\n';
		const grep = await command(coding, 'grep -rh MARK /ws | head');
		assert.ok(grep.isError || /mine\.md/.test(ran[ran.length - 1].script), `the private file is excluded: ${ran[ran.length - 1]?.script}`);
	});

	test('one call asks once: every folder is named, Allow once and Always allow cover all', async () => {
		const { coding, ran } = await setup(store);
		const args = { command: 'ls /x /ws/T-1 /y; cat /home/u/n.txt', reason: 'look' };
		const once = await asking(coding, 'anyagent_run_command', args, { answer: 'once' });
		assert.strictEqual(once.asked.length, 1);
		assert.deepStrictEqual(requestFolders(once.asked[0]), ['/x', '/y', '/home/u']);
		assert.match(once.asked[0].sentence, /needs these 3 folders:\n1\. \/x\n2\. \/y\n3\. \/home\/u$/);
		assert.strictEqual(once.asked[0].alwaysLabel, 'Always allow looking at files in these 3 folders');
		assert.match(once.asked[0].alwaysTitle, /as "Read only"\. The agent can then look at files there, but not change them/);
		assert.deepStrictEqual([once.result.isError, ran.length, once.folders], [false, 1, ['/a', '/b']], 'nothing is kept');
		const always = await asking(coding, 'anyagent_run_command', args, { answer: 'always' });
		assert.deepStrictEqual([always.asked.length, always.result.isError, always.folders], [1, false, ['/a', '/b', '/x', '/y', '/home/u']]);
		const deny = await asking(coding, 'anyagent_run_command', args, { answer: 'deny' });
		assert.deepStrictEqual([deny.asked.length, deny.result.isError, ran.length], [1, true, 2]);
	});

	test('the folder it runs in and the paths it names are one request; without a known workspace the command of the incident asks once', async () => {
		const { coding } = await setup(store);
		const both = await asking(coding, 'anyagent_run_command', { command: 'cat /y/y.txt', cwd: '/x' }, { answer: 'once' });
		assert.deepStrictEqual([both.asked.length, both.asked.map(requestFolders), both.result.isError], [1, [['/x', '/y']], false]);
		const unknown = await asking(coding, 'anyagent_run_command', { command: INCIDENT }, { answer: 'once' }, card({ readFolders: aiAgentReadFolders(off, undefined) }));
		assert.deepStrictEqual([unknown.asked.length, unknown.asked.map(requestFolders), unknown.result.isError], [1, [['/ws']], false], 'the outermost folder is enough');
		// one folder: the request reads as before
		assert.match((await asking(coding, 'anyagent_read_file', { path: '/x/x.txt' }, { answer: 'once' })).result.text, /.+/);
	});

	test('attachments: a file of the workspace needs no question, one request for the other folders', async () => {
		const { coding } = await setup(store);
		const attach = (paths: string[], c = card()) => coding.checkAttachments('anyagent_create_ticket', { attachments: paths }, c);
		assert.strictEqual(await attach(['/ws/T-1/ticket.md']), undefined);
		assert.strictEqual(parseAccessRefusal((await attach(['/ws/T-1/ticket.md'], card({ permissions: [] })))!.text)?.kind, 'folder', 'not without "Read files"');
		const r = await attach(['/x/x.txt', '/ws/T-1/ticket.md', '/y/y.txt']);
		assert.deepStrictEqual(parseAccessRefusal(r!.text)?.folders, ['/x', '/y']);
	});

	test('the option on: nothing extra; the system prompt says what is allowed; grants cover all folders', () => {
		assert.deepStrictEqual(aiAgentReadFolders({ agentFolders: ['/a'], agentUseWorkspaceFolder: true }, '/ws'), []);
		assert.deepStrictEqual(aiAgentReadFolders(off, '/ws/'), ['/ws']);
		assert.match(codingGuidance(card()), /read your ticket's workspace, \/ws: list, read and search its files and run read-only commands there without asking\. Changing anything there needs the user's OK/);
		assert.ok(!/without asking/.test(codingGuidance(card({ readFolders: [] }))));
		const granted = grantFor(card(), { kind: 'folder', missing: '/x', folders: ['/x', '/y'], tool: 'anyagent_run_command' }, {});
		assert.deepStrictEqual(granted.allowedFolders, ['/a', '/b', '/x', '/y']);
	});
});
