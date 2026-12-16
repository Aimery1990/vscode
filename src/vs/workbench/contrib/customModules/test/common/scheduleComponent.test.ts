/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	decideScheduleCheck, describeMonthEndRule, describeSchedule, describeScheduleStatus, effectiveScheduleConfig, formatScheduleTime, IScheduleComponentConfig,
	LOCAL_SCHEDULE_CALENDAR, nextScheduleRun, normalizeScheduleTicketValue, parseScheduleStateFile, pickScheduleConfig, scheduleConfigProblems,
	scheduleCardsOfCanvas, scheduleOccurrencesBetween, scheduleOwnSettings, updateScheduleState, zonedScheduleCalendar
} from '../../common/scheduleComponent.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';

/** Every time below is America/New_York wall-clock time, whatever the machine's time zone is. */
const NY = zonedScheduleCalendar('America/New_York');
const at = (y: number, mo: number, d: number, h: number, mi = 0) => NY.at(y, mo, d, h, mi);
const iso = (t: number | undefined) => t === undefined ? undefined : new Date(t).toISOString();
const fmt = (t: number | undefined, now = at(2026, 12, 16, 12)) => t === undefined ? undefined : formatScheduleTime(t, now, NY);

const WEEKLY: IScheduleComponentConfig = { scheduleTimes: ['18:00', '09:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['thu', 'mon'] };

suite('Schedule component (CI-179)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('settings are normalized: times sorted HH:MM, weekdays in week order, month days ascending', () => {
		assert.deepStrictEqual(pickScheduleConfig({ scheduleTimes: ['18:00', '9:5', '09:05', 'x'], scheduleRepeat: 'Every week', scheduleWeekdays: ['Thursday', 'MON', 'xx'], scheduleMonthDays: [31, '1', '40'], schedulePaused: 'false' }), {
			scheduleTimes: ['09:05', '18:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['mon', 'thu'], scheduleMonthDays: ['1', '31'], schedulePaused: false
		});
		assert.deepStrictEqual(scheduleConfigProblems({ scheduleTimes: ['25:00'], scheduleRepeat: 'weekly' }).map(p => p.prop), ['scheduleTimes', 'scheduleTimes', 'scheduleWeekdays']);
		assert.deepStrictEqual(scheduleConfigProblems(WEEKLY), []);
		assert.deepStrictEqual(scheduleConfigProblems({ scheduleTimes: ['09:00'], scheduleRepeat: 'once' }).map(p => p.message), ['Only once: pick the date (YYYY-MM-DD).']);
	});

	test('plain sentences', () => {
		assert.strictEqual(describeSchedule(WEEKLY), 'Every Mon and Thu at 09:00 and 18:00');
		assert.strictEqual(describeSchedule({ scheduleTimes: ['09:00'] }), 'Every day at 09:00');
		assert.strictEqual(describeSchedule({ scheduleTimes: ['08:30'], scheduleRepeat: 'weekly', scheduleWeekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] }), 'Every weekday (Mon to Fri) at 08:30');
		assert.strictEqual(describeSchedule({ scheduleTimes: ['08:30', '12:00', '17:15'], scheduleRepeat: 'monthly', scheduleMonthDays: ['1', '15', '31'] }), 'Every month on the 1st, 15th and 31st at 08:30, 12:00 and 17:15');
		assert.strictEqual(describeSchedule({ scheduleTimes: ['09:00'], scheduleRepeat: 'once', scheduleDate: '2026-12-22' }), 'Once on Tue 12/22/2026 at 09:00');
		assert.strictEqual(describeSchedule({ scheduleRepeat: 'daily' }), 'Not set up yet: Add at least one time, e.g. ["09:00"].');
		assert.strictEqual(describeMonthEndRule({ scheduleTimes: ['09:00'], scheduleRepeat: 'monthly', scheduleMonthDays: ['30', '31'] }), 'A month without the 30th and 31st runs on its last day instead.');
		assert.strictEqual(describeMonthEndRule({ scheduleTimes: ['09:00'], scheduleRepeat: 'monthly', scheduleMonthDays: ['15'] }), undefined);
	});

	test('daily: next run today when the time is still ahead, else tomorrow', () => {
		const c: IScheduleComponentConfig = { scheduleTimes: ['09:00'], scheduleRepeat: 'daily' };
		assert.strictEqual(fmt(nextScheduleRun(c, at(2026, 12, 16, 8, 59), NY)), 'Wed 12/16 09:00');
		assert.strictEqual(fmt(nextScheduleRun(c, at(2026, 12, 16, 9, 0), NY)), 'Thu 12/17 09:00');
	});

	test('weekly with several days and several times', () => {
		// Wed 12/16 noon -> Thu 09:00, Thu 18:00, Mon 09:00, Mon 18:00, Thu 09:00
		const runs = scheduleOccurrencesBetween(WEEKLY, at(2026, 12, 16, 12), at(2026, 12, 24, 23), NY).map(t => fmt(t));
		assert.deepStrictEqual(runs, ['Thu 12/17 09:00', 'Thu 12/17 18:00', 'Mon 12/21 09:00', 'Mon 12/21 18:00', 'Thu 12/24 09:00', 'Thu 12/24 18:00']);
		assert.strictEqual(fmt(nextScheduleRun(WEEKLY, at(2026, 12, 17, 9, 0), NY)), 'Thu 12/17 18:00');
		assert.strictEqual(fmt(nextScheduleRun(WEEKLY, at(2026, 12, 17, 18, 0), NY)), 'Mon 12/21 09:00');
	});

	test('monthly: day 31 runs on the last day of shorter months, once; 30 and 31 together run once in a 30-day month', () => {
		const c: IScheduleComponentConfig = { scheduleTimes: ['09:00'], scheduleRepeat: 'monthly', scheduleMonthDays: ['31'] };
		const runs = scheduleOccurrencesBetween(c, at(2027, 1, 1, 0), at(2027, 6, 30, 23), NY).map(t => fmt(t, at(2027, 1, 1, 0)));
		assert.deepStrictEqual(runs, ['Sun 1/31 09:00', 'Sun 2/28 09:00', 'Wed 3/31 09:00', 'Fri 4/30 09:00', 'Mon 5/31 09:00', 'Wed 6/30 09:00']);
		const both: IScheduleComponentConfig = { scheduleTimes: ['09:00'], scheduleRepeat: 'monthly', scheduleMonthDays: ['30', '31'] };
		assert.deepStrictEqual(scheduleOccurrencesBetween(both, at(2027, 4, 1, 0), at(2027, 4, 30, 23), NY).map(t => fmt(t, at(2027, 1, 1, 0))), ['Fri 4/30 09:00']);
		// leap year February
		assert.strictEqual(fmt(nextScheduleRun(c, at(2028, 2, 1, 0), NY), at(2028, 1, 1, 0)), 'Tue 2/29 09:00');
		const first: IScheduleComponentConfig = { scheduleTimes: ['08:00'], scheduleRepeat: 'monthly', scheduleMonthDays: ['1', '15'] };
		assert.strictEqual(fmt(nextScheduleRun(first, at(2026, 12, 16, 12), NY)), 'Fri 1/1/2027 08:00');
	});

	test('once: runs on its date only; afterwards no next run', () => {
		const c: IScheduleComponentConfig = { scheduleTimes: ['09:00', '17:30'], scheduleRepeat: 'once', scheduleDate: '2026-12-22' };
		assert.strictEqual(fmt(nextScheduleRun(c, at(2026, 12, 16, 12), NY)), 'Tue 12/22 09:00');
		assert.strictEqual(fmt(nextScheduleRun(c, at(2026, 12, 22, 9, 0), NY)), 'Tue 12/22 17:30');
		assert.strictEqual(nextScheduleRun(c, at(2026, 12, 22, 17, 30), NY), undefined);
		assert.strictEqual(scheduleOccurrencesBetween(c, at(2026, 12, 1, 0), at(2027, 1, 31, 0), NY).length, 2);
	});

	test('paused: no runs, no next run', () => {
		const c: IScheduleComponentConfig = { ...WEEKLY, schedulePaused: true };
		assert.strictEqual(nextScheduleRun(c, at(2026, 12, 16, 12), NY), undefined);
		assert.deepStrictEqual(scheduleOccurrencesBetween(c, at(2026, 12, 16, 12), at(2026, 12, 31, 12), NY), []);
		assert.deepStrictEqual(decideScheduleCheck({ config: c, lastCheckAt: at(2026, 12, 17, 8, 59), now: at(2026, 12, 17, 9, 0), running: false, calendar: NY }), {});
		assert.strictEqual(describeScheduleStatus(c, undefined, at(2026, 12, 16, 12), NY)[0].text, 'None: the schedule is off. Turn it on to run again.');
	});

	test('DST in America/New_York: 09:00 stays 09:00 local; 02:30 on the spring-forward day runs at 03:30; 01:30 on the fall-back day runs once', () => {
		const nine: IScheduleComponentConfig = { scheduleTimes: ['09:00'] };
		const spring = scheduleOccurrencesBetween(nine, at(2027, 3, 13, 0), at(2027, 3, 14, 23), NY);
		assert.deepStrictEqual(spring.map(iso), ['2027-03-13T14:00:00.000Z', '2027-03-14T13:00:00.000Z']);
		assert.strictEqual(spring[1] - spring[0], 23 * 3600000);
		const twoThirty: IScheduleComponentConfig = { scheduleTimes: ['02:30'] };
		const gap = scheduleOccurrencesBetween(twoThirty, at(2027, 3, 13, 12), at(2027, 3, 14, 12), NY);
		assert.deepStrictEqual(gap.map(iso), ['2027-03-14T07:30:00.000Z']);
		assert.strictEqual(fmt(gap[0], at(2027, 1, 1, 0)), 'Sun 3/14 03:30');
		const oneThirty: IScheduleComponentConfig = { scheduleTimes: ['01:30'] };
		const fall = scheduleOccurrencesBetween(oneThirty, at(2026, 10, 31, 12), at(2026, 11, 1, 12), NY);
		assert.deepStrictEqual(fall.map(iso), ['2026-11-01T05:30:00.000Z']);
		const fallNine = scheduleOccurrencesBetween(nine, at(2026, 10, 31, 0), at(2026, 11, 1, 23), NY);
		assert.deepStrictEqual(fallNine.map(iso), ['2026-10-31T13:00:00.000Z', '2026-11-01T14:00:00.000Z']);
		// the next run across the change
		assert.strictEqual(iso(nextScheduleRun(nine, at(2026, 10, 31, 9, 0), NY)), '2026-11-01T14:00:00.000Z');
	});

	test('the local calendar agrees with the named zone when this machine is in America/New_York', () => {
		if (Intl.DateTimeFormat().resolvedOptions().timeZone !== 'America/New_York') {
			return;
		}
		for (const [y, mo, d, h, mi] of [[2026, 12, 16, 9, 0], [2027, 3, 14, 2, 30], [2026, 11, 1, 1, 30], [2027, 3, 14, 9, 0]] as const) {
			assert.strictEqual(LOCAL_SCHEDULE_CALENDAR.at(y, mo, d, h, mi), NY.at(y, mo, d, h, mi), `${y}-${mo}-${d} ${h}:${mi}`);
		}
	});

	test('a check starts the run for a time that just came; the same time never starts twice', () => {
		const now = at(2026, 12, 17, 9, 0) + 20000;
		const d = decideScheduleCheck({ config: WEEKLY, lastCheckAt: now - 15000 - 10000, now, running: false, calendar: NY });
		assert.deepStrictEqual({ start: fmt(d.startFor), missed: d.missed, skipped: d.skipped }, { start: 'Thu 12/17 09:00', missed: undefined, skipped: undefined });
		assert.deepStrictEqual(decideScheduleCheck({ config: WEEKLY, lastCheckAt: now - 60000, now, running: false, lastRunFor: d.startFor, calendar: NY }), {});
		// nothing due between two checks
		assert.deepStrictEqual(decideScheduleCheck({ config: WEEKLY, lastCheckAt: now, now: now + 15000, running: false, calendar: NY }), {});
	});

	test('missed: times that passed while the app was closed are reported, not started (only the latest)', () => {
		// closed Wed 12/16 20:00 .. opened Mon 12/21 10:30: Thu 09:00, Thu 18:00, Mon 09:00 passed
		const d = decideScheduleCheck({ config: WEEKLY, lastCheckAt: at(2026, 12, 16, 20), now: at(2026, 12, 21, 10, 30), running: false, calendar: NY });
		assert.deepStrictEqual({ start: d.startFor, missed: fmt(d.missed) }, { start: undefined, missed: 'Mon 12/21 09:00' });
		// asleep through 09:00, the app notices at 09:01:30 (within the grace period): it still starts
		const late = decideScheduleCheck({ config: WEEKLY, lastCheckAt: at(2026, 12, 21, 8, 0), now: at(2026, 12, 21, 9, 1) + 30000, running: false, calendar: NY });
		assert.strictEqual(fmt(late.startFor), 'Mon 12/21 09:00');
		// ... but 3 minutes late is missed
		const tooLate = decideScheduleCheck({ config: WEEKLY, lastCheckAt: at(2026, 12, 21, 8, 0), now: at(2026, 12, 21, 9, 3), running: false, calendar: NY });
		assert.deepStrictEqual({ start: tooLate.startFor, missed: fmt(tooLate.missed) }, { start: undefined, missed: 'Mon 12/21 09:00' });
	});

	test('still running at the next time: that time is skipped', () => {
		const now = at(2026, 12, 17, 18, 0) + 5000;
		const d = decideScheduleCheck({ config: WEEKLY, lastCheckAt: now - 15000, now, running: true, calendar: NY });
		assert.deepStrictEqual({ start: d.startFor, skipped: fmt(d.skipped) }, { start: undefined, skipped: 'Thu 12/17 18:00' });
	});

	test('the card status: next run, last run, missed and skipped in plain words', () => {
		const now = at(2026, 12, 21, 10, 30);
		const state = updateScheduleState(parseScheduleStateFile(undefined), 'schedule_1', { lastRunFor: iso(at(2026, 12, 17, 9)), lastRunAt: iso(at(2026, 12, 17, 9) + 3000), lastMissed: iso(at(2026, 12, 21, 9)), lastSkipped: iso(at(2026, 12, 17, 9) - 1) });
		const lines = describeScheduleStatus(WEEKLY, state.cards.schedule_1, now, NY);
		assert.deepStrictEqual(lines.map(l => `${l.label}: ${l.text}`), [
			'Next run: Mon 12/21 18:00',
			'Last run: Thu 12/17 09:00, started by this schedule',
			'Missed: Mon 12/21 09:00 (AnyAgent was closed or the computer was asleep; missed runs are not made up)'
		]);
		const none = describeScheduleStatus(WEEKLY, undefined, now, NY);
		assert.deepStrictEqual(none.map(l => l.label), ['Next run', 'Last run']);
		assert.strictEqual(none[1].text, 'Not started by this schedule yet.');
		const round = parseScheduleStateFile(JSON.stringify(state));
		assert.deepStrictEqual(round, state);
		assert.deepStrictEqual(updateScheduleState(round, 'schedule_1', { lastMissed: undefined }).cards.schedule_1.lastMissed, undefined);
	});

	test('ticket value: only what differs from the template is kept; it wins over the template', () => {
		const template: IScheduleComponentConfig = { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', schedulePaused: false };
		const own = scheduleOwnSettings(template, { ...template, schedulePaused: true });
		assert.deepStrictEqual(own, { schedulePaused: true });
		const stored = normalizeScheduleTicketValue(JSON.stringify(own));
		assert.deepStrictEqual(effectiveScheduleConfig(template, stored), { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', schedulePaused: true });
		assert.strictEqual(normalizeScheduleTicketValue('plain text'), undefined);
	});

	test('the AI config is validated with plain messages', () => {
		assert.deepStrictEqual(validateComponentConfig('schedule', { scheduleTimes: ['09:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['mon', 'thu'] }), []);
		const errors = validateComponentConfig('schedule', { scheduleTimes: ['9am'], scheduleRepeat: 'weekly', scheduleWeekdays: [] });
		assert.ok(errors.some(e => e.prop === 'scheduleTimes' && /not a time of day/.test(e.message)), JSON.stringify(errors));
		assert.ok(errors.some(e => e.prop === 'scheduleWeekdays'), JSON.stringify(errors));
		assert.ok(validateComponentConfig('schedule', { scheduleTimes: ['09:00'], scheduleRepeat: 'hourly' }).some(e => e.code === 'enum'));
	});
	test('the enabled Schedule cards of a workflow canvas (disabled nodes, steps and cards are left out)', () => {
		const sched = (id: string, extra: object = {}) => ({ id: `s_${id}`, type: 'component', component: { id, type: 'schedule', label: id, scheduleTimes: ['09:00'], ...extra } });
		const canvas = {
			nodes: [
				{ id: 'start', type: 'circle' },
				{ id: 'n1', pipeline: [sched('a'), { id: 'p', type: 'component', component: { id: 'py', type: 'python' } }, sched('b', { disabled: true })] },
				{ id: 'n2', disabled: true, pipeline: [sched('c')] },
				{ id: 'n3', pipeline: [{ ...sched('d'), disabled: true }, sched('e')] }
			]
		};
		assert.deepStrictEqual(scheduleCardsOfCanvas(canvas).map(c => `${c.nodeId}/${c.card.id}`), ['n1/a', 'n3/e']);
		assert.deepStrictEqual(scheduleCardsOfCanvas(undefined), []);
	});
});
