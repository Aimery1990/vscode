/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyCardValueKeyMoves, cardTitleRenames, mergeMovedCardValue, planCardValueKeyMoves, rememberPreviousCardTitles, renameCardValueKeysInTicketMd } from '../../common/ticketCardValueKeys.js';
import { parseTicketMdValues } from '../../common/ticketCustomValues.js';
import { readTicketMdIdentity, readTicketTitle } from '../../common/ticketIdentity.js';
import { editTicketTypePrompt, readTicketTypePromptSource, resolveTicketTypePrompt, syncTicketTypePromptCopy } from '../../common/ticketTypePrompt.js';

function ticketMd(values: string[]): string {
	return [
		'# WS-0001', '', '## Overview', '', '- **Workspace ID**: WS-0000', '- **Ticket ID**: WS-0001', '- **Ticket Type**: freestyle', '',
		'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', ...values, '',
		'- **Status**: Todo', '- **Priority**: Medium', ''
	].join('\n');
}

suite('CI-242 one source per value (pure logic)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// ---- item 1: card values follow the card (id), not its old title

	test('1: a value under an old title or the card id belongs to the card; current titles and unknown keys stay', () => {
		const cards = [
			{ id: 'ai_agent', label: 'Agent New', previousLabels: ['Agent Old'] },
			{ id: 'notes', label: 'Notes' },
			{ id: 'x', label: 'Reused', previousLabels: ['Notes'] } // an old title another card has now: not moved
		];
		const moves = planCardValueKeyMoves(['Agent Old', 'notes', 'Notes', 'Ticket Labels', 'Removed Card'], cards);
		assert.deepStrictEqual(moves, [{ from: 'Agent Old', to: 'Agent New', cardId: 'ai_agent' }]);
		// the id key `notes` is the current title (case-insensitive): it stays the Notes card's
		assert.deepStrictEqual(planCardValueKeyMoves(['ai_agent'], cards), [{ from: 'ai_agent', to: 'Agent New', cardId: 'ai_agent' }]);
	});

	test('1: an old title two cards had is left alone (the owner is not known)', () => {
		const moves = planCardValueKeyMoves(['Shared'], [{ id: 'a', label: 'A', previousLabels: ['Shared'] }, { id: 'b', label: 'B', previousLabels: ['Shared'] }]);
		assert.deepStrictEqual(moves, []);
	});

	test('1: renames by id are found and the old title is remembered', () => {
		const before = [{ id: 'title', label: 'Title' }, { id: 'ai_agent_2', label: 'AI Agent Reader Development' }];
		const after: { id: string; label: string; previousLabels?: unknown }[] = [{ id: 'title', label: 'Title' }, { id: 'ai_agent_2', label: 'AI Agent 实现阅读器组件（第二阶段）' }];
		assert.deepStrictEqual(cardTitleRenames(before, after), [{ cardId: 'ai_agent_2', from: 'AI Agent Reader Development', to: 'AI Agent 实现阅读器组件（第二阶段）' }]);
		assert.strictEqual(rememberPreviousCardTitles(before, after), true);
		assert.deepStrictEqual(after[1].previousLabels, ['AI Agent Reader Development']);
		assert.strictEqual(rememberPreviousCardTitles(before, after), false, 'remembered once');
	});

	test('1: both titles have a value: settings are merged (current wins), other values keep the current one', () => {
		assert.strictEqual(mergeMovedCardValue(undefined, '{"a":1}'), '{"a":1}');
		assert.strictEqual(mergeMovedCardValue('', 'old text'), 'old text');
		assert.deepStrictEqual(JSON.parse(mergeMovedCardValue('{"agentGoal":"g","agentUseWorkspaceFolder":true}', '{"agentUseWorkspaceFolder":false,"agentEffort":"low"}')), { agentUseWorkspaceFolder: true, agentEffort: 'low', agentGoal: 'g' });
		assert.strictEqual(mergeMovedCardValue('new text', 'old text'), 'new text');
		const values = applyCardValueKeyMoves({ 'Old': '{"x":1}', 'Other': 'o', 'New': '{"y":2}' }, [{ from: 'Old', to: 'New', cardId: 'n' }]);
		assert.deepStrictEqual(Object.keys(values), ['New', 'Other']);
		assert.deepStrictEqual(JSON.parse(values['New']), { x: 1, y: 2 });
	});

	test('1: ticket.md rewrite: the line gets the new title, a reference keeps its text, a merge drops the old line', () => {
		const ref = '@file(.agents/fields/ai_agent.txt) sha256:' + 'a'.repeat(64) + ' chars:10';
		const text = ticketMd([`  - **Old Agent**: ${ref}`, '  - **Notes**: keep', '  - **Old Settings**: {"agentUseWorkspaceFolder":false}', '  - **New Settings**: {"agentGoal":"g"}']);
		const moves = [{ from: 'Old Agent', to: 'New Agent', cardId: 'ai_agent' }, { from: 'Old Settings', to: 'New Settings', cardId: 's' }];
		const out = renameCardValueKeysInTicketMd(text, moves, parseTicketMdValues(text).custom, v => v);
		const custom = parseTicketMdValues(out).custom;
		assert.deepStrictEqual(Object.keys(custom), ['New Agent', 'Notes', 'New Settings']);
		assert.strictEqual(custom['New Agent'], ref, 'the reference text is kept (its field file follows the card)');
		assert.deepStrictEqual(JSON.parse(custom['New Settings']), { agentUseWorkspaceFolder: false, agentGoal: 'g' });
		assert.ok(out.includes('- **Status**: Todo'), 'lines outside the values are untouched');
		assert.strictEqual(renameCardValueKeysInTicketMd(text, [], {}, v => v), text);
	});

	// ---- item 3: one source for title / description / identity

	test('3: the title is README.md\'s top-level line only; ID / Workspace ID / Type are ticket.md\'s top-level lines', () => {
		assert.strictEqual(readTicketTitle('# T\n\n- **Ticket ID**: WS-1\n- **Title**: Real title\n'), 'Real title');
		assert.strictEqual(readTicketTitle('# T\n  - **Title**: a card named Title\n'), undefined, 'an indented card value is no title');
		assert.strictEqual(readTicketTitle('- **Title**: None\n'), undefined);
		const md = ticketMd(['  - **Ticket ID**: CARD-9', '  - **Title**: card']);
		assert.deepStrictEqual(readTicketMdIdentity(md), { ticketId: 'WS-0001', workspaceId: 'WS-0000', ticketType: 'freestyle' });
		assert.deepStrictEqual(readTicketMdIdentity('- **Entity ID**: OLD-1\n- **Entity Type**: task\n'), { ticketId: 'OLD-1', workspaceId: undefined, ticketType: 'task' });
	});

	// ---- item 4: Ticket Type Prompt follows the template unless the ticket changed it

	const instruction = (prompt: string, source?: string) => ['# Instruction - WS-0001', '', '## Overview', '', '- **Ticket ID**: WS-0001', `- **Ticket Type Prompt**: ${prompt}`, ...(source ? [`- **Ticket Type Prompt Source**: ${source}`] : []), '- **Ticket Prompt**: None', ''].join('\n');

	test('4: Source Template: the template\'s current prompt (a stale copy is not read back) and the copy is refreshed', () => {
		const md = instruction('old template text', 'Template');
		const r = resolveTicketTypePrompt(md, 'new template text');
		assert.deepStrictEqual(r, { text: 'new template text', source: 'template', templatePrompt: 'new template text' });
		const synced = syncTicketTypePromptCopy(md, 'new template text')!;
		assert.ok(synced.includes('- **Ticket Type Prompt**: new template text\n- **Ticket Type Prompt Source**: Template'));
		assert.strictEqual(syncTicketTypePromptCopy(synced, 'new template text'), undefined, 'current: nothing to write');
	});

	test('4: Source This ticket: the ticket\'s own text; editing back to the template text follows the template again', () => {
		const md = instruction('my own text', 'This ticket');
		assert.deepStrictEqual(resolveTicketTypePrompt(md, 'template text'), { text: 'my own text', source: 'ticket', templatePrompt: 'template text' });
		const back = editTicketTypePrompt(md, 'template text', 'template text');
		assert.strictEqual(readTicketTypePromptSource(back), 'template');
		const cleared = editTicketTypePrompt(md, '', 'template text');
		assert.strictEqual(resolveTicketTypePrompt(cleared, 'template text').text, 'template text');
		const edited = editTicketTypePrompt(instruction('template text', 'Template'), 'line 1\nline 2', 'template text');
		assert.strictEqual(readTicketTypePromptSource(edited), 'ticket');
		assert.strictEqual(resolveTicketTypePrompt(edited, 'template text').text, 'line 1\nline 2');
	});

	test('4: a ticket written before CI-242 (no Source line): same text = Template, a different text is kept as the ticket\'s', () => {
		assert.strictEqual(resolveTicketTypePrompt(instruction('Template   text'), 'Template text').source, 'template');
		assert.strictEqual(resolveTicketTypePrompt(instruction('None'), 'Template text').source, 'template');
		assert.deepStrictEqual(resolveTicketTypePrompt(instruction('edited'), 'Template text'), { text: 'edited', source: 'ticket', templatePrompt: 'Template text' });
		assert.ok(syncTicketTypePromptCopy(instruction('edited'), 'Template text')!.includes('- **Ticket Type Prompt Source**: This ticket'), 'the source is written down');
		// no template prompt (Freestyle, a deleted template): only the ticket's text, nothing is synced
		assert.deepStrictEqual(resolveTicketTypePrompt(instruction('x', 'Template'), undefined), { text: 'x', source: 'ticket', templatePrompt: undefined });
		assert.strictEqual(syncTicketTypePromptCopy(instruction('x'), undefined), undefined);
		// the template not known to the writer and the text unchanged (a JSON paste of the whole ticket): no edit
		const md = instruction('t', 'Template');
		assert.strictEqual(editTicketTypePrompt(md, 't', undefined), md);
	});
});
