/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { registerFileWriteGuard } from '../../../../../platform/files/common/fileWriteGuard.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { AuthenticationSession, IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { AnyAgentIdentityService } from '../../browser/anyagentIdentityService.js';
import { isAnyAgentWriteAllowed, NOT_SIGNED_IN_WRITE_MESSAGE } from '../../common/anyagentIdentity.js';
import { deriveAccountKey, resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';

async function rejectsNotSignedIn(promise: Promise<unknown>, what: string): Promise<void> {
	await assert.rejects(promise, (err: Error) => err.message === NOT_SIGNED_IN_WRITE_MESSAGE, what);
}

suite('FileService write guards — UI-40', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const uri = (p: string) => URI.from({ scheme: Schemas.inMemory, path: p });

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(uri('/blocked/a.txt'), VSBuffer.fromString('a'));
		await fileService.writeFile(uri('/free/b.txt'), VSBuffer.fromString('b'));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a guard refuses every kind of change it is asked about; disposing it lifts the refusal', async () => {
		const asked: string[] = [];
		const guard = registerFileWriteGuard((resource, operation) => {
			asked.push(`${operation} ${resource.path}`);
			if (resource.path.startsWith('/blocked')) {
				throw new Error('refused');
			}
		});
		try {
			await assert.rejects(fileService.writeFile(uri('/blocked/a.txt'), VSBuffer.fromString('x')), /refused/);
			await assert.rejects(fileService.createFile(uri('/blocked/new.txt')), /refused/);
			await assert.rejects(fileService.createFolder(uri('/blocked/dir')), /refused/);
			await assert.rejects(fileService.del(uri('/blocked/a.txt')), /refused/);
			await assert.rejects(fileService.move(uri('/blocked/a.txt'), uri('/free/a.txt')), /refused/, 'move source');
			await assert.rejects(fileService.move(uri('/free/b.txt'), uri('/blocked/b.txt')), /refused/, 'move target');
			await assert.rejects(fileService.copy(uri('/free/b.txt'), uri('/blocked/b.txt')), /refused/, 'copy target');
			assert.strictEqual((await fileService.readFile(uri('/blocked/a.txt'))).value.toString(), 'a', 'nothing changed');
			assert.strictEqual(await fileService.exists(uri('/blocked/new.txt')), false);
			await fileService.writeFile(uri('/free/c.txt'), VSBuffer.fromString('c'));
			await fileService.copy(uri('/blocked/a.txt'), uri('/free/a-copy.txt'));
			assert.ok(asked.includes('write /blocked/a.txt') && asked.includes('createFolder /blocked/dir') && asked.includes('delete /blocked/a.txt'));
		} finally {
			guard.dispose();
		}
		await fileService.writeFile(uri('/blocked/a.txt'), VSBuffer.fromString('x'));
		assert.strictEqual((await fileService.readFile(uri('/blocked/a.txt'))).value.toString(), 'x');
	});
});

