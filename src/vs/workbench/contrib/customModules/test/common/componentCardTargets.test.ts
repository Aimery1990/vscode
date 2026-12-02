/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ACC_STYLED_SETTINGS_TYPES, accSettingsTitle, componentTypeLabel } from '../../common/accStyledComponents.js';
import { gitCardTarget, httpCardTarget, pythonCardTarget, shellCardTarget } from '../../common/componentCardTargets.js';

suite('componentCardTargets (UI-80)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('git: the command and the repository; the ticket value wins over the template', () => {
		assert.strictEqual(gitCardTarget('', { gitCommand: 'status' }), 'git status · workspace folder');
		assert.strictEqual(gitCardTarget(JSON.stringify({ gitCommand: 'pull', gitRepoPath: '~/repo' }), { gitCommand: 'status' }), 'git pull · ~/repo');
	});

	test('shell: the shell and the working directory', () => {
		assert.strictEqual(shellCardTarget('', { shellType: 'bash', shellCwd: '/tmp' }), 'bash · /tmp');
		assert.ok(shellCardTarget('', {}).endsWith(' · workspace folder'));
	});

	test('http: the method and the URL (ticket value first); no URL yet', () => {
		assert.strictEqual(httpCardTarget('', { httpMethod: 'post', httpUrl: 'https://a.example/x' }), 'POST https://a.example/x');
		assert.strictEqual(httpCardTarget(JSON.stringify({ httpUrl: 'https://b.example/y' }), { httpMethod: 'GET', httpUrl: 'https://a.example/x' }), 'GET https://b.example/y');
		assert.strictEqual(httpCardTarget('not json', undefined), 'GET (no URL)');
	});

	test('python: the interpreter or auto-detect', () => {
		assert.strictEqual(pythonCardTarget('.venv/bin/python'), 'Python · .venv/bin/python');
		assert.ok(pythonCardTarget('').includes('auto-detect'));
	});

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
	});
});
