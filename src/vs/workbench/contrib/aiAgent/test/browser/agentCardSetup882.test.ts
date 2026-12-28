/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { applyComponentEdits, isComponentEditError, parseComponentEditOps } from '../../../customModules/common/componentEdits.js';
import { aiAgentSettingsFromAi } from '../../common/aiAgentCardSettings.js';
import { effectiveAiAgentConfig, shownAiAgentConfig } from '../../common/aiAgentConfig.js';
import { completionContinueMessage } from '../../common/completionCheck.js';
import { AGENT_WORK_GUIDE } from '../../common/componentTools.js';
import { isFromFileError, resolveFromFileArgs, textSection } from '../../common/fromFile.js';
import { copyRefsIn } from '../../common/copyValue.js';
import { parseToolArguments, toolArgsErrorForModel } from '../../common/toolArgs.js';
import { buildFocusContextPrompt } from '../../../centeredChat/common/agentFocusContext.js';

/*
 * ANYAG-0882 (the DEMOW-0116 failure): an AI sets up an AI Agent card of a Freestyle ticket itself: a card after a named
 * card, the card's settings in plain names, long texts copied from a file ({"from_file": ...}), a cut-off call that
 * says how to recover, no report_goal_not_reached in Agent Central, and the selected card named in the focus prompt.
 */
