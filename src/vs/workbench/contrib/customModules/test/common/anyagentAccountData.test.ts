/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import {
	accountFolderName,
	accountFolderNameOf,
	ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY,
	currentAccountFolderPart,
	storedAccountFolder,
	accountSecretKey,
	accountStorageKey,
	ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY,
	deriveAccountKey,
	getCurrentAnyAgentAccountKey,
	hasCurrentAnyAgentAccount,
	isAccountKey,
	perEmailWhoIs,
	resetCurrentAnyAgentAccountForTests,
	setCurrentAnyAgentAccount,
	sha256Hex,
	splitPerEmailKey,
	wasAnyAgentAccountReadBeforeSet
} from '../../common/anyagentAccountData.js';

suite('CI-186 account data helpers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	test('sha256Hex matches known SHA-256 values', () => {
		assert.strictEqual(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
		assert.strictEqual(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
		assert.strictEqual(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
		assert.strictEqual(sha256Hex('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
		assert.strictEqual(sha256Hex('中文'), '72726d8818f693066ceb69afa364218b692e62ea92b385782363780f47529c21');
	});

	test('deriveAccountKey: stable 16 hex, same for every form of one account, different per account, no e-mail in it', () => {
		const a = deriveAccountKey('alice@example.com')!;
		assert.ok(isAccountKey(a));
		assert.strictEqual(deriveAccountKey('ALICE@example.com '), a);
		assert.strictEqual(deriveAccountKey('Alice Smith (alice@example.com)'), a);
		assert.strictEqual(deriveAccountKey('google:Alice Smith (alice@example.com)'), a);
		const b = deriveAccountKey('bob@example.com')!;
		assert.notStrictEqual(a, b);
		assert.ok(!a.includes('alice'));
		assert.strictEqual(deriveAccountKey(''), undefined);
		assert.strictEqual(deriveAccountKey(undefined), undefined);
		assert.strictEqual(a, sha256Hex('anyagent-account:v1:alice@example.com').slice(0, 16));
	});

	test('the window account: set, signed out, and read from storage before it is set', () => {
		const storage = store.add(new InMemoryStorageService());
		// nothing stored, nothing set: signed out
		assert.strictEqual(getCurrentAnyAgentAccountKey(storage), undefined);
		assert.strictEqual(hasCurrentAnyAgentAccount(storage), false);
		assert.strictEqual(accountStorageKey('x.list', storage), 'x.list:acct:signed-out');
		assert.strictEqual(wasAnyAgentAccountReadBeforeSet(), true);
		resetCurrentAnyAgentAccountForTests();

		// the last window's account (APPLICATION storage) until the identity service decides
		const a = deriveAccountKey('alice@example.com')!;
		storage.store(ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, a, StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.strictEqual(getCurrentAnyAgentAccountKey(storage), a);
		assert.strictEqual(accountStorageKey('x.list', storage), `x.list:acct:${a}`);
		assert.strictEqual(accountSecretKey('credential', storage), `credential:acct:${a}`);
		assert.strictEqual(accountFolderName(storage), a, 'CI-199: before the e-mail folder is known, the key');
		assert.strictEqual(currentAccountFolderPart(storage), a);
		storage.store(ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY, `${a}|alice@example.com`, StorageScope.APPLICATION, StorageTarget.MACHINE);
		assert.strictEqual(currentAccountFolderPart(storage), 'alice@example.com', 'CI-199: the folder stored at the last sign-in');
		assert.strictEqual(accountFolderName(storage), 'alice@example.com');
		assert.strictEqual(storedAccountFolder(storage, 'ffffffffffffffff'), undefined, 'a folder stored for another account is not used');

		// set explicitly (wins over storage); garbage is signed out
		const b = deriveAccountKey('bob@example.com')!;
		setCurrentAnyAgentAccount(b);
		assert.strictEqual(accountStorageKey('x.list', storage), `x.list:acct:${b}`);
		setCurrentAnyAgentAccount('alice@example.com');
		assert.strictEqual(getCurrentAnyAgentAccountKey(storage), undefined);
		setCurrentAnyAgentAccount(b, 'bob@example.com');
		assert.strictEqual(currentAccountFolderPart(storage), 'bob@example.com');
		assert.strictEqual(accountStorageKey('x.list', storage), `x.list:acct:${b}`, 'storage keys keep the account key');
		setCurrentAnyAgentAccount(undefined);
		assert.strictEqual(accountFolderName(storage), 'not_signed_in');
	});

	test('CI-199 account folder names: the e-mail in lower case, only characters a file system refuses are replaced', () => {
		assert.strictEqual(accountFolderNameOf('Someone@Example.com'), 'someone@example.com');
		assert.strictEqual(accountFolderNameOf('google:Alice Smith (alice.smith@example.co.uk)'), 'alice.smith@example.co.uk');
		assert.strictEqual(accountFolderNameOf('a<b>c"e/f\\g|h?i*j@x.com'), 'a_b_c_e_f_g_h_i_j@x.com');
		assert.strictEqual(accountFolderNameOf('tab\there@x.com'), 'tab_here@x.com');
		assert.strictEqual(accountFolderNameOf('ends.with.dot.'), 'ends.with.dot');
		assert.strictEqual(accountFolderNameOf('con'), '_con', 'a Windows device name');
		assert.strictEqual(accountFolderNameOf('autotest'), 'autotest');
		assert.strictEqual(accountFolderNameOf(''), undefined);
		assert.strictEqual(accountFolderNameOf('...'), undefined);
	});

	test('splitPerEmailKey reads every pre-CI-186 per-e-mail key form', () => {
		assert.deepStrictEqual(splitPerEmailKey('ws.saved:alice@example.com', 'ws.saved'), { who: 'alice@example.com', rest: '' });
		assert.deepStrictEqual(splitPerEmailKey('ws.saved:google:Alice (alice@example.com)', 'ws.saved'), { who: 'google:Alice (alice@example.com)', rest: '' });
		assert.deepStrictEqual(splitPerEmailKey('ws.saved:unauthenticated', 'ws.saved'), { who: 'unauthenticated', rest: '' });
		assert.deepStrictEqual(splitPerEmailKey('credential:alice@example.com:cred-1', 'credential'), { who: 'alice@example.com', rest: 'cred-1' });
		assert.deepStrictEqual(splitPerEmailKey('credential:google:Alice (alice@example.com):cred-1', 'credential'), { who: 'google:Alice (alice@example.com)', rest: 'cred-1' });
		assert.deepStrictEqual(splitPerEmailKey('anyagent.credentialVault:alice@example.com:e1:i2', 'anyagent.credentialVault'), { who: 'alice@example.com', rest: 'e1:i2' });
		assert.strictEqual(splitPerEmailKey('anyagent.credentialVault.entries:alice@example.com', 'anyagent.credentialVault'), undefined);
		assert.strictEqual(splitPerEmailKey('ws.saved:acct:0123456789abcdef', 'ws.saved'), undefined);
		assert.strictEqual(splitPerEmailKey('other:alice@example.com', 'ws.saved'), undefined);
		assert.ok(perEmailWhoIs('google:Alice (ALICE@example.com)', 'alice@example.com'));
		assert.ok(!perEmailWhoIs('bob@example.com', 'alice@example.com'));
	});
});
