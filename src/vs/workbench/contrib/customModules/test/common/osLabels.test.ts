/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { shellNotFoundMessage } from '../../../../../platform/git/common/shellNotFound.js';
import { revealInOsLabel, secretStoreName } from '../../common/osLabels.js';

suite('CI-182 operating system words', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the reveal action names the file manager of each system (macOS text unchanged)', () => {
		assert.strictEqual(revealInOsLabel(OperatingSystem.Macintosh), 'Reveal in Finder');
		assert.strictEqual(revealInOsLabel(OperatingSystem.Windows), 'Reveal in File Explorer');
		assert.strictEqual(revealInOsLabel(OperatingSystem.Linux), 'Open Containing Folder');
	});

	test('the secret store is named per system (macOS text unchanged)', () => {
		assert.strictEqual(secretStoreName(OperatingSystem.Macintosh), 'OS Keychain');
		assert.strictEqual(secretStoreName(OperatingSystem.Windows), 'Windows Data Protection');
		assert.strictEqual(secretStoreName(OperatingSystem.Linux), 'system keyring');
	});

	test('a missing zsh on Linux points to bash and how to install zsh; other cases keep the old text', () => {
		const linuxZsh = shellNotFoundMessage('zsh', OperatingSystem.Linux);
		assert.ok(linuxZsh.startsWith('zsh was not found on this computer.'));
		assert.ok(linuxZsh.includes('Pick bash'));
		assert.ok(linuxZsh.includes('sudo apt install zsh'));
		assert.strictEqual(shellNotFoundMessage('zsh', OperatingSystem.Macintosh), 'zsh was not found on this computer. Pick another shell.');
		assert.strictEqual(shellNotFoundMessage('bash', OperatingSystem.Linux), 'bash was not found on this computer. Pick another shell.');
	});
});
