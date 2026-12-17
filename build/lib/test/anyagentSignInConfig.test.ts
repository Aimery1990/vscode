/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// CI-183: the packaged sign-in config has only the public client ID; the app check finds any client secret.
// Synthetic values only (never a real secret).

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { suite, test } from 'node:test';
import { DEFAULT_TOKEN_SERVER_URL, findClientSecrets, publicSignInConfig } from '../anyagentSignInConfig.ts';

const FAKE_ID = '111-fake.apps.googleusercontent.com';
const FAKE_SECRET = 'GOCSPX-fake-test-secret-123456';
const OTHER_SECRET = 'gh-fake-other-provider-secret-99';

function tempRepo(): { root: string; file: string; done: () => void } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-signin-'));
	fs.mkdirSync(path.join(root, 'resources', 'auth'), { recursive: true });
	const file = path.join(root, 'resources', 'auth', 'auth_providers.json');
	fs.writeFileSync(file, JSON.stringify({ providers: { google: { clientId: FAKE_ID, clientSecret: FAKE_SECRET, scopes: ['openid'] }, github: { clientId: 'x', clientSecret: OTHER_SECRET } } }));
	return { root, file, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

suite('AnyAgent sign-in config for installers (CI-183)', () => {
	test('the packaged config has the public client ID and the token server, and no secret of any provider', () => {
		const repo = tempRepo();
		try {
			const text = publicSignInConfig(repo.root, {})!;
			const json = JSON.parse(text);
			assert.strictEqual(json.providers.google.clientId, FAKE_ID);
			assert.strictEqual(json.providers.google.tokenServerUrl, DEFAULT_TOKEN_SERVER_URL);
			assert.deepStrictEqual(Object.keys(json.providers), ['google']);
			assert.ok(!text.includes(FAKE_SECRET) && !text.includes(OTHER_SECRET));
			assert.ok(!/clientSecret|client_secret/.test(text));
		} finally {
			repo.done();
		}
	});

	test('ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID wins; no client ID at all gives no config', () => {
		const repo = tempRepo();
		try {
			const json = JSON.parse(publicSignInConfig(repo.root, { ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID: 'env-id.apps.googleusercontent.com', ANYAGENT_OAUTH_TOKEN_SERVER: 'http://127.0.0.1:3050/anyagent/' })!);
			assert.strictEqual(json.providers.google.clientId, 'env-id.apps.googleusercontent.com');
			assert.strictEqual(json.providers.google.tokenServerUrl, 'http://127.0.0.1:3050/anyagent');
			assert.strictEqual(publicSignInConfig(path.join(repo.root, 'nothing-here'), {}), undefined);
		} finally {
			repo.done();
		}
	});

	test('the app check finds a secret value, a GOCSPX- value and "client_secret" with a value; a clean app passes', () => {
		const repo = tempRepo();
		const app = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-app-'));
		try {
			fs.mkdirSync(path.join(app, 'resources', 'auth'), { recursive: true });
			fs.writeFileSync(path.join(app, 'resources', 'auth', 'auth_providers.json'), publicSignInConfig(repo.root, {})!);
			fs.writeFileSync(path.join(app, 'main.js'), 'const params = { client_id: id, client_secret: this.config.clientSecret };');
			assert.deepStrictEqual(findClientSecrets(app, repo.root, {}), [], 'a clean app passes');

			fs.writeFileSync(path.join(app, 'leak1.json'), JSON.stringify({ clientSecret: 'abcdefgh-not-a-placeholder' }));
			fs.writeFileSync(path.join(app, 'leak2.js'), `fetch(u, { body: "client_secret=${'z'.repeat(20)}" })`);
			fs.writeFileSync(path.join(app, 'leak3.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(OTHER_SECRET)]));
			fs.writeFileSync(path.join(app, 'leak4.txt'), 'x GOCSPX-abcdefghij x');
			const files = [...new Set(findClientSecrets(app, repo.root, {}).map(f => f.file))].sort();
			assert.deepStrictEqual(files, ['leak1.json', 'leak2.js', 'leak3.bin', 'leak4.txt']);
		} finally {
			repo.done();
			fs.rmSync(app, { recursive: true, force: true });
		}
	});
});
