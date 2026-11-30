/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CREDENTIAL_MASK, CredentialNotFoundError, CredentialRunResolver, sshTargetLabel, credentialNotFoundMessage, credentialRefLabel, findCredentialItem, formatCredentialRef, ICredentialEntry, isPlaintextSecretValue, isSecretKind, maskCredentialSecrets, maskCredentialSecretsDeep, parseCredentialRefs, parseSingleCredentialRef, resolveCredentialRefsInPairs, validateCredentialItems, validateCredentialTitle } from '../../common/credentialVault.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';
import { BROWSER_LOGIN_CREDENTIAL_KEYS, withTicketLoginCredentials } from '../../common/browserCredentials.js';

const FAKE_TOKEN = 'fake-token-ABC123';
const FAKE_PASS = 'fake pass/&x';

const ENTRIES: ICredentialEntry[] = [{
	id: 'e1', title: 'aimery.link API', items: [
		{ id: 'i1', name: 'username', kind: 'username', secret: false, value: 'aimery' },
		{ id: 'i2', name: 'token', kind: 'token', secret: true, previousNames: ['api_token'] }
	], previousTitles: ['old api'], createdAt: 1, updatedAt: 1
}, {
	id: 'e2', title: 'Server / prod', items: [{ id: 'i3', name: 'password', kind: 'password', secret: true }], createdAt: 1, updatedAt: 1
}];

const VALUES: Record<string, string> = { i1: 'aimery', i2: FAKE_TOKEN, i3: FAKE_PASS };

const lookup = async (title: string, item: string) => {
	const hit = findCredentialItem(ENTRIES, title, item);
	return hit ? { value: VALUES[hit.item.id], secret: hit.item.secret } : undefined;
};

