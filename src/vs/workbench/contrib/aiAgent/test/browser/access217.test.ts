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
import { buildWaitRequest, grantFor, IOnceGrants, IPermissionRequest } from '../../common/permissionRequest.js';

type IOnceTest = { readonly permissions: readonly string[]; readonly allowedFolders: readonly string[] } & IOnceGrants;
import { EMPTY_PROTECTION_STATE, protectedGrantFor, protectedWaitMsOf, withGrant } from '../../common/agentProtection.js';
import { isAccessPanelOpen, permissionRequests, renderPermissionRequest } from '../../browser/permissionRequests.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, requestForAsk } from '../../browser/codingToolsService.js';

/*
 * CI-216 (ANYAG-0927): read-only commands run at once; changes ask once per project (shared by Agent Central and the
 * cards); high-risk commands ask every time (git push can be always allowed in a project); reads outside the project
 * ask; protected locations are invisible to the AI and only the user can allow them, after the identity check.
 */
/*
 * CI-217 (ANYAG-0931): "Run commands" ticked on a card is consent for every command; each high-risk kind can be always
 * allowed per project; .ssh / .env / keys are protected locations (PIN), only the keychain stays never readable; a
 * forgotten PIN is reset only by signing out and in again; contents of protected files never reach the AI through
 * commands that do not name them (pathspec excludes, output filter, or a request first).
 */