suite('ANYAG-0882 setting up an AI Agent card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const DOC = ['# Reader component', '', '## Goal', '', 'Build the Reader card.', '1. Read the design.', '', '### Details', 'keep this', '', '## Rules', '- Only phase 1.', '', '## Notes', 'x'].join('\n');

	test('textSection: between headings (heading lines out, sub-headings in), to the next same-level heading, errors list the headings', () => {
		assert.deepStrictEqual(textSection(DOC, '## Goal', '## Rules'), { text: 'Build the Reader card.\n1. Read the design.\n\n### Details\nkeep this' });
		assert.deepStrictEqual(textSection(DOC, '## Rules'), { text: '- Only phase 1.' });
		assert.deepStrictEqual(textSection('a\n\nb\n'), { text: 'a\n\nb' });
		// CI-206: a closing rule before the next heading is not part of the section (the real prompt document has one)
		// allow-any-unicode-next-line
		assert.deepStrictEqual(textSection('## Goal\n\nx\n\n失败不丢人，照实写。\n\n---\n\n## Rules\n- r', '## Goal', '## Rules'), { text: 'x\n\n失败不丢人，照实写。' });
		assert.match((textSection(DOC, '## Plan') as { error: string }).error, /"## Plan" is not in the file\. Its headings: # Reader component \| ## Goal \| ### Details \| ## Rules \| ## Notes/);
	});

	test('resolveFromFileArgs: values (also inside JSON text) are replaced verbatim; a read error stops the call', async () => {
		const args = { ticket_id: 'X-1', operations: [{ action: 'update', card: 'ai_agent_1', settings: { goal: { from_file: '/p/doc.md', from_heading: '## Goal', to_heading: '## Rules' }, rules: { from_file: '/p/doc.md', from_heading: '## Rules' } } }], updates: { '/Custom/A': JSON.stringify({ agentGoal: { from_file: '/p/doc.md', from_heading: '## Rules' } }) } };
		assert.strictEqual(copyRefsIn(args).length, 3);
		const reads: string[] = [];
		const r = await resolveFromFileArgs(args, async p => { reads.push(p); return { text: DOC }; });
		assert.ok(!isFromFileError(r));
		if (isFromFileError(r)) { return; }
		assert.deepStrictEqual(reads, ['/p/doc.md'], 'each file is read once');
		const s = (r.args.operations as { settings: Record<string, string> }[])[0].settings;
		assert.strictEqual(s.goal, 'Build the Reader card.\n1. Read the design.\n\n### Details\nkeep this');
		assert.strictEqual(s.rules, '- Only phase 1.');
		assert.strictEqual(JSON.parse((r.args.updates as Record<string, string>)['/Custom/A']).agentGoal, '- Only phase 1.');
		const bad = await resolveFromFileArgs(args, async () => ({ error: 'outside the folders' }));
		assert.match((bad as { error: string }).error, /^Not run: copy from the file "\/p\/doc\.md" \(at operations\[0\]\.settings\.goal\) could not be read: outside the folders/);
		assert.deepStrictEqual(await resolveFromFileArgs({ a: 1 }, async () => ({ text: '' })), { args: { a: 1 }, files: [] });
	});

	test('AI Agent settings in plain names: tools by id or label, thinking, model (auto off), limits incl. "No limit", errors', () => {
		const r = aiAgentSettingsFromAi({ goal: 'G', rules: 'R', tools: ['tickets.read', 'Read files', 'Run commands'], folders: ['/p'], model: 'qwen3.8-max', thinking: 'Medium', max_steps: 'No limit', max_tokens: '300k', time_limit_sec: '30 min', answer_format: 'text' });
		assert.deepStrictEqual(r, { settings: { agentGoal: 'G', agentInstructions: 'R', agentTools: ['tickets.read', 'files.read', 'commands.run'], agentFolders: ['/p'], targetModel: 'qwen3.8-max', agentEffort: 'medium', agentMaxSteps: 0, agentMaxTokens: 300000, agentTimeLimitSec: 1800, agentAnswerFormat: 'text', agentAutoModel: false } });
		assert.match((aiAgentSettingsFromAi({ goals: 'x', tools: ['fly'], thinking: 'max' }) as { error: string }).error, /'goals' is not a setting.*'fly' is not a permission.*thinking must be one of quick, standard, deep, thorough, one \(or default, low, medium, high\)/);
	});

	const fields = (): ICustomField[] => [
		{ id: 'title', label: 'Title', type: 'text' },
		{ id: 'ai_agent', label: 'AI Agent', type: 'ai_agent' },
		{ id: 'notes', label: 'Notes', type: 'textarea' }
	];

	test('add an AI Agent card right after a named card (or before), with its settings checked', () => {
		const settings = (aiAgentSettingsFromAi({ goal: 'G', tools: ['tickets.read'], model: 'qwen3.8-max', thinking: 'medium', max_steps: 0 }) as { settings: Record<string, unknown> }).settings;
		const r = applyComponentEdits(fields(), parseComponentEditOps([{ action: 'add', type: 'ai_agent', title: 'Reader Agent', after: 'AI Agent', settings }]) as never);
		assert.ok(!isComponentEditError(r), (r as { error?: string }).error);
		if (isComponentEditError(r)) { return; }
		assert.deepStrictEqual(r.fields.map(f => f.id), ['title', 'ai_agent', 'reader_agent', 'notes']);
		const b = applyComponentEdits(fields(), parseComponentEditOps([{ action: 'add', type: 'shell', title: 'S', before: 'notes' }]) as never);
		assert.deepStrictEqual(isComponentEditError(b) ? b : b.fields.map(f => f.id), ['title', 'ai_agent', 's', 'notes']);
		assert.match((applyComponentEdits(fields(), parseComponentEditOps([{ action: 'add', type: 'shell', after: 'nope' }]) as never) as { error: string }).error, /after: no card 'nope'/);
		// the list sent as JSON text is read
		assert.deepStrictEqual(parseComponentEditOps('\n[{"action": "remove", "card": "notes"}]'), [{ action: 'remove', card: 'notes' }]);
		assert.match((parseComponentEditOps('[{"action": ') as { error: string }).error, /not valid JSON/);
	});

	test('a cut-off call says to use from_file or split; Agent Central is never told to call report_goal_not_reached; the guide prefers tools', () => {
		const p = parseToolArguments('{"ticket_id": "X", "updates": {"/Custom/A": "very long', true);
		assert.ok(p.problem);
		const msg = toolArgsErrorForModel('anyagent_update_ticket', p.problem!);
		assert.match(msg, /too long for one reply\. Do not give up and do not retype long texts: pass a long text with copy instead \(\{"copy": \{"file"/);
		assert.match(msg, /or split the change into several smaller calls/);
		const v = { done: false, missing: 'the card', reason: '' };
		assert.ok(!completionContinueMessage(v, true).includes('report_goal_not_reached'));
		assert.match(completionContinueMessage(v, true), /If no tool can do it, say plainly in your answer what is missing and why\./);
		assert.match(completionContinueMessage(v), /call report_goal_not_reached/);
		assert.match(AGENT_WORK_GUIDE, /Prefer doing it yourself with your tools; only ask the user to do something by hand when no tool can do it or the user asked to do it themselves\./);
	});

	test('the selected card of the Focus context is the target of "this card" (anyagent_edit_components card / after)', () => {
		const prompt = buildFocusContextPrompt({ ticketId: 'DEMOW-0116', ticketPath: 'DEMOW-0116', view: 'details', folder: 'file:///w/DEMOW-0116' } as never, { kind: 'card', card: { fieldId: 'ai_agent_1', title: 'AI Agent 1', type: 'ai_agent' } } as never);
		assert.match(prompt, /anyagent_edit_components ticket_id 'DEMOW-0116' with card 'ai_agent_1' \(update\) or after 'ai_agent_1' \(add\)/);
	});

	test('CI-206: the panel shows what a run uses: the card\'s settings with the ticket value\'s non-empty ones on top; model, provider and key together', () => {
		const card = { agentGoal: 'G card', agentInstructions: 'R card', targetProvider: 'aliyun', targetModel: 'qwen3.8-max', agentTools: ['tickets.read', 'commands.run'] as never, agentFolders: ['/p'] };
		assert.deepStrictEqual(shownAiAgentConfig(card, {}), card);
		const shown = shownAiAgentConfig(card, { agentGoal: '', agentInstructions: 'R value', targetModel: 'other' });
		assert.strictEqual(shown.agentGoal, 'G card');
		assert.strictEqual(shown.agentInstructions, 'R value');
		assert.strictEqual(shown.targetModel, 'other');
		assert.strictEqual(shown.targetProvider, undefined);
		const run = effectiveAiAgentConfig(card, { agentGoal: '', agentInstructions: 'R value' });
		const panel = shownAiAgentConfig(card, { agentGoal: '', agentInstructions: 'R value' });
		assert.deepStrictEqual([panel.agentGoal, panel.agentInstructions, panel.targetModel, panel.agentFolders], [run.agentGoal, run.agentInstructions, run.targetModel, run.agentFolders]);
	});
});
