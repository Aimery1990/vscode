/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { maskSecretsInTextForWeb } from '../../../workspacesExplorer/common/aiSecretMask.js';

suite('AnyAgent Web: free text is masked before it leaves the computer (ANYAG-0586)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const M = '••••';

	test('common token shapes become ••••', () => {
		const cases: [string, string][] = [
			['key sk-abcdefghijklmnop1234 used', `key ${M} used`],
			['sk-proj-AbCdEfGhIjKlMnOpQrSt99', M],
			['client GOCSPX-abcdef123456_XYZ ok', `client ${M} ok`],
			['ghp_abcdefghijklmnopqrstuvwxyz0123', M],
			['github_pat_11ABCDEFG0123456789_abcdefghij', M],
			['slack xoxb-1234567890-abcdefghij', `slack ${M}`],
			['AKIAABCDEFGHIJKLMNOP', M],
			['Authorization: Bearer abc.def-ghi_jkl', `Authorization: Bearer ${M}`],
			['curl -H "Authorization: Basic dXNlcjpwYXNz"', `curl -H "Authorization: Basic ${M}"`]
		];
		for (const [input, want] of cases) {
			assert.strictEqual(maskSecretsInTextForWeb(input), want, input);
		}
	});

	test('values after secret names are masked; variables and credential references stay', () => {
		assert.strictEqual(maskSecretsInTextForWeb('url?api_key=0123456789abcdef0123456789abcdef&x=1'), `url?api_key=${M}&x=1`);
		assert.strictEqual(maskSecretsInTextForWeb('password: hunter22'), `password: ${M}`);
		assert.strictEqual(maskSecretsInTextForWeb('DB_PASSWORD="s3cr3t!!"'), `DB_PASSWORD="${M}"`);
		assert.strictEqual(maskSecretsInTextForWeb('client_secret=abcdEFGH1234'), `client_secret=${M}`);
		assert.strictEqual(maskSecretsInTextForWeb('token={api_token}'), 'token={api_token}');
		// CI-260: masked again as JSON text (a line break is \\n there): the next line stays, a secret in it is still masked
		const twice = (t: string) => JSON.parse(maskSecretsInTextForWeb(JSON.stringify(maskSecretsInTextForWeb(t))));
		assert.strictEqual(twice('token=sk-0123456789abcdefghij\nstep 3\n'), `token=${M}\nstep 3\n`);
		assert.strictEqual(maskSecretsInTextForWeb(JSON.stringify('token=sk-0123456789abcdefghij\npassword=hunter22')), JSON.stringify(`token=${M}\npassword=${M}`));
		assert.strictEqual(maskSecretsInTextForWeb('token={{credential:GitHub/token}}'), 'token={{credential:GitHub/token}}');
	});

	test('ordinary text is unchanged', () => {
		for (const text of ['Checked the tree. All rows match.', 'ANYAG-0586 Done (1ms)', 'skip the risky task', 'Token budget: low', 'The password field was renamed', 'see https://example.com/a?b=c', '']) {
			assert.strictEqual(maskSecretsInTextForWeb(text), text, text);
		}
	});
});
