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
		// UI-176: milliseconds; a time zone is converted, so old (offset) and new (local) headings compare correctly
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28 05:33:26 -05:00'), Date.UTC(2026, 10, 28, 10, 33, 26));
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28 13:27'), new Date(2026, 10, 28, 13, 27).getTime());
		assert.strictEqual(worklogHeaderTimeKey('20261128 1327 - Workflow Execution'), new Date(2026, 10, 28, 13, 27).getTime());
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28 13:27:05 · Field changes'), new Date(2026, 10, 28, 13, 27, 5).getTime());
		assert.strictEqual(worklogHeaderTimeKey('2026-11-28'), new Date(2026, 10, 28).getTime());
		assert.strictEqual(worklogHeaderTimeKey('Template Preview'), undefined);
	});

	test('UI-176: newest first with old and new heading forms mixed in one log', () => {
		const local = (h: number, mi: number, s?: number) => {
			const d = new Date(2026, 11, 18, h, mi, s ?? 0);
			const p = (n: number) => String(n).padStart(2, '0');
			return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${s === undefined ? '' : `:${p(d.getSeconds())}`}`;
		};
		// the zoned heading is 17:50:00 local, written with the local offset of that moment
		const at = new Date(2026, 11, 18, 17, 50, 0);
		const off = -at.getTimezoneOffset();
		const zone = `${off >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}:${String(Math.abs(off) % 60).padStart(2, '0')}`;
		const entries = [
			{ header: '20261218 1745 - Workflow Execution', body: 'a' },
			{ header: `${local(17, 50, 0)} ${zone} · Field changes`, body: 'b' },
			{ header: `${local(17, 52)} Note`, body: 'c' },
			{ header: '2026-12-18T17:53:00', body: 'd' },
			{ header: `${local(17, 55, 16)} · Workflow Execution`, body: 'e' },
		];
		assert.strictEqual(detectWorklogOrder(entries.map(e => e.header)), 'oldestFirst');
		assert.deepStrictEqual(worklogEntriesNewestFirst(entries).map(e => e.body), ['e', 'd', 'c', 'b', 'a']);
		const keys = entries.map(e => worklogHeaderTimeKey(e.header)!);
		assert.deepStrictEqual([...keys].sort((x, y) => x - y), keys);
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
