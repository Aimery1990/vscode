/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITicketRunRecord } from '../../../workflowsManager/common/ticketRunHistory.js';
import {
	ANYAGENT_WEB_METHODS, ANYAGENT_WEB_RUN_BY_NAME, ANYAGENT_WEB_RUN_METHOD, boardForWeb, NOT_ALLOWED_FROM_WEB, planAnyAgentWebRequest, runHistoryForWeb, WEB_RUN_HISTORY_MAX, webRunRefusal
} from '../../common/anyagentWebRequests.js';

suite('AnyAgent Web: board, run and run state (ANYAG-0590 / UI-113)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('getBoard, runTicket and getRunState need a workspace and a ticket and pass nothing else on', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('getBoard', { workspace_id: 'W-0000', ticket_id: 'W-0001', status: 'Done', updates: {} }), { kind: 'board', workspaceId: 'W-0000', ticketId: 'W-0001' });
		assert.deepStrictEqual(planAnyAgentWebRequest('runTicket', { workspace_id: 'W-0000', ticket_id: ' W-0002 ', inputParams: { a: 1 }, with_children: true, runBy: 'AI Agent' }), { kind: 'run', workspaceId: 'W-0000', ticketId: 'W-0002' });
		assert.deepStrictEqual(planAnyAgentWebRequest('getRunState', { workspace_id: 'W-0000', ticket_id: 'W-0003' }), { kind: 'runState', workspaceId: 'W-0000', ticketId: 'W-0003' });
		for (const m of ['getBoard', 'runTicket', 'getRunState']) {
			assert.strictEqual(planAnyAgentWebRequest(m, { ticket_id: 'W-0001' }).kind, 'error', m);
			assert.strictEqual(planAnyAgentWebRequest(m, { workspace_id: 'W-0000' }).kind, 'error', m);
			assert.strictEqual(planAnyAgentWebRequest(m, null).kind, 'error', m);
		}
	});

	test('the whitelist is tight: runTicket and (UI-195) runCard / stopRun / resumeWorkflow are the only methods that run or stop something, and schedule.set (UI-168) the only one that changes a ticket value; tts.audio (UI-171) only reads a sound file, media.* (CI-332) the file of a player card, and its dictation answers (CI-162: memory.delete only deletes a memory note; UI-156: chat.list / chat.open only read; UI-214: quiz.* only takes a quiz: its answers, plays and score)', () => {
		assert.deepStrictEqual(['chat.image', 'chat.list', 'chat.open', 'chat.poll', 'chat.send', 'chat.transcribe', 'chat.models', 'chat.settings', 'chat.stop', 'getBoard', 'getHistory', 'getRunState', 'getTicket', 'getTree', 'getWorkflow', 'getWorkflowNode', 'listWorkspaces', 'memory.delete', 'memory.list', 'memory.undo', 'permission.access', 'permission.answer', 'permission.grant', 'permission.waiting', 'runTicket', 'schedule.get', 'schedule.set', 'tts.audio', 'runCard', 'stopRun', 'resumeWorkflow', 'memory.chat', 'folders.list', 'answerDecision', 'agent.steps', 'agent.graph', 'agent.runs', 'agent.runLog', 'quiz.get', 'quiz.unlock', 'quiz.submit', 'quiz.play', 'quiz.again', 'quiz.media', 'quiz.score', 'media.info', 'media.piece', 'media.dictation'].sort(), [...ANYAGENT_WEB_METHODS].sort());
		assert.strictEqual(ANYAGENT_WEB_RUN_METHOD, 'runTicket');
		assert.strictEqual(ANYAGENT_WEB_RUN_BY_NAME, 'AnyAgent Web');
		for (const m of ['runTicketWithChildren', 'stopAll', 'setStatus', 'moveTicket', 'createTicket', 'updateTicket', 'deleteTicket', 'clearHistory', 'anyagent_run_ticket', 'hasOwnProperty']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, { workspace_id: 'W-0000', ticket_id: 'W-0001' }), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('a workspace, a Sub-Workflow ticket or a removed ticket is not run from the web; a workflow ticket is (UI-195)', () => {
		assert.strictEqual(webRunRefusal({ type: 'task' }), undefined);
		assert.strictEqual(webRunRefusal({ type: 'freestyle', category: 'Done' }), undefined);
		assert.ok(webRunRefusal({ isWorkspace: true }));
		assert.ok(webRunRefusal({ type: 'Workspace' }));
		assert.strictEqual(webRunRefusal({ type: 'workflow' }), undefined);
		assert.ok(webRunRefusal({ type: 'x', isSubWorkflow: true }));
		assert.ok(webRunRefusal({ type: 'task', removed: true }));
		assert.ok(webRunRefusal({ type: 'task', category: 'Removed' }));
	});

	test('the run history of one ticket: newest first, capped, Records view words, secrets masked', () => {
		const rec = (n: number, extra: Partial<ITicketRunRecord> = {}): ITicketRunRecord => ({ id: `r${n}`, kind: 'ticket', ticketPath: 'file:///ws/W-0001', ticketId: 'W-0001', runNumber: n, startedAt: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(), outcome: 'succeeded', ...extra });
		const records: ITicketRunRecord[] = [
			rec(1, { runBy: 'User' }),
			rec(2, { outcome: 'failed', failedStep: 'Call API', error: 'Bearer abcdefghijklmnop failed', runBy: 'AI Agent', runByName: 'Claude' }),
			rec(3, { runBy: 'User', runByName: 'AnyAgent Web', checksPassed: 1, checksTotal: 1, endedAt: '2026-12-01T00:04:00.000Z' }),
			rec(4, { ticketPath: 'file:///ws/W-0002', ticketId: 'W-0002' }),
			rec(5, { outcome: 'running', runBy: 'User', runByName: 'AnyAgent Web' })
		];
		const out = runHistoryForWeb(records, 'file:///ws/W-0001/', t => t.replace(/Bearer \S+/, 'Bearer ••••'), r => r.id === 'r5');
		assert.deepStrictEqual(out.map(r => r.run_number), [5, 3, 2, 1]);
		assert.deepStrictEqual(out[0], { run_number: 5, outcome: 'running', outcome_text: 'Interrupted', started_at: records[4].startedAt, run_by: 'User (AnyAgent Web)' });
		assert.deepStrictEqual(out[1], { run_number: 3, outcome: 'succeeded', outcome_text: 'Run succeeded', started_at: records[2].startedAt, ended_at: '2026-12-01T00:04:00.000Z', run_by: 'User (AnyAgent Web)', checks: 'Checks passed (1/1)' });
		assert.strictEqual(out[2].outcome_text, 'Run failed at "Call API"');
		assert.strictEqual(out[2].error, 'Bearer •••• failed');
		assert.strictEqual(out[2].error_full, undefined, 'a short error is sent once');
		// UI-160: a long error: the list shows its beginning, Copy gets all of it (error_full), masked
		const long = `Bearer abcdefghijklmnop ${'x'.repeat(5000)} END-UI160`;
		const [cut] = runHistoryForWeb([rec(9, { outcome: 'failed', error: long })], 'file:///ws/W-0001', t => t.replace(/Bearer \S+/, 'Bearer ••••'));
		assert.ok(cut.error!.length === 2001 && cut.error!.endsWith('…'));
		assert.ok(cut.error_full!.startsWith('Bearer •••• ') && cut.error_full!.endsWith('END-UI160') && cut.error_full!.length > 5000);
		assert.strictEqual(out[2].run_by, 'AI Agent (Claude)');
		assert.ok(!JSON.stringify(out).includes('file:///'), 'no local paths');
		const many = Array.from({ length: 40 }, (_, i) => rec(i + 1));
		assert.strictEqual(runHistoryForWeb(many, 'file:///ws/W-0001', t => t).length, WEB_RUN_HISTORY_MAX);
	});

	test('the board for the web: lifecycle with categories, cards with their facts, masked text', () => {
		const categories: Record<string, string> = { 'Todo': 'Todo', 'In Progress': 'In Progress', 'Done': 'Done', 'Blocked': 'Blocked' };
		const out = boardForWeb({
			statuses: { statuses: ['Todo', 'In Progress', 'Done', 'Blocked'], getCategory: s => categories[s] ?? 'Todo' },
			labelDefs: [{ name: 'api', color: '#ff0000' }],
			parent: { ticketId: 'W-0001', title: 'Parent token=supersecret', status: 'In Progress', category: 'In Progress', breadcrumb: ['WS', 'W-0001'] },
			cards: [
				{ ticketId: 'W-0002', title: 'Child', type: 'task', status: 'Done', removed: false, priority: 'High', labels: ['api'], subtasks: { done: 1, total: 2 }, failure: { reasons: ['Last run failed'] }, agent: 'Claude' },
				{ ticketId: 'W-0003', removed: true, labels: [], subtasks: { done: 0, total: 0 }, checkRun: { state: 'passed', tooltip: 'Checks passed' }, live: { state: 'running', text: 'Running', tooltip: 'Running since 01:00' } }
			]
		}, t => t.replace(/token=\S+/, 'token=••••')) as { parent: { title: string }; lifecycle: unknown[]; label_defs: unknown[]; cards: Record<string, unknown>[] };
		assert.strictEqual(out.parent.title, 'Parent token=••••');
		assert.deepStrictEqual(out.lifecycle, [{ status: 'Todo', category: 'Todo' }, { status: 'In Progress', category: 'In Progress' }, { status: 'Done', category: 'Done' }, { status: 'Blocked', category: 'Blocked' }]);
		assert.deepStrictEqual(out.label_defs, [{ name: 'api', color: '#ff0000' }]);
		assert.deepStrictEqual(out.cards[0], { ticket_id: 'W-0002', title: 'Child', type: 'task', status: 'Done', removed: false, priority: 'High', labels: ['api'], subtasks: { done: 1, total: 2 }, failure: ['Last run failed'], agent: 'Claude' });
		assert.deepStrictEqual(out.cards[1], { ticket_id: 'W-0003', removed: true, labels: [], subtasks: { done: 0, total: 0 }, check_run: { state: 'passed', tooltip: 'Checks passed' }, live: { state: 'running', text: 'Running', tooltip: 'Running since 01:00' } });
	});
});
