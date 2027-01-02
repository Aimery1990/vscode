/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ILastInstallationReport, InstallationReports } from '../../common/installation.js';

suite('AnyAgent installation report (CI-360)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const HOUR = 60 * 60 * 1000;

	function setup(last?: ILastInstallationReport) {
		const s = { now: 1_000 * HOUR, last, reports: undefined as unknown as InstallationReports };
		s.reports = new InstallationReports(() => s.last, value => { s.last = value; }, () => s.now);
		return s;
	}

	test('nobody signed in: nothing is sent', () => {
		assert.strictEqual(setup().reports.begin([], undefined), undefined);
	});

	test('at most once a day, also after a restart, and only one window sends', () => {
		const s = setup();
		assert.deepStrictEqual([s.reports.begin(['a'], 'a'), s.reports.begin(['a'], 'a'), s.reports.begin(['a'], undefined)], ['a', undefined, undefined]);
		s.reports.end('a', true);
		s.now += 23 * HOUR;
		assert.strictEqual(s.reports.begin(['a'], undefined), undefined);
		// signing out and in again on the same day sends nothing either
		assert.strictEqual(s.reports.begin(['a'], 'a'), undefined);
		const restarted = setup(s.last);
		restarted.now = s.now;
		assert.strictEqual(restarted.reports.begin(['a'], undefined), undefined);
		restarted.now += HOUR;
		assert.strictEqual(restarted.reports.begin(['a'], undefined), 'a');
	});

	test('a report that did not arrive is tried again about an hour later, or at the next sign-in', () => {
		const s = setup();
		s.reports.begin(['a'], undefined);
		s.reports.end('a', false);
		assert.strictEqual(s.reports.begin(['a'], undefined), undefined);
		s.now += HOUR;
		assert.strictEqual(s.reports.begin(['a'], undefined), 'a');
		s.reports.end('a', false);
		assert.strictEqual(s.reports.begin(['a'], 'a'), 'a');
		// the window that sent it was closed before the answer: another one takes over
		const closed = setup();
		closed.reports.begin(['a'], undefined);
		closed.now += 3 * 60 * 1000;
		assert.strictEqual(closed.reports.begin(['a'], undefined), 'a');
	});

	test('another user: reported at once; with two accounts signed in it stays with the last one reported', () => {
		const s = setup({ account: 'a', at: 1_000 * HOUR });
		assert.strictEqual(s.reports.begin(['b'], 'b'), 'b');
		s.reports.end('b', true);
		assert.strictEqual(s.reports.begin(['a', 'b'], undefined), undefined);
		s.now += 25 * HOUR;
		assert.strictEqual(s.reports.begin(['a', 'b'], undefined), 'b');
		s.reports.end('b', true);
		assert.strictEqual(s.reports.begin(['a', 'b'], 'a'), 'a');
		s.reports.end('a', true);
		// b is not signed in any more, then a neither
		assert.strictEqual(s.reports.begin(['c'], undefined), 'c');
	});

	test('a clock that was set back does not stop the reports', () => {
		const s = setup({ account: 'a', at: 2_000 * HOUR });
		assert.strictEqual(s.reports.begin(['a'], undefined), 'a');
	});
});