suite('AnyAgentIdentityService — UI-40 identity and write guard', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let sessions: DeferredPromise<readonly AuthenticationSession[]>;
	let extensionsRegistered: DeferredPromise<boolean>;
	let onDidChangeSessions: Emitter<void>;
	let onDidChangeDeclaredProviders: Emitter<void>;
	let github: Promise<readonly AuthenticationSession[]>;
	let declared: { id: string; label: string }[];
	const file = (p: string) => URI.file(p);
	const ALICE_SESSION: AuthenticationSession = { id: 's1', accessToken: 't', account: { id: 'a', label: 'Alice (Alice@X.com)' }, scopes: [] };

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('- **Owner Account**: alice@x.com\n'));
		await fileService.writeFile(file('/ws/T-1/notes.txt'), VSBuffer.fromString('n'));
		await fileService.writeFile(file('/ws/plain/readme.txt'), VSBuffer.fromString('r'));
		sessions = new DeferredPromise();
		github = Promise.resolve([]);
		extensionsRegistered = new DeferredPromise();
		onDidChangeSessions = disposables.add(new Emitter<void>());
		onDidChangeDeclaredProviders = disposables.add(new Emitter<void>());
		declared = [{ id: 'google', label: 'Google' }];
	});
	teardown(() => {
		disposables.clear();
		resetCurrentAnyAgentAccountForTests();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	function createService(isBuilt = true): AnyAgentIdentityService {
		const auth = {
			get declaredProviders() { return declared; },
			isAuthenticationProviderRegistered: (id: string) => declared.some(p => p.id === id),
			getSessions: (id: string) => id === 'google' ? sessions.p : id === 'microsoft-sovereign-cloud' ? new Promise(() => { /* never answers */ }) : id === 'github' ? github : Promise.resolve([]),
			onDidChangeSessions: onDidChangeSessions.event,
			onDidRegisterAuthenticationProvider: Event.None,
			onDidUnregisterAuthenticationProvider: Event.None,
			onDidChangeDeclaredProviders: onDidChangeDeclaredProviders.event
		} as unknown as IAuthenticationService;
		const extensionService = { whenInstalledExtensionsRegistered: () => extensionsRegistered.p } as unknown as IExtensionService;
		const environmentService = { isBuilt } as IWorkbenchEnvironmentService;
		const storageService = { get: () => undefined } as unknown as IStorageService;
		const pathService = { userHome: () => file('/home/u') } as unknown as IPathService;
		return disposables.add(new AnyAgentIdentityService(auth, extensionService, environmentService, storageService, pathService, fileService, new NullLogService()));
	}

	test('while resolving: AnyAgent data writes are refused, other files are not; signing in lifts it', async () => {
		const service = createService();
		assert.strictEqual(service.identityState, 'resolving');
		assert.strictEqual(isAnyAgentWriteAllowed(), false);

		await rejectsNotSignedIn(fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('changed')), 'ticket.md');
		await rejectsNotSignedIn(fileService.writeFile(file('/home/u/.anyagent/entity_type/task.yaml'), VSBuffer.fromString('x')), 'global template');
		await rejectsNotSignedIn(fileService.del(file('/ws/T-1'), { recursive: true }), 'ticket folder delete');
		await rejectsNotSignedIn(fileService.move(file('/ws/T-1'), file('/ws/T-2')), 'ticket folder move');
		await fileService.writeFile(file('/ws/T-1/notes.txt'), VSBuffer.fromString('ok'));
		await fileService.del(file('/ws/plain'), { recursive: true });
		assert.strictEqual((await fileService.readFile(file('/ws/T-1/.agents/ticket.md'))).value.toString(), '- **Owner Account**: alice@x.com\n');

		const resolved = service.whenIdentityResolved();
		sessions.complete([ALICE_SESSION]);
		const identity = await resolved;
		assert.strictEqual(service.identityState, 'signedIn');
		assert.strictEqual(identity?.email, 'alice@x.com');
		assert.strictEqual(identity?.providerId, 'google');
		assert.strictEqual(isAnyAgentWriteAllowed(), true);
		// CI-187: the window still shows nobody's data (it reloads for alice): her data is not written yet
		await rejectsNotSignedIn(fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('changed')), 'window not switched yet');
		setCurrentAnyAgentAccount(deriveAccountKey('alice@x.com'));
		await fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('changed'));
		assert.strictEqual((await fileService.readFile(file('/ws/T-1/.agents/ticket.md'))).value.toString(), 'changed');
	});

	test('CI-187: while the window switches accounts only the new account\'s own folder is written; never "signed out"', async () => {
		const service = createService();
		extensionsRegistered.complete(true);
		sessions.complete([ALICE_SESSION]);
		await service.whenSignedIn();
		const alice = deriveAccountKey('alice@x.com')!;
		const bob = deriveAccountKey('bob@x.com')!;
		setCurrentAnyAgentAccount(bob); // the window still holds bob's data
		await rejectsNotSignedIn(fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('x')), 'old account ticket');
		await rejectsNotSignedIn(fileService.writeFile(file(`/home/u/.anyagent/accounts/${bob}/run_history/index.json`), VSBuffer.fromString('x')), 'old account folder');
		await fileService.writeFile(file(`/home/u/.anyagent/accounts/${alice}/account.json`), VSBuffer.fromString('{}'));
		await fileService.writeFile(file('/home/u/.anyagent/legacy_owner.json'), VSBuffer.fromString('{}'));
		await fileService.writeFile(file('/ws/T-1/notes.txt'), VSBuffer.fromString('other files are free'));
		setCurrentAnyAgentAccount(alice);
		await fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('x'));
		await rejectsNotSignedIn(fileService.writeFile(file('/home/u/.anyagent/accounts/signed-out/entity_type/a.yaml'), VSBuffer.fromString('x')), 'signed-out folder');
	});

	test('no account: stays resolving until the extensions are registered, then signed out (writes still refused)', async () => {
		const service = createService();
		sessions.complete([]);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(service.identityState, 'resolving', 'before the declared providers are known the answer is not conclusive');

		const changed = Event.toPromise(service.onDidChangeIdentity);
		extensionsRegistered.complete(true);
		assert.strictEqual((await changed).state, 'signedOut');
		assert.strictEqual(await service.whenIdentityResolved(), undefined);
		await rejectsNotSignedIn(fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('x')), 'signed out');
	});

	test('sign-out after sign-in locks writes again; whenSignedIn waits for the next sign-in', async () => {
		const service = createService();
		extensionsRegistered.complete(true);
		sessions.complete([ALICE_SESSION]);
		await service.whenSignedIn();

		sessions = new DeferredPromise();
		const signedOut = Event.toPromise(Event.filter(service.onDidChangeIdentity, e => e.state === 'signedOut'));
		onDidChangeSessions.fire();
		sessions.complete([]);
		await signedOut;
		assert.strictEqual(service.identity, undefined);
		await rejectsNotSignedIn(fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('x')), 'after sign-out');

		const signedIn = service.whenSignedIn();
		sessions = new DeferredPromise();
		onDidChangeSessions.fire();
		sessions.complete([ALICE_SESSION]);
		assert.strictEqual((await signedIn).email, 'alice@x.com');
	});

	test('CI-114: a provider declared later (its extension enabled when the folder is trusted) is asked and signs in', async () => {
		declared = []; // google disabled (Restricted Mode): not declared, not registered
		const service = createService();
		const signedOut = Event.toPromise(Event.filter(service.onDidChangeIdentity, e => e.state === 'signedOut'));
		extensionsRegistered.complete(true);
		await signedOut;

		const signedIn = service.whenSignedIn();
		declared = [{ id: 'google', label: 'Google' }];
		onDidChangeDeclaredProviders.fire();
		sessions.complete([ALICE_SESSION]);
		assert.strictEqual((await signedIn).email, 'alice@x.com');
		assert.strictEqual(service.identityState, 'signedIn');
	});

	test('CI-187: a declared provider that is not an account provider and never answers does not hold back "signed out"', async () => {
		declared = [{ id: 'google', label: 'Google' }, { id: 'microsoft-sovereign-cloud', label: 'Sovereign' }];
		const service = createService();
		const signedOut = Event.toPromise(Event.filter(service.onDidChangeIdentity, e => e.state === 'signedOut'));
		sessions.complete([]);
		extensionsRegistered.complete(true);
		await signedOut; // the never-answering provider is not asked (it would time out and keep the state "resolving")
		assert.strictEqual(service.identityState, 'signedOut');
	});

	test('UI-280: a provider that does not answer does not hold back an account that is there, or a sign-in meanwhile', async () => {
		github = new Promise(() => { /* never answers */ });
		declared = [{ id: 'google', label: 'Google' }, { id: 'github', label: 'GitHub' }];
		const start = Date.now();
		const service = createService();
		extensionsRegistered.complete(true);
		sessions.complete([]);
		await timeout(50); // Google has no account; the pass now waits for GitHub
		assert.strictEqual(service.identityState, 'resolving');
		sessions = new DeferredPromise();
		sessions.complete([ALICE_SESSION]);
		onDidChangeSessions.fire();
		assert.strictEqual((await service.whenSignedIn()).email, 'alice@x.com');
		assert.ok(Date.now() - start < 2000, `took ${Date.now() - start} ms`);
	});

	test('UI-280: signed in with Google and GitHub: always the Google account, also when GitHub answers first', async () => {
		github = Promise.resolve([{ ...ALICE_SESSION, id: 's2', account: { id: 'b', label: 'Bob (bob@x.com)' } }]);
		declared = [{ id: 'github', label: 'GitHub' }, { id: 'google', label: 'Google' }];
		const service = createService();
		const shown: (string | undefined)[] = [];
		disposables.add(service.onDidChangeIdentity(e => shown.push(e.identity?.email)));
		extensionsRegistered.complete(true);
		await timeout(50); // GitHub has answered, Google not yet
		assert.deepStrictEqual([service.identityState, shown], ['resolving', []]);
		sessions.complete([ALICE_SESSION]);
		await service.whenSignedIn();
		onDidChangeSessions.fire(); // asked again: nothing changes
		await timeout(50);
		assert.deepStrictEqual(shown, ['alice@x.com']);
	});

	test('UI-280: at a start GitHub is known before Google: its account is not shown first; alone it counts once all are known', async () => {
		github = Promise.resolve([{ ...ALICE_SESSION, id: 's2', account: { id: 'b', label: 'Bob (bob@x.com)' } }]);
		declared = [{ id: 'github', label: 'GitHub' }];
		const service = createService();
		const shown: (string | undefined)[] = [];
		disposables.add(service.onDidChangeIdentity(e => shown.push(e.identity?.email)));
		await timeout(50);
		assert.deepStrictEqual([service.identityState, shown], ['resolving', []]);
		declared = [...declared, { id: 'google', label: 'Google' }];
		onDidChangeDeclaredProviders.fire();
		sessions.complete([ALICE_SESSION]);
		await service.whenSignedIn();
		extensionsRegistered.complete(true);
		await timeout(50);
		assert.deepStrictEqual(shown, ['alice@x.com']);

		declared = [{ id: 'github', label: 'GitHub' }]; // (the Google extension is switched off)
		extensionsRegistered = new DeferredPromise();
		const githubOnly = createService();
		await timeout(50);
		assert.strictEqual(githubOnly.identityState, 'resolving');
		extensionsRegistered.complete(true);
		assert.strictEqual((await githubOnly.whenSignedIn()).email, 'bob@x.com');
	});

	test('UI-280: none of the four providers has an account: signed out', async () => {
		declared = ['google', 'github', 'microsoft', 'apple'].map(id => ({ id, label: id }));
		const service = createService();
		extensionsRegistered.complete(true);
		sessions.complete([]);
		assert.deepStrictEqual([await service.whenIdentityResolved(), service.identityState], [undefined, 'signedOut']);
	});

	test('the write guard is removed with the service', async () => {
		const service = createService();
		await rejectsNotSignedIn(fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('x')), 'service alive');
		disposables.delete(service); // disposes it
		assert.strictEqual(isAnyAgentWriteAllowed(), true);
		await fileService.writeFile(file('/ws/T-1/.agents/ticket.md'), VSBuffer.fromString('x'));
	});
});
