/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ANYAGENT_WEB_METHODS, planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import { decisionAnswerRefusal, decisionBelongsTo, decisionEndForWeb, decisionForWeb, WEB_DECISION_BY } from '../../common/anyagentWebDecision.js';
import { ENDED_DECISIONS_KEPT, IHumanDecisionRequest, PendingHumanDecisions } from '../../../workflowsManager/common/humanDecision.js';

const REVIEW: IHumanDecisionRequest = {
	fieldId: 'review', fieldLabel: 'Review', waitingPrompt: 'Ship release 4.2?',
	buttons: [{ id: 'btn_1', label: 'Approve', color: '#10b981' }, { id: 'btn_2', label: 'Reject' }, { id: 'later', label: 'Ask again tomorrow' }],
	workflowRunId: 'run_1', workflowNodeId: 'gate', workflowNodeLabel: 'Gate'
};

suite('AnyAgent Web: answering a human decision (UI-197 / ANYAG-0949)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('answerDecision needs the workspace, the ticket, the decision and one of: a button or stop; nothing else passes', () => {
		assert.ok(ANYAGENT_WEB_METHODS.includes('answerDecision'));
		assert.deepStrictEqual(planAnyAgentWebRequest('answerDecision', { workspace_id: 'W-0000', ticket_id: 'W-0006', decision_id: ' decision_1 ', button_id: 'btn_1', by: 'AI', label: 'Reject' }), { kind: 'answerDecision', workspaceId: 'W-0000', ticketId: 'W-0006', decisionId: 'decision_1', buttonId: 'btn_1', stop: false });
		assert.deepStrictEqual(planAnyAgentWebRequest('answerDecision', { workspace_id: 'W-0000', ticket_id: 'W-0006', decision_id: 'decision_1', stop: true }), { kind: 'answerDecision', workspaceId: 'W-0000', ticketId: 'W-0006', decisionId: 'decision_1', stop: true });
		for (const bad of [
			{ ticket_id: 'W-0006', decision_id: 'd', button_id: 'b' },
			{ workspace_id: 'W-0000', decision_id: 'd', button_id: 'b' },
			{ workspace_id: 'W-0000', ticket_id: 'W-0006', button_id: 'b' },
			{ workspace_id: 'W-0000', ticket_id: 'W-0006', decision_id: 'd' },
			{ workspace_id: 'W-0000', ticket_id: 'W-0006', decision_id: 'd', button_id: 'b', stop: true },
			{ workspace_id: 'W-0000', ticket_id: 'W-0006', decision_id: 'd', stop: 'yes' },
			{ workspace_id: 'W-0000', ticket_id: 'W-0006', decision_id: 7, button_id: 'b' }
		]) {
			assert.strictEqual(planAnyAgentWebRequest('answerDecision', bad).kind, 'error', JSON.stringify(bad));
		}
	});

	test('a waiting decision belongs to its ticket or to the workflow run the ticket\'s canvas shows, not to others', () => {
		const owner = { ticketUri: 'file:///ws/W-0006', ticketId: 'W-0006', workflowRunId: 'run_1' };
		assert.strictEqual(decisionBelongsTo({ workflowRunId: 'run_1' }, owner), true);
		assert.strictEqual(decisionBelongsTo({ workflowRunId: 'run_2' }, owner), false);
		assert.strictEqual(decisionBelongsTo({ ticketUri: 'file:///ws/W-0006/.agents/ticket.md' }, { ticketUri: 'file:///ws/W-0006/', ticketId: 'W-0006' }), true);
		assert.strictEqual(decisionBelongsTo({ ticketUri: 'file:///ws/W-0007', ticketId: 'W-0007' }, owner), false);
		assert.strictEqual(decisionBelongsTo({ ticketId: 'w-0006' }, { ticketUri: '', ticketId: 'W-0006' }), true);
		assert.strictEqual(decisionBelongsTo({ ticketId: 'W-0006', workflowRunId: 'run_9' }, { ticketUri: '', ticketId: 'W-0006' }), false, 'a ticket of another workflow run');
	});

	test('the web shows the computer\'s words and buttons (masked); only its own options can be chosen', () => {
		const reg = new PendingHumanDecisions();
		const { entry } = reg.add({ ...REVIEW, detailLines: ['token sk-abc123'] }, Date.UTC(2026, 11, 22));
		const mask = (t: string) => t.replace(/sk-\w+/g, 'sk-••••');
		const web = decisionForWeb(entry, mask);
		assert.deepStrictEqual([web.waiting_text, web.where, web.node_label, web.ai_may_press], ['Ship release 4.2?', 'Workflow node \'Gate\' - Review', 'Gate', false]);
		assert.deepStrictEqual(web.buttons, [{ id: 'btn_1', label: 'Approve', color: '#10b981' }, { id: 'btn_2', label: 'Reject' }, { id: 'later', label: 'Ask again tomorrow' }]);
		assert.deepStrictEqual(web.detail_lines, ['token sk-••••']);
		assert.strictEqual(decisionAnswerRefusal(entry, 'later'), undefined);
		assert.match(decisionAnswerRefusal(entry, 'Approve')!, /is not one of the options of 'Review'/, 'a label is not a button id');
		assert.match(decisionAnswerRefusal(entry, 'btn_9')!, /Nothing was answered/);
	});

	test('the first answer wins; the other device is told "Answered on <device> by <who>"', () => {
		const reg = new PendingHumanDecisions();
		const a = reg.add(REVIEW).entry;
		const web = reg.resolve(a.id, { buttonId: 'btn_2' }, WEB_DECISION_BY);
		assert.strictEqual(web?.by, 'User (AnyAgent Web)');
		assert.strictEqual(reg.resolve(a.id, { buttonId: 'btn_1' }, 'User'), undefined, 'a second answer does nothing');
		const endWeb = decisionEndForWeb(reg.ended(a.id)!, t => t);
		assert.deepStrictEqual([endWeb.outcome, endWeb.label, endWeb.device, endWeb.by, endWeb.sentence], ['answered', 'Reject', 'AnyAgent Web', 'User', 'Answered on AnyAgent Web by User: \'Reject\'.']);
		const b = reg.add(REVIEW).entry;
		reg.resolve(b.id, 'Approve', 'User');
		assert.strictEqual(decisionEndForWeb(reg.ended(b.id)!, t => t).sentence, 'Answered on your computer by User: \'Approve\'.');
		const c = reg.add(REVIEW).entry;
		reg.stopRun(c.id);
		assert.strictEqual(decisionEndForWeb(reg.ended(c.id)!, t => t).outcome, 'stopped');
		const d = reg.add(REVIEW).entry;
		reg.cancel(d.id);
		assert.strictEqual(decisionEndForWeb(reg.ended(d.id)!, t => t).outcome, 'cancelled');
		assert.deepStrictEqual(reg.endedList().map(e => e.entry.id), [a.id, b.id, c.id, d.id]);
	});

	test('only the newest ended decisions are kept', () => {
		const reg = new PendingHumanDecisions();
		const ids: string[] = [];
		for (let i = 0; i < ENDED_DECISIONS_KEPT + 5; i++) {
			const e = reg.add(REVIEW, 1000 + i).entry;
			ids.push(e.id);
			reg.resolve(e.id, 'Approve');
		}
		assert.strictEqual(reg.endedList().length, ENDED_DECISIONS_KEPT);
		assert.strictEqual(reg.ended(ids[0]), undefined);
		assert.ok(reg.ended(ids[ids.length - 1]));
	});
});
