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
import { IPermissionRequest } from '../../common/permissionRequest.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, requestForAsk } from '../../browser/codingToolsService.js';
import { PIN_RECOVERY_TEXT } from '../../common/identityPin.js';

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
suite('CI-217 permissions: consent, per-kind grants, secret files with the PIN, no content leaks', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

	const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

	/** what the stub shell prints for a script (it records the script it got) */
	let outputFor: (script: string) => string = () => 'ok\n';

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

	test('"Run commands" ticked on a card is consent for every command; Agent Central\'s "Allow all" is not; protected locations still ask', async () => {
		const { coding, ran } = await setup(store);
		const run = (command: string, c: ICodingToolContext) => coding.run('anyagent_run_command', { command }, c, CancellationToken.None);
		const card = ctx({ permissions: ['files.read', 'commands.run'], commandsConsent: true });
		for (const c of ['rm -rf build', 'git push origin main', 'git reset --hard', 'curl -d a=1 https://example.invalid', 'sudo true']) {
			const r = await run(c, card);
			assert.strictEqual(r.isError, false, `${c}: ${r.text}`);
		}
		assert.strictEqual(ran.length, 5);
		const central = ctx({ permissions: ['files.read', 'commands.run'] });
		assert.strictEqual((await run('rm -rf build', central)).ask?.kind, 'high', 'Agent Central "Allow all": high risk still asks');
		assert.strictEqual((await run('npm test', central)).isError, false, 'change commands run');
		assert.strictEqual((await run('cat Vault/plan.txt', card)).ask, undefined, 'nothing protected yet');
		assert.strictEqual((await run('cat .env', card)).ask?.kind, 'protected', '.env asks even with the consent');
		assert.strictEqual((await run('npm run deploy --env-file=.env', card)).ask?.kind, 'protected', 'a secret file named anywhere in the line');
	});

	test('.ssh, .env and key files are protected locations (allow once / always in the project / revoke); the keychain is never readable', async function () {
		this.timeout(30000);
		const { coding, svc } = await setup(store);
		const read = (path: string, c: ICodingToolContext = ctx()) => coding.run('anyagent_read_file', { path }, c, CancellationToken.None);
		let r = await read('.env');
		assert.deepStrictEqual([r.ask?.kind, r.ask?.kind === 'protected' && r.ask.hit.entry], ['protected', 'builtin:env']);
		assert.ok(!/APP_MODE|protect/i.test(r.text), r.text);
		assert.match((await read('.env', ctx({ approvedProtected: ['builtin:env'] }))).text, /APP_MODE_217/);
		await svc.setPin('482913', '482913');
		assert.ok(await svc.allowProtected({ entry: 'builtin:env', path: '/p/.env', project: '/p' }, 'project', 'test'));
		assert.match((await read('.env')).text, /APP_MODE_217/, 'always in this project');
		assert.strictEqual((await read('/p/.env', ctx({ allowedFolders: ['/q', '/p'] }))).ask, undefined, 'the project of the file');
		await svc.revokeGrant(svc.grants().find(g => g.type === 'protected')!.id);
		assert.strictEqual((await read('.env')).ask?.kind, 'protected', 'revoked');
		r = await read('/home/u/Library/Keychains/login.keychain-db', ctx({ allowedFolders: ['/p', '/home/u'] }));
		assert.deepStrictEqual([r.isError, r.ask], [true, undefined], 'the keychain: refused, nothing to allow');
		// listings and searches leave .env out unless allowed
		const list = JSON.parse((await coding.run('anyagent_list_files', {}, ctx(), CancellationToken.None)).text);
		assert.ok(!list.entries.some((e: string) => /\.env/.test(e)) && list.entries.some((e: string) => /README/.test(e)), JSON.stringify(list.entries));
		const listAllowed = JSON.parse((await coding.run('anyagent_list_files', {}, ctx({ approvedProtected: ['builtin:env'] }), CancellationToken.None)).text);
		assert.ok(listAllowed.entries.some((e: string) => /^\.env/.test(e)));
		const search = JSON.parse((await coding.run('anyagent_search_files', { query: 'APP_MODE' }, ctx(), CancellationToken.None)).text);
		assert.strictEqual(search.total_matches, 0);
	});

	test('a forgotten PIN: only a sign-out of the signed-in account and a sign-in again allow a new one (30 minutes); nothing else', async function () {
		this.timeout(30000);
		const { svc, identity } = await setup(store);
		assert.strictEqual(await svc.setPin('482913', '482913'), '');
		svc.takeVerification();
		// start-up: resolving, settled as signed out, then the account found: not a sign-in again
		identity.fire({ state: 'signedOut', identity: undefined });
		identity.fire({ state: 'signedIn', identity: undefined });
		await sleep(20);
		assert.strictEqual((await svc.identityStatus()).resetAllowed, false);
		assert.match(await svc.setPin('593024', '593024'), /current PIN is not right/, 'the old PIN is needed');
		// a real sign-out and sign-in again
		identity.fire({ state: 'signedOut', identity: undefined });
		identity.fire({ state: 'signedIn', identity: undefined });
		await sleep(20);
		assert.strictEqual((await svc.identityStatus()).resetAllowed, true);
		await sleep(1100);
		assert.strictEqual(await svc.setPin('593024', '593024'), '');
		assert.strictEqual((await svc.identityStatus()).resetAllowed, false, 'used up');
		assert.match(PIN_RECOVERY_TEXT, /Sign out and sign in again, then set a new PIN within 30 minutes/);
	});

	test('the plain list is decrypted only for a check: a lookup keeps only the entries near its folder; the service keeps none', async function () {
		this.timeout(30000);
		const { svc, coding } = await setup(store);
		await svc.addEntry('/p/Vault');
		await svc.addEntry('/far/away/Other217');
		const near = await svc.lookup('/p', ['/p']);
		assert.strictEqual(near.entryCount, 1, 'only the entry under /p');
		assert.strictEqual((await svc.lookup('/q', ['/q'])).entryCount, 0);
		assert.strictEqual((await svc.lookup('/p/Vault/x', ['/p'])).entryCount, 1, 'an entry above the folder counts too');
		assert.ok(near.isProtected('/p/Vault/plan.txt') && !near.isProtected('/p/README.md'));
		// use every check once, then look at everything the service holds
		await svc.protectedHit('/p/Vault/plan.txt', ['/p'], 'test');
		await svc.protectedInsideDeep('/p', ['/p']);
		await svc.hiddenInside('/p', ['/p']);
		await coding.run('anyagent_run_command', { command: 'git diff' }, ctx(), CancellationToken.None);
		await coding.run('anyagent_list_files', {}, ctx(), CancellationToken.None);
		const seen = new Set<unknown>();
		const holds = (v: unknown, depth: number): boolean => {
			if (typeof v === 'string') {
				return /vault|other217/i.test(v);
			}
			if (!v || typeof v !== 'object' || seen.has(v) || depth > 2) {
				return false;
			}
			seen.add(v);
			if (v instanceof Map) {
				return [...v.entries()].some(([k, x]) => holds(k, depth + 1) || holds(x, depth + 1));
			}
			if (Array.isArray(v)) {
				return v.some(x => holds(x, depth + 1));
			}
			// plain data objects only (services and emitters are not data)
			return Object.getPrototypeOf(v) === Object.prototype && Object.values(v).some(x => holds(x, depth + 1));
		};
		const own = Object.entries(svc as unknown as Record<string, unknown>);
		assert.ok(!own.some(([k]) => /plain/i.test(k)), own.map(([k]) => k).join(','));
		const leak = own.find(([, v]) => holds(v, 0));
		assert.strictEqual(leak?.[0], undefined, 'no plain path kept in the service');
	});

	test('no content leak: git output gets pathspec excludes and is filtered; searches are filtered; what cannot be filtered asks first', async function () {
		this.timeout(30000);
		const { coding, svc, ran } = await setup(store);
		await svc.addEntry('/p/Vault');
		const run = (command: string, c: ICodingToolContext = ctx()) => coding.run('anyagent_run_command', { command }, c, CancellationToken.None);
		const diff = ['diff --git a/README.md b/README.md', '+# P2', 'diff --git a/Vault/plan.txt b/Vault/plan.txt', '+MARK-PRIV-217', 'diff --git a/.env b/.env', '+APP_MODE_217'].join('\n');
		outputFor = script => /(^|&& )git (diff|show|log)/.test(script) ? `commit ${'1'.repeat(40)}\n Vault/plan.txt | 2 +-\n README.md | 2 +-\n${diff}\n` : /grep|rg/.test(script) ? 'README.md:1:# P\nVault/plan.txt:1:MARK-PRIV-217\n./.env:1:APP_MODE_217\n' : 'ok\n';
		for (const c of ['git diff', 'git show HEAD', 'git log -p', 'git log --stat', 'cd sub && git diff HEAD~1']) {
			const r = await run(c);
			const out = JSON.parse(r.text);
			assert.strictEqual(r.isError, false, c);
			assert.ok(!/MARK-PRIV|Vault|APP_MODE|\.env/i.test(r.text), `${c}: ${r.text}`);
			assert.match(out.stdout, /README\.md/);
			assert.strictEqual(out.command, c, 'the model sees its own command, never the excludes');
			const sent = ran[ran.length - 1].script;
			assert.ok(sent.startsWith(c) && sent.includes(`':(top,exclude,icase)Vault'`) && sent.includes(`':(top,exclude,glob,icase)**/.env'`) && sent.includes(` -- ':/' `), sent);
		}
		assert.strictEqual(ran[ran.length - 1].script.includes('sub'), true);
		await run('git log --oneline');
		assert.strictEqual(ran[ran.length - 1].script, 'git log --oneline', 'no contents: nothing added');
		await run('git diff src/a.ts');
		assert.strictEqual(ran[ran.length - 1].script, 'git diff src/a.ts', 'a path argument: nothing added (the output is filtered)');
		await run('git grep MARK');
		assert.ok(ran[ran.length - 1].script.startsWith('git grep MARK -- . '), ran[ran.length - 1].script);
		for (const c of ['grep -rn MARK .', 'rg MARK', 'grep -rn MARK']) {
			const r = await run(c);
			assert.deepStrictEqual([r.isError, r.ask], [false, undefined], c);
			assert.ok(!/MARK-PRIV|Vault|APP_MODE/.test(r.text) && /README\.md:1/.test(r.text), r.text);
		}
		// output that cannot be filtered or given excludes: asked first ("Reads a folder that holds a protected location")
		const consent = ctx({ permissions: ['files.read', 'commands.run'], commandsConsent: true });
		for (const c of ['tar -czf /p/x.tgz .', 'zip -r x.zip .', 'cp -r . ../copy', 'git archive HEAD', 'git bundle create b.bundle --all', 'git format-patch -1', 'echo "$(git diff)"',
			'cat *', 'cat .*', 'head -5 Vault/*', 'ls | xargs cat', 'git show HEAD:Vault/plan.txt', 'git cat-file -p HEAD:Vault/plan.txt', 'base64 Vault/plan.txt']) {
			const r = await run(c, consent);
			assert.strictEqual(r.ask?.kind, 'protected', `${c}: ${r.text}`);
			assert.ok(!/MARK-PRIV|protect/i.test(r.text), c);
		}
		// pipes and files: the first command gets excludes, so the contents never enter the pipe: no request
		for (const c of ['git diff | grep MARK', 'git log -p > all.txt', 'grep -rh MARK .', 'find . -exec cat {} \\;', 'find . -name "*.ts" | xargs wc -l', 'cat src/*.ts', 'grep -rn foo src | wc -l']) {
			const r = await run(c, consent);
			assert.strictEqual(r.ask, undefined, `${c}: ${r.text}`);
			const sent = ran[ran.length - 1].script;
			assert.ok(c.startsWith('cat') || /exclude|prune|iglob/.test(sent), `${c} -> ${sent}`);
		}
		const holds = await run('tar -czf /p/x.tgz .', ctx({ permissions: ['files.read', 'commands.run'], commandsConsent: true }));
		const req = requestForAsk(holds, { id: 'h', key: 'k', asker: 'card', who: 'A', tool: 'anyagent_run_command', args: { command: 'tar -czf /p/x.tgz .' } }) as IPermissionRequest;
		assert.strictEqual(req.heading, 'Reads a folder that holds a protected location');
		assert.match(req.sentence, /reads a folder that holds a protected location/);
		// once allowed (by the user, after the PIN), it runs and nothing is filtered
		const id = svc.entries()[0].id;
		const allowed = await run('git log -p', ctx({ approvedProtected: [id, 'builtin:env'] }));
		assert.match(allowed.text, /MARK-PRIV-217/);
		assert.ok(!/vault|\.env/i.test(ran[ran.length - 1].script), 'allowed: those two are not left out');
		outputFor = () => 'ok\n';
	});
});
