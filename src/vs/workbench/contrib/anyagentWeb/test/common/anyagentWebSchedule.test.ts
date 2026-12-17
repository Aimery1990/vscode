/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseScheduleStateFile, zonedScheduleCalendar } from '../../../customModules/common/scheduleComponent.js';
import { parseTicketMdValues } from '../../../workspacesExplorer/common/ticketCustomValues.js';
import { NOT_ALLOWED_FROM_WEB, planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import {
	checkWebScheduleSettings, findScheduleField, scheduleCardsForWeb, scheduleValueForTicket, scheduleValueKey, setTicketMdCustomValue, WEB_SCHEDULE_MAX_TIMES, webScheduleRefusal
} from '../../common/anyagentWebSchedule.js';

const NY = zonedScheduleCalendar('America/New_York');
const FIELD = { id: 'schedule_1', label: 'Schedule 1', type: 'schedule', scheduleTimes: ['09:00'], scheduleRepeat: 'daily', scheduleWeekdays: [], scheduleMonthDays: [], schedulePaused: false };
const ok = (settings: unknown) => planAnyAgentWebRequest('schedule.set', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'schedule_1', settings });

suite('AnyAgent Web: Schedule cards (UI-168)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('schedule.get needs the workspace and the ticket; other parameters are dropped', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('schedule.get', { workspace_id: 'W-0000', ticket_id: 'W-0001', updates: { '/Status': 'Done' } }), { kind: 'scheduleGet', workspaceId: 'W-0000', ticketId: 'W-0001' });
		assert.strictEqual(planAnyAgentWebRequest('schedule.get', { ticket_id: 'W-0001' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('schedule.get', { workspace_id: 'W-0000' }).kind, 'error');
		for (const m of ['schedule.delete', 'schedule.run', 'SCHEDULE.SET', 'schedule', 'setSchedule']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, {}), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('schedule.set takes the six settings, checked and complete', () => {
		assert.deepStrictEqual(ok({ scheduleTimes: ['18:00', '9:05', '18:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['thu', 'mon'], scheduleMonthDays: [], schedulePaused: false }), {
			kind: 'scheduleSet', workspaceId: 'W-0000', ticketId: 'W-0001', cardId: 'schedule_1',
			config: { scheduleTimes: ['09:05', '18:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['mon', 'thu'], scheduleMonthDays: [], schedulePaused: false }
		});
		const monthly = ok({ scheduleTimes: ['07:30'], scheduleRepeat: 'monthly', scheduleMonthDays: ['31', 1, '15'], schedulePaused: true });
		assert.strictEqual(monthly.kind, 'scheduleSet');
		assert.deepStrictEqual(monthly.kind === 'scheduleSet' && monthly.config, { scheduleTimes: ['07:30'], scheduleRepeat: 'monthly', scheduleWeekdays: [], scheduleMonthDays: ['1', '15', '31'], schedulePaused: true });
		const once = ok({ scheduleTimes: ['10:00'], scheduleRepeat: 'once', scheduleDate: '2026-12-22' });
		assert.deepStrictEqual(once.kind === 'scheduleSet' && once.config.scheduleDate, '2026-12-22');
	});

	test('schedule.set refuses anything that is not a Schedule setting, wrong kinds and what the desktop card refuses', () => {
		const refused: [string, unknown, RegExp][] = [
			['no settings', undefined, /must be an object/],
			['a list', [], /must be an object/],
			['another field', { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', Status: 'Done' }, /Not allowed: "Status"/],
			['a prototype key', JSON.parse('{"scheduleTimes":["09:00"],"scheduleRepeat":"daily","__proto__":{"x":1}}'), /Not allowed: "__proto__"/],
			['no times', { scheduleTimes: [], scheduleRepeat: 'daily' }, /Add at least one time/],
			['times as text', { scheduleTimes: '09:00', scheduleRepeat: 'daily' }, /must be a list of times/],
			['a bad time', { scheduleTimes: ['25:00'], scheduleRepeat: 'daily' }, /"25:00" is not a time of day/],
			['a number as time', { scheduleTimes: [900], scheduleRepeat: 'daily' }, /must be a list of times/],
			['too many times', { scheduleTimes: Array.from({ length: WEB_SCHEDULE_MAX_TIMES + 1 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`), scheduleRepeat: 'daily' }, /at most 48 times/],
			['no repeat', { scheduleTimes: ['09:00'] }, /must be once, daily, weekly or monthly/],
			['a loose repeat word', { scheduleTimes: ['09:00'], scheduleRepeat: 'every day' }, /must be once, daily, weekly or monthly/],
			['weekly without a day', { scheduleTimes: ['09:00'], scheduleRepeat: 'weekly', scheduleWeekdays: [] }, /pick at least one day/],
			['a bad weekday', { scheduleTimes: ['09:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['someday'] }, /list of days: mon/],
			['monthly without a day', { scheduleTimes: ['09:00'], scheduleRepeat: 'monthly', scheduleMonthDays: [] }, /pick at least one day of the month/],
			['day 32', { scheduleTimes: ['09:00'], scheduleRepeat: 'monthly', scheduleMonthDays: ['32'] }, /"1" to "31"/],
			['once without a date', { scheduleTimes: ['09:00'], scheduleRepeat: 'once' }, /pick the date/],
			['a date that does not exist', { scheduleTimes: ['09:00'], scheduleRepeat: 'once', scheduleDate: '2026-02-30' }, /pick the date/],
			['paused as text', { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', schedulePaused: 'yes' }, /true or false/]
		];
		for (const [name, settings, why] of refused) {
			const plan = ok(settings);
			assert.strictEqual(plan.kind, 'error', name);
			assert.match(plan.kind === 'error' ? plan.error : '', /^The schedule was not saved: /, name);
			assert.match(plan.kind === 'error' ? plan.error : '', why, name);
		}
		assert.strictEqual(planAnyAgentWebRequest('schedule.set', { workspace_id: 'W-0000', ticket_id: 'W-0001', settings: { scheduleTimes: ['09:00'], scheduleRepeat: 'daily' } }).kind, 'error', 'card_id is needed');
		assert.strictEqual(checkWebScheduleSettings({ scheduleTimes: ['09:00'], scheduleRepeat: 'daily' }).ok, true);
	});

	test('the cards for the web: the ticket\'s own settings win, the sentence and the next run use the computer\'s clock', () => {
		const now = Date.parse('2026-12-16T15:00:00Z'); // Wed 10:00 in New York
		const values = { 'Schedule 1': JSON.stringify({ scheduleTimes: ['18:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['fri'] }) };
		const state = parseScheduleStateFile(JSON.stringify({ version: 1, cards: { schedule_1: { lastRunFor: '2026-12-15T14:00:00Z', lastRunAt: '2026-12-15T14:00:01Z' } } }));
		const cards = scheduleCardsForWeb([{ id: 'title', type: 'text' }, FIELD, { id: 'other', label: 'Python', type: 'python' }], values, state, now, t => t, NY);
		assert.strictEqual(cards.length, 1);
		const c = cards[0];
		assert.strictEqual(c.card_id, 'schedule_1');
		assert.strictEqual(c.label, 'Schedule 1');
		assert.strictEqual(c.has_own_settings, true);
		assert.deepStrictEqual(c.config, { scheduleTimes: ['18:00'], scheduleRepeat: 'weekly', scheduleWeekdays: ['fri'], scheduleMonthDays: [], schedulePaused: false });
		assert.deepStrictEqual(c.template_config, { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', scheduleWeekdays: [], scheduleMonthDays: [], schedulePaused: false });
		assert.strictEqual(c.summary, 'Every Fri at 18:00');
		assert.deepStrictEqual(c.problems, []);
		assert.deepStrictEqual(c.status.map(l => `${l.label}: ${l.text}`), ['Next run: Fri 12/18 18:00', 'Last run: Tue 12/15 09:00, started by this schedule']);
		const paused = scheduleCardsForWeb([{ ...FIELD, schedulePaused: true, scheduleRepeat: 'monthly', scheduleMonthDays: ['31'] }], {}, parseScheduleStateFile(undefined), now, t => t, NY)[0];
		assert.strictEqual(paused.has_own_settings, false);
		assert.strictEqual(paused.month_end_rule, 'A month without the 31st runs on its last day instead.');
		assert.match(paused.status[0].text, /the schedule is off/);
	});

	test('the ticket keeps only what differs from its template, under the key it already uses', () => {
		assert.strictEqual(scheduleValueForTicket(FIELD, { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', scheduleWeekdays: [], scheduleMonthDays: [], schedulePaused: false }), '{}');
		assert.strictEqual(scheduleValueForTicket(FIELD, { scheduleTimes: ['07:15'], scheduleRepeat: 'daily', scheduleWeekdays: [], scheduleMonthDays: [], schedulePaused: true }), '{"scheduleTimes":["07:15"],"schedulePaused":true}');
		assert.strictEqual(scheduleValueKey(FIELD, { 'schedule_1': '{}' }), 'schedule_1');
		assert.strictEqual(scheduleValueKey(FIELD, { 'schedule 1': '{}' }), 'schedule 1');
		assert.strictEqual(scheduleValueKey(FIELD, {}), 'Schedule 1');
		assert.strictEqual(findScheduleField([FIELD], 'SCHEDULE_1'), FIELD);
		assert.strictEqual(findScheduleField([FIELD], 'Schedule 1'), FIELD);
		assert.strictEqual(findScheduleField([{ id: 'stamp', type: 'python' }], 'stamp'), undefined, 'only Schedule cards can be changed');
	});

	test('ticket.md: only the card\'s value line changes; a missing value is added under Self Defined Data Value', () => {
		const md = ['# W-0001', '', '## Overview', '', '- **Ticket ID**: W-0001', '- **Status**: Todo', '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', '  - **Stamp**: ran', '  - **Schedule 1**: {"scheduleTimes":["08:00"]}', '', '### Link', '- **Link To**: None', ''].join('\n');
		const next = setTicketMdCustomValue(md, 'Schedule 1', '{"scheduleTimes":["07:15"],"schedulePaused":true}');
		assert.deepStrictEqual(parseTicketMdValues(next).custom, { 'Stamp': 'ran', 'Schedule 1': '{"scheduleTimes":["07:15"],"schedulePaused":true}' });
		assert.strictEqual(next.replace('{"scheduleTimes":["07:15"],"schedulePaused":true}', '{"scheduleTimes":["08:00"]}'), md, 'nothing else changed');
		const added = setTicketMdCustomValue(md.replace('  - **Schedule 1**: {"scheduleTimes":["08:00"]}\n', ''), 'Schedule 1', '{}');
		assert.strictEqual(parseTicketMdValues(added).custom['Schedule 1'], '{}');
		assert.strictEqual(parseTicketMdValues(added).custom['Stamp'], 'ran');
		const none = setTicketMdCustomValue(['# X', '### Self Defined Data (If any)', '- **Self Defined Data Value**: None', ''].join('\n'), 'Schedule 1', '{"schedulePaused":true}');
		assert.strictEqual(parseTicketMdValues(none).custom['Schedule 1'], '{"schedulePaused":true}');
		assert.ok(!none.includes('None'), none);
	});

	test('the web may not change the Schedule of a workspace, a workflow or a removed ticket', () => {
		assert.strictEqual(webScheduleRefusal({}), undefined);
		assert.match(webScheduleRefusal({ isWorkspace: true }) ?? '', /workspace/);
		assert.match(webScheduleRefusal({ isWorkflow: true }) ?? '', /flowchart on the computer/);
		assert.match(webScheduleRefusal({ removed: true }) ?? '', /removed/);
	});
});
