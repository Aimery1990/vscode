/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import {
	addCardRunTimesForWeb, agentCardStateForWeb, cardPermissionForWeb, findWebCard, parsePermissionKey, WEB_LIVE_TEXT_MAX, WEB_RUN_REPEAT_MS, WEB_RUNNABLE_CARD_BUTTONS, webCardRunMessage, webCardRunRefusal, webRunEndState, webRunTooSoon, workflowRunForWeb
} from '../../common/anyagentWebCardRun.js';

suite('AnyAgent Web: card Run, Stop and workflow Resume (UI-195 / ANYAG-0940)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('runCard, stopRun and resumeWorkflow need a workspace and a ticket and pass only their known parameters on', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('runCard', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: ' ai_agent ', settings: { agentGoal: 'x' }, value: 'y' }), { kind: 'runCard', workspaceId: 'W-0000', ticketId: 'W-0001', cardId: 'ai_agent', continueRun: false });
		assert.deepStrictEqual(planAnyAgentWebRequest('runCard', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'ai_agent', continue: true }), { kind: 'runCard', workspaceId: 'W-0000', ticketId: 'W-0001', cardId: 'ai_agent', continueRun: true });
		assert.strictEqual(planAnyAgentWebRequest('runCard', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'a', continue: 'yes' }).kind, 'error', 'continue is true or false');
		assert.strictEqual(planAnyAgentWebRequest('runCard', { workspace_id: 'W-0000', ticket_id: 'W-0001' }).kind, 'error', 'a card is needed');
		assert.strictEqual(planAnyAgentWebRequest('runCard', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 5 }).kind, 'error', 'the card id is text');
		assert.deepStrictEqual(planAnyAgentWebRequest('stopRun', { workspace_id: 'W-0000', ticket_id: 'W-0001', all: true }), { kind: 'stopRun', workspaceId: 'W-0000', ticketId: 'W-0001' });
		assert.deepStrictEqual(planAnyAgentWebRequest('stopRun', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'Agent' }), { kind: 'stopRun', workspaceId: 'W-0000', ticketId: 'W-0001', cardId: 'Agent' });
		assert.deepStrictEqual(planAnyAgentWebRequest('resumeWorkflow', { workspace_id: 'W-0000', ticket_id: 'W-0006', input: { label: 'Approve' } }), { kind: 'resumeWorkflow', workspaceId: 'W-0000', ticketId: 'W-0006' });
		for (const m of ['runCard', 'stopRun', 'resumeWorkflow']) {
			assert.strictEqual(planAnyAgentWebRequest(m, { ticket_id: 'W-0001', card_id: 'a' }).kind, 'error', m);
			assert.strictEqual(planAnyAgentWebRequest(m, { workspace_id: 'W-0000', card_id: 'a' }).kind, 'error', m);
			assert.strictEqual(planAnyAgentWebRequest(m, null).kind, 'error', m);
		}
	});

	test('only the cards that have a Run button on the computer can be run, with the same button words', () => {
		assert.deepStrictEqual(Object.keys(WEB_RUNNABLE_CARD_BUTTONS).sort(), ['ai_agent', 'check', 'git', 'http_request', 'prompt', 'python', 'shell', 'ssh']);
		assert.strictEqual(WEB_RUNNABLE_CARD_BUTTONS.prompt, 'Run with model');
		assert.strictEqual(WEB_RUNNABLE_CARD_BUTTONS.python, 'Run script');
		assert.strictEqual(WEB_RUNNABLE_CARD_BUTTONS.http_request, 'Send');
		const cards = [{ id: 'goal', label: 'Goal', type: 'text' }, { id: 'ask_model', label: 'Ask Model', type: 'prompt' }, { id: 'agent', label: 'Agent', type: 'ai_agent' }, { id: 'off', label: 'Off', type: 'python', disabled: true }];
		assert.strictEqual(findWebCard(cards, 'ask_model')?.id, 'ask_model');
		assert.strictEqual(findWebCard(cards, 'ask')?.id, undefined, 'a title must match whole');
		assert.strictEqual(findWebCard(cards, 'ASK MODEL')?.id, 'ask_model', 'the title, any case');
		assert.strictEqual(webCardRunRefusal(cards[1], 'ask_model', 'W-0001', false, false), undefined);
		assert.strictEqual(webCardRunRefusal(cards[2], 'agent', 'W-0001', false, false), undefined);
		assert.match(webCardRunRefusal(undefined, 'nope', 'W-0001', false, false)!, /has no card 'nope'/);
		assert.match(webCardRunRefusal(cards[0], 'goal', 'W-0001', false, false)!, /has no Run button/);
		assert.match(webCardRunRefusal(cards[3], 'off', 'W-0001', false, false)!, /turned off/);
		assert.match(webCardRunRefusal(cards[1], 'ask_model', 'W-0001', true, true)!, /Only an AI Agent card can continue/);
		assert.match(webCardRunRefusal(cards[2], 'agent', 'W-0001', true, false)!, /no stopped run to continue/);
		assert.strictEqual(webCardRunRefusal(cards[2], 'agent', 'W-0001', true, true), undefined);
	});

	test('a double tap starts one run: a second start within the repeat time is too soon', () => {
		assert.strictEqual(webRunTooSoon(undefined, 1000), false);
		assert.strictEqual(webRunTooSoon(1000, 1000), true);
		assert.strictEqual(webRunTooSoon(1000, 1000 + WEB_RUN_REPEAT_MS - 1), true);
		assert.strictEqual(webRunTooSoon(1000, 1000 + WEB_RUN_REPEAT_MS), false);
		assert.strictEqual(webRunTooSoon(5000, 1000), false, 'a clock that went back does not block forever');
	});

	test('how a web run ended: a Stop from the web is stopped, not failed; waiting stays waiting', () => {
		assert.strictEqual(webRunEndState({ success: true, status: 'success' }, false), 'succeeded');
		assert.strictEqual(webRunEndState({ success: false, status: 'failed' }, false), 'failed');
		assert.strictEqual(webRunEndState({ success: false, status: 'failed' }, true), 'stopped');
		assert.strictEqual(webRunEndState({ success: true, status: 'success' }, true), 'succeeded', 'it finished before the Stop came');
		assert.strictEqual(webRunEndState({ success: false, status: 'stopped' }, false), 'stopped');
		assert.strictEqual(webRunEndState({ success: false, status: 'waiting' }, true), 'waiting');
		assert.strictEqual(webCardRunMessage('Ask Model', 'succeeded', undefined), 'The card \'Ask Model\' ran.');
		assert.strictEqual(webCardRunMessage('Ask Model', 'failed', 'HTTP 401'), 'The card \'Ask Model\' failed: HTTP 401');
		assert.strictEqual(webCardRunMessage('Ask Model', 'failed', undefined), 'The card \'Ask Model\' failed: unknown error');
	});

	test('an AI Agent card\'s live run for the web: steps, the end of the answer, a permission wait, Continue after a stop', () => {
		const mask = (t: string) => t.replace(/sk-\w+/g, 'sk-••••');
		const live = { startedAt: Date.UTC(2026, 11, 21), maxSteps: 8, step: 2, toolCalls: 1, tokens: 900, text: 'x'.repeat(WEB_LIVE_TEXT_MAX + 10) + 'END sk-secret1 ' };
		const running = agentCardStateForWeb(live, mask);
		assert.strictEqual(running.state, 'running');
		assert.strictEqual(running.can_stop, true);
		assert.deepStrictEqual([running.step, running.max_steps, running.tool_calls, running.tokens], [2, 8, 1, 900]);
		assert.ok(running.text!.endsWith('END sk-•••• '), 'the end of the streaming answer, masked');
		assert.ok(running.text!.length <= WEB_LIVE_TEXT_MAX);
		const waiting = agentCardStateForWeb({ ...live, text: '', permissionRequest: { label: 'Read files' } }, mask);
		assert.deepStrictEqual([waiting.state, waiting.waiting_permission, waiting.permission, waiting.text], ['waiting', true, 'Read files', undefined]);
		assert.strictEqual(agentCardStateForWeb({ ...live, permissionRequest: { kind: 'folder' } }, mask).permission, 'to use a folder');
		assert.strictEqual(agentCardStateForWeb({ ...live, permissionRequest: { kind: 'folder', folders: ['/x', '/y', '/z'] } }, mask).permission, 'to use 3 folders', 'CI-253');
		const stopped = agentCardStateForWeb({ ...live, result: { stopReason: 'cancelled', progress: { steps: 2 } } }, mask);
		assert.deepStrictEqual([stopped.state, stopped.can_continue, stopped.can_stop], ['stopped', true, undefined]);
		const done = agentCardStateForWeb({ ...live, result: { stopReason: 'done' } }, mask);
		assert.deepStrictEqual([done.state, done.can_continue], ['succeeded', false]);
		const failed = agentCardStateForWeb({ ...live, result: { stopReason: 'error', error: 'HTTP 401 key sk-abc' } }, mask);
		assert.deepStrictEqual([failed.state, failed.message], ['failed', 'HTTP 401 key sk-••••']);
	});

	test('AI-37: while an answer grows, no part of a key is shown, neither the one that is being written nor the end of one that moves out of the last characters', () => {
		const KEY = `sk-${'Ab3'.repeat(20)}`;
		const mask = (t: string) => t.replace(/sk-\w{20,}/g, 'sk-••••');
		const all = `The key is ${KEY} and it works. ${'More words follow here. '.repeat(100)}`;
		for (let n = 1; n <= all.length; n++) {
			const shown = agentCardStateForWeb({ startedAt: 0, maxSteps: 0, step: 1, toolCalls: 0, tokens: 0, text: all.slice(0, n) }, mask).text ?? '';
			assert.ok(!/Ab3|b3A|3Ab/.test(shown), `${n}: ${shown.slice(0, 80)}`);
		}
		// (a language without spaces is not held back)
		// allow-any-unicode-next-line
		assert.strictEqual(agentCardStateForWeb({ startedAt: 0, maxSteps: 0, step: 1, toolCalls: 0, tokens: 0, text: '三个文件都在，页面能打开' }, mask).text, '三个文件都在，页面能打开');
	});

	test('a workflow run: Stop while it runs, is paused or waits; Resume only when paused', () => {
		assert.strictEqual(workflowRunForWeb(undefined), undefined);
		assert.deepStrictEqual(workflowRunForWeb({ status: 'running' }), { status: 'running', can_stop: true, can_resume: false });
		assert.deepStrictEqual(workflowRunForWeb({ status: 'paused' }), { status: 'paused', can_stop: true, can_resume: true });
		assert.deepStrictEqual(workflowRunForWeb({ status: 'waiting_human' }), { status: 'waiting_human', can_stop: true, can_resume: false });
		assert.deepStrictEqual(workflowRunForWeb({ status: 'completed' }), { status: 'completed', can_stop: false, can_resume: false });
		assert.deepStrictEqual(workflowRunForWeb({ status: 'stopped' }), { status: 'stopped', can_stop: false, can_resume: false });
	});

	test('UI-209: whose request a permission key names; the permission methods name a chat or a ticket, never both', () => {
		assert.deepStrictEqual(parsePermissionKey('central:abc-1'), { kind: 'chat', sessionId: 'abc-1' });
		assert.deepStrictEqual(parsePermissionKey('workflow:run_1#node-2#ai_agent_3'), { kind: 'node', runId: 'run_1', nodeId: 'node-2', cardId: 'ai_agent_3' });
		assert.deepStrictEqual(parsePermissionKey('/w/C# notes/T-1#ai_agent_2'), { kind: 'card', folder: '/w/C# notes/T-1', cardId: 'ai_agent_2' });
		assert.strictEqual(parsePermissionKey('nothing'), undefined);
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.waiting', { x: 1 }), { kind: 'permissionWaiting' });
		const ticket = { workspace_id: 'W-0000', ticket_id: 'W-0001' };
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.answer', { ...ticket, request_id: 'r1', action: 'once' }), { kind: 'permissionAnswer', workspaceId: 'W-0000', ticketId: 'W-0001', requestId: 'r1', action: 'once' });
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.access', { ...ticket, left_out_key: 'l1', pin: '123456' }), { kind: 'permissionAccess', workspaceId: 'W-0000', ticketId: 'W-0001', target: { type: 'leftOut', id: 'l1' }, pin: '123456' });
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.grant', { ...ticket, session_id: 's1', request_id: 'r1', choice: 1 }), { kind: 'permissionGrant', sessionId: 's1', target: { type: 'request', id: 'r1' }, choice: 1 });
		assert.strictEqual(planAnyAgentWebRequest('permission.answer', { ...ticket, session_id: 'not/an id', request_id: 'r1' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('permission.answer', { ticket_id: 'W-0001', request_id: 'r1' }).kind, 'error');
		assert.deepStrictEqual(cardPermissionForWeb({}), {});
		assert.deepStrictEqual(cardPermissionForWeb({ permission_answered: { id: 'r', by: 'your computer' }, left_out: ['l'] }), { permission_answered: { id: 'r', by: 'your computer' }, left_out: ['l'] });
	});

	test('CI-357: the page gets when each card\'s last run started and finished; an unknown end is left out', () => {
		const ticket: Record<string, unknown> = {
			schema_definition: { fields: [{ id: 'sh', label: 'Shell', type: 'shell' }, { id: 'ask', label: 'Ask', type: 'prompt' }, { id: 'old', label: 'Old', type: 'prompt' }, { id: 'n', label: 'Name', type: 'text' }] },
			self_defined_data: { Shell: JSON.stringify({ shellLastResult: { ok: true, durationMs: 4000, executedAt: '2027-01-01T10:00:04.000Z' } }), Ask: '{"output":"x"}', Old: '{"output":"x","lastExecuted":"12/20/2026, 9:17:26 PM"}' }
		};
		addCardRunTimesForWeb(ticket, [{ id: 'ask', label: 'Ask', status: 'success', at: '2027-01-01T11:00:00.000Z', startedAt: '2027-01-01T10:30:00.000Z', endedAt: '2027-01-01T10:30:05.000Z' }, { id: 'old', label: 'Old', status: 'success', at: '2027-01-01T11:00:00.000Z', durationMs: 20 }]);
		assert.deepStrictEqual(ticket.card_run_times, {
			sh: { started_at: '2027-01-01T10:00:00.000Z', ended_at: '2027-01-01T10:00:04.000Z' },
			ask: { started_at: '2027-01-01T10:30:00.000Z', ended_at: '2027-01-01T10:30:05.000Z' }
		});
	});
});
