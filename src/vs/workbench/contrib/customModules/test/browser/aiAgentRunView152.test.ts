/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord, pointsOfError } from '../../../aiAgent/common/aiAgentConfig.js';
import { SAID_LAST } from '../../../aiAgent/common/orchestration/failureText.js';
import { renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';

/*
 * CI-152: the AI Agent card's run view: the Answer section first (like the AI Prompt card's output: header, status pill,
 * Copy, the answer box), a failed run's error (plain sentence, then "Original error:"), the empty state, steps collapsed.
 */
suite('CI-152 AI Agent run view', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const doneRecord = (output: unknown): IAiAgentRunRecord => ({
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output, steps: 2, toolCalls: 1, durationMs: 1200,
		usage: { input: 100, output: 20, total: 120 }, model: 'fake-model', lastExecuted: '2026-12-13T12:00:00.000Z',
		trace: [{ step: 1, kind: 'tool', tool: 'anyagent_get_ticket_data', args: '{}', text: 'result', durationMs: 5 }],
		changes: [{ kind: 'changed', id: 'A-1', title: 'T', what: 'Status', open: 'ticket', target: 'A-1', tool: 'anyagent_update_ticket' }]
	});
	const render = (state: Parameters<typeof renderAiAgentRunView>[1]) => {
		const el = mainWindow.document.createElement('div');
		const copied: string[] = [];
		renderAiAgentRunView(el, state, t => copied.push(t));
		return { el, copied };
	};

	test('never run: the Answer section with the empty state only', () => {
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [] });
		const section = el.querySelector('.acc-output-section.ai-agent-answer-box')!;
		assert.ok(section, 'answer section');
		assert.strictEqual(section.querySelector('.acc-section-title-text')?.textContent, 'Answer');
		assert.strictEqual(el.querySelector('.ai-agent-run-empty')?.textContent, 'No answer yet. Run the card to see the answer here.');
		assert.ok(el.querySelector('.acc-output.ai-agent-answer'));
		assert.strictEqual(el.querySelector('.ai-agent-steps'), null);
		assert.strictEqual(el.querySelector('.ai-agent-changes'), null);
		assert.strictEqual(el.querySelector('.ai-agent-copy-answer'), null);
	});

	test('CI-357: the start is there from the first moment, the end when the run is over, on the same line', () => {
		const startedAt = new Date(2027, 0, 1, 22, 30, 5);
		const lastExecuted = new Date(2027, 0, 2, 0, 1, 9).toISOString();
		const line = (state: Parameters<typeof render>[0]) => render(state).el.querySelector('.ai-agent-run-times')?.textContent;
		assert.strictEqual(line({ running: true, startedAt: startedAt.getTime(), step: 1, toolCalls: 0, maxSteps: 20, trace: [], notices: [] }), 'Started: 2027-01-01 22:30:05');
		assert.strictEqual(line({ running: false, maxSteps: 20, trace: [], notices: [], record: { ...doneRecord('x'), lastExecuted, startedAt: startedAt.toISOString() } }), 'Started: 2027-01-01 22:30:05 · Finished: 2027-01-02 00:01:09');
		// a record from before: its end and how long it took give the start
		assert.strictEqual(line({ running: false, maxSteps: 20, trace: [], notices: [], record: { ...doneRecord('x'), lastExecuted, startedAt: undefined, durationMs: 69_000 } }), 'Started: 2027-01-02 00:00:00 · Finished: 2027-01-02 00:01:09');
	});

	test('text answer: shown as text, Copy copies it; usage, changes and collapsed steps below', () => {
		const { el, copied } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: doneRecord('All done.\nSecond line.') });
		const box = el.querySelector('.acc-output.ai-agent-answer') as HTMLElement;
		assert.strictEqual(box.textContent, 'All done.\nSecond line.');
		assert.ok(!box.classList.contains('ai-agent-answer-json'));
		assert.strictEqual(el.querySelector('[data-role="ai-agent-stop-pill"]')?.getAttribute('data-stop-reason'), 'done');
		assert.ok(/2 steps · 1 tool call · 1 s · 120 tokens · fake-model$/.test(el.querySelector('.ai-agent-status-text')?.textContent || ''));
		assert.ok(/^Started: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d · Finished: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(el.querySelector('.ai-agent-run-times')?.textContent || ''));
		(el.querySelector('.ai-agent-copy-answer') as HTMLButtonElement).click();
		assert.deepStrictEqual(copied, ['All done.\nSecond line.']);
		assert.strictEqual(el.querySelector('.ai-agent-change'), null, 'what changed is closed');
		(el.querySelector('.ai-agent-changes > summary') as HTMLElement).click();
		assert.ok(el.querySelector('.ai-agent-change[data-id="A-1"]'));
		const steps = el.querySelector('details.ai-agent-steps') as HTMLDetailsElement;
		assert.ok(steps && !steps.open, 'steps collapsed');
		assert.strictEqual(el.querySelector('.ai-agent-error'), null);
		// the answer section comes before the changes and the steps
		const order = Array.from(el.querySelectorAll('.ai-agent-answer-box, .ai-agent-changes, .ai-agent-steps')).map(n => n.className.split(' ').find(c => c.startsWith('ai-agent-')));
		assert.deepStrictEqual(order, ['ai-agent-answer-box', 'ai-agent-changes', 'ai-agent-steps']);
	});

	test('CI-320: the issues it found are under the status, the ID opens the ticket; without a ticket there is no link', () => {
		const opened: (string | undefined)[] = [];
		const draw = (otherProblems: IAiAgentRunRecord['otherProblems']) => {
			const el = mainWindow.document.createElement('div');
			renderAiAgentRunView(el, { running: false, maxSteps: 20, trace: [], notices: [], record: { ...doneRecord('ok'), otherProblems } }, () => { }, c => opened.push(c.target));
			return el.querySelector<HTMLElement>('.ai-agent-answer-box .ai-agent-issues');
		};
		const one = draw({ tickets: [{ id: 'A-2', path: 'A-1/A-2', title: 'Late', byThisRun: true }] })!;
		assert.deepStrictEqual([one.textContent, one.previousElementSibling?.className.includes('header')], ['New issue found: A-2 Late (caused by this run)', true]);
		one.querySelector('a')!.click();
		assert.deepStrictEqual(opened, ['A-1/A-2']);
		const two = draw({ tickets: [], noTicket: [{ title: 'x' }, { title: 'y' }], notes: ['n'] })!;
		assert.deepStrictEqual([[...two.children].map(e => e.textContent), two.querySelectorAll('li').length, two.querySelector('a')], [['New issues found:', 'xy', 'n'], 2, null]);
		assert.strictEqual(draw(undefined), null);
	});

	test('JSON answer: pretty-printed', () => {
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: doneRecord({ a: 1, b: ['x'] }) });
		const box = el.querySelector('.acc-output.ai-agent-answer') as HTMLElement;
		assert.ok(box.classList.contains('ai-agent-answer-json'));
		assert.strictEqual(box.textContent, '{\n  "a": 1,\n  "b": [\n    "x"\n  ]\n}');
		assert.strictEqual(el.querySelector('.ai-agent-answer-box')?.getAttribute('data-answer-format'), 'json');
	});

	test('failed run: plain sentence, then the original error (secrets masked)', () => {
		const rec = { ...failedAiAgentRunRecord('HTTP 401 Error from OpenAI: Incorrect API key provided. Authorization: Bearer abcdefghijklmnop'), lastExecuted: '2026-12-13T12:00:00.000Z' };
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec });
		assert.strictEqual(el.querySelector('[data-role="ai-agent-stop-pill"]')?.textContent, 'Failed');
		assert.ok(/did not accept the API key/.test(el.querySelector('.ai-agent-error-sentence')?.textContent || ''));
		assert.strictEqual(el.querySelector('.ai-agent-error-original-label')?.textContent, 'Original error:');
		const original = el.querySelector('.ai-agent-error-original')?.textContent || '';
		assert.ok(original.startsWith('HTTP 401 Error from OpenAI: Incorrect API key provided.'), original);
		assert.ok(!original.includes('abcdefghijklmnop'), original);
		assert.ok(/No answer: the run did not finish/.test(el.querySelector('.ai-agent-answer')?.textContent || ''));
	});

	test('UI-256: a run that failed: the lines of the error stay, the answer shows only what the AI said last, and its button copies all of it', () => {
		const failed = 'Failed. 1 of the 2 things you asked for does not work.\n\nDoes not work:\n- It plays: silent', next = 'What to do next: press Continue.';
		const last = `${SAID_LAST}\nAll is done.`, all = `${failed}\n\n${last}`;
		const show = (output: string, error = `${failed}\n\n${next}\n\nOriginal error: Not finished`) => {
			const { el, copied } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: { ...doneRecord(output), stopReason: 'no_progress', goalNotReached: true, error } });
			el.querySelector<HTMLElement>('.ai-agent-copy-answer')?.click();
			return [el.querySelector('.ai-agent-answer')?.textContent, copied, Array.from(el.querySelector('.acc-error-words')?.children ?? []).map(e => e.textContent)];
		};
		const parts = [...failed.split('\n\n'), next];
		assert.deepStrictEqual(show(all), [last, [all], parts]);
		// (the AI said nothing of its own)
		assert.deepStrictEqual(show(failed), ['No answer: the run did not finish. See the error above.', [], parts]);
		// (another error stands above it: all of the answer is shown)
		assert.deepStrictEqual(show(all, 'The disk is full'), [all, [all], ['The agent tried every change of approach and could not get further.']]);
	});

	test('UI-249: a goal that was not reached: one line for each open requirement, closed; the copy button has the whole original error', () => {
		const error = 'Not finished: "Read "aloud"; then stop" is partly met: it says 0:00; "Play" was grey.; "Say it once" is not met: seen twice.; "Clean up" is not finished: Stopped.';
		const rec: IAiAgentRunRecord = { ...doneRecord('half'), stopReason: 'no_progress', goalNotReached: true, error };
		const { el, copied } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec });
		const texts = (selector: string) => Array.from(el.querySelectorAll(selector)).map(e => e.textContent);
		assert.deepStrictEqual([texts('.ai-agent-error-point-title'), texts('.ai-agent-error-point-state'), el.querySelectorAll('.ai-agent-error-point[open]').length], [['Read "aloud"; then stop', 'Say it once', 'Clean up'], ['Partly met', 'Not met', 'Not finished'], 0]);
		assert.strictEqual(`Not finished: ${texts('.ai-agent-error-point-text').join('; ')}`, error);
		el.querySelector<HTMLElement>('.ai-agent-copy-error')!.click();
		assert.deepStrictEqual(copied, [error]);
		// (another error stays as it came)
		assert.deepStrictEqual(['Stopped by you', 'Not finished: the disk is full', 'Not finished: "a" and "b"'].map(pointsOfError), [undefined, undefined, undefined]);
	});

	test('UI-249: tokens and tools are one closed line that stays open once it was opened', () => {
		const state = { running: false, maxSteps: 20, trace: [], notices: [], record: doneRecord('x') };
		const { el } = render(state);
		const row = () => el.querySelector<HTMLDetailsElement>('.ai-agent-answer-box > .ai-agent-use')!;
		assert.deepStrictEqual([row().open, row().querySelector('summary')?.textContent, row().querySelector('.ai-agent-tools-used')?.textContent], [false, 'Tokens and tools used (1)', 'Tools used: anyagent_get_ticket_data']);
		row().querySelector('summary')!.click();
		assert.strictEqual(row().open, true);
		renderAiAgentRunView(el, state, () => { });
		assert.strictEqual(row().open, true);
	});

	test('stopped with a partial answer: "Partial answer", the answer kept', () => {
		const rec: IAiAgentRunRecord = { ...doneRecord('half'), stopReason: 'max_steps', error: 'Stopped at step limit' };
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec });
		assert.strictEqual(el.querySelector('.acc-section-title-text')?.textContent, 'Partial answer');
		assert.strictEqual(el.querySelector('.ai-agent-answer')?.textContent, 'half');
		assert.ok(/all its steps/.test(el.querySelector('.ai-agent-error-sentence')?.textContent || ''));
	});

	test('running: the live text, steps closed', () => {
		const { el } = render({ running: true, step: 1, maxSteps: 20, toolCalls: 0, tokens: 0, startedAt: Date.now(), trace: [{ step: 1, kind: 'text', text: 'hi' }], notices: [], streamingText: 'Writing' });
		assert.strictEqual(el.querySelector('.acc-section-title-text')?.textContent, 'Answer (writing)');
		assert.strictEqual(el.querySelector('.ai-agent-answer')?.textContent, 'Writing');
		assert.strictEqual((el.querySelector('details.ai-agent-steps') as HTMLDetailsElement).open, false);
		assert.strictEqual(el.querySelector('.ai-agent-copy-answer'), null);
	});
});
