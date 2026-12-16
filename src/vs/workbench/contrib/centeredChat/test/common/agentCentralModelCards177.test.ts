/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits } from '../../../workflowsManager/common/workflowAiCanvas.js';
import { templateModelCards, workflowModelCards } from '../../../workflowsManager/common/workflowModelCards.js';
import { modelCardsFromToolResult, modelCardsSentence, toolNotesSection } from '../../common/agentCentralToolNotes.js';

/**
 * CI-177 (ANYAG-0782): a small model does not name the cards where it used the model, so anyagent_edit_workflow and
 * anyagent_generate_custom_module report them (model_cards) and Agent Central writes one sentence per answer.
 */
suite('CI-177 model cards named under the answer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const START = { id: 'start', type: 'circle', x: 200, y: 40, width: 64, height: 64, label: 'Start' };
	let seq = 0;
	const build = (data: unknown, operations: unknown[]) => {
		const r = applyWorkflowEdits(data, operations, { newId: p => `${p}_${++seq}` });
		assert.ok(r.ok, r.error);
		return r.data!;
	};
	const asResult = (v: unknown) => modelCardsFromToolResult(JSON.stringify({ success: true, model_cards: v }))!;

	test('edit_workflow: the AI cards added, the fixed cards counted; an untouched AI card is not listed again', () => {
		const before = { nodes: [START], links: [] };
		const after = build(before, [
			{ op: 'add_node', id: 'req', title: 'Requirements', cards: [{ type: 'prompt', title: 'Write Spec', settings: { defaultContent: 'Write the spec of {project}' } }, { type: 'create_tickets', title: 'Create Spec Ticket', settings: { wfTicketType: 'spec', wfTicketTitle: 'Spec' } }] },
			{ op: 'add_node', id: 'rev', title: 'Review', cards: [{ type: 'ai_agent', title: 'Review Code', settings: { agentGoal: 'Review the code' } }, { type: 'python', title: 'Count Files', settings: { pythonCode: 'OUTPUT = 3' } }, { type: 'parameters', title: 'Inputs', settings: { parameters: [] } }] },
			{ op: 'add_link', from: 'start', to: 'req' }, { op: 'add_link', from: 'req', to: 'rev' }
		]);
		const r = workflowModelCards('W-0001', before, after)!;
		assert.deepStrictEqual(r.cards.map(c => [c.card, c.type, c.step]), [['Write Spec', 'AI Prompt', 'Requirements'], ['Review Code', 'AI Agent', 'Review']]);
		assert.strictEqual(r.fixed_cards_added, 2, 'Create Tickets and Python; Inputs is not a working card');
		assert.deepStrictEqual(r.removed, []);
		const again = build(after, [{ op: 'add_node', id: 'end', title: 'End', shape: 'end' }]);
		assert.strictEqual(workflowModelCards('W-0001', after, again), undefined);
	});

	test('edit_workflow: a changed AI card is listed, a removed one is reported as removed', () => {
		const one = build({ nodes: [START], links: [] }, [{ op: 'add_node', id: 'a', title: 'A', cards: [{ type: 'prompt', title: 'Write', settings: { defaultContent: 'x' } }] }]);
		const changed = build(one, [{ op: 'update_card', node: 'a', card: 'Write', settings: { defaultContent: 'y' } }]);
		assert.deepStrictEqual(workflowModelCards('W', one, changed)!.cards.map(c => c.card), ['Write']);
		const gone = build(changed, [{ op: 'remove_card', node: 'a', card: 'Write' }]);
		const r = workflowModelCards('W', changed, gone)!;
		assert.strictEqual(r.cards.length, 0);
		assert.strictEqual(r.removed.length, 1);
	});

	test('template cards: AI cards of a new template, fixed cards counted, text fields not', () => {
		const r = templateModelCards('spec-doc', undefined, [{ id: 'title', label: 'Title', type: 'text' }, { id: 'w', label: 'Write Doc', type: 'prompt' }, { id: 's', label: 'Run Tests', type: 'shell' }, { id: 'c', label: 'Tests Pass', type: 'check' }])!;
		assert.deepStrictEqual(r.cards.map(c => [c.card, c.type]), [['Write Doc', 'AI Prompt']]);
		assert.strictEqual(r.fixed_cards_added, 2);
		assert.strictEqual(r.kind, 'template');
		assert.strictEqual(templateModelCards('t', [{ id: 'n', label: 'Notes', type: 'textarea' }], [{ id: 'n', label: 'Notes', type: 'textarea' }]), undefined);
	});

	test('one sentence per answer: merged across calls, the last state wins, a card added then removed is not named', () => {
		const calls = [
			asResult({ where: 'W-1', kind: 'workflow', cards: [{ id: 'req/c1', card: 'Write Spec', type: 'AI Prompt', step: 'Requirements' }, { id: 'tmp/c2', card: 'Scratch', type: 'AI Agent', step: 'Temp' }], removed: [], fixed_cards_added: 1 }),
			asResult({ where: 'W-1', kind: 'workflow', cards: [{ id: 'req/c1', card: 'Write Spec', type: 'AI Prompt', step: 'Requirements' }], removed: ['tmp/c2'], fixed_cards_added: 1 }),
			asResult({ where: 'spec-doc', kind: 'template', cards: [{ id: 'w', card: 'Write Doc', type: 'AI Prompt' }], removed: [], fixed_cards_added: 0 })
		];
		assert.strictEqual(modelCardsSentence(calls), 'Uses the model in 2 cards: "Write Spec" (AI Prompt, step Requirements), "Write Doc" (AI Prompt, template spec-doc). The other 2 cards added are fixed cards (no model).');
		assert.strictEqual(modelCardsSentence([asResult({ where: 'W', kind: 'workflow', cards: [], removed: [], fixed_cards_added: 3 })]), 'Uses no model: the 3 cards added are fixed cards (no AI Prompt or AI Agent card).');
		assert.strictEqual(modelCardsSentence([]), '');
		assert.strictEqual(modelCardsFromToolResult('{"success": true}'), undefined);
		assert.strictEqual(modelCardsFromToolResult('not json'), undefined);
		assert.match(toolNotesSection(['A note.', modelCardsSentence(calls)]), /^\*\*Done for you along the way:\*\*\n1\. A note\.\n2\. Uses the model in 2 cards/);
		assert.strictEqual(toolNotesSection(['', modelCardsSentence([])]), '');
	});
});
