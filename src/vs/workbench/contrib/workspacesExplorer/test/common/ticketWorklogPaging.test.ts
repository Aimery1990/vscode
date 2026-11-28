/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { clampWorklogShownCount, detectWorklogOrder, nextWorklogShownCount, parseWorklogEntries, WORKLOG_INITIAL_COUNT, WORKLOG_PAGE_STEP, worklogEntriesNewestFirst, worklogHeaderTimeKey, worklogShowOlderLabel, worklogWindow } from '../../common/ticketWorklogPaging.js';

suite('ticketWorklogPaging (UI-41)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parseWorklogEntries keeps file order and skips title / Overview / Metadata', () => {
		const md = [
			'# Work Log - ANYAG-0209',
			'',
			'## Overview',
			'',
			'- ticket info',
			'',
			'## 2026-11-28 05:33:26 -05:00',
			'',
			'first body',
			'',
			'## Metadata',
			'x',
			'## 2026-11-28 13:04:06 -05:00 · Field changes',
			'second body',
			'line 2',
		].join('\n');
		assert.deepStrictEqual(parseWorklogEntries(md), [
			{ header: '2026-11-28 05:33:26 -05:00', body: 'first body' },
			{ header: '2026-11-28 13:04:06 -05:00 · Field changes', body: 'second body\nline 2' },
		]);
		assert.deepStrictEqual(parseWorklogEntries('# Work Log\n'), []);
		assert.deepStrictEqual(parseWorklogEntries(''), []);
		assert.deepStrictEqual(parseWorklogEntries('## 2026-01-01 10:00\n\nonly'), [{ header: '2026-01-01 10:00', body: 'only' }]);
	});

	test('worklogHeaderTimeKey reads the heading formats in use', () => {
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28 05:33:26 -05:00'), 20261128053326);
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28 13:27'), 20261128132700);
		assert.strictEqual(worklogHeaderTimeKey('20261128 1327 - Workflow Execution'), 20261128132700);
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28'), 20261128000000);
		assert.strictEqual(worklogHeaderTimeKey('Template Preview'), undefined);
	});

	test('detectWorklogOrder: appended logs are oldest first, prepended ones newest first, unknown = oldest first', () => {
		assert.strictEqual(detectWorklogOrder(['2026-11-28 05:33:26', 'note', '2026-11-28 14:31:23 · Field changes']), 'oldestFirst');
		assert.strictEqual(detectWorklogOrder(['2026-11-28 14:31', '2026-11-27 09:00']), 'newestFirst');
		assert.strictEqual(detectWorklogOrder(['a', 'b']), 'oldestFirst');
		assert.strictEqual(detectWorklogOrder(['2026-11-28 14:31', '2026-11-28 14:31']), 'oldestFirst');
		assert.strictEqual(detectWorklogOrder([]), 'oldestFirst');
	});

	test('worklogEntriesNewestFirst reverses an oldest-first log and keeps a newest-first one', () => {
		const asc = [{ header: '2026-11-27 09:00', body: 'a' }, { header: 'note', body: 'b' }, { header: '2026-11-28 14:31', body: 'c' }];
		assert.deepStrictEqual(worklogEntriesNewestFirst(asc).map(e => e.body), ['c', 'b', 'a']);
		assert.deepStrictEqual(asc.map(e => e.body), ['a', 'b', 'c'], 'input untouched');
		const desc = [{ header: '2026-11-28 14:31', body: 'x' }, { header: '2026-11-27 09:00', body: 'y' }];
		assert.deepStrictEqual(worklogEntriesNewestFirst(desc).map(e => e.body), ['x', 'y']);
		assert.deepStrictEqual(worklogEntriesNewestFirst([]), []);
	});

	test('worklogWindow shows the newest entries at the right end', () => {
		assert.strictEqual(WORKLOG_INITIAL_COUNT, 5);
		assert.deepStrictEqual(worklogWindow(23, undefined, 'oldestFirst'), { start: 18, end: 23, hiddenCount: 18 });
		assert.deepStrictEqual(worklogWindow(23, undefined, 'newestFirst'), { start: 0, end: 5, hiddenCount: 18 });
		assert.deepStrictEqual(worklogWindow(23, 15, 'oldestFirst'), { start: 8, end: 23, hiddenCount: 8 });
		assert.deepStrictEqual(worklogWindow(3, undefined, 'oldestFirst'), { start: 0, end: 3, hiddenCount: 0 });
		assert.deepStrictEqual(worklogWindow(0, undefined, 'newestFirst'), { start: 0, end: 0, hiddenCount: 0 });
		// a stored count larger than the (shrunk) log is clamped
		assert.deepStrictEqual(worklogWindow(7, 25, 'newestFirst'), { start: 0, end: 7, hiddenCount: 0 });
	});

	test('paging steps by 10 up to the total; clamp keeps at least the initial count', () => {
		assert.strictEqual(WORKLOG_PAGE_STEP, 10);
		assert.strictEqual(nextWorklogShownCount(5, 23), 15);
		assert.strictEqual(nextWorklogShownCount(15, 23), 23);
		assert.strictEqual(nextWorklogShownCount(23, 23), 23);
		assert.strictEqual(clampWorklogShownCount(1, 23), 5);
		assert.strictEqual(clampWorklogShownCount(Number.NaN, 23), 5);
		assert.strictEqual(clampWorklogShownCount(undefined, 2), 2);
	});

	test('worklogShowOlderLabel', () => {
		assert.strictEqual(worklogShowOlderLabel(18), 'Show 10 older entries (18 more)');
		assert.strictEqual(worklogShowOlderLabel(3), 'Show 3 older entries (3 more)');
		assert.strictEqual(worklogShowOlderLabel(1), 'Show 1 older entry (1 more)');
	});
});
