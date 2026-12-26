/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { agentFocusKey, buildFocusContextBlock, buildFocusContextPrompt, describeSelectionChip, describeTabChip, IAgentFocusSelection, IAgentTabFocus, selectionSignature, withoutFocusContext } from '../../common/agentFocusContext.js';

/*
 * CI-147 (ANYAG-0637): Agent Central in the side bar shows the current tab and the selection as chips, sends them with
 * each message as structured context, and its system prompt says to act only on the selection.
 */

suite('CI-147 current tab and selection context', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const tab: IAgentTabFocus = { folder: 'file:///w/DEMOW-0012', ticketId: 'DEMOW-0012', title: 'Order check', workspaceId: 'DEMOW-0000', ticketPath: '/DEMOW-0012', view: 'workflow' };
	const oneNode: IAgentFocusSelection = { kind: 'canvas', nodes: [{ id: 'n1', title: '1. Process Pipeline', shape: 'step', width: 240, height: 80 }], links: [] };
	const card: IAgentFocusSelection = { kind: 'card', card: { fieldId: 'summary', title: 'Summary', type: 'prompt' } };

	test('chip texts in plain words', () => {
		assert.strictEqual(describeTabChip(tab), 'DEMOW-0012 · Order check · Workflow');
		assert.strictEqual(describeTabChip({ ...tab, title: undefined, view: 'board' }), 'DEMOW-0012 · Board');
		assert.strictEqual(describeSelectionChip(oneNode, 'DEMOW-0012'), 'Box "1. Process Pipeline"');
		const many: IAgentFocusSelection = { kind: 'canvas', nodes: ['A', 'B', 'C', 'D'].map(t => ({ id: t, title: t })), links: [{ id: 'l', from: 'A', to: 'B', fromTitle: 'A', toTitle: 'B' }] };
		assert.strictEqual(describeSelectionChip(many, 'X'), '4 boxes: "A", "B", "C" and 1 more + Link "A" → "B"');
		assert.strictEqual(describeSelectionChip({ kind: 'canvas', links: [{ id: 'l', from: 'a', to: 'b', fromTitle: 'Start', toTitle: 'Fetch' }] }, 'X'), 'Link "Start" → "Fetch"');
		assert.strictEqual(describeSelectionChip(card, 'DEMOW-0003'), 'DEMOW-0003 · Card: Summary (AI Prompt)');
		assert.strictEqual(describeSelectionChip({ kind: 'board', tickets: [{ id: 'DEMOW-0004', title: 'Write report' }] }, 'X'), 'Ticket DEMOW-0004 "Write report"');
	});

	test('the message carries the tab and the selection as JSON (ids and titles)', () => {
		const block = buildFocusContextBlock(tab, oneNode)!;
		assert.ok(block.startsWith('[Focus context: what the user is looking at (the chips above the input)]\n'));
		const json = JSON.parse(block.split('\n')[1]);
		assert.deepStrictEqual(json, {
			ticket_id: 'DEMOW-0012', ticket_path: '/DEMOW-0012', workspace_id: 'DEMOW-0000', title: 'Order check', view: 'workflow',
			selection: { kind: 'canvas', nodes: [{ id: 'n1', title: '1. Process Pipeline', shape: 'step', size: { width: 240, height: 80 } }] }
		});
		const cardJson = JSON.parse(buildFocusContextBlock({ ...tab, view: 'details' }, card)!.split('\n')[1]);
		assert.deepStrictEqual(cardJson.selection, { kind: 'card', card_field_id: 'summary', card_title: 'Summary', card_type: 'prompt' });
		assert.strictEqual(JSON.parse(buildFocusContextBlock(tab, undefined)!.split('\n')[1]).selection, undefined);
		assert.strictEqual(buildFocusContextBlock(undefined, undefined), undefined);
	});

	test('the system prompt: "this box" is the selection, act only on it, with the right tools', () => {
		const p = buildFocusContextPrompt(tab, oneNode);
		assert.ok(p.includes('Selected on the canvas: node n1 "1. Process Pipeline" (240x80).'));
		assert.ok(p.includes('"this box", "this step", "this node", "this one", "it", "these" and "the selection" mean the selected node.'));
		assert.ok(p.includes('Act ONLY on the selected elements.'));
		assert.ok(p.includes('ONE anyagent_edit_workflow call (ticket_id \'/DEMOW-0012\')'));
		for (const op of ['split_node', 'merge_nodes', 'insert_node', 'keep_flow', 'duplicate_nodes', 'align_nodes', 'distribute_nodes', 'layout_nodes', 'move_card', 'copy_card', 'update_link', 'add_loop', 'add_branch', 'text_style', 'scale']) {
			assert.ok(p.includes(op), op);
		}
		const c = buildFocusContextPrompt({ ...tab, view: 'details' }, card);
		assert.ok(c.includes('card "Summary" (field id summary, type prompt) of ticket DEMOW-0012'));
		assert.ok(c.includes('anyagent_update_ticket updates {\'/Custom/Summary\': ...}'));
		assert.ok(c.includes('anyagent_run_ticket only_card \'Summary\''));
		assert.ok(buildFocusContextPrompt(tab, undefined).includes('Nothing is selected'));
		assert.strictEqual(buildFocusContextPrompt(undefined, undefined), '');
	});

	test('keys and signatures', () => {
		assert.strictEqual(agentFocusKey('file:///w/A/'), 'file:///w/A');
		assert.strictEqual(selectionSignature(undefined), '');
		assert.strictEqual(selectionSignature({ kind: 'canvas', nodes: [], links: [] }), '');
		assert.notStrictEqual(selectionSignature(oneNode), selectionSignature(card));
	});

	test('UI-232: a message is shown without the block; what stands around it stays', () => {
		const block = buildFocusContextBlock({ ticketId: 'A-1', title: 'With ] and } "quotes"', view: 'details' } as IAgentTabFocus, undefined)!;
		assert.deepStrictEqual([
			withoutFocusContext(`[Ticket: A-1] Fix it.\nPlease.\n\n${block}`),
			withoutFocusContext(`Fix it.\n\n${block}\n\n[Attached file: a.txt]`),
			withoutFocusContext('[Urgent] What does [Focus context: x] mean? {"a": 1} [end]'),
			withoutFocusContext(`[Urgent] Say what this is:\n${block.split('\n')[0]}\nThank you.`),
			withoutFocusContext(`[Urgent] I saw:\n${block}\nWhy?\n\n${block}`),
			withoutFocusContext(block)
		], ['[Ticket: A-1] Fix it.\nPlease.', 'Fix it.\n\n[Attached file: a.txt]', '[Urgent] What does [Focus context: x] mean? {"a": 1} [end]', `[Urgent] Say what this is:\n${block.split('\n')[0]}\nThank you.`, `[Urgent] I saw:\n${block}\nWhy?`, '']);
	});
});
