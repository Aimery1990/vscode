/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cardRunTimesText, nodeRunStatus, nodeRunTimesText, runTimesPlaceOf } from '../../common/cardRunTimes.js';
import { buildComponentOutputModel } from '../../common/componentOutputModel.js';
import { cardRunTimesOf } from '../../../workspacesExplorer/common/cardRunMarks.js';
import { lastRunCardFromStep } from '../../../workspacesExplorer/common/ticketFailure.js';

suite('CI-357 when a card\'s run started and finished', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const at = (s: number) => new Date(2027, 0, 1, 22, 30, s).toISOString(); // (the user's own time zone)

	test('running: only the start; finished: both; nothing known: nothing', () => {
		assert.deepStrictEqual([
			cardRunTimesText({ startedAt: at(5) }),
			cardRunTimesText({ startedAt: at(5), endedAt: at(9) }),
			cardRunTimesText({ startedAt: at(5), endedAt: at(2) }), // the end is the one of the run before
			cardRunTimesText({ endedAt: at(9), durationMs: 4000 }), // an older result: the start follows from the duration
			cardRunTimesText({ endedAt: at(9) }),
			cardRunTimesText({ endedAt: '3:47:43 PM', durationMs: 4000 }), // no date: nothing is invented
			cardRunTimesText(undefined)
		], [
			'Started: 2027-01-01 22:30:05',
			'Started: 2027-01-01 22:30:05 · Finished: 2027-01-01 22:30:09',
			'Started: 2027-01-01 22:30:05',
			'Started: 2027-01-01 22:30:05 · Finished: 2027-01-01 22:30:09',
			'Finished: 2027-01-01 22:30:09',
			'',
			''
		]);
	});

	test('the badge of a node: no time twice, an older clock time stays', () => {
		const run = { lastStartedAt: at(5), lastExecutedAt: at(9), lastExecutionDurationMs: 4000, lastExecutionStatus: 'success' };
		const older = { ...run, lastStartedAt: undefined, lastExecutedAt: '3:47:43 PM' };
		assert.strictEqual(nodeRunTimesText(run), 'Started: 2027-01-01 22:30:05 · Finished: 2027-01-01 22:30:09');
		assert.ok(!nodeRunStatus(run, { hasLine: true })?.text.includes('22:30'));
		assert.ok(nodeRunStatus(run, { hasLine: false })?.text.endsWith(' · Started: 2027-01-01 22:30:05 · Finished: 2027-01-01 22:30:09'));
		assert.ok(nodeRunStatus(older, { hasLine: true })?.text.endsWith(' · 3:47:43 PM'));
		assert.ok(nodeRunStatus({ ...run, lastExecutionStatus: 'failed', lastExecutionExitCode: 3 }, { hasLine: true, exitCode: true })?.text.startsWith('Failed (Exit code: 3 | '));
		assert.strictEqual(nodeRunStatus({}, { hasLine: true }), undefined);
		const metaOf = (values: typeof run | typeof older, line: boolean) => buildComponentOutputModel({ ...values, lastExecutionStatus: 'success', lastExecutionOutput: 'x' }, 'node', line).meta;
		assert.deepStrictEqual([metaOf(run, true), metaOf(run, false), metaOf(older, true)], ['4.0 s', 'Started: 2027-01-01 22:30:05 · Finished: 2027-01-01 22:30:09 · 4.0 s', 'Ran 3:47:43 PM · 4.0 s']);
	});

	test('a ticket card: its own times of the run, not the end of the whole run; a later own run wins', () => {
		const prompt = (s: number) => JSON.stringify({ output: 'x', runStartedAt: at(s), runFinishedAt: at(s + 1) });
		const step = { startedAt: at(5), endedAt: at(9) };
		assert.deepStrictEqual(cardRunTimesOf(step, 'prompt', prompt(1)), step);
		assert.deepStrictEqual(cardRunTimesOf(step, 'prompt', prompt(20)), { startedAt: at(20), endedAt: at(21) });
		assert.strictEqual(cardRunTimesOf({ durationMs: 10 }, 'prompt', '{"output":"x","lastExecuted":"1/1/2027, 10:30:05 PM"}'), undefined);
		assert.deepStrictEqual(cardRunTimesOf(undefined, 'shell', { shellLastResult: { ok: true, durationMs: 4000, executedAt: at(9) } }), { endedAt: at(9), durationMs: 4000 });
		const card = lastRunCardFromStep({ fieldId: 'a', fieldLabel: 'A', status: 'success', startedAt: at(5), endedAt: at(9) }, at(50));
		assert.deepStrictEqual([card?.startedAt, card?.endedAt, card?.at], [at(5), at(9), at(50)]);
	});

	test('which cards have the line', () => {
		assert.deepStrictEqual(['shell', 'prompt', 'output', 'ai_agent', 'quiz', 'tts', 'button_group', 'text'].map(runTimesPlaceOf), ['line', 'line', 'row', undefined, undefined, undefined, undefined, undefined]);
	});
});
