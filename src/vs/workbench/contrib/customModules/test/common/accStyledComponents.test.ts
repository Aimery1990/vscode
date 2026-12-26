/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ACC_STYLED_SETTINGS_TYPES, accSettingsTitle, componentTypeLabel } from '../../common/accStyledComponents.js';

suite('accStyledComponents (UI-80)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('settings dialog types and titles', () => {
		for (const type of ['prompt', 'python', 'shell', 'git', 'ssh', 'http_request']) {
			assert.ok(ACC_STYLED_SETTINGS_TYPES.has(type), type);
		}
		assert.strictEqual(accSettingsTitle('prompt', componentTypeLabel('prompt')), 'AI prompt component settings');
		assert.strictEqual(accSettingsTitle('http_request', componentTypeLabel('http_request')), 'HTTP request component settings');
		// UI-80 group B
		for (const type of ['browser', 'check', 'table', 'attachment', 'media_player', 'tts', 'voice_note', 'sub_workflow', 'run_tickets', 'create_tickets', 'get_ticket', 'get_tickets', 'get_outputs']) {
			assert.ok(ACC_STYLED_SETTINGS_TYPES.has(type), type);
		}
		assert.strictEqual(accSettingsTitle('table', componentTypeLabel('table')), 'Data table component settings');
		assert.strictEqual(componentTypeLabel('voice_note'), 'Voice note');
		assert.strictEqual(componentTypeLabel('some_new_type'), 'some new type');
		// UI-178 Reader: the Reader card uses the shared settings style like media_player (T9)
		assert.ok(ACC_STYLED_SETTINGS_TYPES.has('reader'), 'reader');
		assert.strictEqual(accSettingsTitle('reader', componentTypeLabel('reader')), 'Reader component settings');
	});
});
