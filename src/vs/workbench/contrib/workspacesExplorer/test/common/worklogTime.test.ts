/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { formatWorklogHeadingForDisplay, formatWorklogTime, parseWorklogHeadingTime, worklogHeading } from '../../common/worklogTime.js';

const p = (n: number) => String(n).padStart(2, '0');
/** The local `YYYY-MM-DD HH:mm[:ss]` of a moment (what the page must show for a zoned heading). */
function localText(d: Date, seconds = true): string {
	const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
	return seconds ? `${base}:${p(d.getSeconds())}` : base;
}

suite('worklogTime (UI-176)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('formatWorklogTime: local, 24 hours, seconds, no time zone', () => {
		assert.strictEqual(formatWorklogTime(new Date(2026, 11, 18, 17, 55, 16)), '2026-12-18 17:55:16');
		assert.strictEqual(formatWorklogTime(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02 03:04:05');
		assert.strictEqual(formatWorklogTime(new Date(2026, 0, 2, 23, 0, 0)), '2026-01-02 23:00:00');
	});

	test('worklogHeading: time, " · ", title', () => {
		const d = new Date(2026, 11, 18, 17, 55, 16);
		assert.strictEqual(worklogHeading(d, 'Workflow Execution'), '2026-12-18 17:55:16 · Workflow Execution');
		assert.strictEqual(worklogHeading(d, '  Field\nchanges '), '2026-12-18 17:55:16 · Field changes');
		assert.strictEqual(worklogHeading(d, ''), '2026-12-18 17:55:16');
	});

	test('old heading forms without a time zone are shown in the one format, seconds never invented', () => {
		assert.strictEqual(formatWorklogHeadingForDisplay('20261218 1755 - Workflow Execution'), '2026-12-18 17:55 · Workflow Execution');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 17:55 AI Execution Log'), '2026-12-18 17:55 · AI Execution Log');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 17:55'), '2026-12-18 17:55');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 17:55:16 · Field changes'), '2026-12-18 17:55:16 · Field changes');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18T17:55:16 - Note'), '2026-12-18 17:55:16 · Note');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18T17:55:16.123 | Note'), '2026-12-18 17:55:16 · Note');
		assert.strictEqual(formatWorklogHeadingForDisplay('20261218_175516 Run'), '2026-12-18 17:55:16 · Run');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 · Planning'), '2026-12-18 · Planning');
	});

	test('a time zone is converted to local time', () => {
		const utc = new Date(Date.UTC(2026, 11, 18, 22, 55, 16));
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 17:55:16 -05:00 · Field changes'), `${localText(utc)} · Field changes`);
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18T22:55:16.000Z'), localText(utc));
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-19 06:55:16 +0800 - Sync'), `${localText(utc)} · Sync`);
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 22:55:16 UTC'), localText(utc));
		// no seconds in, none out (also when converted)
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 17:55 -05:00 X'), `${localText(new Date(Date.UTC(2026, 11, 18, 22, 55)), false)} · X`);
		// the local offset of that moment round trips to the same wall clock time
		const at = new Date(2026, 11, 18, 17, 55, 16);
		const off = -at.getTimezoneOffset();
		const zone = `${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
		assert.strictEqual(formatWorklogHeadingForDisplay(`2026-12-18 17:55:16 ${zone} · Field changes`), '2026-12-18 17:55:16 · Field changes');
	});

	test('headings that do not start with a valid date stay as they are', () => {
		assert.strictEqual(formatWorklogHeadingForDisplay('Template Preview'), 'Template Preview');
		assert.strictEqual(formatWorklogHeadingForDisplay('  entry 1 '), 'entry 1');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-13-01 10:00 X'), '2026-13-01 10:00 X');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-02-31 10:00 X'), '2026-02-31 10:00 X');
		assert.strictEqual(formatWorklogHeadingForDisplay('2026 goals'), '2026 goals');
		// a minus followed by a space is title text, not a time zone
		assert.strictEqual(formatWorklogHeadingForDisplay('2026-12-18 17:55 - 1234 rows'), '2026-12-18 17:55 · 1234 rows');
	});

	test('parseWorklogHeadingTime tells what the heading had', () => {
		const a = parseWorklogHeadingTime('20261218 1755 - Workflow Execution')!;
		assert.deepStrictEqual([a.hasTime, a.hasSeconds, a.title, a.date.getTime()], [true, false, 'Workflow Execution', new Date(2026, 11, 18, 17, 55).getTime()]);
		const b = parseWorklogHeadingTime('2026-12-18')!;
		assert.deepStrictEqual([b.hasTime, b.hasSeconds, b.title], [false, false, '']);
		assert.strictEqual(parseWorklogHeadingTime(''), undefined);
	});
});
