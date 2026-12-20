/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { applyComponentEdits, isComponentEditError, parseComponentEditOps } from '../../../customModules/common/componentEdits.js';
import { agentToolEntry } from '../../common/agentToolRegistry.js';
import { checkAiAgentToolCall, IAiAgentGuardContext } from '../../common/aiAgentGuard.js';
import { allowedToolIds } from '../../common/aiAgentToolGroups.js';
import { changesFromToolResult } from '../../common/aiAgentChanges.js';
import { EDIT_COMPONENTS_TOOL, VALIDATE_COMPONENT_CONFIG_TOOL } from '../../common/componentTools.js';
import { validateComponent } from '../../browser/componentToolsRun.js';
import { applyWorkflowEdits } from '../../../workflowsManager/common/workflowAiCanvas.js';

/*
 * CI-31 / CI-111 (ANYAG-0882): the generic component tools that were missing: check a component's settings
 * (anyagent_validate_component_config) and add / change / remove one card of a template or a Freestyle ticket
 * (anyagent_edit_components), both in the one tool list so Agent Central and the AI Agent card get them; who may use them.
 */
suite('CI-31 generic component tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cards = (): ICustomField[] => [
		{ id: 'title', label: 'Title', type: 'text', required: true },
		{ id: 'description', label: 'Description', type: 'textarea' },
		{ id: 'count', label: 'Count', type: 'shell', shellScript: 'wc -l a.txt', outputVariableName: 'count' } as ICustomField
	];

	test('validate_component_config: valid, unknown setting, wrong kind, missing required, unknown type', () => {
		const ok = JSON.parse(validateComponent({ type: 'shell', config: { shellScript: 'ls' } }).text);
		assert.deepStrictEqual(ok, { success: true, type: 'shell', valid: true });
		const bad = JSON.parse(validateComponent({ type: 'shell', config: { shellScrpt: 'ls', shellTimeoutSec: 'soon' } }).text);
		assert.strictEqual(bad.valid, false);
		assert.ok(bad.problems.some((p: string) => /shellScrpt' is not a setting of shell/.test(p)), bad.problems.join(' | '));
		assert.ok(bad.problems.some((p: string) => /shellTimeoutSec/.test(p)), bad.problems.join(' | '));
		const r = validateComponent({ type: 'nope', config: {} });
		assert.ok(r.isError);
		assert.match(JSON.parse(r.text).error, /Unknown component type 'nope'/);
		assert.ok(validateComponent({ type: 'shell', config: 'ls' }).isError);
	});

	test('edit: add (position, variable), update (only what is sent), remove; Title stays; all or nothing', () => {
		const ops = parseComponentEditOps([
			{ action: 'add', type: 'python', title: 'Double', settings: { pythonCode: 'OUTPUT = 2' }, variable_name: 'doubled' },
			{ action: 'add', type: 'shell', title: 'First', settings: { shellScript: 'echo 1' }, index: 0 },
			{ action: 'update', card: 'count', settings: { shellScript: 'wc -l b.txt' } },
			{ action: 'remove', card: 'Description' }
		]);
		assert.ok(!isComponentEditError(ops));
		const r = applyComponentEdits(cards(), ops as never);
		assert.ok(!isComponentEditError(r));
		if (isComponentEditError(r)) { return; }
		assert.deepStrictEqual(r.fields.map(f => f.id), ['title', 'first', 'count', 'double']);
		assert.strictEqual((r.fields[2] as unknown as Record<string, unknown>).shellScript, 'wc -l b.txt');
		assert.strictEqual(r.fields[2].outputVariableName, 'count', 'an update keeps what it does not send');
		assert.strictEqual(r.fields[3].outputVariableName, 'doubled');
		assert.deepStrictEqual(r.added, ['Double (double, python)', 'First (first, shell)']);
		assert.deepStrictEqual(r.changed, ['Count (count, shell)']);
		assert.deepStrictEqual(r.removed, ['Description (description, textarea)']);
		assert.deepStrictEqual(r.updates.get('count'), { shellScript: 'wc -l b.txt' });
		assert.deepStrictEqual(r.updates.get('double'), { pythonCode: 'OUTPUT = 2', outputVariableName: 'doubled' });
	});

	test('edit errors: unknown card / type / setting, Title, duplicate title, empty update; nothing is applied', () => {
		const run = (o: unknown[]) => {
			const ops = parseComponentEditOps(o);
			return isComponentEditError(ops) ? ops : applyComponentEdits(cards(), ops);
		};
		assert.match((run([{ action: 'remove', card: 'nope' }]) as { error: string }).error, /no card 'nope'\. Its cards: Title \(title, text\), Description/);
		assert.match((run([{ action: 'add', type: 'robot' }]) as { error: string }).error, /unknown component type 'robot'/);
		assert.match((run([{ action: 'update', card: 'count', settings: { shellScrpt: 'x' } }]) as { error: string }).error, /shellScrpt' is not a setting of shell/);
		assert.match((run([{ action: 'remove', card: 'title' }]) as { error: string }).error, /Title card cannot be changed or removed/);
		assert.match((run([{ action: 'add', type: 'shell', title: 'count' }]) as { error: string }).error, /already exists/);
		assert.match((run([{ action: 'update', card: 'count' }]) as { error: string }).error, /nothing to change/);
		assert.match((run([{ action: 'move', card: 'count' }]) as { error: string }).error, /'action' must be one of add, update, remove/);
		assert.match((parseComponentEditOps([]) as { error: string }).error, /non-empty list/);
		const before = cards();
		applyComponentEdits(before, parseComponentEditOps([{ action: 'remove', card: 'count' }, { action: 'remove', card: 'nope' }]) as never);
		assert.strictEqual(before.length, 3, 'the input list is never changed');
	});

	test('one tool list: both tools for Agent Central and the card; the permissions that give them', () => {
		assert.deepStrictEqual(agentToolEntry(EDIT_COMPONENTS_TOOL)?.permissions, ['tickets.change', 'templates.change']);
		assert.deepStrictEqual(agentToolEntry(VALIDATE_COMPONENT_CONFIG_TOOL)?.permissions, ['templates.read', 'components.run']);
		assert.ok(allowedToolIds(['templates.read']).has(VALIDATE_COMPONENT_CONFIG_TOOL));
		assert.ok(allowedToolIds(['templates.change']).has(EDIT_COMPONENTS_TOOL));
		assert.ok(allowedToolIds(['tickets.change']).has(EDIT_COMPONENTS_TOOL));
		// CI-111: creating a child ticket of any type is in the tool's own words
		assert.match(agentToolEntry('anyagent_create_ticket')!.use, /any type .* child of a given ticket \(parent_ticket/);
	});

	const ctx = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'tickets.change'], scope: 'children', cardLabel: 'AI Agent', ticketId: 'DEMO-0001', ticketFolder: '/ws/DEMO-0001',
		workspaceFolder: '/ws', workspaceCode: 'DEMO', chainTicketIds: [],
		resolveTicketFolder: async ref => ref === 'DEMO-0001' ? '/ws/DEMO-0001' : ref === 'DEMO-0002' ? '/ws/DEMO-0001/DEMO-0002' : ref === 'DEMO-0009' ? '/ws/DEMO-0009' : undefined,
		...over
	});

	test('AI Agent card guard: template needs Change templates; a ticket needs Change tickets and the scope; never its own card', async () => {
		const add = [{ action: 'add', type: 'shell', settings: { shellScript: 'ls' } }];
		assert.match((await checkAiAgentToolCall(ctx(), EDIT_COMPONENTS_TOOL, { template_id: 'expense', operations: add }))!, /needs "Change templates"/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ permissions: ['templates.change'] }), EDIT_COMPONENTS_TOOL, { template_id: 'expense', operations: add }), undefined);
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['templates.change'] }), EDIT_COMPONENTS_TOOL, { ticket_id: 'DEMO-0002', operations: add }))!, /needs "Change tickets"/);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), EDIT_COMPONENTS_TOOL, { ticket_id: 'DEMO-0002', operations: add }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), EDIT_COMPONENTS_TOOL, { ticket_id: 'DEMO-0009', operations: add }))!, /outside this AI Agent's change scope/);
		assert.match((await checkAiAgentToolCall(ctx(), EDIT_COMPONENTS_TOOL, { ticket_id: 'DEMO-0001', operations: [{ action: 'remove', card: 'ai agent' }] }))!, /cannot change or remove its own card/);
	});

	test('workflow cards: a type under another name is read; a card without a type says which keys it gave; the tools say which is for what', () => {
		const canvas = () => ({ nodes: [{ id: 'start', type: 'circle', label: 'Start', x: 0, y: 0, width: 64, height: 64 }], links: [] });
		const ok = applyWorkflowEdits(canvas(), [{ op: 'add_node', id: 'a', title: 'A', cards: [{ card_type: 'python', title: 'Calc', settings: { pythonCode: 'OUTPUT = 1' } }] }]);
		assert.ok(ok.ok, ok.error);
		const bad = applyWorkflowEdits(canvas(), [{ op: 'add_node', id: 'a', title: 'A', cards: [{ action: 'add', kind: 'python', title: 'Calc' }] }]);
		assert.ok(!bad.ok);
		assert.match(bad.error!, /this card has no 'type'; it gave: action, kind, title\)\. Each card is \{type, title, settings\}/);
		assert.match(agentToolEntry(EDIT_COMPONENTS_TOOL)!.use, /Not for workflow nodes \(use anyagent_edit_workflow\)/);
	});

	test('the card lists what the call changed', () => {
		assert.deepStrictEqual(changesFromToolResult(EDIT_COMPONENTS_TOOL, { template_id: 'expense' }, JSON.stringify({ success: true, template_id: 'expense', added: ['A (a, shell)'], changed: [], removed: ['B (b, text)'] })),
			[{ kind: 'template', id: 'expense', open: 'template', target: 'expense', tool: EDIT_COMPONENTS_TOOL, what: 'cards (2 changes)' }]);
		const t = changesFromToolResult(EDIT_COMPONENTS_TOOL, { ticket_id: 'DEMO-0002' }, JSON.stringify({ success: true, ticket_id: 'DEMO-0002', added: ['A (a, shell)'], changed: [], removed: [] }));
		assert.strictEqual(t[0].kind, 'changed');
		assert.strictEqual(t[0].what, 'cards (1 change)');
	});
});
