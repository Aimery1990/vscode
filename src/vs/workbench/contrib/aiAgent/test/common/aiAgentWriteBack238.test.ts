/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentValueAfterRun, IAiAgentRunRecord, pickAiAgentConfig, shownAiAgentRecord } from '../../common/aiAgentConfig.js';
import { mergeRunWriteBack } from '../../../workspacesExplorer/common/ticketCustomValues.js';

/*
 * CI-238 (ANYAG-0998) F7 / F8: a run of an AI Agent card writes back its record without rebuilding the card's settings
 * from what it read at the start, and a result kept in memory never wins over a newer value in the file.
 */
suite('CI-238 AI Agent card write-back', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const record = (at: string, output = 'answer'): IAiAgentRunRecord => ({ output, trace: [], usage: { input: 1, output: 1, total: 2 }, stopReason: 'done', notices: [], lastExecuted: at, steps: 1, toolCalls: 0, durationMs: 5 });
	const start = { agentGoal: 'Do it.', agentEffort: 'medium', agentMaxSteps: '20', agentContextCards: [], output: 'old', stopReason: 'done', lastExecuted: '2026-12-22T00:00:00Z', progress: { rounds: 1 } };

	test('F7: the value keeps its settings exactly as stored (not re-normalised); only the record is replaced', () => {
		const config = pickAiAgentConfig(start);
		const after = aiAgentValueAfterRun(JSON.stringify(start), JSON.parse(JSON.stringify(config)), config, record('2026-12-23T00:00:00Z'));
		assert.strictEqual(after.agentMaxSteps, '20', 'as stored, so the merge with the file sees no change by the run');
		assert.deepStrictEqual(after.agentContextCards, [], 'the CI-209 marker stays');
		assert.strictEqual(after.output, 'answer');
		assert.strictEqual(after.progress, undefined, 'the old record is replaced as a whole');
	});

	test('F7: an edit saved during the run survives the write-back; a change the run made (Always allow) is applied', () => {
		const config = pickAiAgentConfig(start);
		const atStart = JSON.parse(JSON.stringify(config));
		config.agentTools = ['files.read']; // Always allow during the run
		const runNow = aiAgentValueAfterRun(JSON.stringify(start), atStart, config, record('2026-12-23T00:00:00Z'));
		assert.deepStrictEqual(runNow.agentTools, ['files.read']);
		const fileAtStart = { Agent: JSON.stringify(start) };
		const fileNow = { Agent: JSON.stringify({ ...start, agentEffort: 'high' }) }; // the user changed thinking meanwhile
		const merged = JSON.parse(mergeRunWriteBack(fileAtStart, fileAtStart, { Agent: JSON.stringify(runNow) }, fileNow).values.Agent);
		assert.strictEqual(merged.agentEffort, 'high', 'the user\'s edit is kept');
		assert.deepStrictEqual(merged.agentTools, ['files.read']);
		assert.strictEqual(merged.output, 'answer');
	});

	test('F7 Freestyle: setting copies the run does not read from the value are dropped (CI-236)', () => {
		const after = aiAgentValueAfterRun(JSON.stringify(start), { agentGoal: 'x' }, { agentGoal: 'x' }, record('2026-12-23T00:00:00Z'), true);
		assert.deepStrictEqual(Object.keys(after).filter(k => k.startsWith('agent')), ['agentGoal']);
	});

	test('F8: the file wins over a result kept in memory unless that one is newer and not read back yet', () => {
		const stored = record('2026-12-23T10:00:00Z', 'from the file');
		const live = record('2026-12-23T09:00:00Z', 'in memory');
		assert.strictEqual(shownAiAgentRecord(stored, live, Date.parse('2026-12-23T09:00:01Z'))?.output, 'from the file');
		const liveNewer = record('2026-12-23T11:00:00Z', 'in memory');
		assert.strictEqual(shownAiAgentRecord(stored, liveNewer, Date.parse('2026-12-23T11:00:01Z'))?.output, 'in memory', 'just ended, the write-back is on its way');
		// the value was cleared elsewhere long after that run: the card shows the file (nothing), never the old result
		assert.strictEqual(shownAiAgentRecord(undefined, liveNewer, Date.parse('2026-12-23T12:00:00Z')), undefined);
	});
});
