/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { leavesChatInput } from '../../common/chatInputShortcuts.js';

suite('UI-282 shortcuts in the chat input', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cmd = { metaKey: true, ctrlKey: false };
	const leaves = (command: string | undefined, key = cmd) => leavesChatInput(key, () => command);

	test('the commands of AnyAgent and the Command Palette work from the input', () => {
		for (const command of ['workbench.action.workspacesExplorer.goToTicket', 'workbench.action.browser.openDefaultTab', 'workbench.view.workspacesExplorer', 'workbench.view.workflowsManager', 'anyagent.ticket.find', 'workbench.action.showCommands']) {
			assert.strictEqual(leaves(command), true, command);
		}
	});

	test('keys for editing text, and everything else, stay with the input', () => {
		for (const command of ['editor.action.clipboardCopyAction', 'editor.action.clipboardPasteAction', 'editor.action.clipboardCutAction', 'undo', 'redo', 'editor.action.selectAll', 'cursorHome', 'deleteAllLeft', 'workbench.action.closeWindow', undefined]) {
			assert.strictEqual(leaves(command), false, command);
		}
	});

	test('a key without Cmd or Ctrl is typing: the key bindings are not even asked', () => {
		let asked = 0;
		assert.strictEqual(leavesChatInput({ metaKey: false, ctrlKey: false }, () => { asked++; return 'anyagent.ticket.find'; }), false);
		assert.strictEqual(asked, 0);
	});
});
