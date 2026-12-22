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
import { accountFolder, claimLegacyData, collectLegacyEvidence, decideLegacyOwner, inspectLegacyData, LEGACY_OWNER_FILE, migrateOwnPerEmailData, repairLegacyTemplates, startAccount } from '../../common/anyagentAccountMigration.js';
import { materializeBuiltInTemplates } from '../../../customModules/common/builtInTemplates.js';
import { recordDeletedGlobalTemplates } from '../../../customModules/common/deletedTemplates.js';

suite('CI-186 / CI-187 per-account data: earlier data goes to its owner by evidence, never by asking', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	const home = URI.file('/home/t');
	const base = URI.joinPath(home, '.anyagent');
	const A_MAIL = 'alice@example.com';
	const B_MAIL = 'bob@example.com';
	const A = deriveAccountKey(A_MAIL)!;
	const B = deriveAccountKey(B_MAIL)!;
	const C = deriveAccountKey('carol@example.com')!;
	const SESSIONS = 'anyagent.centeredChat.sessions.v1';
	const WS = URI.file('/ws/LEGACY');

	function setup() {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const storage = store.add(new InMemoryStorageService());
		const secrets = new TestSecretStorageService();
		store.add({ dispose: () => secrets.dispose() });
		const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
		const read = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
		const json = async (uri: URI) => JSON.parse(await read(uri));
		return { fileService, storage, secrets, write, read, json };
	}
	type T = ReturnType<typeof setup>;

	const run = (id: string) => ({ id, kind: 'ticket', ticketPath: 'file:///ws/LEGACY/T-1', ticketId: 'T-1', workspace: WS.toString(), startedAt: '2026-12-01T00:00:00Z', outcome: 'succeeded', runBy: 'User' });

	/** Unattributed earlier data: 2 runs, a template, a chat, a workspace list, an AI key and the web token. */
	async function seedLegacy(t: T, owner?: string) {
		await t.write(URI.joinPath(base, 'run_history', 'index.json'), JSON.stringify({ version: 1, runs: [run('run_1'), run('run_2')], counters: { 'file:///ws/LEGACY/T-1': 2 } }));
		await t.write(URI.joinPath(base, 'entity_type', 'note.yaml'), 'id: note\n');
		await t.write(URI.joinPath(base, 'extensions', 'x.json'), '{}'); // the app's, never copied
		await t.write(URI.joinPath(WS, '.agents', 'ticket.md'), `# LEGACY\n\n### Profile Data\n${owner ? `- **Owner Account**: ${owner}\n` : ''}- **Ticket Code**: LGC\n`);
		t.storage.store(SESSIONS, JSON.stringify([{ id: 's1', title: 'Old chat', messages: [{ role: 'user', content: 'hi' }] }]), StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store('workspacesExplorer.savedWorkspaces:unauthenticated', JSON.stringify([WS.toString()]), StorageScope.PROFILE, StorageTarget.USER);
		await t.secrets.set('anyagentWeb.deviceToken', 'fake-device-token');
		await t.secrets.set('credential:unauthenticated:c1', 'fake-key-legacy');
	}

	function noMail(text: string) {
		assert.ok(!/@|alice|bob|carol/.test(text), `no e-mail written: ${text.slice(0, 300)}`);
	}

	test('decideLegacyOwner: one / several with last / several without last / none / claimed / no data', () => {
		const ev = (keys: string[], last?: string) => ({ accounts: Object.fromEntries(keys.map(k => [k, { storageValues: 1, secrets: 0, workspaces: 0 }])), lastAccount: last ? { key: last, source: 'authUsage' as const } : undefined });
		assert.deepStrictEqual(decideLegacyOwner(ev([A]), true), { owner: A, reason: 'oneAccount' });
		assert.deepStrictEqual(decideLegacyOwner(ev([A, B], B), true), { owner: B, reason: 'lastSignedIn' });
		assert.deepStrictEqual(decideLegacyOwner(ev([A, B]), true), { reason: 'severalAccounts' });
		assert.deepStrictEqual(decideLegacyOwner(ev([A, B], C), true), { reason: 'severalAccounts' }, 'a last account the data does not name is not enough');
		assert.deepStrictEqual(decideLegacyOwner(ev([], A), true), { reason: 'noEvidence' }, 'never "whoever signed in last" without evidence in the data');
		assert.deepStrictEqual(decideLegacyOwner(ev([A]), true, B), { owner: B, reason: 'alreadyClaimed' });
		assert.deepStrictEqual(decideLegacyOwner(ev([A]), false), { reason: 'noLegacyData' });
	});

	test('collectLegacyEvidence: per-e-mail values, per-e-mail secrets, workspace Owner Account, last sign-in (keys and counts only)', async () => {
		const t = setup();
		await seedLegacy(t, `google:Alice (${A_MAIL})`);
		t.storage.store(`workspacesExplorer.savedWorkspaces:${A_MAIL}`, '["file:///ws/A"]', StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store(`workbench.agentsManager.credentials:google:Bob (${B_MAIL})`, '[{"id":"c2"}]', StorageScope.PROFILE, StorageTarget.USER);
		await t.secrets.set(`credential:${A_MAIL}:c9`, 'fake');
		t.storage.store(`google-Alice (${A_MAIL})-usages`, JSON.stringify([{ extensionId: 'x', lastUsed: 100 }]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		t.storage.store(`google-Bob (${B_MAIL})-usages`, JSON.stringify([{ extensionId: 'x', lastUsed: 200 }]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const ev = await collectLegacyEvidence(t.fileService, t.storage, t.secrets, base);
		assert.deepStrictEqual(ev.accounts[A], { storageValues: 1, secrets: 1, workspaces: 1 });
		assert.deepStrictEqual(ev.accounts[B], { storageValues: 1, secrets: 0, workspaces: 0 });
		assert.deepStrictEqual(ev.lastAccount, { key: B, source: 'authUsage' });
		noMail(JSON.stringify(ev));
	});

	test('one owner named: that account gets the earlier data silently (copy only); any other account starts empty; idempotent', async () => {
		const t = setup();
		await seedLegacy(t, A_MAIL);
		// another account signs in FIRST: it does not get the data
		const first = await startAccount(t.fileService, t.storage, t.secrets, base, B);
		assert.strictEqual(first.action, 'startEmpty');
		assert.strictEqual(first.decision?.owner, A);
		assert.strictEqual(first.decision?.reason, 'oneAccount');
		assert.ok(!await t.fileService.exists(URI.joinPath(accountFolder(base, B), 'run_history')));
		assert.strictEqual(t.storage.get(`${SESSIONS}:acct:${B}`, StorageScope.PROFILE), undefined);
		const ownerFile = await t.read(URI.joinPath(base, LEGACY_OWNER_FILE));
		noMail(ownerFile);
		assert.ok(ownerFile.includes(A));
		const markerB = await t.json(URI.joinPath(accountFolder(base, B), 'account.json'));
		assert.deepStrictEqual([markerB.legacyData, markerB.legacyEvaluation, markerB.legacyDecision.owner], ['notOwner', 2, A]);

		// the owner signs in: copied in, originals kept
		const r = await startAccount(t.fileService, t.storage, t.secrets, base, A);
		assert.strictEqual(r.action, 'claimed');
		assert.strictEqual(r.claim?.copiedFiles, 2); // run_history/index.json + entity_type/note.yaml
		assert.strictEqual((await t.json(URI.joinPath(accountFolder(base, A), 'run_history', 'index.json'))).runs.length, 2);
		assert.ok(await t.fileService.exists(URI.joinPath(base, 'run_history', 'index.json')), 'original kept');
		assert.ok(!await t.fileService.exists(URI.joinPath(accountFolder(base, A), 'extensions')));
		setCurrentAnyAgentAccount(A);
		assert.ok(t.storage.get(accountStorageKey(SESSIONS, t.storage), StorageScope.PROFILE)!.includes('Old chat'));
		assert.deepStrictEqual(JSON.parse(t.storage.get(`workspacesExplorer.savedWorkspaces:acct:${A}`, StorageScope.PROFILE)!), [WS.toString()]);
		assert.strictEqual(await t.secrets.get(`anyagentWeb.deviceToken:acct:${A}`), 'fake-device-token');
		assert.strictEqual(await t.secrets.get(`credential:acct:${A}:c1`), 'fake-key-legacy');
		assert.strictEqual(getAnyAgentGlobalFolders(t.storage, home).root.path, accountFolder(base, A).path);
		const claimed = await t.read(URI.joinPath(base, 'legacy_claimed.json'));
		noMail(claimed);
		assert.ok(claimed.includes(A) && claimed.includes('oneAccount'));
		noMail(await t.read(URI.joinPath(accountFolder(base, A), 'account.json')));
		const accounts = (await t.fileService.resolve(URI.joinPath(base, 'accounts'))).children!.map(c => c.name).sort();
		assert.deepStrictEqual(accounts, [A, B].sort(), 'no temp folder left');

		// idempotent: again does nothing for either account
		assert.strictEqual((await startAccount(t.fileService, t.storage, t.secrets, base, A)).action, 'alreadyDone');
		assert.strictEqual((await startAccount(t.fileService, t.storage, t.secrets, base, B)).action, 'alreadyDone');
		// a third account later: empty
		const third = await startAccount(t.fileService, t.storage, t.secrets, base, C);
		assert.strictEqual(third.action, 'startEmpty');
		setCurrentAnyAgentAccount(C);
		assert.strictEqual(t.storage.get(accountStorageKey(SESSIONS, t.storage), StorageScope.PROFILE), undefined);
	});

	test('several owners named: the account the app was last signed in as gets it; without that, nobody', async () => {
		const t = setup();
		await seedLegacy(t);
		t.storage.store(`workspacesExplorer.savedWorkspaces:${A_MAIL}`, '["file:///ws/A"]', StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store(`workspacesExplorer.savedWorkspaces:${B_MAIL}`, '["file:///ws/B"]', StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store('anyagent.account.current', B, StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.strictEqual((await startAccount(t.fileService, t.storage, t.secrets, base, A)).action, 'startEmpty');
		const rb = await startAccount(t.fileService, t.storage, t.secrets, base, B);
		assert.deepStrictEqual([rb.action, rb.decision?.reason], ['claimed', 'lastSignedIn']);

		const u = setup();
		await seedLegacy(u);
		u.storage.store(`workspacesExplorer.savedWorkspaces:${A_MAIL}`, '["file:///ws/A"]', StorageScope.PROFILE, StorageTarget.USER);
		u.storage.store(`workspacesExplorer.savedWorkspaces:${B_MAIL}`, '["file:///ws/B"]', StorageScope.PROFILE, StorageTarget.USER);
		for (const k of [A, B]) {
			const r = await startAccount(u.fileService, u.storage, u.secrets, base, k);
			assert.deepStrictEqual([r.action, r.decision?.reason], ['startEmpty', 'severalAccounts']);
		}
		assert.ok(!await u.fileService.exists(URI.joinPath(base, 'legacy_claimed.json')));
	});

	test('no evidence at all: nobody gets the earlier data (not the first account to sign in)', async () => {
		const t = setup();
		await seedLegacy(t);
		for (const k of [A, B]) {
			const r = await startAccount(t.fileService, t.storage, t.secrets, base, k);
			assert.deepStrictEqual([r.action, r.decision?.reason, r.decision?.owner], ['startEmpty', 'noEvidence', undefined]);
			assert.ok(!await t.fileService.exists(URI.joinPath(accountFolder(base, k), 'run_history')));
			assert.strictEqual(t.storage.get(`${SESSIONS}:acct:${k}`, StorageScope.PROFILE), undefined);
		}
		const owner = await t.json(URI.joinPath(base, LEGACY_OWNER_FILE));
		assert.deepStrictEqual([owner.reason, owner.owner, owner.legacy.runs], ['noEvidence', undefined, 2]);
		assert.ok(!await t.fileService.exists(URI.joinPath(base, 'legacy_claimed.json')));
	});

	test('an owner who said "No" to the old question is evaluated again once: gets the data, its own files are kept, runs merged', async () => {
		const t = setup();
		await seedLegacy(t, A_MAIL);
		const own = accountFolder(base, A);
		await t.write(URI.joinPath(own, 'account.json'), JSON.stringify({ version: 1, createdAt: '2026-12-17T10:00:00Z', legacyData: 'declined' }));
		await t.write(URI.joinPath(own, 'entity_type', 'note.yaml'), 'id: note\nmine: true\n');
		await t.write(URI.joinPath(own, 'run_history', 'index.json'), JSON.stringify({ version: 1, runs: [run('run_new')], counters: { 'file:///ws/LEGACY/T-1': 3 } }));
		const r = await startAccount(t.fileService, t.storage, t.secrets, base, A);
		assert.strictEqual(r.action, 'claimed');
		assert.deepStrictEqual([r.claim?.copiedFiles, r.claim?.skippedFiles, r.claim?.mergedRuns], [0, 1, 2]);
		assert.ok((await t.read(URI.joinPath(own, 'entity_type', 'note.yaml'))).includes('mine: true'), 'the account\'s own file is never replaced');
		const idx = await t.json(URI.joinPath(own, 'run_history', 'index.json'));
		assert.deepStrictEqual(idx.runs.map((x: { id: string }) => x.id), ['run_new', 'run_1', 'run_2']);
		assert.strictEqual(idx.counters['file:///ws/LEGACY/T-1'], 3);
		const marker = await t.json(URI.joinPath(own, 'account.json'));
		assert.deepStrictEqual([marker.legacyData, marker.legacyEvaluation, marker.createdAt], ['claimed', 2, '2026-12-17T10:00:00Z']);
		assert.strictEqual((await startAccount(t.fileService, t.storage, t.secrets, base, A)).action, 'alreadyDone');
	});

	test('already claimed (CI-186 "Yes") stays as it is; others start empty', async () => {
		const t = setup();
		await seedLegacy(t, B_MAIL); // evidence would say B, but A already took it
		await t.write(URI.joinPath(base, 'legacy_claimed.json'), JSON.stringify({ version: 1, account: A }));
		await t.write(URI.joinPath(accountFolder(base, A), 'account.json'), JSON.stringify({ version: 1, legacyData: 'claimed' }));
		assert.strictEqual((await startAccount(t.fileService, t.storage, t.secrets, base, A)).action, 'alreadyDone');
		const rb = await startAccount(t.fileService, t.storage, t.secrets, base, B);
		assert.deepStrictEqual([rb.action, rb.decision?.owner, rb.decision?.reason], ['startEmpty', A, 'alreadyClaimed']);
		assert.ok(!await t.fileService.exists(URI.joinPath(accountFolder(base, B), 'run_history')));
		assert.deepStrictEqual(JSON.parse(await t.read(URI.joinPath(base, 'legacy_claimed.json'))), { version: 1, account: A }, 'unchanged');
	});

	test('values the old app kept for this e-mail are copied to the account (storage + secrets), never another e-mail\'s', async () => {
		const t = setup();
		t.storage.store(`workspacesExplorer.savedWorkspaces:${A_MAIL}`, JSON.stringify(['file:///ws/ALICE']), StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store(`workspacesExplorer.savedWorkspaces:${B_MAIL}`, JSON.stringify(['file:///ws/BOB']), StorageScope.PROFILE, StorageTarget.USER);
		t.storage.store(`workbench.agentsManager.credentials:google:Alice (${A_MAIL})`, JSON.stringify([{ id: 'c9' }]), StorageScope.PROFILE, StorageTarget.USER);
		await t.secrets.set(`credential:${A_MAIL}:c9`, 'fake-alice-key');
		await t.secrets.set(`credential:${B_MAIL}:c8`, 'fake-bob-key');
		assert.strictEqual(await migrateOwnPerEmailData(t.storage, t.secrets, A_MAIL, A), 3);
		assert.deepStrictEqual(JSON.parse(t.storage.get(`workspacesExplorer.savedWorkspaces:acct:${A}`, StorageScope.PROFILE)!), ['file:///ws/ALICE']);
		assert.strictEqual(await t.secrets.get(`credential:acct:${A}:c9`), 'fake-alice-key');
		assert.strictEqual(await t.secrets.get(`credential:acct:${A}:c8`), undefined);
		assert.strictEqual(await migrateOwnPerEmailData(t.storage, t.secrets, A_MAIL, A), 0);
		assert.strictEqual(await migrateOwnPerEmailData(t.storage, t.secrets, B_MAIL, B), 2);
		assert.strictEqual(t.storage.get(`workbench.agentsManager.credentials:acct:${B}`, StorageScope.PROFILE), undefined);
	});

	test('claim copies the image folders of the earlier chats into the account\'s own folder', async () => {
		const t = setup();
		await seedLegacy(t);
		const images = URI.file('/profile/globalStorage/agentCentralChatImages');
		await t.write(URI.joinPath(images, 'session_1', 'img1.png'), 'png');
		await t.write(URI.joinPath(images, 'bob@example.com', 'session_9', 'img.png'), 'png'); // CI-199: another account's folder is not a chat
		await claimLegacyData(t.fileService, t.storage, t.secrets, base, A, new Date(), images, undefined, A_MAIL);
		assert.ok(await t.fileService.exists(URI.joinPath(images, A_MAIL, 'session_1', 'img1.png')), 'CI-199: the account\'s folder is named by the e-mail');
		assert.ok(!await t.fileService.exists(URI.joinPath(images, A_MAIL, 'bob@example.com')));
		assert.ok(await t.fileService.exists(URI.joinPath(images, 'session_1', 'img1.png')), 'original kept');
		assert.strictEqual((await inspectLegacyData(t.fileService, t.storage, base)).claimed, true);
	});
	// ---------------------------------------------------------------- CI-227 (ANYAG-0972): earlier templates

	const MAIL_FOLDER = A_MAIL; // CI-199: the account folder is named by the e-mail, the claim record by the key
	const names = async (t: T, uri: URI) => ((await t.fileService.resolve(uri)).children ?? []).map(c => c.name).filter(n => n.endsWith('.yaml')).sort();

	/** Earlier templates: two own ones and an own version of a built-in one (task). */
	async function seedLegacyTemplates(t: T) {
		await t.write(URI.joinPath(base, 'entity_type', 'resume.yaml'), 'id: resume\nname: Resume\n');
		await t.write(URI.joinPath(base, 'entity_type', 'job-filter.yaml'), 'id: job-filter\nname: Job Filter\n');
		await t.write(URI.joinPath(base, 'entity_type', 'task.yaml'), 'id: task\nname: Task\n# own version\n');
	}

	test('CI-227 bug: built-in templates written into the account folder BEFORE the copy do not stop the earlier templates from being copied', async () => {
		const t = setup();
		await seedLegacy(t, A_MAIL);
		await seedLegacyTemplates(t);
		const own = URI.joinPath(accountFolder(base, MAIL_FOLDER), 'entity_type');
		// the template service writes the built-in templates as soon as templates are first read (before the copy runs)
		const seeded = await materializeBuiltInTemplates(t.fileService, own);
		assert.ok(seeded.created.length >= 5, 'built-in templates seeded');
		const seededTask = await t.read(URI.joinPath(own, 'task.yaml'));
		const r = await startAccount(t.fileService, t.storage, t.secrets, base, A, new Date('2026-12-17T19:42:00Z'), undefined, MAIL_FOLDER);
		assert.strictEqual(r.action, 'claimed');
		const after = await names(t, own);
		for (const n of ['resume.yaml', 'job-filter.yaml', 'note.yaml', 'task.yaml']) {
			assert.ok(after.includes(n), `${n} in the account: ${after.join(', ')}`);
		}
		assert.strictEqual(await t.read(URI.joinPath(own, 'task.yaml')), seededTask, 'an existing file is never overwritten');
		assert.ok(!await t.fileService.exists(URI.joinPath(base, 'accounts', A)), 'nothing written to a folder named by the key');
		const marker = await t.json(URI.joinPath(accountFolder(base, MAIL_FOLDER), 'account.json'));
		assert.strictEqual(marker.legacyTemplatesRepair.version, 1, 'a file-by-file claim needs no later repair');
		const again = await repairLegacyTemplates(t.fileService, base, A, MAIL_FOLDER);
		assert.strictEqual(again.action, 'alreadyDone');
	});

	test('CI-227 repair: an account migrated by the old whole-folder copy gets the missing earlier templates once (no overwrite, deleted ones skipped)', async () => {
		const t = setup();
		await seedLegacyTemplates(t);
		await t.write(URI.joinPath(base, 'entity_type', 'xxx.yaml'), 'id: xxx-template\nname: Scratch\n');
		await t.write(URI.joinPath(base, 'entity_type', 'notes.txt'), 'not a template');
		const own = URI.joinPath(accountFolder(base, MAIL_FOLDER), 'entity_type');
		// state left by the 2026-12-17 copy: claimed by the key, account folder by e-mail with only built-in templates
		await t.write(URI.joinPath(base, 'legacy_claimed.json'), JSON.stringify({ version: 1, claimedAt: '2026-12-17T19:42:00Z', account: A }));
		await t.write(URI.joinPath(accountFolder(base, MAIL_FOLDER), 'account.json'), JSON.stringify({ version: 1, legacyData: 'claimed', legacyEvaluation: 2 }));
		await materializeBuiltInTemplates(t.fileService, own);
		const seededTask = await t.read(URI.joinPath(own, 'task.yaml'));
		// after the copy the user deleted two templates (one recorded by id with a different file name)
		await recordDeletedGlobalTemplates(t.fileService, own, [{ id: 'job-filter', name: 'Job Filter' }, { id: 'xxx-template', name: 'Scratch' }]);

		// another account (not the one that took the earlier data): nothing, nothing recorded
		const other = await repairLegacyTemplates(t.fileService, base, B, 'bob@example.com');
		assert.deepStrictEqual(other, { action: 'notOwner', copied: 0, keptExisting: 0, skippedDeleted: 0 });
		assert.ok(!await t.fileService.exists(accountFolder(base, 'bob@example.com')));

		assert.strictEqual((await startAccount(t.fileService, t.storage, t.secrets, base, A, new Date(), undefined, MAIL_FOLDER)).action, 'alreadyDone');
		const r = await repairLegacyTemplates(t.fileService, base, A, MAIL_FOLDER, new Date('2026-12-22T10:00:00Z'));
		assert.deepStrictEqual(r, { action: 'repaired', copied: 1, keptExisting: 1, skippedDeleted: 2 });
		const after = await names(t, own);
		assert.ok(after.includes('resume.yaml'));
		assert.ok(!after.includes('job-filter.yaml') && !after.includes('xxx.yaml'), 'templates deleted after the copy are not added again');
		assert.ok(!(await t.fileService.exists(URI.joinPath(own, 'notes.txt'))), 'only template files');
		assert.strictEqual(await t.read(URI.joinPath(own, 'task.yaml')), seededTask, 'never overwritten');
		const markerText = await t.read(URI.joinPath(accountFolder(base, MAIL_FOLDER), 'account.json'));
		noMail(markerText);
		const marker = JSON.parse(markerText);
		assert.deepStrictEqual([marker.legacyData, marker.legacyTemplatesRepair.copied, marker.legacyTemplatesRepair.skippedDeleted], ['claimed', 1, 2], 'earlier marker fields kept');

		// runs once: a template deleted later (no record) is not brought back on the next start
		await t.fileService.del(URI.joinPath(own, 'resume.yaml'));
		assert.strictEqual((await repairLegacyTemplates(t.fileService, base, A, MAIL_FOLDER)).action, 'alreadyDone');
		assert.ok(!await t.fileService.exists(URI.joinPath(own, 'resume.yaml')));
		assert.ok(await t.fileService.exists(URI.joinPath(base, 'entity_type', 'resume.yaml')), 'originals kept');
	});
});