suite('CI-34 credential references', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('format / parse round trip; the title may contain "/" and spaces, the last "/" starts the item', () => {
		const ref = formatCredentialRef('Server / prod', 'password');
		assert.strictEqual(ref, '{{credential:Server / prod/password}}');
		assert.deepStrictEqual(parseSingleCredentialRef(ref), { title: 'Server / prod', item: 'password', raw: ref });
		assert.deepStrictEqual(parseSingleCredentialRef(`  ${formatCredentialRef('aimery.link API', 'token')} `)?.item, 'token');
		const refs = parseCredentialRefs(`Bearer ${formatCredentialRef('A', 'x')} and ${formatCredentialRef('B', 'y')}`);
		assert.deepStrictEqual(refs.map(r => [r.title, r.item]), [['A', 'x'], ['B', 'y']]);
		assert.strictEqual(parseSingleCredentialRef(`Bearer ${formatCredentialRef('A', 'x')}`), undefined, 'text around: not a single reference');
		assert.strictEqual(parseSingleCredentialRef('{API_TOKEN}'), undefined);
		assert.deepStrictEqual(parseCredentialRefs('{{credential:no-item}}'), []);
		assert.strictEqual(credentialRefLabel({ title: 'aimery.link API', item: 'token' }), 'aimery.link API \u203A token');
	});

	test('plain-text detection: typed text warns, references and {variables} do not', () => {
		assert.strictEqual(isPlaintextSecretValue('sk-123'), true);
		assert.strictEqual(isPlaintextSecretValue(''), false);
		assert.strictEqual(isPlaintextSecretValue('  '), false);
		assert.strictEqual(isPlaintextSecretValue('{API_TOKEN}'), false);
		assert.strictEqual(isPlaintextSecretValue(formatCredentialRef('A', 'x')), false);
		assert.strictEqual(isPlaintextSecretValue(undefined), false);
	});

	test('kinds: Username is plain, Password / Token / API Key are secret, Custom by choice (default secret)', () => {
		assert.deepStrictEqual(['username', 'password', 'token', 'apiKey'].map(k => isSecretKind(k as 'token')), [false, true, true, true]);
		assert.strictEqual(isSecretKind('custom'), true);
		assert.strictEqual(isSecretKind('custom', false), false);
	});

	test('validation: unique titles (case ignored), no braces; item names unique, no "/"', () => {
		assert.strictEqual(validateCredentialTitle('New', ['aimery.link API']), undefined);
		assert.match(validateCredentialTitle('AIMERY.link api', ['aimery.link API'])!, /already exists/);
		assert.match(validateCredentialTitle(' ', [])!, /required/);
		assert.match(validateCredentialTitle('a{b}', [])!, /\{ or \}/);
		assert.strictEqual(validateCredentialItems([{ name: 'user', kind: 'username' }, { name: 'token', kind: 'token' }]), undefined);
		assert.match(validateCredentialItems([])!, /at least one/);
		assert.match(validateCredentialItems([{ name: 'a/b', kind: 'token' }])!, /cannot contain/);
		assert.match(validateCredentialItems([{ name: 'x', kind: 'token' }, { name: 'X', kind: 'password' }])!, /twice/);
	});

	test('lookup: current names first, then earlier titles / item names (renames keep references working)', () => {
		assert.strictEqual(findCredentialItem(ENTRIES, 'aimery.link API', 'token')?.item.id, 'i2');
		assert.strictEqual(findCredentialItem(ENTRIES, 'old api', 'api_token')?.item.id, 'i2');
		assert.strictEqual(findCredentialItem(ENTRIES, 'AIMERY.LINK API', 'Token')?.item.id, 'i2');
		assert.strictEqual(findCredentialItem(ENTRIES, 'aimery.link API', 'nope'), undefined);
	});

	test('masking: the value and its URL-encoded form become ••••, also deep inside objects', () => {
		const masked = maskCredentialSecrets(`a ${FAKE_PASS} b ${encodeURIComponent(FAKE_PASS)}`, [FAKE_PASS]);
		assert.strictEqual(masked, `a ${CREDENTIAL_MASK} b ${CREDENTIAL_MASK}`);
		assert.strictEqual(maskCredentialSecrets('abc', ['ab']), 'abc', 'very short secrets are not masked inside text');
		const deep = maskCredentialSecretsDeep({ body: { echo: `Bearer ${FAKE_TOKEN}` }, list: [FAKE_TOKEN], n: 1 }, [FAKE_TOKEN]);
		assert.deepStrictEqual(deep, { body: { echo: `Bearer ${CREDENTIAL_MASK}` }, list: [CREDENTIAL_MASK], n: 1 });
	});
});

