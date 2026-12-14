/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_NO_ANSWER_TEXT, buildAiAgentTicketValue, explainAiAgentError, failedAiAgentRunRecord, formatAiAgentAnswer, pickAiAgentConfig, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';

/*
 * CI-152: the AI Agent card's Answer section: the answer as shown (text as it is, JSON pretty-printed), a failed run's
 * error (a plain sentence, then the original error), the record of a run that could not start, and the stored value.
 */
suite('CI-152 AI Agent answer on the card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('answer: text as it is, JSON pretty-printed, nothing for no answer', () => {
		assert.deepStrictEqual(formatAiAgentAnswer('Line 1\nLine 2'), { text: 'Line 1\nLine 2', json: false });
		assert.deepStrictEqual(formatAiAgentAnswer({ ok: true, items: [1, 2] }), { text: '{\n  "ok": true,\n  "items": [\n    1,\n    2\n  ]\n}', json: true });
		assert.deepStrictEqual(formatAiAgentAnswer([1]), { text: '[\n  1\n]', json: true });
		assert.deepStrictEqual(formatAiAgentAnswer(42), { text: '42', json: true });
		assert.deepStrictEqual(formatAiAgentAnswer(undefined), { text: '', json: false });
		assert.deepStrictEqual(formatAiAgentAnswer(null), { text: '', json: false });
		assert.ok(/^No answer yet\. Run the card to see the answer here\.$/.test(AI_AGENT_NO_ANSWER_TEXT));
	});

	test('error: plain sentence first, original error kept', () => {
		const auth = explainAiAgentError('error', 'HTTP 401 Error from OpenAI: Incorrect API key provided: sk-ab****cd.');
		assert.ok(/did not accept the API key/.test(auth.sentence), auth.sentence);
		assert.strictEqual(auth.original, 'HTTP 401 Error from OpenAI: Incorrect API key provided: sk-ab****cd.');
		const rate = explainAiAgentError('error', 'HTTP 429 Error from Aliyun: Requests rate limit exceeded');
		assert.ok(/rate limit/.test(rate.sentence) && rate.original?.startsWith('HTTP 429'));
		const server = explainAiAgentError('error', 'HTTP 503 Error from Gemini: overloaded');
		assert.ok(/on its side/.test(server.sentence) && server.original === 'HTTP 503 Error from Gemini: overloaded');
		const net = explainAiAgentError('error', 'connect ECONNREFUSED 127.0.0.1:9');
		assert.ok(/Could not reach/.test(net.sentence) && net.original === 'connect ECONNREFUSED 127.0.0.1:9');
		const notFound = explainAiAgentError('error', 'HTTP 404 Error from OpenAI: The model `gpt-x` does not exist');
		assert.ok(/could not find the model/.test(notFound.sentence) && !!notFound.original);
		// already split by the loop (input too long): the sentence and the original as they are
		const split = explainAiAgentError('error', 'The input is too long for the model.\n\nOriginal error: HTTP 400 Error from OpenAI: context_length_exceeded');
		assert.deepStrictEqual(split, { sentence: 'The input is too long for the model.', original: 'HTTP 400 Error from OpenAI: context_length_exceeded' });
		// the app's own plain sentence: shown once
		assert.deepStrictEqual(explainAiAgentError('error', 'The AI Agent has no goal. Write what it should do in "Goal".'), { sentence: 'The AI Agent has no goal. Write what it should do in "Goal".' });
		// an unknown technical error: a generic sentence and the original
		const odd = explainAiAgentError('error', 'TypeError: Cannot read properties of undefined (reading \'x\')\n    at foo (a.js:1:2)');
		assert.ok(/The run failed/.test(odd.sentence) && odd.original?.startsWith('TypeError'));
		// limits and Stop
		assert.ok(/all its steps/.test(explainAiAgentError('max_steps', 'Stopped at step limit').sentence));
		assert.strictEqual(explainAiAgentError('max_steps', 'Stopped at step limit').original, undefined);
		assert.strictEqual(explainAiAgentError('max_steps', 'Stopped at step limit: the answer is still not valid (x).').original, 'Stopped at step limit: the answer is still not valid (x).');
		assert.ok(/time limit/.test(explainAiAgentError('timeout', undefined).sentence));
		assert.ok(/stopped/.test(explainAiAgentError('cancelled', 'Stopped by you').sentence));
		assert.ok(/no error message/.test(explainAiAgentError('error', '').sentence));
	});

	test('a run that could not start is a stored failed record; settings are kept', () => {
		const rec = failedAiAgentRunRecord('AI Agent \'Agent\' was not started: no value found for {missing}.', 'm1', 'openai');
		assert.strictEqual(rec.stopReason, 'error');
		assert.strictEqual(rec.output, '');
		const value = buildAiAgentTicketValue({ agentGoal: 'Goal {missing}', agentAnswerFormat: 'json' }, rec);
		const back = pickAiAgentRunRecord(JSON.stringify(value));
		assert.strictEqual(back?.error, rec.error);
		assert.strictEqual(back?.model, 'm1');
		assert.deepStrictEqual(pickAiAgentConfig(value), { agentGoal: 'Goal {missing}', agentAnswerFormat: 'json' });
	});

	test('stored JSON answer reads back as the same value (what {variable} gets is what the card shows)', () => {
		const output = { tickets: ['A-1'], count: 1 };
		const value = buildAiAgentTicketValue({}, { ...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output });
		const back = pickAiAgentRunRecord(JSON.stringify(value));
		assert.deepStrictEqual(back?.output, output);
		assert.strictEqual(formatAiAgentAnswer(back?.output).text, JSON.stringify(output, null, 2));
	});
});
