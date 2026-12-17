/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { accountStorageKey, deriveAccountKey, resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { getAnyAgentGlobalFolders } from '../../../customModules/common/anyagentGlobalPaths.js';
import { accountFolder, claimLegacyData, decideAccountStart, inspectLegacyData, isAccountDecided, legacyQuestionText, migrateOwnPerEmailData, startAccountEmpty } from '../../common/anyagentAccountMigration.js';

suite('CI-186 per-account data: legacy claim and per-e-mail migration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	const home = URI.file('/home/t');
	const base = URI.joinPath(home, '.anyagent');
	const A = deriveAccountKey('alice@example.com')!;
	const B = deriveAccountKey('bob@example.com')!;
	const SESSIONS = 'anyagent.centeredChat.sessions.v1';

	function setup() {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const storage = store.add(new InMemoryStorageService());
		const secrets = new TestSecretStorageService();
		store.add({ dispose: () => secrets.dispose() });
		const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
		const read = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
		return { fileService, storage, secrets, write, read };
	}

	async function seedLegacy(t: ReturnType<typeof setup>) {
		await t.write(URI.joinPath(base, 'run_history', 'index.json'), JSON.stringify({ version: 1, runs: [{ id: 'run_1', kind: 'ticket', ticketPath: 'file:///ws/T-1', ticketId: 'T-1', startedAt: '2026-12-01T00:00:00Z', outcome: 'succeeded' }, { id: 'run_2', kind: 'ticket', ticketPath: 'file:///ws/T-1', ticketId: 'T-1', startedAt: '2026-12-01T00:01:00Z', outcome: 'failed' }], counters: {} }));
		await t.write(URI.joinPath(base, 'entity_type', 'note.yaml'), 'id: note\n');
		await t.write(URI.joinPath(base, 'extensions', 'x.json'), '{}'); // the app's, never copied
		t.storage.store(SESSIONS, JSON.stringify([{ id: 's1', title: 'Old chat', messages: [{ role: 'user', content: 'hi' }] }]), StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store('workspacesExplorer.savedWorkspaces:unauthenticated', JSON.stringify(['file:///ws/LEGACY']), StorageScope.PROFILE, StorageTarget.USER);
		await t.secrets.set('anyagentWeb.deviceToken', 'fake-device-token');
		await t.secrets.set('credential:unauthenticated:c1', 'fake-key-legacy');
	}

	test('decideAccountStart and the question text', () => {
		assert.strictEqual(decideAccountStart(true, { hasLegacy: true, claimed: false }), 'ready');
		assert.strictEqual(decideAccountStart(false, { hasLegacy: true, claimed: false }), 'ask');
		assert.strictEqual(decideAccountStart(false, { hasLegacy: true, claimed: true }), 'startEmpty');
		assert.strictEqual(decideAccountStart(false, { hasLegacy: false, claimed: false }), 'startEmpty');
		assert.strictEqual(legacyQuestionText({ workspaces: 1, runs: 2, chats: 3 }), 'This computer has AnyAgent data from before accounts were separated (1 workspace, 2 runs, 3 chats). Is it yours?');
	});

	test('Yes: legacy data is COPIED into the account (files, storage values, secrets); originals stay; marked claimed', async () => {
		const t = setup();
		await seedLegacy(t);
		const legacy = await inspectLegacyData(t.fileService, t.storage, base);
		assert.deepStrictEqual({ has: legacy.hasLegacy, claimed: legacy.claimed, ws: legacy.workspaces, runs: legacy.runs, chats: legacy.chats }, { has: true, claimed: false, ws: 1, runs: 2, chats: 1 });
		assert.ok(!legacy.folders.includes('extensions'));
		assert.strictEqual(decideAccountStart(await isAccountDecided(t.fileService, base, A), legacy), 'ask');

		const result = await claimLegacyData(t.fileService, t.storage, t.secrets, base, A);
		assert.deepStrictEqual(result.copiedFolders.sort(), ['entity_type', 'run_history']);
		// file store: the account's run history is a copy; the original is still there
		assert.ok((await t.read(URI.joinPath(accountFolder(base, A), 'run_history', 'index.json'))).includes('run_2'));
		assert.ok(await t.fileService.exists(URI.joinPath(base, 'run_history', 'index.json')), 'legacy file kept as backup');
		assert.ok(!await t.fileService.exists(URI.joinPath(accountFolder(base, A), 'extensions')));
		// the store path helper points the signed-in account at its own copy
		setCurrentAnyAgentAccount(A);
		assert.strictEqual(getAnyAgentGlobalFolders(t.storage, home).root.path, accountFolder(base, A).path);
		// storage keys
		assert.ok(t.storage.get(accountStorageKey(SESSIONS, t.storage), StorageScope.PROFILE)!.includes('Old chat'));
		assert.ok(t.storage.get(SESSIONS, StorageScope.PROFILE)!.includes('Old chat'), 'legacy value kept');
		assert.deepStrictEqual(JSON.parse(t.storage.get(`workspacesExplorer.savedWorkspaces:acct:${A}`, StorageScope.PROFILE)!), ['file:///ws/LEGACY']);
		// secrets
		assert.strictEqual(await t.secrets.get(`anyagentWeb.deviceToken:acct:${A}`), 'fake-device-token');
		assert.strictEqual(await t.secrets.get(`credential:acct:${A}:c1`), 'fake-key-legacy');
		assert.strictEqual(await t.secrets.get('credential:unauthenticated:c1'), 'fake-key-legacy');
		// marked: account decided, legacy claimed, no temp folder left, no e-mail written anywhere
		assert.ok(await isAccountDecided(t.fileService, base, A));
		const claimed = await t.read(URI.joinPath(base, 'legacy_claimed.json'));
		assert.ok(claimed.includes(A) && !claimed.includes('alice'));
		const accounts = (await t.fileService.resolve(URI.joinPath(base, 'accounts'))).children!.map(c => c.name);
		assert.deepStrictEqual(accounts, [A]);

		// idempotent: running it again copies nothing new and changes nothing
		await t.write(URI.joinPath(accountFolder(base, A), 'run_history', 'index.json'), '{"version":1,"runs":[],"counters":{}}');
		const again = await claimLegacyData(t.fileService, t.storage, t.secrets, base, A);
		assert.deepStrictEqual([again.copiedFolders.length, again.copiedKeys, again.copiedSecrets], [0, 0, 0]);
		assert.ok(!(await t.read(URI.joinPath(accountFolder(base, A), 'run_history', 'index.json'))).includes('run_2'), 'the account\'s own newer data is never overwritten');

		// second account: legacy already claimed -> not asked, starts empty
		const legacyForB = await inspectLegacyData(t.fileService, t.storage, base);
		assert.strictEqual(decideAccountStart(await isAccountDecided(t.fileService, base, B), legacyForB), 'startEmpty');
		await startAccountEmpty(t.fileService, base, B, 'none');
		setCurrentAnyAgentAccount(B);
		assert.strictEqual(t.storage.get(accountStorageKey(SESSIONS, t.storage), StorageScope.PROFILE), undefined, 'B sees no chats');
		assert.strictEqual(t.storage.get(accountStorageKey('workspacesExplorer.savedWorkspaces', t.storage), StorageScope.PROFILE), undefined, 'B sees no workspaces');
		assert.ok(!await t.fileService.exists(URI.joinPath(getAnyAgentGlobalFolders(t.storage, home).root, 'run_history')), 'B has no runs');
		assert.strictEqual(decideAccountStart(await isAccountDecided(t.fileService, base, B), legacyForB), 'ready');
	});

	test('No: the account starts empty, legacy stays unclaimed, the next new account is asked', async () => {
		const t = setup();
		await seedLegacy(t);
		await startAccountEmpty(t.fileService, base, A, 'declined');
		assert.ok(await isAccountDecided(t.fileService, base, A));
		assert.ok(!await t.fileService.exists(URI.joinPath(accountFolder(base, A), 'run_history')));
		assert.strictEqual(t.storage.get(`${SESSIONS}:acct:${A}`, StorageScope.PROFILE), undefined);
		const legacy = await inspectLegacyData(t.fileService, t.storage, base);
		assert.strictEqual(legacy.claimed, false);
		assert.strictEqual(decideAccountStart(await isAccountDecided(t.fileService, base, A), legacy), 'ready', 'A is not asked again');
		assert.strictEqual(decideAccountStart(await isAccountDecided(t.fileService, base, B), legacy), 'ask', 'B is asked');
	});

	test('values the old app kept for this e-mail are copied to the account (storage + secrets), never another e-mail\'s', async () => {
		const t = setup();
		t.storage.store('workspacesExplorer.savedWorkspaces:alice@example.com', JSON.stringify(['file:///ws/ALICE']), StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store('workspacesExplorer.savedWorkspaces:bob@example.com', JSON.stringify(['file:///ws/BOB']), StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store('workbench.agentsManager.credentials:google:Alice (alice@example.com)', JSON.stringify([{ id: 'c9' }]), StorageScope.PROFILE, StorageTarget.USER);
		await t.secrets.set('credential:alice@example.com:c9', 'fake-alice-key');
		await t.secrets.set('credential:bob@example.com:c8', 'fake-bob-key');
		assert.strictEqual(await migrateOwnPerEmailData(t.storage, t.secrets, 'alice@example.com', A), 3);
		assert.deepStrictEqual(JSON.parse(t.storage.get(`workspacesExplorer.savedWorkspaces:acct:${A}`, StorageScope.PROFILE)!), ['file:///ws/ALICE']);
		assert.ok(t.storage.get(`workbench.agentsManager.credentials:acct:${A}`, StorageScope.PROFILE)!.includes('c9'));
		assert.strictEqual(await t.secrets.get(`credential:acct:${A}:c9`), 'fake-alice-key');
		assert.strictEqual(await t.secrets.get(`credential:acct:${A}:c8`), undefined);
		assert.ok(t.storage.get('workspacesExplorer.savedWorkspaces:alice@example.com', StorageScope.PROFILE), 'old value kept');
		// again: nothing more
		assert.strictEqual(await migrateOwnPerEmailData(t.storage, t.secrets, 'alice@example.com', A), 0);
		// Bob gets only his own
		assert.strictEqual(await migrateOwnPerEmailData(t.storage, t.secrets, 'bob@example.com', B), 2);
		assert.deepStrictEqual(JSON.parse(t.storage.get(`workspacesExplorer.savedWorkspaces:acct:${B}`, StorageScope.PROFILE)!), ['file:///ws/BOB']);
		assert.strictEqual(t.storage.get(`workbench.agentsManager.credentials:acct:${B}`, StorageScope.PROFILE), undefined);
	});

	test('claim copies the image folders of the earlier chats into the account\'s own folder', async () => {
		const t = setup();
		await seedLegacy(t);
		const images = URI.file('/profile/globalStorage/agentCentralChatImages');
		await t.write(URI.joinPath(images, 's1', 'img1.png'), 'png');
		await claimLegacyData(t.fileService, t.storage, t.secrets, base, A, new Date(), images);
		assert.ok(await t.fileService.exists(URI.joinPath(images, `acct-${A}`, 's1', 'img1.png')));
		assert.ok(await t.fileService.exists(URI.joinPath(images, 's1', 'img1.png')), 'original kept');
	});
});