suite('CI-34 run-time resolution', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('references are resolved at run time; {variables} are interpolated first and never inside a value', async () => {
		const r = new CredentialRunResolver(lookup);
		const interpolate = (t: string) => t.replace(/\{([a-z_]+)\}/g, (m, k) => k === 'host' ? 'example.test' : m);
		const out = await r.resolveText(`https://{host}/x?u=${formatCredentialRef('aimery.link API', 'username')}&t=${formatCredentialRef('aimery.link API', 'token')}`, interpolate);
		assert.strictEqual(out, `https://example.test/x?u=aimery&t=${FAKE_TOKEN}`);
		assert.deepStrictEqual(r.secrets, [FAKE_TOKEN], 'only secret items are remembered for masking (Username is plain)');
		assert.strictEqual(r.mask(`got ${FAKE_TOKEN}`), `got ${CREDENTIAL_MASK}`);
	});

	test('a reference brought in by a {variable} is resolved too', async () => {
		const r = new CredentialRunResolver(lookup);
		const out = await r.resolveText('{tok}', t => t.replace('{tok}', formatCredentialRef('Server / prod', 'password')));
		assert.strictEqual(out, FAKE_PASS);
		assert.strictEqual(r.mask(`pw=${encodeURIComponent(FAKE_PASS)}`), `pw=${CREDENTIAL_MASK}`);
	});

	test('a missing credential fails with "Credential \'Title/item\' not found — open Settings → Credentials"', async () => {
		const r = new CredentialRunResolver(lookup);
		await assert.rejects(() => r.resolveText(formatCredentialRef('Gone', 'token')), (err: Error) => err instanceof CredentialNotFoundError && err.message === credentialNotFoundMessage('Gone', 'token'));
		assert.strictEqual(credentialNotFoundMessage('Gone', 'token'), 'Credential \'Gone/token\' not found — open Settings → Credentials');
		const noVault = new CredentialRunResolver(undefined);
		await assert.rejects(() => noVault.resolveText(formatCredentialRef('A', 'x')), CredentialNotFoundError);
		assert.strictEqual(await noVault.resolveText('plain {var}'), 'plain {var}', 'text without references is unchanged');
	});

	test('browser credential pairs: references in values are resolved, the others kept', async () => {
		const r = new CredentialRunResolver(lookup);
		const out = await resolveCredentialRefsInPairs([{ key: 'Authorization', value: `Bearer ${formatCredentialRef('aimery.link API', 'token')}` }, { key: 'plain', value: '{SITE_KEY}' }], r);
		assert.deepStrictEqual(out, [{ key: 'Authorization', value: `Bearer ${FAKE_TOKEN}` }, { key: 'plain', value: '{SITE_KEY}' }]);
		assert.deepStrictEqual(await resolveCredentialRefsInPairs(undefined, r), []);
	});

	test('AI writes: a credential reference is accepted for every secret setting, plain text is refused', () => {
		const ref = formatCredentialRef('aimery.link API', 'token');
		assert.deepStrictEqual(validateComponentConfig('http_request', { httpAuthToken: ref, httpApiKeyValue: ref, httpAuthPassword: ref }, { aiWrite: true, checkRequired: false }), []);
		assert.deepStrictEqual(validateComponentConfig('ssh', { sshPassword: ref, sshUser: formatCredentialRef('aimery.link API', 'username') }, { aiWrite: true, checkRequired: false }), []);
		assert.deepStrictEqual(validateComponentConfig('browser', { credentials: [{ key: 'Authorization', value: `Bearer ${ref}` }] }, { aiWrite: true, checkRequired: false }), []);
		const errors = validateComponentConfig('http_request', { httpAuthToken: FAKE_TOKEN }, { aiWrite: true, checkRequired: false });
		assert.strictEqual(errors.length, 1);
		assert.match(errors[0].message, /\{\{credential:Title\/item\}\}/);
		assert.ok(!errors[0].message.includes(FAKE_TOKEN), 'the error never repeats the value');
	});
});

suite('UI-71 browser login credentials of a ticket', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only credential references are taken from the ticket; they replace a template entry of the same name', () => {
		const tpl = [{ id: 'a', key: 'Username', value: '{SITE_USER}' }, { id: 'b', key: 'X-Key', value: '{KEY}' }];
		const ref = formatCredentialRef('Site', 'password');
		const out = withTicketLoginCredentials(tpl, [{ key: 'username', value: formatCredentialRef('Site', 'user') }, { key: 'password', value: ref }, { key: 'leak', value: 'plain-secret' }, 'bad']);
		assert.deepStrictEqual(out.map(c => [c.key, c.value]), [['username', formatCredentialRef('Site', 'user')], ['X-Key', '{KEY}'], ['password', ref]]);
		assert.deepStrictEqual(withTicketLoginCredentials(tpl, undefined), tpl);
		assert.deepStrictEqual([...BROWSER_LOGIN_CREDENTIAL_KEYS], ['username', 'password']);
	});
});

suite('CI-108 SSH target label', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a credential user shows its picker label, never the reference text; a plain user stays user@host', () => {
		assert.strictEqual(sshTargetLabel(formatCredentialRef('Prod Box', 'user'), 'h.example', 22), '\u{1F512} Prod Box \u203A user @ h.example:22');
		assert.strictEqual(sshTargetLabel('deploy', 'h.example', 2222), 'deploy@h.example:2222');
		assert.strictEqual(sshTargetLabel('', 'h.example'), 'root@h.example');
	});
});
