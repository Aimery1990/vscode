/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { CredentialVaultService } from '../../browser/credentialVaultService.js';
import { buildCredentialListForAi, ListCredentialsTool } from '../../browser/tools/credentialTools.js';
import { hideSecretValuesForAi } from '../../browser/tools/customModuleTools.js';
import { CREDENTIAL_MASK, formatCredentialRef } from '../../common/credentialVault.js';
import { deriveAccountKey, resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';

const FAKE_TOKEN = 'fake-token-XYZ789';
const FAKE_PASS = 'fake-password-456';

function identity(email: string): IAnyAgentIdentityService {
	return {
		_serviceBrand: undefined,
		identityState: 'signedIn',
		identity: { email, accountLabel: email, providerId: 'test' },
		onDidChangeIdentity: Event.None,
		whenIdentityResolved: async () => ({ email, accountLabel: email, providerId: 'test' }),
		whenSignedIn: async () => ({ email, accountLabel: email, providerId: 'test' })
	};
}

suite('CI-34 CredentialVaultService (mocked secret storage)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	// CI-186: the window's account is the signed-in test account
	setup(() => setCurrentAnyAgentAccount(deriveAccountKey('me@test.dev')));
	teardown(() => resetCurrentAnyAgentAccountForTests());

	function create() {
		const storage = store.add(new InMemoryStorageService());
		const secrets = new TestSecretStorageService();
		store.add({ dispose: () => secrets.dispose() });
		const vault = store.add(new CredentialVaultService(storage, secrets, identity('me@test.dev')));
		return { storage, secrets, vault };
	}

	function profileText(storage: InMemoryStorageService): string {
		return storage.keys(StorageScope.PROFILE, StorageTarget.USER).concat(storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)).map(k => `${k}=${storage.get(k, StorageScope.PROFILE)}`).join('\n');
	}

	test('store / list / reveal / resolve; secret values only in secret storage, never in profile storage or entries', async () => {
		const { storage, secrets, vault } = create();
		let changes = 0;
		store.add(vault.onDidChange(() => changes++));
		const entry = await vault.createEntry({ title: 'aimery.link API', note: 'test', items: [{ name: 'username', kind: 'username', value: 'aimery' }, { name: 'token', kind: 'token', value: FAKE_TOKEN }] });
		assert.strictEqual(changes, 1);
		assert.strictEqual(entry.items[1].secret, true);
		assert.strictEqual(entry.items[1].value, undefined, 'a secret item has no value in its metadata');
		const keys = await secrets.keys();
		assert.deepStrictEqual(keys, [`anyagent.credentialVault:acct:${deriveAccountKey('me@test.dev')}:${entry.id}:${entry.items[1].id}`]);
		assert.ok(!keys[0].includes('me@test.dev'), 'CI-186: no e-mail in the secret key');
		assert.ok(!profileText(storage).includes(FAKE_TOKEN), 'profile storage never holds the secret');
		assert.ok(profileText(storage).includes('aimery.link API'));
		assert.ok(!JSON.stringify(await vault.getEntries()).includes(FAKE_TOKEN));
		assert.strictEqual(await vault.revealValue(entry.id, entry.items[1].id), FAKE_TOKEN);
		assert.deepStrictEqual(await vault.resolveValue('aimery.link API', 'token'), { value: FAKE_TOKEN, secret: true });
		assert.deepStrictEqual(await vault.resolveValue('aimery.link API', 'username'), { value: 'aimery', secret: false });
		assert.strictEqual(await vault.resolveValue('aimery.link API', 'nope'), undefined);
		await assert.rejects(() => vault.createEntry({ title: 'AIMERY.LINK api', items: [{ name: 'x', kind: 'token', value: 'y' }] }), /already exists/);
	});

	test('update: rename keeps old references working, an empty secret keeps its value, removed items lose their secret', async () => {
		const { secrets, vault } = create();
		const e = await vault.createEntry({ title: 'Server', items: [{ name: 'user', kind: 'username', value: 'root' }, { name: 'password', kind: 'password', value: FAKE_PASS }, { name: 'extra', kind: 'apiKey', value: 'fake-extra-key' }] });
		const [user, pass] = e.items;
		const updated = await vault.updateEntry(e.id, { title: 'Server prod', items: [{ id: user.id, name: 'login', kind: 'username', value: 'admin' }, { id: pass.id, name: 'password', kind: 'password' }] });
		assert.deepStrictEqual(updated.previousTitles, ['Server']);
		assert.deepStrictEqual(updated.items[0].previousNames, ['user']);
		assert.deepStrictEqual(await vault.resolveValue('Server', 'user'), { value: 'admin', secret: false }, 'old title and old item name still resolve');
		assert.deepStrictEqual(await vault.resolveValue('Server prod', 'password'), { value: FAKE_PASS, secret: true }, 'value kept without retyping');
		assert.strictEqual((await secrets.keys()).length, 1, 'the removed API Key item was deleted from secret storage');
		await vault.updateEntry(e.id, { title: 'Server prod', items: [{ id: user.id, name: 'login', kind: 'username' }, { id: pass.id, name: 'password', kind: 'password', value: 'fake-new-pass' }] });
		assert.deepStrictEqual(await vault.resolveValue('Server prod', 'password'), { value: 'fake-new-pass', secret: true });
		assert.deepStrictEqual(await vault.resolveValue('Server prod', 'login'), { value: 'admin', secret: false });
	});

	test('delete removes the entry and its secrets', async () => {
		const { secrets, vault } = create();
		const e = await vault.createEntry({ title: 'LinkedIn login', items: [{ name: 'username', kind: 'username', value: 'me' }, { name: 'password', kind: 'password', value: FAKE_PASS }] });
		await vault.deleteEntry(e.id);
		assert.deepStrictEqual(await vault.getEntries(), []);
		assert.deepStrictEqual(await secrets.keys(), []);
		assert.strictEqual(await vault.resolveValue('LinkedIn login', 'password'), undefined);
	});

	test('AI tools see titles / item names / references only, never values', async () => {
		const { vault } = create();
		await vault.createEntry({ title: 'aimery.link API', items: [{ name: 'username', kind: 'username', value: 'aimery-user-name' }, { name: 'token', kind: 'token', value: FAKE_TOKEN }] });
		const forAi = JSON.stringify(await buildCredentialListForAi(vault));
		assert.ok(forAi.includes('credential:aimery.link API/token'), 'the reference to write is listed');
		assert.ok(!forAi.includes(FAKE_TOKEN), 'no secret value');
		assert.ok(!forAi.includes('aimery-user-name'), 'no value at all, not even a username');
		const tool = new ListCredentialsTool(vault);
		const result = await tool.invoke({ parameters: {} } as Parameters<ListCredentialsTool['invoke']>[0], async () => 0, { report: () => { } }, CancellationToken.None);
		const text = result.content.map(c => c.kind === 'text' ? c.value : '').join('');
		assert.ok(text.includes('{{credential:aimery.link API/token}}'));
		assert.ok(!text.includes(FAKE_TOKEN) && !text.includes('aimery-user-name'));
		const toolKeys = Object.keys(tool.getToolData().inputSchema?.properties ?? {});
		assert.deepStrictEqual(toolKeys, [], 'the tool takes no input: it cannot ask for a value');
	});

	test('the template list shown to AI hides plain-text secrets (older templates) but keeps references', () => {
		const fields = [
			{ id: 'h', label: 'H', type: 'http_request', httpAuthToken: FAKE_TOKEN, httpAuthPassword: formatCredentialRef('A', 'password'), httpApiKeyValue: '{API_KEY}' },
			{ id: 'b', label: 'B', type: 'browser', credentials: [{ id: 'c', key: 'X-Key', value: FAKE_PASS }, { id: 'd', key: 'u', value: '{SITE_USER}' }] },
			{ id: 's', label: 'S', type: 'ssh', sshPassword: FAKE_PASS }
		] as unknown as ICustomField[];
		const shown = hideSecretValuesForAi(fields);
		const text = JSON.stringify(shown);
		assert.ok(!text.includes(FAKE_TOKEN) && !text.includes(FAKE_PASS));
		assert.strictEqual(shown[0].httpAuthToken, CREDENTIAL_MASK);
		assert.strictEqual(shown[0].httpAuthPassword, formatCredentialRef('A', 'password'));
		assert.strictEqual(shown[0].httpApiKeyValue, '{API_KEY}');
		assert.deepStrictEqual(shown[1].credentials?.map(c => c.value), [CREDENTIAL_MASK, '{SITE_USER}']);
		assert.strictEqual((fields[0] as ICustomField).httpAuthToken, FAKE_TOKEN, 'the template itself is not changed');
	});
});