suite('CI-217 access: levels, workspace grants, the 10 s card, Allow access', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

	const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

	/** what the stub shell prints for a script (it records the script it got) */
	const outputFor: (script: string) => string = () => 'ok\n';

	async function setup(s: Pick<DisposableStore, 'add'>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		await write('/p/.git/HEAD', 'ref: refs/heads/main\n');
		await write('/p/README.md', '# P\n');
		await write('/p/src/a.ts', 'export const a = 1;\n');
		await write('/p/Vault/plan.txt', 'MARK-PRIV-217\n');
		await write('/p/.env', 'APP_MODE_217\n');
		await write('/p/sub/n.md', 'n\n');
		await write('/home/u/Library/Keychains/login.keychain-db', 'x');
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

	const ctx = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({ allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'w', ...o });

	test('workspace grants count only in runs of that workspace; project grants only in that project; levels', () => {
		const f = { windows: false, caseInsensitive: false, home: '/home/u' };
		let s = EMPTY_PROTECTION_STATE;
		s = withGrant(s, { id: 'g1', type: 'protected', entry: 'e1', project: '', workspace: 'DEMOW', length: 'project', at: 1, level: 'read' });
		s = withGrant(s, { id: 'g2', type: 'protected', entry: 'e2', project: '/p', length: '1h', until: Date.now() + 3600_000, at: 1, level: 'change' });
		const now = Date.now();
		assert.ok(protectedGrantFor(s, 'e1', '/p', now, f, 'read', 'demow'), 'the workspace (any case)');
		assert.ok(protectedGrantFor(s, 'e1', '/q', now, f, 'read', 'DEMOW'), 'any project of that workspace');
		assert.strictEqual(protectedGrantFor(s, 'e1', '/p', now, f, 'read', 'CODE'), undefined, 'another workspace');
		assert.strictEqual(protectedGrantFor(s, 'e1', '/p', now, f, 'read'), undefined, 'no workspace');
		assert.strictEqual(protectedGrantFor(s, 'e1', '/p', now, f, 'change', 'DEMOW'), undefined, '"Read" does not allow changes');
		assert.ok(protectedGrantFor(s, 'e2', '/p/src', now, f, 'change', 'CODE'), 'a project grant: inside the project, any workspace');
		assert.strictEqual(protectedGrantFor(s, 'e2', '/q', now, f, 'read'), undefined, 'another project');
		assert.strictEqual(protectedGrantFor(s, 'e2', '/p', now + 2 * 3600_000, f, 'read'), undefined, 'ran out');
	});

	test('AI-122: a path in a variable is asked for like the path written out; a whole folder outside the project too', async () => {
		const t = await setup(store);
		await t.write('/home/u/.ssh/id_rsa', 'x');
		await t.write('/home/u/docs/a.txt', 'x');
		await t.write('/ext/conf/.env', 'A=1');
		const consent = ctx({ permissions: ['files.read', 'files.change', 'commands.run'], commandsConsent: true });
		const project = ctx({ permissions: consent.permissions });
		const asked = async (command: string, c = consent) => (await t.coding.run('anyagent_run_command', { command }, c, CancellationToken.None)).ask?.kind ?? 'ran';
		const both = async (commands: string[], c = consent) => Object.fromEntries(await Promise.all(commands.map(async x => [x, await asked(x, c)])));
		const protectedOnes = ['cp -R ~/.ssh x', 'cp -R ~/. x', 'cp -R "$HOME" x', 'X=~/.ssh; cp -R "$X" x', 'cat "$HOME/.ssh/id_rsa"', 'X=/ext/conf; tar czf a.tgz "$X"', 'cp -R /ext/conf x'];
		assert.deepStrictEqual(await both(protectedOnes), Object.fromEntries(protectedOnes.map(x => [x, 'protected'])));
		const fine = ['cp -R ~/docs x', 'X=/home/u/docs; cat "$X/a.txt"', 'cp -R src "$HOME/docs"', 'D=$(mktemp -d); cp -R src "$D/"', 'D=/ext/new; [ -f "$D/a" ] && cat "$D/a"', 'cp src/a.ts /ext/conf'];
		assert.deepStrictEqual(await both(fine), Object.fromEntries(fine.map(x => [x, 'ran'])));
		// without "Run commands" ticked: outside the project is asked, written out or not
		assert.deepStrictEqual(await both(['cp src/a.ts /ext/new', 'X=/ext; cp src/a.ts "$X/new"', 'X=src; cp "$X/a.ts" "$X/b.ts"'], project), { 'cp src/a.ts /ext/new': 'high', 'X=/ext; cp src/a.ts "$X/new"': 'high', 'X=src; cp "$X/a.ts" "$X/b.ts"': 'ran' });
	});

	test('CI-231: the PIN box opened by "Allow access…" stays (with what was typed) when the live card redraws', async () => {
		await setup(store);
		const r: IPermissionRequest = { id: 'pin231', key: 'k231', asker: 'card', who: 'AI Agent "R"', kind: 'protected', missing: 'protected', tool: 'anyagent_run_command', args: 'git show HEAD -- a.ts | head', sentence: 'x', heading: 'Protected location', hit: { entry: 'e1', path: '/p/Vault', holds: true } } as unknown as IPermissionRequest;
		const p = permissionRequests.ask(r, CancellationToken.None);
		const host1 = document.body.appendChild(document.createElement('div'));
		const view = renderPermissionRequest(host1, r, a => permissionRequests.answer(r.id, a));
		(view.querySelector('button.anyagent-permission-access') as HTMLButtonElement).click();
		await sleep(50);
		const input = view.querySelector('input') as HTMLInputElement;
		assert.ok(input, 'the identity check is drawn');
		assert.ok(isAccessPanelOpen(r.id), 'CI-235: the panel is open (a live card holds its redraws)');
		input.focus();
		input.value = '123';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		// the card redraws: its old section goes, a new one is drawn
		host1.remove();
		const host2 = document.body.appendChild(document.createElement('div'));
		const again = renderPermissionRequest(host2, r, a => permissionRequests.answer(r.id, a));
		assert.strictEqual(again, view, 'the same view is moved into the new section');
		assert.strictEqual((again.querySelector('input') as HTMLInputElement).value, '123', 'what was typed stays');
		assert.strictEqual(document.activeElement, input, 'the PIN box keeps the focus');
		permissionRequests.answer(r.id, { answer: 'deny' });
		await p;
		assert.ok(!isAccessPanelOpen(r.id), 'CI-235: answered: redraws go on');
		const host3 = document.body.appendChild(document.createElement('div'));
		const fresh = renderPermissionRequest(host3, r, () => { });
		assert.notStrictEqual(fresh, view, 'answered: a redraw draws anew');
		host2.remove();
		host3.remove();
	});

	test('the 10 s card: answers itself after the wait; a click or "Allow access…" stops the countdown; the setting', async () => {
		assert.strictEqual(protectedWaitMsOf(undefined), 10_000);
		assert.strictEqual(protectedWaitMsOf(0), 0);
		assert.strictEqual(protectedWaitMsOf('2'), 2000);
		assert.strictEqual(protectedWaitMsOf(999), 120_000);
		const r = buildWaitRequest({ id: 'w1', key: 'k', asker: 'central', who: 'Agent Central', tool: 'anyagent_run_command', args: { command: 'grep -rn foo .' }, entries: ['e1'], project: '/p', workspace: 'DEMOW', waitMs: 30 });
		assert.strictEqual(r.sentence, 'Running in 0 s with them left out.', 'the title says what it is; the body is only the countdown');
		assert.strictEqual(r.heading, 'This may touch protected items');
		assert.ok(!JSON.stringify(r).includes('Vault'), 'no protected path in the card');
		const auto = await permissionRequests.ask(r, CancellationToken.None);
		assert.deepStrictEqual(auto, { answer: 'once' }, 'nobody answered: it runs with the items left out');
		const r2 = { ...r, id: 'w2' };
		const p2 = permissionRequests.ask(r2, CancellationToken.None);
		assert.ok(permissionRequests.isCounting('w2'));
		permissionRequests.holdCountdown('w2');
		await sleep(60);
		assert.ok(permissionRequests.isWaiting('w2'), 'held: it waits for the click');
		permissionRequests.answer('w2', { answer: 'once', marks: ['e1:change'], level: 'change' });
		assert.deepStrictEqual((await p2).marks, ['e1:change']);
		// grantFor: the wait is over for the call; the panel's marks are allowed once
		const c = grantFor<IOnceTest>({ permissions: [], allowedFolders: ['/p'] }, { ...r, marks: ['e1'] }, {});
		assert.deepStrictEqual([c.protectedWaitDone, c.approvedProtected], [true, ['e1']]);
		const p = grantFor<IOnceTest>({ permissions: [], allowedFolders: ['/p'] }, { kind: 'protected', missing: 'protected', tool: 't', hit: { entry: 'e9', path: '/x' }, marks: ['e9:change'] }, {});
		assert.deepStrictEqual(p.approvedProtected, ['e9:change']);
	});

	test('the service: the card only when protection changes the result; a workspace grant runs unfiltered with no card; Read refuses a change', async function () {
		this.timeout(30000);
		const { coding, svc, ran } = await setup(store);
		await svc.addEntry('/p/Vault');
		const run = (command: string, c: ICodingToolContext) => coding.run('anyagent_run_command', { command }, c, CancellationToken.None);
		const waiting = ctx({ protectedWaitMs: 10_000, workspaceCode: 'DEMOW' });
		let r = await run('grep -rn MARK .', waiting);
		assert.strictEqual(r.ask?.kind, 'wait', r.text);
		assert.strictEqual(ran.length, 0, 'nothing ran before the card');
		assert.ok(r.ask?.kind === 'wait' && r.ask.entries.length > 0 && r.ask.workspace === 'DEMOW');
		assert.ok(!/vault/i.test(r.text), 'the model-facing text names nothing');
		for (const c of ['cat README.md', 'ls src', 'ls sub', 'git log --oneline -3', 'grep -rn foo src']) {
			assert.strictEqual((await run(c, waiting)).ask, undefined, `${c}: nothing protected there, no card`);
		}
		const both = await run('ls -la', waiting);
		assert.ok(both.ask?.kind === 'wait' && both.ask.entries.length === 2, `ls of the project: the folder and .env both listed for the panel: ${JSON.stringify(both.ask)}`);
		r = await run('grep -rn MARK .', { ...waiting, protectedWaitDone: true });
		assert.strictEqual(r.isError, false);
		assert.match(ran[ran.length - 1].script, /--exclude-dir='Vault'/, 'after the wait: run with the items left out');
		assert.ok(r.leftOut?.length, 'the step note');
		// a workspace grant (Always, This workspace): no card, no excludes for it
		const entry = svc.entries()[0].id;
		await svc.setPin('482913', '482913');
		assert.ok(await svc.allowProtectedMany([{ entry, path: '/p/Vault', project: '/p' }, { entry: 'builtin:env', path: '/p/.env', project: '/p' }], 'project', 'test', 'read', { workspace: 'DEMOW' }));
		r = await run('grep -rn MARK .', waiting);
		assert.strictEqual(r.isError, false, r.text);
		assert.ok(!/Vault/.test(ran[ran.length - 1].script), ran[ran.length - 1].script);
		assert.strictEqual(r.leftOut, undefined);
		assert.strictEqual((await run('grep -rn MARK .', { ...waiting, workspaceCode: 'CODE' })).ask?.kind, 'wait', 'another workspace is still protected');
		// Read: a change in the location asks again for "Read and change"
		const w = await coding.run('anyagent_write_file', { path: '/p/Vault/new.txt', content: 'x' }, ctx({ permissions: ['files.read', 'files.create', 'files.change'], workspaceCode: 'DEMOW' }), CancellationToken.None);
		assert.strictEqual(w.ask?.kind, 'protected');
		assert.ok(w.ask?.kind === 'protected' && w.ask.hit.readOnly && w.ask.workspace === 'DEMOW', JSON.stringify(w.ask));
		const req = await requestForAsk(w, { id: 'x', key: 'k', asker: 'central', who: 'Agent Central', tool: 'anyagent_write_file', args: {} }) as IPermissionRequest;
		assert.strictEqual(req.workspace, 'DEMOW');
	});
});
