/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { normalizeItemLines, normalizeItemLinesValue, normalizeWorklogRecordText } from '../../common/textItems.js';

suite('textItems: one list item per line in AI-written prose (CI-121)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('literal <br> tags (any case / form) become real line breaks', () => {
		assert.strictEqual(normalizeItemLines('Steps:<br>1. Open<br/>2. Save<BR />3. Reload'), 'Steps:\n1. Open\n2. Save\n3. Reload');
		assert.strictEqual(normalizeItemLines('a <br> b'), 'a\nb');
		assert.strictEqual(normalizeItemLines('a<Br>b'), 'a\nb');
	});

	test('<br> inside inline code and the escaped storage form <br\\> stay', () => {
		assert.strictEqual(normalizeItemLines('Use `<br>` for a break'), 'Use `<br>` for a break');
		assert.strictEqual(normalizeItemLines('keep <br\\> as is'), 'keep <br\\> as is');
	});

	test('an inline numbered list on one line is split, one item per line', () => {
		assert.strictEqual(normalizeItemLines('1. Open the page 2. Click Save 3. Reload'), '1. Open the page\n2. Click Save\n3. Reload');
		assert.strictEqual(normalizeItemLines('1) a 2) b'), '1) a\n2) b');
		assert.strictEqual(normalizeItemLines('(1) a (2) b (3) c'), '(1) a\n(2) b\n(3) c');
		assert.strictEqual(normalizeItemLines('1. a; 2. b; 3. c'), '1. a\n2. b\n3. c');
	});

	test('Chinese punctuation: （1）, 1、 and ；/。 separators', () => {
		assert.strictEqual(normalizeItemLines('（1）打开页面（2）点击保存（3）刷新'), '（1）打开页面\n（2）点击保存\n（3）刷新');
		assert.strictEqual(normalizeItemLines('1、打开页面；2、点击保存；3、刷新'), '1、打开页面\n2、点击保存\n3、刷新');
		assert.strictEqual(normalizeItemLines('1. 打开页面。2. 点击保存。'), '1. 打开页面。\n2. 点击保存。');
	});

	test('a list after a lead-in ending with a colon gets the lead-in on its own line', () => {
		assert.strictEqual(normalizeItemLines('需求如下：1. 打开页面 2. 点击保存'), '需求如下：\n1. 打开页面\n2. 点击保存');
		assert.strictEqual(normalizeItemLines('Do this: 1) fix a 2) fix b'), 'Do this:\n1) fix a\n2) fix b');
		assert.strictEqual(normalizeItemLines('Steps:<br>1. a 2. b'), 'Steps:\n1. a\n2. b');
	});

	test('numbers inside items, inline code and versions do not start an item', () => {
		assert.strictEqual(normalizeItemLines('1. Install v1.2 and 3 tools 2. Run `npm 3. x` now'), '1. Install v1.2 and 3 tools\n2. Run `npm 3. x` now');
	});

	test('negative: decimals, versions, single items, plain sentences are unchanged', () => {
		for (const text of [
			'It takes 1.5 hours',
			'Upgrade to v1.2 then 2.0',
			'1. Only one item',
			'Released 1. 2. 3.',
			'Price: 1. 2 dollars',
			'See section 1) above',
			'Call me at 10:30 tomorrow',
			'https://example.com/a/1.2/b?x=1. 2. 3',
			'1. a 2.'
		]) {
			assert.strictEqual(normalizeItemLines(text), text, text);
		}
	});

	test('negative: already multi-line text keeps its lines; code and JSON are untouched', () => {
		const multi = '1. a 2. b\nsecond line';
		assert.strictEqual(normalizeItemLines(multi), multi);
		assert.strictEqual(normalizeItemLines('x<br>y\n1. a 2. b'), 'x\ny\n1. a 2. b', 'only <br> converted');
		const fenced = 'Run:\n```sh\necho 1. a 2. b<br>\n```';
		assert.strictEqual(normalizeItemLines(fenced), fenced);
		const fencedOneLine = '```1. a 2. b<br>```';
		assert.strictEqual(normalizeItemLines(fencedOneLine), fencedOneLine);
		const json = '{"steps": "1. a 2. b<br>"}';
		assert.strictEqual(normalizeItemLines(json), json);
		assert.strictEqual(normalizeItemLines(''), '');
	});

	test('normalizeItemLinesValue reports the changed name; non-strings pass through', () => {
		const changed: string[] = [];
		assert.strictEqual(normalizeItemLinesValue('a<br>b', 'description', changed), 'a\nb');
		assert.strictEqual(normalizeItemLinesValue('plain', 'ticket_prompt', changed), 'plain');
		assert.strictEqual(normalizeItemLinesValue(42, 'n', changed), 42);
		assert.strictEqual(normalizeItemLinesValue(undefined, 'u', changed), undefined);
		assert.deepStrictEqual(changed, ['description']);
	});

	test('normalizeWorklogRecordText normalizes the four prose fields, keeps the rest', () => {
		const changed: string[] = [];
		const commit = { repo: 'r', commit_id: 'abc' };
		const rec = { user_request: 'r', update_summary: 's', update_details: '1. a 2. b', update_conclusion: 'ok<br>done', commit };
		const out = normalizeWorklogRecordText(rec, changed);
		assert.deepStrictEqual(out, { user_request: 'r', update_summary: 's', update_details: '1. a\n2. b', update_conclusion: 'ok\ndone', commit });
		assert.strictEqual(rec.update_details, '1. a 2. b', 'input not mutated');
		assert.deepStrictEqual(changed, ['worklog_record.update_details', 'worklog_record.update_conclusion']);
		assert.strictEqual(normalizeWorklogRecordText(undefined, changed), undefined);
		assert.deepStrictEqual(Object.keys(normalizeWorklogRecordText({ user_request: 'x' }, [])), ['user_request']);
	});
});
