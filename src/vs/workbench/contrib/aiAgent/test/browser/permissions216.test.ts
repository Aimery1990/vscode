/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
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
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { fireAnyAgentWorkspaceRemoved } from '../../../workspacesExplorer/common/workspaceRemoved.js';
import { parseAccessRefusal } from '../../common/aiAgentAccessRefusal.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import {
	ALWAYS_IN_PROJECT_LABEL, ALWAYS_PUSH_IN_PROJECT_LABEL, buildPermissionRequest, buildProjectRequest, buildProtectedRequest, buildRiskRequest, deniedResultText, grantFor,
	IPermissionAnswer, IPermissionRequest, outsideReadLine, outsideReadsSummary, permissionNoteText, runAskingPermission
} from '../../common/permissionRequest.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, ICodingToolRun, READ_ONLY_AUTO_NOTE, requestForAsk } from '../../browser/codingToolsService.js';
import { renderPermissionRequest } from '../../browser/permissionRequests.js';

/*
 * CI-216 (ANYAG-0927): read-only commands run at once; changes ask once per project (shared by Agent Central and the
 * cards); high-risk commands ask every time (git push can be always allowed in a project); reads outside the project
 * ask; protected locations are invisible to the AI and only the user can allow them, after the identity check.
 */
suite('CI-216 AI permissions per project and protected locations', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

	const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

	async function setup(s: Pick<DisposableStore, 'add'>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		// the programs write without the window: it knows nothing of it
		const disk = s.add(new FileService(new NullLogService()));
		const provider = s.add(new InMemoryFileSystemProvider());
		[files, disk].forEach(f => s.add(f.registerProvider(Schemas.file, provider)));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		await write('/p/README.md', '# P\n');
		await write('/p/src/a.ts', 'export const a = 1;\n');
		await write('/p/private/secret.txt', 'SECRET-PLAN-216\n');
		await write('/other/o.txt', 'OTHER\n');
		await write('/q/b.txt', 'Q\n');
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
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req); return { exitCode: 0, stdout: 'ok\n', stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const svc = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, svc);
		const coding = inst.createInstance(CodingToolsService);
		return { files, disk, write, storage, secrets, config, identity, ran, svc, coding, inst };
	}

	const ctx = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({ allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'w', ...o });

	test('CI-210: a skill is read only after the user allowed it for the run; it is never changed; another one stays closed', async () => {
		const { write, coding } = await setup(store);
		const at = '/home/u/.anyagent/skills';
		for (const f of ['pdf/SKILL.md', 'pdf/scripts/a.sh', 'other/SKILL.md']) {
			await write(`${at}/${f}`, `TEXT of ${f}\n`);
		}
		const closed = ctx({ permissions: ['files.read', 'files.change', 'files.create', 'commands.run'], commandsConsent: true });
		const open = { ...closed, skillFolders: [`${at}/pdf`] };
		const run = async (c: ICodingToolContext, tool: string, args: Record<string, unknown>) => { const r = await coding.run(tool, args, c, CancellationToken.None); return r.ask?.kind ?? (r.isError ? 'error' : /TEXT of|"success": ?true/.test(r.text) ? 'read' : r.text); };
		const read = (c: ICodingToolContext, file: string) => run(c, 'anyagent_read_file', { path: `${at}/${file}` });
		assert.deepStrictEqual([await read(closed, 'pdf/SKILL.md'), await read(open, 'pdf/SKILL.md'), await read(open, 'other/SKILL.md'), await read(open, 'pdf/../../memory/x')], ['protected', 'read', 'protected', 'protected']);
		assert.deepStrictEqual([await run(closed, 'anyagent_search_files', { query: 'TEXT', folder: `${at}/pdf` }), await run(open, 'anyagent_search_files', { query: 'TEXT', folder: `${at}/pdf` })].map(x => x === 'protected'), [true, false]);
		const command = (c: ICodingToolContext, line: string) => run(c, 'anyagent_run_command', { command: line });
		const lines = [`cat ${at}/pdf/SKILL.md`, `sh ${at}/pdf/scripts/a.sh`, 'sh ~/.anyagent/skills/pdf/scripts/a.sh', 'bash "$HOME/.anyagent/skills/pdf/scripts/a.sh" x', 'sh ${HOME}/.anyagent/skills/pdf/scripts/a.sh', `cd ${at}/pdf && sh scripts/a.sh`, `cat ${at}/*/SKILL.md`, `python3 -c "print(open('${at}/pdf/SKILL.md').read())"`];
		for (const line of lines) {
			assert.strictEqual(await command(closed, line), 'protected', line);
		}
		assert.strictEqual(await run(closed, 'anyagent_run_component', { type: 'shell', config: { shellScript: `echo a\nsh ${at}/pdf/scripts/a.sh` } }), 'protected');
		assert.strictEqual(await command(open, `cat ${at}/other/SKILL.md`), 'protected');
		assert.strictEqual(await command(open, `sh ${at}/other/scripts/a.sh`), 'protected');
		assert.deepStrictEqual([await command(open, `cat ${at}/pdf/SKILL.md`), await command(open, `sh ${at}/pdf/scripts/a.sh`)].includes('protected'), false);
		assert.notStrictEqual(await run(open, 'anyagent_write_file', { path: `${at}/pdf/new.md`, content: 'x' }), 'read');
		assert.strictEqual(await command(open, `echo x > ${at}/pdf/SKILL.md`), 'protected');
		assert.strictEqual(await coding.mayShowProtected('anyagent_read_file', { path: `${at}/pdf/SKILL.md` }, open), false, 'what it read may stand in the record of the run');
	});

	test('requests: change in a project, high-risk (git push can be always allowed), protected (neutral words), outside read; no "Allow all" anywhere', () => {
		const base = { id: 'r', key: 'k', asker: 'card' as const, who: 'AI Agent "A"', tool: 'anyagent_run_command', args: { command: 'npm test' } };
		const p = buildProjectRequest({ ...base, project: '/p', permission: 'commands.run', command: 'npm test', reason: 'installs packages, builds or runs project code (npm test)', why: 'run the tests' });
		assert.deepStrictEqual([p.kind, p.heading, p.alwaysLabel, p.project, p.command, p.why, p.offerAll], ['project', 'Change in this project', ALWAYS_IN_PROJECT_LABEL, '/p', 'npm test', 'run the tests', false]);
		assert.match(p.sentence, /needs your OK in the project \/p\./);
		const push = buildRiskRequest({ ...base, args: { command: 'git push' }, project: '/p', command: 'git push', reason: 'sends commits to another computer (git push)', risks: ['push'] });
		assert.deepStrictEqual([push.kind, push.alwaysLabel, push.heading], ['risk', ALWAYS_PUSH_IN_PROJECT_LABEL, 'High-risk command']);
		const rm = buildRiskRequest({ ...base, args: { command: 'rm -rf x' }, project: '/p', command: 'rm -rf x', reason: 'deletes folders with everything in them (rm -r)', risks: ['delete'] });
		assert.strictEqual(rm.alwaysLabel, 'Always allow deleting folders and many files (rm -r) in this project', 'CI-217: every high-risk kind can be always allowed, on its own');
		const two = buildRiskRequest({ ...base, args: { command: 'git push && rm -rf x' }, project: '/p', command: 'git push && rm -rf x', reason: 'x', risks: ['push', 'delete'] });
		assert.strictEqual(two.alwaysLabel, 'Always allow git push and deleting folders and many files (rm -r) in this project');
		const prot = buildProtectedRequest({ ...base, tool: 'anyagent_read_file', args: { path: '/p/private/secret.txt' }, hit: { entry: 'e1', path: '/p/private/secret.txt', project: '/p' }, neutralFolder: '/p/private', why: 'read the plan' });
		assert.strictEqual(prot.heading, 'Protected location');
		assert.match(prot.sentence, /one of the folders or files you protected/);
		// what goes back to the chat and the model is the same as for any path outside the folders
		const out = buildPermissionRequest({ ...base, tool: 'anyagent_read_file', args: { path: '/p/private/secret.txt' }, refusal: { kind: 'folder', missing: '/p/private', whereToAdd: 'w', error: 'x' } });
		assert.strictEqual(permissionNoteText(prot, { answer: '15m' }), permissionNoteText(out, { answer: 'once' }));
		assert.strictEqual(permissionNoteText(prot, { answer: 'deny' }), permissionNoteText(out, { answer: 'deny' }));
		assert.strictEqual(deniedResultText(prot), deniedResultText(out));
		assert.ok(!/protect|blacklist/i.test(`${deniedResultText(prot)} ${permissionNoteText(prot, { answer: 'always' })}`));
		assert.deepStrictEqual([out.outside, out.heading], [true, 'Outside this project'], 'a read tool outside its folders: "Outside this project"');
		const write = buildPermissionRequest({ ...base, tool: 'anyagent_write_file', args: { path: '/x/a' }, refusal: { kind: 'folder', missing: '/x', whereToAdd: 'w', error: 'x' } });
		assert.strictEqual(write.outside, undefined);
		for (const r of [p, push, prot, out, write, buildPermissionRequest({ ...base, asker: 'central', who: 'Agent Central', refusal: { kind: 'permission', missing: 'files.read', whereToAdd: 'w', error: 'x' } })]) {
			assert.strictEqual(r.offerAll, false, `${r.kind}: "Allow all for Agent Central" is in Settings now`);
		}
		assert.strictEqual(outsideReadsSummary([outsideReadLine(out), outsideReadLine({ action: 'Read /o/x.md', why: 'compare' })]), 'Read outside this project:\n1. Read /p/private/secret.txt\n2. Read /o/x.md (the AI\'s reason: compare)');
		assert.strictEqual(outsideReadsSummary([]), '');
	});

	test('CI-247: a changing command reports the files it really changed, of the ones it names and the watched ones; a read-only one compares nothing', async () => {
		const { disk, write, coding, inst } = await setup(store);
		inst.stub(ILocalGitService, {
			execShell: async (): Promise<IGitExecResult> => { await disk.writeFile(URI.file('/p/src/a.ts'), VSBuffer.fromString('export const a = 2;\n')); await disk.writeFile(URI.file('/p/out.txt'), VSBuffer.fromString('new')); return { exitCode: 1, stdout: '', stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		await write('/p/same.txt', 'same');
		const c = ctx({ permissions: ['files.read', 'commands.run'], watchedFiles: ['/p/src/a.ts', '/p/same.txt', '/other/o.txt'] });
		const r = await coding.run('anyagent_run_command', { command: 'node build.js > out.txt', cwd: '/p' }, c, CancellationToken.None);
		assert.deepStrictEqual(r.commandFiles, [{ path: '/p/out.txt', before: undefined, after: 'new' }, { path: '/p/src/a.ts', before: 'export const a = 1;\n', after: 'export const a = 2;\n' }], r.text);
		assert.ok(!r.text.includes('export const'), 'not in the text for the model');
		const again = await coding.run('anyagent_run_command', { command: 'node build.js > out.txt', cwd: '/p' }, c, CancellationToken.None);
		assert.strictEqual(again.commandFiles, undefined, 'the same contents again');
		const none = await coding.run('anyagent_run_command', { command: 'cat src/a.ts', cwd: '/p' }, c, CancellationToken.None);
		assert.strictEqual(none.commandFiles, undefined);
	});

	test('CI-251: in a repository a command reports every file it changed and its commits, seen from git and not from its words', async () => {
		const { disk, write, coding, inst } = await setup(store);
		await write('/p/.git/HEAD', 'ref: refs/heads/main\n');
		await write('/p/dirty.txt', 'mine');
		const h = (n: number) => String(n).repeat(40);
		let head = h(1);
		let status = ['? dirty.txt'];
		let effect = async () => { };
		const gitCalls: string[] = [];
		inst.stub(ILocalGitService, {
			execShell: async (): Promise<IGitExecResult> => { await effect(); return { exitCode: 0, stdout: 'done\n', stderr: '', durationMs: 1, timedOut: false }; },
			exec: async (_id: string, args: string[]): Promise<IGitExecResult> => {
				gitCalls.push(args.includes('status') ? 'status' : args[0]);
				const stdout = args.includes('status') ? [`# branch.oid ${head}`, ...status, ''].join('\0') : args[0] === 'log' ? `${h(2)}\t2222222\tcommit: Add it\tAdd it\n${h(1)}\t1111111\tcommit: Old\tOld` : '';
				return { exitCode: 0, stdout, stderr: '', durationMs: 1, timedOut: false };
			},
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const c = ctx({ permissions: ['files.read', 'commands.run'], watchedFiles: [] });
		const run = (command: string) => coding.run('anyagent_run_command', { command, cwd: '/p' }, c, CancellationToken.None);
		// a script whose text names no file
		effect = async () => { await disk.writeFile(URI.file('/p/src/a.ts'), VSBuffer.fromString('export const a = 22;\n')); status = ['? dirty.txt', `1 .M N... 100644 100644 100644 ${h(3)} ${h(3)} src/a.ts`]; };
		const changed = await run('python3 patch.py');
		assert.deepStrictEqual(changed.commandFiles?.map(f => [f.path, f.after]), [['/p/src/a.ts', 'export const a = 22;\n']], changed.text);
		assert.strictEqual(changed.commits, undefined);
		// a commit: no file changes, one commit
		effect = async () => { head = h(2); status = ['? dirty.txt']; };
		const commit = await run('python3 save.py');
		assert.deepStrictEqual([commit.commits, commit.commandFiles], [[{ id: '2222222', title: 'Add it' }], undefined]);
		// nothing changed, although the words say so
		effect = async () => { };
		const nothing = await run('echo "git commit" | python3 -');
		assert.deepStrictEqual([nothing.commits, nothing.commandFiles], [undefined, undefined]);
		// a command that only reads asks git nothing
		gitCalls.length = 0;
		await run('cat src/a.ts');
		assert.deepStrictEqual(gitCalls.filter(x => x === 'status'), []);
	});

	test('ask and go on: the result says what to ask; Allow once allows only that command / location in that call; confirm can still refuse', async () => {
		const answers: IPermissionAnswer[] = [{ answer: 'once' }];
		const seen: ICodingToolContext[] = [];
		const persisted: string[] = [];
		const result = await runAskingPermission({
			tool: 'anyagent_run_command', args: { command: 'npm test' },
			context: () => ctx(),
			run: async c => {
				seen.push(c);
				return c.approvedCommands?.includes('npm test') ? { text: '{"success":true}', isError: false } : { text: '{"success":false,"error":"x"}', isError: true, ask: { kind: 'change' as const, project: '/p', permission: 'commands.run', command: 'npm test' } };
			},
			parse: parseAccessRefusal,
			special: async r => requestForAsk(r as ICodingToolRun, { id: 'q', key: 'k', asker: 'card', who: 'A', tool: 'anyagent_run_command', args: { command: 'npm test' } }),
			request: async () => undefined,
			ask: async () => answers.shift() ?? { answer: 'deny' },
			persist: async r => { persisted.push(r.kind); }
		});
		assert.strictEqual(result.isError, false);
		assert.deepStrictEqual(seen.map(c => c.approvedCommands ?? []), [[], ['npm test']]);
		assert.strictEqual(persisted.length, 0, 'once: nothing stored');
		// protected: the identity check not passed (confirm false) is a no
		const prot = buildProtectedRequest({ id: 'p', key: 'k', asker: 'card', who: 'A', tool: 'anyagent_read_file', args: { path: '/p/private/a' }, hit: { entry: 'e1', path: '/p/private/a' }, neutralFolder: '/p/private' });
		const refused = await runAskingPermission({
			tool: 'anyagent_read_file', args: { path: '/p/private/a' }, context: () => ctx(),
			run: async c => c.approvedProtected?.includes('e1') ? { text: '{"success":true}', isError: false } : { text: '{"success":false}', isError: true },
			parse: () => undefined, special: async () => prot, request: async () => undefined,
			ask: async () => ({ answer: '15m' }), confirm: async () => false, persist: async () => { persisted.push('x'); }
		});
		assert.match(JSON.parse(refused.text).error, /did not allow this \(Read \/p\/private\/a; it needs the folder \/p\/private\)/);
		const allowed = await runAskingPermission({
			tool: 'anyagent_read_file', args: { path: '/p/private/a' }, context: () => ctx(),
			run: async c => c.approvedProtected?.includes('e1') ? { text: '{"success":true}', isError: false } : { text: '{"success":false}', isError: true },
			parse: () => undefined, special: async () => prot, request: async () => undefined,
			ask: async () => ({ answer: 'always' }), confirm: async () => true, persist: async () => { persisted.push('x'); }
		});
		assert.strictEqual(allowed.isError, false);
		assert.strictEqual(persisted.length, 0, 'a protected grant is stored by confirm (after the identity check), never by persist');
		assert.deepStrictEqual(grantFor(ctx(), { kind: 'risk', missing: 'command.high', tool: 'anyagent_run_command' }, {}), ctx(), 'a risk request without a command grants nothing');
	});

	test('the service: PIN, entries kept only as hashes, hits and listings, grants with the identity check, reveal and the log need a fresh check', async function () {
		this.timeout(60000);
		const { svc, storage, secrets } = await setup(store);
		assert.deepStrictEqual((await svc.identityStatus()).hasPin, false);
		assert.match(await svc.setPin('111111', '111111'), /harder to guess/);
		assert.strictEqual(await svc.setPin('482913', '482913'), '');
		assert.ok(svc.takeVerification(), 'setting the PIN counts as a check');
		assert.ok(!svc.takeVerification(), 'used up');
		assert.strictEqual(await svc.addEntry('/p/private'), '');
		assert.match(await svc.addEntry('/p/private/'), /already protected/);
		assert.match(await svc.addEntry('relative/x'), /full path/);
		const raw = JSON.stringify(storage.get(`anyagent.agentPermissions.state:acct:aaaaaaaaaaaaaaaa`, StorageScope.APPLICATION));
		assert.ok(raw.includes('hashes') && !/private/i.test(raw), 'the stored state has no plain path');
		const plainKeys = (await secrets.keys()).filter(k => k.includes('protectedPaths'));
		assert.strictEqual(plainKeys.length, 1, 'the plain list is only in the secret storage');
		const id = svc.entries()[0].id;
		const hit = await svc.protectedHit('/p/private/secret.txt', ['/p'], 'test');
		assert.deepStrictEqual([hit?.entry, hit?.project], [id, '/p']);
		assert.strictEqual(await svc.protectedHit('/p/src/a.ts', ['/p'], 'test'), undefined);
		assert.strictEqual(await svc.protectedHit('/p/private/secret.txt', ['/p'], 'test', [id]), undefined, 'allowed once for this call');
		assert.deepStrictEqual(await svc.hiddenInside('/p', ['/p']), ['private']);
		assert.strictEqual((await svc.lookup('/p', ['/p'])).inside('/p')?.entry, id);
		assert.strictEqual((await svc.lookup('/p/src', ['/p'])).inside('/p/src'), undefined);
		// a grant needs a passed identity check, just before
		assert.strictEqual(await svc.allowProtected(hit!, '15m', 'test'), false);
		assert.match(await svc.verifyPin('000000'), /Wrong PIN\. 4 tries left/);
		assert.match(await svc.verifyPin('000001'), /Wrong PIN\. 3 tries left/);
		assert.match(await svc.verifyPin('482913'), /Wait 1 second/, 'after 2 wrong tries the next one waits');
		await sleep(1100);
		assert.strictEqual(await svc.verifyPin('482913'), '');
		assert.strictEqual(await svc.allowProtected(hit!, '15m', 'test'), true);
		assert.strictEqual(await svc.protectedHit('/p/private/secret.txt', ['/p'], 'test'), undefined, 'allowed for 15 minutes');
		assert.deepStrictEqual(await svc.hiddenInside('/p', ['/p']), [], 'listings show it while it is allowed');
		assert.ok(await svc.protectedHit('/p/private/secret.txt', ['/q'], 'test'), 'only in the project it was allowed in');
		const grant = svc.grants().find(g => g.type === 'protected')!;
		await svc.revokeGrant(grant.id);
		assert.ok(await svc.protectedHit('/p/private/secret.txt', ['/p'], 'test'), 'revoked: refused again');
		// the plain list and the log only after a fresh check
		assert.strictEqual(await svc.revealEntries(), undefined);
		assert.strictEqual(await svc.verifyPin('482913'), '');
		assert.strictEqual((await svc.revealEntries())?.get(id), '/p/private');
		assert.strictEqual(await svc.readLog(), undefined);
		assert.strictEqual(await svc.verifyPin('482913'), '');
		const log = (await svc.readLog())!.map(l => l.event);
		assert.ok(['pin', 'add', 'grant', 'use', 'revoke'].every(e => log.includes(e as never)), log.join(','));
		// project grants
		assert.ok(!svc.hasProjectGrant('/p', 'change'));
		await svc.addProjectGrant('/p', 'change');
		assert.ok(svc.hasProjectGrant('/p/src', 'change') && !svc.hasProjectGrant('/q', 'change') && !svc.hasProjectGrant('/p', 'risk:push'));
	});

	test('the service: a removed project / workspace / Agent Central folder takes its entries and grants; missing projects; PIN reset after signing in again', async function () {
		this.timeout(60000);
		const { svc, config, identity, files } = await setup(store);
		await svc.addEntry('/p/private', '/p');
		await svc.addEntry('/other', undefined);
		await svc.addProjectGrant('/p', 'change');
		await svc.addProjectGrant('/q', 'risk:push');
		await svc.addProjectGrant('/gone', 'change');
		assert.deepStrictEqual(await svc.missingProjects(), ['/gone']);
		assert.deepStrictEqual(await svc.removeProject('/gone'), { entries: 0, grants: 1 });
		fireAnyAgentWorkspaceRemoved(URI.file('/p'));
		await sleep(50);
		assert.deepStrictEqual([svc.entries().length, svc.hasProjectGrant('/p', 'change')], [1, false], 'the workspace\'s project entry and grant are gone; the entry for all projects stays');
		// a folder removed from "Agent Central: Coding Folders"
		await config.setUserConfiguration('anyagent.agentCentral.codingFolders', ['/q']);
		config.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: (k: string) => k === 'anyagent.agentCentral.codingFolders' } as never);
		await config.setUserConfiguration('anyagent.agentCentral.codingFolders', []);
		config.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: (k: string) => k === 'anyagent.agentCentral.codingFolders' } as never);
		await sleep(50);
		assert.ok(!svc.hasProjectGrant('/q', 'risk:push'));
		void files;
		// PIN: changing needs the old one; signing in again allows a new one without it
		assert.strictEqual(await svc.setPin('482913', '482913'), '');
		svc.takeVerification();
		assert.match(await svc.setPin('593024', '593024', '000000'), /current PIN is not right/);
		assert.strictEqual((await svc.identityStatus()).resetAllowed, false);
		identity.fire({ state: 'signedOut', identity: undefined });
		identity.fire({ state: 'signedIn', identity: undefined });
		await sleep(20);
		assert.strictEqual((await svc.identityStatus()).resetAllowed, true);
		await sleep(1100);
		assert.strictEqual(await svc.setPin('593024', '593024'), '', 'no old PIN needed after signing in again');
		assert.strictEqual((await svc.identityStatus()).resetAllowed, false, 'once');
	});

	test('run_command: read-only runs with the note; a change asks in the project (the grant lets it run); high risk asks every time; reads outside ask; protected arguments answer like outside paths', async function () {
		this.timeout(60000);
		const { svc, coding, ran } = await setup(store);
		const run = (command: string, c: ICodingToolContext = ctx(), extra: Record<string, unknown> = {}) => coding.run('anyagent_run_command', { command, ...extra }, c, CancellationToken.None);
		let r = await run('cd src && git log');
		assert.deepStrictEqual([r.isError, r.note, ran.length], [false, READ_ONLY_AUTO_NOTE, 1], r.text);
		r = await run('npm test');
		assert.deepStrictEqual([r.isError, r.ask?.kind, ran.length], [true, 'change', 1]);
		assert.strictEqual(parseAccessRefusal(r.text)?.missing, 'commands.run', 'without a window the model reads the permission refusal');
		assert.ok((await run('npm test', ctx({ approvedCommands: ['npm test'] }))).isError === false, 'Allow once');
		assert.ok((await run('npm test', ctx({ permissions: ['files.read', 'commands.run'] }))).isError === false, '"Run commands" ticked: no request');
		await svc.addProjectGrant('/p', 'change');
		r = await run('npm test');
		assert.deepStrictEqual([r.isError, r.note], [false, undefined], 'the project grant');
		assert.strictEqual((await run('npm test', ctx({ allowedFolders: ['/q'] }), { cwd: '/q' })).ask?.kind, 'change', 'another project asks again');
		r = await run('git push origin main', ctx({ permissions: ['files.read', 'commands.run'] }));
		assert.deepStrictEqual([r.ask?.kind, r.ask?.kind === 'high' && r.ask.risks], ['high', ['push']], 'git push asks with "Run commands" when it is not the card\'s consent (Agent Central "Allow all")');
		assert.strictEqual((await run('git push origin main', ctx({ permissions: ['files.read', 'commands.run'], commandsConsent: true }))).isError, false, 'CI-217: "Run commands" ticked on a card is consent for high risk too');
		await svc.addProjectGrant('/p', 'risk:push');
		assert.strictEqual((await run('git push origin main')).isError, false, 'always allowed in this project');
		r = await run('rm -rf build', ctx({ permissions: ['files.read', 'commands.run'] }));
		assert.deepStrictEqual([r.ask?.kind, r.ask?.kind === 'high' && r.ask.risks], ['high', ['delete']], 'the git push grant does not open rm -r');
		r = await run('git push && rm -rf build');
		assert.deepStrictEqual(r.ask?.kind === 'high' && r.ask.risks, ['push', 'delete'], 'both kinds are needed');
		await svc.addProjectGrant('/p', 'risk:delete');
		assert.strictEqual((await run('git push && rm -rf build')).isError, false, 'each kind granted');
		assert.strictEqual((await run('rm -rf build', ctx({ approvedCommands: ['rm -rf build'] }))).isError, false);
		// reads outside the project
		r = await run('cat /other/o.txt');
		assert.deepStrictEqual([r.ask?.kind, parseAccessRefusal(r.text)?.missing], ['outside', '/other']);
		assert.strictEqual((await run('cat /other/o.txt', ctx({ allowedFolders: ['/p', '/other'] }))).isError, false, 'Allow once adds the folder for the call');
		r = await run('cd /q && make');
		assert.deepStrictEqual([r.ask?.kind, r.ask?.kind === 'high' && r.ask.reason], ['high', 'changes things outside this project']);
		// protected locations
		await svc.addEntry('/p/private');
		const id = svc.entries()[0].id;
		r = await run('cat private/secret.txt');
		assert.strictEqual(r.ask?.kind, 'protected');
		assert.strictEqual(JSON.parse(r.text).error, 'Refused: "/p/private/secret.txt" is outside the folders this AI Agent may use ("/p").');
		assert.ok(!/protect|blacklist/i.test(r.text));
		r = await run('ls');
		assert.deepStrictEqual([r.isError, r.ask], [false, undefined], 'CI-217: a listing of the folder that holds it runs; its output is filtered');
		assert.strictEqual((await run('ls src')).isError, false);
		assert.strictEqual((await run('cat private/secret.txt', ctx({ approvedProtected: [id] }))).isError, false);
		// the file tools: listings and searches skip it; a direct read answers like an outside path
		const list = JSON.parse((await coding.run('anyagent_list_files', {}, ctx(), CancellationToken.None)).text);
		assert.ok(list.success && !list.entries.some((e: string) => /private/i.test(e)), JSON.stringify(list.entries));
		const search = JSON.parse((await coding.run('anyagent_search_files', { query: 'SECRET-PLAN' }, ctx(), CancellationToken.None)).text);
		assert.deepStrictEqual([search.success, search.total_matches], [true, 0]);
		const read = await coding.run('anyagent_read_file', { path: 'private/secret.txt' }, ctx(), CancellationToken.None);
		assert.strictEqual(read.ask?.kind, 'protected');
		assert.ok(!read.text.includes('SECRET-PLAN') && !/protect/i.test(read.text));
		const ok = await coding.run('anyagent_read_file', { path: 'private/secret.txt' }, ctx({ approvedProtected: [id] }), CancellationToken.None);
		assert.match(ok.text, /SECRET-PLAN-216/);
		// writing a file without "Create files": asks in the project unless the project grant is there
		await svc.revokeGrant(svc.grants().find(g => g.type === 'project' && g.what === 'change')!.id);
		const w = await coding.run('anyagent_write_file', { path: 'src/new.ts', content: 'x' }, ctx(), CancellationToken.None);
		assert.deepStrictEqual([w.ask?.kind, w.ask?.kind === 'change' && w.ask.permission], ['change', 'files.create']);
	});

	test('the view: a protected location offers "Allow access…" (the identity check, then duration / scope / level) and Don\'t allow', async function () {
		this.timeout(60000);
		const { svc } = await setup(store);
		await svc.setPin('482913', '482913');
		svc.takeVerification();
		await svc.addEntry('/p/private');
		const entry = svc.entries()[0].id;
		const host = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		try {
			const got: IPermissionAnswer[] = [];
			const r: IPermissionRequest = buildProtectedRequest({ id: 'v1', key: 'k', asker: 'central', who: 'Agent Central', tool: 'anyagent_read_file', args: { path: '/p/private/a' }, hit: { entry, path: '/p/private/a', project: '/p' }, neutralFolder: '/p/private', why: 'read the plan', workspace: 'DEMOW' });
			const box = renderPermissionRequest(host, r, a => got.push(a));
			const texts = [...box.querySelectorAll('.anyagent-permission-request-buttons button')].map(b => b.textContent);
			assert.deepStrictEqual(texts, ['Allow access…', 'Don\'t allow']);
			assert.match(box.textContent ?? '', /The AI's note for this step\s*read the plan/);
			assert.match(box.textContent ?? '', /\/p\/private\/a/, 'the real path is shown to the user');
			const click = (cls: string) => (box.getElementsByClassName(cls)[0] as HTMLButtonElement).click();
			click('anyagent-permission-access');
			await sleep(100);
			assert.ok(box.getElementsByClassName('anyagent-identity-pin')[0], 'the identity check is shown');
			assert.deepStrictEqual(got, [], 'nothing answered before the check');
			(box.getElementsByClassName('anyagent-identity-cancel')[0] as HTMLButtonElement).click();
			await sleep(20);
			assert.ok(!(box.getElementsByClassName('anyagent-permission-access')[0] as HTMLButtonElement).disabled, 'Cancel: the buttons work again');
			click('anyagent-permission-access');
			await sleep(100);
			const pin2 = box.getElementsByClassName('anyagent-identity-pin')[0] as HTMLInputElement;
			pin2.value = '000000';
			(box.getElementsByClassName('anyagent-identity-confirm')[0] as HTMLButtonElement).click();
			for (let i = 0; i < 50 && !(box.getElementsByClassName('anyagent-identity-message')[0]?.textContent); i++) { await sleep(100); }
			assert.match(box.getElementsByClassName('anyagent-identity-message')[0].textContent ?? '', /Wrong PIN/);
			assert.deepStrictEqual(got, []);
			await sleep(1100);
			const pin3 = box.getElementsByClassName('anyagent-identity-pin')[0] as HTMLInputElement;
			pin3.value = '482913';
			(box.getElementsByClassName('anyagent-identity-confirm')[0] as HTMLButtonElement).click();
			for (let i = 0; i < 80 && !box.getElementsByClassName('anyagent-access-allow')[0]; i++) { await sleep(100); }
			// the panel: defaults Once + This workspace + Read
			const duration = box.getElementsByClassName('anyagent-access-duration')[0] as HTMLSelectElement;
			assert.strictEqual(duration.value, 'once');
			assert.ok((box.getElementsByClassName('anyagent-access-scope-workspace')[0] as HTMLInputElement).checked);
			assert.ok((box.getElementsByClassName('anyagent-access-level-read')[0] as HTMLInputElement).checked);
			assert.match(box.getElementsByClassName('anyagent-access-path')[0].textContent ?? '', /\/p\/private/);
			duration.value = '1h';
			(box.getElementsByClassName('anyagent-access-allow')[0] as HTMLButtonElement).click();
			for (let i = 0; i < 50 && got.length === 0; i++) { await sleep(50); }
			assert.deepStrictEqual(got, [{ answer: 'once', marks: [entry], level: 'read' }]);
			const g = svc.grants().find(x => x.type === 'protected');
			assert.ok(g && g.type === 'protected' && g.workspace === 'DEMOW' && g.length === '1h' && g.level === 'read', JSON.stringify(g));
			// Don't allow needs no check
			const got2: IPermissionAnswer[] = [];
			const box2 = renderPermissionRequest(host, { ...r, id: 'v2' }, a => got2.push(a));
			(box2.getElementsByClassName('anyagent-permission-deny')[0] as HTMLButtonElement).click();
			assert.deepStrictEqual(got2, [{ answer: 'deny' }]);
		} finally {
			host.remove();
		}
	});
});
