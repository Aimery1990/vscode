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
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { accountFolderNameOf, ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY, deriveAccountKey, resetCurrentAnyAgentAccountForTests } from '../../../customModules/common/anyagentAccountData.js';
import { getAnyAgentGlobalFolders } from '../../../customModules/common/anyagentGlobalPaths.js';
import { describeAccountFolderMove, moveAccountFolders } from '../../common/anyagentAccountFolderMove.js';

/*
 * CI-199 (ANYAG-0865): account folders are named by the e-mail; the rename at sign-in is safe to run twice, finishes a
 * half-done move without overwriting anything, and moves the chat images and the signed-out folder too.
 */
suite('CI-199 account folders named by the e-mail', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	const home = URI.file('/home/t');
	const base = URI.joinPath(home, '.anyagent');
	const MAIL = 'Someone@Example.com';
	const KEY = deriveAccountKey(MAIL)!;
	const FOLDER = accountFolderNameOf(MAIL)!;
	const images = URI.file('/profile/globalStorage/agentCentralChatImages');

	function setup() {
		const fs = store.add(new FileService(new NullLogService()));
		store.add(fs.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const write = (uri: URI, text: string) => fs.writeFile(uri, VSBuffer.fromString(text));
		const read = async (uri: URI) => (await fs.readFile(uri)).value.toString();
		const names = async (uri: URI) => ((await fs.resolve(uri)).children ?? []).map(c => c.name).sort();
		return { fs, write, read, names };
	}

	test('rename: accounts/<key> -> accounts/<e-mail>, chat images acct-<key> -> <e-mail>, signed-out -> not_signed_in; twice changes nothing', async () => {
		const t = setup();
		assert.strictEqual(FOLDER, 'someone@example.com');
		await t.write(URI.joinPath(base, 'accounts', KEY, 'account.json'), '{"version":1}');
		await t.write(URI.joinPath(base, 'accounts', KEY, 'run_history', 'index.json'), '{"runs":[]}');
		await t.write(URI.joinPath(base, 'accounts', 'signed-out', 'entity_type', 'note.yaml'), 'id: note');
		await t.write(URI.joinPath(images, `acct-${KEY}`, 'session_1', 'a.png'), 'png');
		const first = await moveAccountFolders(t.fs, base, KEY, FOLDER, images);
		assert.deepStrictEqual([first.account.action, first.chatImages?.action, first.signedOut.action], ['renamed', 'renamed', 'renamed']);
		assert.deepStrictEqual(await t.names(URI.joinPath(base, 'accounts')), ['not_signed_in', 'someone@example.com']);
		assert.strictEqual(await t.read(URI.joinPath(base, 'accounts', FOLDER, 'run_history', 'index.json')), '{"runs":[]}');
		assert.strictEqual(await t.read(URI.joinPath(images, FOLDER, 'session_1', 'a.png')), 'png');
		assert.strictEqual(describeAccountFolderMove(first).length, 3);
		const second = await moveAccountFolders(t.fs, base, KEY, FOLDER, images);
		assert.deepStrictEqual([second.account.action, second.chatImages?.action, second.signedOut.action], ['none', 'none', 'none']);
		assert.deepStrictEqual(describeAccountFolderMove(second), []);
	});

	test('half-done: both folders exist: missing files move over, equal files are dropped, a different file is never overwritten', async () => {
		const t = setup();
		const old = URI.joinPath(base, 'accounts', KEY);
		const now = URI.joinPath(base, 'accounts', FOLDER);
		await t.write(URI.joinPath(now, 'account.json'), '{"version":1}');
		await t.write(URI.joinPath(old, 'account.json'), '{"version":1}');
		await t.write(URI.joinPath(old, 'entity_type', 'new.yaml'), 'id: new');
		await t.write(URI.joinPath(now, 'memory', 'a.md'), 'mine');
		await t.write(URI.joinPath(old, 'memory', 'a.md'), 'theirs');
		const r = await moveAccountFolders(t.fs, base, KEY, FOLDER);
		assert.deepStrictEqual([r.account.action, r.account.moved, r.account.conflicts], ['conflict', 1, ['memory/a.md']]);
		assert.strictEqual(await t.read(URI.joinPath(now, 'entity_type', 'new.yaml')), 'id: new');
		assert.strictEqual(await t.read(URI.joinPath(now, 'memory', 'a.md')), 'mine', 'never overwritten');
		assert.strictEqual(await t.read(URI.joinPath(old, 'memory', 'a.md')), 'theirs', 'the differing file stays where it was');
		assert.ok(!(await t.fs.exists(URI.joinPath(old, 'account.json'))), 'an equal file is dropped from the old folder');
		assert.match(describeAccountFolderMove(r)[0], /1 file\(s\) differ and stay in the old folder \(nothing was overwritten\): memory\/a\.md/);
		// once the person settles it, the next start finishes the move
		await t.fs.del(URI.joinPath(old, 'memory', 'a.md'));
		const again = await moveAccountFolders(t.fs, base, KEY, FOLDER);
		assert.strictEqual(again.account.action, 'merged');
		assert.ok(!(await t.fs.exists(old)));
	});

	test('the AnyAgent folders of a window follow the stored e-mail folder; storage keys keep the account key', () => {
		const storage = store.add(new InMemoryStorageService());
		storage.store(ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, KEY, StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.strictEqual(getAnyAgentGlobalFolders(storage, home).root.path, `/home/t/.anyagent/accounts/${KEY}`, 'before the first sign-in after CI-199: the old folder');
		resetCurrentAnyAgentAccountForTests();
		storage.store(ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY, `${KEY}|${FOLDER}`, StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.strictEqual(getAnyAgentGlobalFolders(storage, home).root.path, '/home/t/.anyagent/accounts/someone@example.com');
		assert.strictEqual(getAnyAgentGlobalFolders(storage, home).workflowHistory.path, '/home/t/.anyagent/accounts/someone@example.com/workflow_history');
	});
});
