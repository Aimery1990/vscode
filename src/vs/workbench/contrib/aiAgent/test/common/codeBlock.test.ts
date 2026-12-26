/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { withBlockClosed } from '../../common/codeBlock.js';

suite('AI-37 a text that broke off inside a block of code', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the block is closed with its own mark; a text whose blocks are all closed stays as it is', () => {
		const added = (text: string) => withBlockClosed(text).slice(text.length);
		assert.deepStrictEqual([
			'', 'Words only.', 'Look:\n```js\nlet a;', 'Look:\r\n```js\r\nlet a;\r\n```\r\nDone.', '```js\nlet a;\n```\nThen:\n~~~~\ntext', '````md\n```js\nlet a;\n```\nmore',
			'  ```\nx', 'Call ```x``` first.', '```x``` first.', '```\nx\n``` y', '> ```json\n> {}'
		].map(added), ['', '', '\n```', '', '\n~~~~', '\n````', '\n```', '', '', '\n```', '']);
	});
});
