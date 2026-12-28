/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseAnyAgentWebServerUrl, readAnyAgentWebUnpair } from '../../common/anyagentWeb.js';

suite('AnyAgent Web: Disconnect also removes the computer on the server (CI-244 / C7)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the unpair address is under the server address', () => {
		assert.strictEqual((parseAnyAgentWebServerUrl('https://urbay.ai/anyagent/') as { unpairUrl: string }).unpairUrl, 'https://urbay.ai/anyagent/api/device/unpair');
	});

	test('200 ok and 401 (already removed on the website) are removed; anything else keeps the raw answer', () => {
		assert.deepStrictEqual(readAnyAgentWebUnpair(200, { ok: true }, 'urbay.ai'), { removed: true });
		assert.deepStrictEqual(readAnyAgentWebUnpair(401, { ok: false, error: 'not known' }, 'urbay.ai'), { removed: true });
		const failed = readAnyAgentWebUnpair(429, { ok: false, error: 'Too many wrong requests.' }, 'urbay.ai');
		assert.strictEqual(failed.removed, false);
		assert.strictEqual(failed.error, 'urbay.ai did not remove this computer from your account. Original error: (429) Too many wrong requests.');
		assert.ok(readAnyAgentWebUnpair(502, undefined, 'urbay.ai').error!.endsWith('(502) null'));
		// a 200 without ok:true is not taken as removed
		assert.strictEqual(readAnyAgentWebUnpair(200, '<html>', 'urbay.ai').removed, false);
	});
});
