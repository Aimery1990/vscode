/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	MASKED_SECRET,
	findPlaintextBrowserCredentials,
	browserSecretVariableNames,
	browserVariableNames,
	browserVariableRowProblems,
	browserVariableRows,
	browserVariablesFromRows,
	effectiveBrowserVariables,
	looksLikeSecretVariableName,
	hasBrowserCredentialHeaders,
	isPlaceholderInUrlHost,
	maskBrowserCredentials,
	maskSecrets,
	mergeBrowserRequestHeaders,
	normalizeBrowserCredentials,
	pickBrowserCredentials,
	resolveBrowserCredentialUrl
} from '../../common/browserCredentials.js';

/** Minimal stand-in for the runtime interpolation: replaces known `{name}`, leaves unknown ones unchanged. */
function contextInterpolator(context: Record<string, string>): (text: string) => string {
	return text => text.replace(/@?\{\{?([^{}]+)\}?\}/g, (match, key: string) => {
		const v = context[key.trim()];
		return v !== undefined ? v : match;
	});
}

suite('browserCredentials', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('substitutes multiple user-named credentials', () => {
		const res = resolveBrowserCredentialUrl('https://site/api?user={user}&key={my_api_key}&c={credential1}', [
			{ id: 'c1', key: 'user', value: 'alice' },
			{ id: 'c2', key: 'my_api_key', value: 'k123' },
			{ id: 'c3', key: 'credential1', value: 'third' }
		]);
		assert.strictEqual(res.url, 'https://site/api?user=alice&key=k123&c=third');
		assert.strictEqual(res.maskedUrl, 'https://site/api?user=••••&key=••••&c=••••');
		assert.deepStrictEqual(res.usedNames, ['user', 'my_api_key', 'credential1']);
	});

	test('URL-encodes values in path, query and user info, not in the host', () => {
		const creds = [
			{ key: 'password', value: 'p@ss w&rd/?#' },
			{ key: 'host', value: 'example.com:8080' }
		];
		const res = resolveBrowserCredentialUrl('https://{password}@{host}/a/{password}?p={password}#{password}', creds);
		const enc = encodeURIComponent('p@ss w&rd/?#');
		assert.strictEqual(res.url, `https://${enc}@example.com:8080/a/${enc}?p=${enc}#${enc}`);
		assert.strictEqual(res.maskedUrl, 'https://••••@••••/a/••••?p=••••#••••');
		assert.strictEqual(isPlaceholderInUrlHost('{base}/x?k={key}', 0), true);
		assert.strictEqual(isPlaceholderInUrlHost('{base}/x?k={key}', 10), false);
	});

	test('a credential wins over a context variable with the same name', () => {
		const interpolate = contextInterpolator({ user: 'ctx-user', page: '2' });
		const res = resolveBrowserCredentialUrl('https://site/?u={user}&page={page}', [{ key: 'user', value: 'cred-user' }], interpolate);
		assert.strictEqual(res.url, 'https://site/?u=cred-user&page=2');
		assert.strictEqual(res.maskedUrl, 'https://site/?u=••••&page=2');
	});

	test('an unknown name stays as written', () => {
		const res = resolveBrowserCredentialUrl('https://site/?u={user}&x={missing}', [{ key: 'user', value: 'alice' }], contextInterpolator({}));
		assert.strictEqual(res.url, 'https://site/?u=alice&x={missing}');
		assert.strictEqual(res.maskedUrl, 'https://site/?u=••••&x={missing}');
		assert.deepStrictEqual(res.usedNames, ['user']);
	});

	test('values may reference context variables', () => {
		const interpolate = contextInterpolator({ API_KEY: 's3cr3t value' });
		const res = resolveBrowserCredentialUrl('https://site/?key={key}', [{ key: 'key', value: '{API_KEY}' }], interpolate);
		assert.strictEqual(res.url, 'https://site/?key=s3cr3t%20value');
		assert.strictEqual(res.maskedUrl, 'https://site/?key=••••');
		assert.ok(res.secrets.includes('s3cr3t value'));
		assert.ok(res.secrets.includes('s3cr3t%20value'));
	});

	test('{{name}} and case-insensitive names resolve; empty names are ignored; later rows win', () => {
		const res = resolveBrowserCredentialUrl('https://site/?a={{Token}}&b={TOKEN}', [
			{ key: '  ', value: 'ignored' },
			{ key: 'token', value: 'old' },
			{ key: 'token', value: 'new' }
		]);
		assert.strictEqual(res.url, 'https://site/?a=new&b=new');
		assert.deepStrictEqual(Array.from(normalizeBrowserCredentials([{ key: '', value: 'x' }, null, 'bad', { key: ' a ', value: 1 }]).entries()), [['a', '1']]);
	});

	test('no credentials: the template is only interpolated', () => {
		const res = resolveBrowserCredentialUrl('https://site/{page}', undefined, contextInterpolator({ page: 'home' }));
		assert.strictEqual(res.url, 'https://site/home');
		assert.strictEqual(res.maskedUrl, 'https://site/home');
		assert.deepStrictEqual(res.secrets, []);
	});

	test('maskSecrets hides raw and encoded values in logs and errors', () => {
		const res = resolveBrowserCredentialUrl('https://site/?k={k}', [{ key: 'k', value: 'a b' }]);
		const err = `fetch failed for ${res.url} (raw a b)`;
		assert.strictEqual(maskSecrets(err, res.secrets), `fetch failed for https://site/?k=${MASKED_SECRET} (raw ${MASKED_SECRET})`);
		assert.strictEqual(maskSecrets('nothing', []), 'nothing');
	});

	test('maskBrowserCredentials keeps names only', () => {
		assert.deepStrictEqual(maskBrowserCredentials([{ id: '1', key: 'user', value: 'alice' }, { key: '', value: 'x' }]), [{ key: 'user', value: MASKED_SECRET }]);
	});

	test('findPlaintextBrowserCredentials flags values without a variable reference', () => {
		// UI-76: only secret-looking names; a plain value of another name (region=us) is normal
		assert.deepStrictEqual(findPlaintextBrowserCredentials([
			{ key: 'user', value: 'alice' },
			{ key: 'api_token', value: 'abc' },
			{ key: 'password', value: '{SITE_PASSWORD}' },
			{ key: 'empty', value: '' }
		]), ['api_token']);
	});

	test('pickBrowserCredentials: the template list wins, a ticket list is ignored', () => {
		const tpl = [{ key: 'user', value: 'tpl' }];
		const own = [{ key: 'user', value: 'own' }];
		assert.strictEqual(pickBrowserCredentials(own, tpl), tpl);
		assert.strictEqual(pickBrowserCredentials([], tpl), tpl);
		assert.strictEqual(pickBrowserCredentials('bad', tpl), tpl);
		assert.deepStrictEqual(pickBrowserCredentials(own, undefined), []);
		assert.deepStrictEqual(pickBrowserCredentials(undefined, undefined), []);
	});

	test('UI-76: a variable not referenced in the URL is not used: no header, nothing else', () => {
		const res = resolveBrowserCredentialUrl('https://site/api?key={api_key}', [
			{ key: 'api_key', value: 'k 1' },
			{ key: 'Authorization', value: 'Bearer {TOKEN}' },
			{ key: 'X-Api-Key', value: 'xyz' },
			{ key: 'unused', value: 'never-sent' }
		], contextInterpolator({ TOKEN: 't0k' }));
		assert.strictEqual(res.url, 'https://site/api?key=k%201');
		assert.deepStrictEqual(res.usedNames, ['api_key']);
		assert.deepStrictEqual({ ...res.headers }, {});
		assert.strictEqual(hasBrowserCredentialHeaders(res), false);
		assert.ok(!res.url.includes('never-sent') && !res.url.includes('xyz') && !res.url.includes('t0k'));
		assert.deepStrictEqual({ ...mergeBrowserRequestHeaders({ Accept: 'text/html' }, res.headers) }, { Accept: 'text/html' });
	});

	test('mergeBrowserRequestHeaders: credential headers are added and replace a base header in any case', () => {
		const base = { 'User-Agent': 'UA', 'Accept': 'text/html' };
		assert.deepStrictEqual({ ...mergeBrowserRequestHeaders(base, undefined) }, base);
		assert.deepStrictEqual({ ...mergeBrowserRequestHeaders(base, { 'Authorization': 'Bearer t', 'user-agent': 'mine' }) }, {
			'Accept': 'text/html',
			'Authorization': 'Bearer t',
			'user-agent': 'mine'
		});
	});

	suite('UI-76 variable table', () => {
		const REF = '{{credential:Site API/key}}';
		test('rows from stored variables: plain, credential, mixed, empty names kept while a value exists', () => {
			assert.deepStrictEqual(browserVariableRows([{ id: 'a', key: 'api_key', value: REF }, { id: 'b', key: ' region ', value: 'us' }, { key: '', value: '' }, { key: '', value: 'x' }, null, 'bad']), [
				{ name: 'api_key', value: REF }, { name: 'region', value: 'us' }, { name: '', value: 'x' }
			]);
			assert.deepStrictEqual(browserVariableRows(undefined), []);
		});
		test('rows to stored variables: unnamed rows dropped, ids kept by position, values trimmed', () => {
			const prev = [{ id: 'cred_1', key: 'api_key', value: 'old' }];
			const out = browserVariablesFromRows([{ name: 'api_key', value: ` ${REF} ` }, { name: '', value: '' }, { name: 'region', value: 'us' }], prev);
			assert.deepStrictEqual(out, [{ id: 'cred_1', key: 'api_key', value: REF }, { id: 'var_3_region', key: 'region', value: 'us' }]);
			assert.deepStrictEqual(browserVariableRows(out), [{ name: 'api_key', value: REF }, { name: 'region', value: 'us' }]);
		});
		test('row problems: invalid names, duplicates (case ignored), value without a name', () => {
			const problems = browserVariableRowProblems([{ name: 'a b', value: '1' }, { name: 'Key', value: '1' }, { name: 'key', value: '2' }, { name: '', value: 'v' }, { name: '', value: '' }, { name: 'X-Api-Key', value: '' }]);
			assert.deepStrictEqual([...problems.keys()], [0, 2, 3]);
		});
		test('migration: template credentials + UI-71 login rows load as rows username / password; a ticket table replaces them', () => {
			const tpl = [{ id: 't1', key: 'Authorization', value: 'Bearer {TOKEN}' }];
			const login = [{ key: 'username', value: '{{credential:Site/user}}' }, { key: 'password', value: '{{credential:Site/password}}' }];
			const legacy = effectiveBrowserVariables(tpl, { url: 'x', loginCredentials: login });
			assert.strictEqual(legacy.own, false);
			assert.deepStrictEqual(browserVariableRows(legacy.variables).map(r => r.name), ['Authorization', 'username', 'password']);
			const own = effectiveBrowserVariables(tpl, { loginCredentials: login, variables: [{ id: 'v', key: 'api_key', value: REF }] });
			assert.strictEqual(own.own, true);
			assert.deepStrictEqual(browserVariableRows(own.variables), [{ name: 'api_key', value: REF }]);
			assert.deepStrictEqual(effectiveBrowserVariables(undefined, undefined), { variables: [], own: false });
			// a URL with {username} / {password} keeps working with the migrated rows
			const res = resolveBrowserCredentialUrl('https://{username}:{password}@host/x', [{ key: 'username', value: 'u' }, { key: 'password', value: 'p w' }], undefined, browserSecretVariableNames(legacy.variables));
			assert.strictEqual(res.url, 'https://u:p%20w@host/x');
			assert.strictEqual(res.maskedUrl, 'https://••••:••••@host/x');
		});
		test('URL substitution: credential encoded and masked, plain non-secret value shown', () => {
			const raw = [{ key: 'api_key', value: REF }, { key: 'region', value: 'us east' }];
			const secrets = browserSecretVariableNames(raw);
			assert.deepStrictEqual([...secrets], ['api_key']);
			// the credential reference is resolved before (resolveCredentialRefsInPairs)
			const res = resolveBrowserCredentialUrl('http://127.0.0.1:9/page?key={api_key}&r={region}', [{ key: 'api_key', value: 'k&1 2' }, { key: 'region', value: 'us east' }], undefined, secrets);
			assert.strictEqual(res.url, 'http://127.0.0.1:9/page?key=k%261%202&r=us%20east');
			assert.strictEqual(res.maskedUrl, 'http://127.0.0.1:9/page?key=••••&r=us%20east');
			assert.deepStrictEqual(res.secrets, ['k&1 2', 'k%261%202']);
			// secret-looking names and {variable} values stay secret even when plain
			assert.deepStrictEqual([...browserSecretVariableNames([{ key: 'API_TOKEN', value: 'plain' }, { key: 'site', value: '{SITE}' }, { key: 'page', value: '2' }])], ['api_token', 'site']);
			for (const n of ['api_key', 'Authorization', 'password', 'X-Api-Key', 'Cookie', 'token']) {
				assert.strictEqual(looksLikeSecretVariableName(n), true, n);
			}
			for (const n of ['region', 'page', 'monkey', 'keyboard']) {
				assert.strictEqual(looksLikeSecretVariableName(n), false, n);
			}
		});
		test('URL chips: variable names, first occurrence, valid names only', () => {
			assert.deepStrictEqual(browserVariableNames([{ key: 'api_key', value: 'x' }, { key: 'region', value: 'us' }, { key: 'API_KEY', value: 'y' }, { key: 'bad name', value: '' }, { key: '', value: 'z' }]), ['api_key', 'region']);
		});
	});
});
