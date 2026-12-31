/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { canIgnoreError, classifyStepFailure, describeIgnoredFailure, describeIgnoreErrorToggle, IGNORE_ERROR_TOOLTIP, isIgnoreErrorOn, setIgnoreError, stepFailureOutcome } from '../../common/ignoreError.js';
import { ticketLastRunRecordFromSteps } from '../../../workspacesExplorer/common/ticketFailure.js';

const GIT_ON = { type: 'git', ignoreError: true };
const NOPE = 'error: pathspec \'nope\' did not match any file(s) known to git';

suite('Ignore error (CI-71)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only runnable cards have the switch; off by default', () => {
		for (const t of ['git', 'shell', 'python', 'http_request', 'prompt', 'tts', 'browser', 'table', 'create_tickets', 'run_tickets', 'check']) {
			assert.ok(canIgnoreError(t), t);
		}
		for (const t of ['text', 'select', 'number', 'parameters', 'output', 'button_group']) {
			assert.ok(!canIgnoreError(t), t);
		}
		// UI-178 Reader (T9): a display card like media_player keeps the same "Ignore error" semantics
		assert.ok(canIgnoreError('reader'), 'reader');
		assert.strictEqual(isIgnoreErrorOn({ type: 'reader' }), false);
		assert.strictEqual(isIgnoreErrorOn({ type: 'reader', ignoreError: true }), true);
		assert.strictEqual(isIgnoreErrorOn({ type: 'text', ignoreError: true }), false);
		assert.strictEqual(isIgnoreErrorOn({ type: 'git' }), false);
		assert.strictEqual(isIgnoreErrorOn(GIT_ON), true);
		const f: { ignoreError?: boolean } = {};
		setIgnoreError(f, true);
		assert.deepStrictEqual(f, { ignoreError: true });
		setIgnoreError(f, false);
		assert.deepStrictEqual(f, {}, 'turned off: the key is removed');
		assert.ok(/Crashes, exceptions and timeouts still fail the run/.test(IGNORE_ERROR_TOOLTIP));
	});

	test('classify: reported error results vs exceptions', () => {
		assert.strictEqual(classifyStepFailure('git', { exitCode: 1 }), 'errorResult');
		assert.strictEqual(classifyStepFailure('git', { exitCode: -1 }), 'exception', 'git could not start');
		assert.strictEqual(classifyStepFailure('git', { exitCode: 1, timedOut: true }), 'exception');
		assert.strictEqual(classifyStepFailure('shell', { exitCode: 2 }), 'errorResult');
		assert.strictEqual(classifyStepFailure('shell', { exitCode: 127 }), 'exception', 'command not found');
		assert.strictEqual(classifyStepFailure('shell', { exitCode: 126 }), 'exception');
		assert.strictEqual(classifyStepFailure('shell', { exitCode: 124, timedOut: true }), 'exception');
		assert.strictEqual(classifyStepFailure('shell', { exitCode: -1, needsConfirmation: true }), 'exception');
		assert.strictEqual(classifyStepFailure('shell', { exitCode: 1, cancelled: true }), 'exception');
		assert.strictEqual(classifyStepFailure('http_request', { status: 404 }), 'errorResult');
		assert.strictEqual(classifyStepFailure('http_request', { status: 503 }), 'errorResult');
		assert.strictEqual(classifyStepFailure('http_request', { status: 0 }), 'exception', 'no answer');
		assert.strictEqual(classifyStepFailure('python', { exitCode: 2, commandLogs: 'bad input' }), 'errorResult', 'sys.exit(2)');
		assert.strictEqual(classifyStepFailure('python', { exitCode: 1, commandLogs: 'Traceback (most recent call last):\n  File "x"\nValueError: boom' }), 'exception', 'uncaught raise');
		assert.strictEqual(classifyStepFailure('python', {}), 'exception');
		assert.strictEqual(classifyStepFailure('ssh', { exitCode: 3 }), 'errorResult');
		assert.strictEqual(classifyStepFailure('ssh', { error: 'connect ECONNREFUSED' }), 'exception');
		assert.strictEqual(classifyStepFailure('check', { passed: false, expected: 'x contains "a" (ignore case)' }), 'errorResult');
		assert.strictEqual(classifyStepFailure('check', { passed: false, expected: '' }), 'exception', 'incomplete Check = invalid configuration');
		assert.strictEqual(classifyStepFailure('prompt', { exitCode: 1 }), 'exception');
		assert.strictEqual(classifyStepFailure('git', undefined), 'exception');
	});

	test('outcome: switch off → the run stops; on + error result → goes on with the published output', () => {
		assert.deepStrictEqual(stepFailureOutcome({ type: 'git' }, 'boom', NOPE), { status: 'failed', failureIgnored: false, continueRun: false });
		assert.deepStrictEqual(stepFailureOutcome(GIT_ON, 'git checkout nope: exited with code 1', NOPE), { status: 'success', failureIgnored: true, continueRun: true, output: NOPE });
		assert.deepStrictEqual(stepFailureOutcome(GIT_ON, 'the error text', ''), { status: 'success', failureIgnored: true, continueRun: true, output: 'the error text' }, 'nothing published: the error text');
		assert.deepStrictEqual(stepFailureOutcome(GIT_ON, 'git could not start', undefined, 'exception'), { status: 'failed', failureIgnored: false, continueRun: false, ignoreRefused: true });
	});

	test('run semantics: an ignored failure does not fail the run record; a later real failure does', () => {
		const at = new Date('2026-11-28T00:00:00Z');
		const steps = [
			{ fieldLabel: 'Checkout Nope', status: stepFailureOutcome(GIT_ON, 'x', NOPE).status, error: 'git checkout nope: exit 1' },
			{ fieldLabel: 'Check Nope', status: 'success' }
		];
		// CI-243: the record also keeps each card's latest result (cards); an ignored failure is a success there too
		const { cards, ...ok } = ticketLastRunRecordFromSteps(steps, at);
		assert.deepStrictEqual(ok, { status: 'Completed', at: at.toISOString() });
		assert.deepStrictEqual(cards?.map(c => `${c.label}:${c.status}`), ['Checkout Nope:success', 'Check Nope:success']);
		const failing = [...steps.slice(0, 1), { fieldLabel: 'Check Nope', status: 'failed', error: 'Expected x, got y' }];
		const { cards: failingCards, ...failed } = ticketLastRunRecordFromSteps(failing, at);
		assert.deepStrictEqual(failed, { status: 'Failed', at: at.toISOString(), failedStep: 'Check Nope', error: 'Expected x, got y' });
		assert.deepStrictEqual(failingCards?.map(c => `${c.label}:${c.status}`), ['Checkout Nope:success', 'Check Nope:failed']);
	});

	test('the note says what the output variable holds', () => {
		assert.strictEqual(describeIgnoredFailure('checkout_nope', NOPE), `Failed (ignored): the run went on and this failure does not count against the ticket's result. {checkout_nope} = ${JSON.stringify(NOPE)}`);
	});

	test('UI-44: the toggle tooltip states the state, what is ignored and what never is', () => {
		const off = describeIgnoreErrorToggle(false).split('\n');
		assert.strictEqual(off[0], 'Ignore error: off');
		assert.ok(/keep running and don't count it against the ticket's result/.test(off[1]));
		assert.ok(/non-zero exit code/.test(off[2]) && /HTTP 4xx \/ 5xx/.test(off[2]) && /failed Check/.test(off[2]), off[2]);
		assert.ok(/^Never ignores: exceptions \(e\.g\. a Python raise\), crashes, timeouts, connection failures/.test(off[3]) && /still fail the run/.test(off[3]), off[3]);
		assert.strictEqual(off[4], 'Click to turn it on.');
		const on = describeIgnoreErrorToggle(true).split('\n');
		assert.strictEqual(on[0], 'Ignore error: on');
		assert.strictEqual(on[4], 'Click to turn it off.');
		assert.strictEqual(describeIgnoreErrorToggle(true, 'Change it in the template designer.').split('\n')[4], 'Change it in the template designer.');
	});
});
