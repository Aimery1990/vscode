/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	decodeTicketDescription, encodeTicketDescription, formatTicketDescriptionValue, readTicketReadmeDescription,
	replaceTicketReadmeDescription, ticketDescriptionOneLine
} from '../../common/ticketDescription.js';

const README = '# T-1\n\n- **Workspace ID**: WS-0000\n- **Ticket ID**: T-1\n- **Title**: First\n- **Description**: None\n- **Parent Path**: .\n- **Ego MDs Paths**:\n  - [README.md](T-1/.agents/README.md)\n';

suite('ticketDescription (UI-46)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('line breaks are stored as <br> on one line and read back', () => {
		const text = 'Steps:\n1. Open the page\n2. Click Save\n3. Reload';
		const stored = encodeTicketDescription(text);
		assert.strictEqual(stored, 'Steps:<br>1. Open the page<br>2. Click Save<br>3. Reload');
		assert.ok(!/[\r\n]/.test(stored));
		assert.strictEqual(decodeTicketDescription(stored), text);
	});

	test('a <br> typed by the user survives the round trip', () => {
		const typed = 'Use <br> in HTML\nthen <br\\> and <br\\\\>';
		const stored = encodeTicketDescription(typed);
		assert.strictEqual(stored, 'Use <br\\> in HTML<br>then <br\\\\> and <br\\\\\\>');
		assert.strictEqual(decodeTicketDescription(stored), typed);
		// only the exact token is special
		for (const plain of ['<BR>', '<br/>', '<br />', '&lt;br&gt;', '<b>r</b>', '<br', 'br>']) {
			assert.strictEqual(encodeTicketDescription(plain), plain);
			assert.strictEqual(decodeTicketDescription(plain), plain);
		}
	});

	test('round trip over tricky strings (CRLF normalized to LF)', () => {
		const samples = ['', ' ', 'a', '\n', '\n\n', '<br>', '<br><br>', '<br>\n<br\\>', 'x\\<br>y', '<<br>>', '<br\\\\\\\\>', 'a\r\nb\rc', 'emoji \u{1F600}\n\u4e2d\u6587\uff1a1\uff09 2\uff09'];
		for (const s of samples) {
			assert.strictEqual(decodeTicketDescription(encodeTicketDescription(s)), s.replace(/\r\n?/g, '\n'), JSON.stringify(s));
			assert.ok(!/[\r\n]/.test(encodeTicketDescription(s)), JSON.stringify(s));
		}
	});

	test('empty, undefined, null and None', () => {
		assert.strictEqual(encodeTicketDescription(''), '');
		assert.strictEqual(encodeTicketDescription(undefined), '');
		assert.strictEqual(encodeTicketDescription(null), '');
		assert.strictEqual(decodeTicketDescription(''), '');
		assert.strictEqual(decodeTicketDescription(undefined), '');
		assert.strictEqual(decodeTicketDescription(null), '');
		assert.strictEqual(decodeTicketDescription('None'), 'None');
		assert.strictEqual(encodeTicketDescription('None'), 'None');
		assert.strictEqual(formatTicketDescriptionValue(''), 'None');
		assert.strictEqual(formatTicketDescriptionValue(undefined), 'None');
		assert.strictEqual(formatTicketDescriptionValue(null), 'None');
		assert.strictEqual(formatTicketDescriptionValue(' \n \n'), 'None');
	});

	test('formatTicketDescriptionValue trims the text and line ends', () => {
		assert.strictEqual(formatTicketDescriptionValue('  a  \r\nb\n\n'), 'a<br>b');
		assert.strictEqual(formatTicketDescriptionValue('a\n\nb'), 'a<br><br>b');
		assert.strictEqual(formatTicketDescriptionValue('old single line'), 'old single line');
	});

	test('one-line summary', () => {
		assert.strictEqual(ticketDescriptionOneLine('1. a\n 2. b \n\n3. c'), '1. a 2. b 3. c');
		assert.strictEqual(ticketDescriptionOneLine(undefined), '');
	});

	test('README read / replace keeps the file line structure', () => {
		assert.strictEqual(readTicketReadmeDescription(README), 'None');
		assert.strictEqual(readTicketReadmeDescription('# T\n- **Title**: x\n'), undefined);

		const r = replaceTicketReadmeDescription(README, 'One\nTwo <br> literal\nThree');
		assert.ok(r.found);
		assert.ok(r.content.includes('- **Description**: One<br>Two <br\\> literal<br>Three\n- **Parent Path**: .\n'));
		assert.strictEqual(r.content.split('\n').length, README.split('\n').length);
		assert.strictEqual(readTicketReadmeDescription(r.content), 'One\nTwo <br> literal\nThree');

		const cleared = replaceTicketReadmeDescription(r.content, '');
		assert.strictEqual(cleared.content, README);

		assert.deepStrictEqual(replaceTicketReadmeDescription('# T\n- **Title**: x\n', 'y'), { content: '# T\n- **Title**: x\n', found: false });
	});

	test('legacy raw continuation lines are read and folded back onto one line', () => {
		const broken = '# T\n\n- **Title**: Hello\n- **Description**: line 1\nline 2\n- **Parent Path**: .\n\n## Notes\nfree text\n';
		assert.strictEqual(readTicketReadmeDescription(broken), 'line 1\nline 2');
		const fixed = replaceTicketReadmeDescription(broken, readTicketReadmeDescription(broken)).content;
		assert.strictEqual(fixed, '# T\n\n- **Title**: Hello\n- **Description**: line 1<br>line 2\n- **Parent Path**: .\n\n## Notes\nfree text\n');
		// a blank line ends the value (later paragraphs are not part of it)
		assert.strictEqual(readTicketReadmeDescription('- **Description**: a\n\nparagraph\n'), 'a');
	});

	test('CRLF files keep CRLF', () => {
		const crlf = README.replace(/\n/g, '\r\n');
		const r = replaceTicketReadmeDescription(crlf, 'a\nb');
		assert.ok(r.content.includes('- **Description**: a<br>b\r\n- **Parent Path**: .\r\n'));
		assert.strictEqual(readTicketReadmeDescription(r.content), 'a\nb');
	});
});
