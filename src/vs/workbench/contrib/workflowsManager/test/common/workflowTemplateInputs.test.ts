/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { AI_MAY_CHANGE_TEMPLATES_PARAM, collectCreateTicketsUses, describeWorkflowTicketTemplates, ticketTemplatesHint, withAiAgentTemplatePermission, createTicketsTypesInCode, findWorkflowUndefinedVariables, planTemplateInputs, runVariablesBefore, templateFillInfo, templateUpdateSentence } from '../../common/workflowTemplateInputs.js';

/* CI-164: anyagent_edit_workflow makes the tickets a workflow creates able to run on their own. */
suite('CI-164 workflow template Inputs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const title: ICustomField = { id: 'title', label: 'Title', type: 'text', required: true };
	/** Like vmodel-spec: an AI Agent card using {project_name}, {technology_stack}; no Inputs card. */
	const spec = (): ICustomField[] => [
		title,
		{ id: 'description', label: 'Description', type: 'textarea' },
		{ id: 'spec_type', label: 'Spec Type', type: 'select', options: ['A', 'B'], defaultContent: 'A' },
		{ id: 'ai_agent_1', label: 'Generate Spec', type: 'ai_agent', agentGoal: 'Write the {spec_type} for {project_name} using {technology_stack}.', targetModel: 'm1' }
	];
	const step = (component: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: `s_${String(component.id)}`, type: 'call_function', component, ...extra });
	const flow = (createType = 'spec-tpl', params: Record<string, string> = {}) => ({
		nodes: [
			{ id: 'start', type: 'circle', label: 'Start' },
			{ id: 'inp', label: 'Project Inputs', pipeline: [step({ id: 'p1', label: 'Project Inputs', type: 'parameters', parameters: [{ id: 'a', name: 'project_name', defaultValue: 'Shop' }] })] },
			{
				id: 'mk', label: 'Create Specs', variables: [{ name: 'attempt', initialValue: '0' }], pipeline: [
					step({ id: 'py', label: 'Prepare', type: 'python', pythonCode: 'stack = "TS"\nOUTPUT = stack' }),
					step({ id: 'ct', label: 'Create Spec', type: 'create_tickets', wfTicketType: createType, wfTicketTitle: 'Spec for {project_name}', wfTicketParams: params, outputVariableName: 'spec_ticket' })
				]
			},
			{ id: 'end', type: 'circle', label: 'End' }
		],
		links: [{ id: 'l1', from: 'start', to: 'inp' }, { id: 'l2', from: 'inp', to: 'mk' }, { id: 'l3', from: 'mk', to: 'end' }]
	});

	test('the templates a workflow creates tickets from: Create Tickets cards and literal Python calls; variable types and disabled steps are not', () => {
		const data = flow();
		data.nodes[2].pipeline!.push(step({ id: 'py2', label: 'More', type: 'python', pythonCode: 'x = CREATE_TICKETS(ticket_type="other-tpl", title="t")\ny = create_tickets("third", title="u")' }));
		data.nodes[2].pipeline!.push(step({ id: 'ct2', label: 'Var Type', type: 'create_tickets', wfTicketType: '{kind}' }));
		data.nodes[2].pipeline!.push(step({ id: 'ct3', label: 'Off', type: 'create_tickets', wfTicketType: 'off-tpl' }, { disabled: true }));
		data.nodes[2].pipeline!.push({ id: 'line', type: 'set_variable', expression: 'r = CREATE_TICKETS(type=\'line-tpl\')' } as never);
		const uses = collectCreateTicketsUses(data);
		assert.deepStrictEqual(uses.map(u => `${u.ticketType}@${u.nodeTitle}/${u.card}#${u.stepIndex}`), ['spec-tpl@Create Specs/Create Spec#1', 'other-tpl@Create Specs/More#2', 'third@Create Specs/More#2', 'line-tpl@Create Specs/step 6#5']);
		assert.deepStrictEqual(createTicketsTypesInCode('CREATE_TICKETS(title="x", ticket_type=\'a-b\')'), ['a-b']);
	});

	test('a template like vmodel-spec gets an Inputs card with the missing names; nothing else changes', () => {
		const before = spec();
		const plan = planTemplateInputs(before);
		assert.strictEqual(plan.refused, undefined);
		assert.strictEqual(plan.createdInputsCard, true);
		assert.deepStrictEqual(plan.inputsAdded, [{ name: 'project_name', used_by: ['Generate Spec'] }, { name: 'technology_stack', used_by: ['Generate Spec'] }]);
		assert.deepStrictEqual(plan.fields!.map(f => f.id), ['title', 'description', 'inputs', 'spec_type', 'ai_agent_1']);
		assert.deepStrictEqual(plan.fields!.filter(f => f.type !== 'parameters'), before);
		assert.ok(plan.fields![2].parameters!.every(p => p.defaultValue === ''));
	});

	test('an existing Inputs card keeps its Inputs and defaults; only missing names are appended', () => {
		const fields = [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'param_1', name: 'project_name', defaultValue: 'Kept Default' }] } as ICustomField, ...spec().slice(1)];
		const plan = planTemplateInputs(fields);
		assert.strictEqual(plan.createdInputsCard, false);
		assert.deepStrictEqual(plan.inputsAdded.map(a => a.name), ['technology_stack']);
		const params = plan.fields!.find(f => f.id === 'inputs')!.parameters!;
		assert.deepStrictEqual(params.map(p => [p.name, p.defaultValue]), [['project_name', 'Kept Default'], ['technology_stack', '']]);
	});

	test('a complete template needs nothing (no new fields)', () => {
		const fields = [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'a', name: 'project_name' }, { id: 'b', name: 'technology_stack' }] } as ICustomField, ...spec().slice(1)];
		const plan = planTemplateInputs(fields);
		assert.strictEqual(plan.fields, undefined);
		assert.deepStrictEqual(plan.inputsAdded, []);
	});

	test('{x.y} of an undefined x refuses the change with a plain sentence', () => {
		const plan = planTemplateInputs([title, { id: 'chk', label: 'Check Api', type: 'check', checkValue: '{api.status} {other}' } as ICustomField]);
		assert.strictEqual(plan.fields, undefined);
		assert.match(plan.refused!, /^Card "Check Api" uses \{api\.status\}, but nothing on this ticket defines it.* Also used but not defined: \{other\}\.$/);
	});

	test('run variables before a Create Tickets step: workflow Inputs, earlier nodes, earlier cards of its node', () => {
		const data = flow();
		const vars = runVariablesBefore(data, 'mk', 1);
		assert.ok(vars.includes('project_name'));
		assert.ok(vars.includes('stack'));
		assert.ok(vars.includes('attempt'));
		assert.ok(!vars.includes('spec_ticket'), 'the step\'s own output is not before it');
	});

	test('fill info and the plain sentence: filled from the workflow, given by params, or needing values', () => {
		const data = flow('spec-tpl', { technology_stack: '{stack}' });
		const uses = collectCreateTicketsUses(data).map(u => ({ runVariables: runVariablesBefore(data, u.nodeId, u.stepIndex), givenParams: u.givenParams }));
		const fill = templateFillInfo(['project_name', 'technology_stack', 'budget'], uses);
		assert.deepStrictEqual(fill, { fromRun: ['project_name'], fromParams: ['technology_stack'], needValues: ['budget'] });
		const sentence = templateUpdateSentence('Spec', ['project_name', 'technology_stack', 'budget'], fill, true, true);
		assert.strictEqual(sentence, 'Template "Spec" uses {project_name}, {technology_stack} and {budget} but had no Input for them, so they were added to its Inputs (a new Inputs card); the old version is kept in the template\'s Version History. Create Tickets fills {project_name} automatically from this workflow\'s variables with the same name. The Create Tickets step gives {technology_stack} in its params. This workflow has no variable named {budget}, so the new tickets will need a value: add it to the Create Tickets params, add a workflow Input with the same name, or fill it in on each new ticket.');
	});

	test('the workflow\'s own cards: names nothing sets are listed; Inputs, card variables, node variables, Python names and built-ins are not', () => {
		const data = flow();
		data.nodes[2].pipeline!.push(step({ id: 'ag', label: 'Summarize', type: 'ai_agent', agentGoal: 'Summarize {spec_ticket} for {project_name} ({stack}, try {attempt}, {title}) and {unknown_thing} / {ghost.field}' }));
		assert.deepStrictEqual(findWorkflowUndefinedVariables(data), [{ node: 'Create Specs', node_id: 'mk', card: 'Summarize', names: ['unknown_thing', 'ghost.field'] }]);
		assert.deepStrictEqual(findWorkflowUndefinedVariables(flow()), []);
	});

	test('an AI Agent card\'s anyagent_edit_workflow call carries whether it may change templates; other tools are not changed', () => {
		assert.deepStrictEqual(withAiAgentTemplatePermission('anyagent_edit_workflow', { ticket_id: 'X' }, false), { ticket_id: 'X', [AI_MAY_CHANGE_TEMPLATES_PARAM]: false });
		assert.deepStrictEqual(withAiAgentTemplatePermission('anyagent_edit_workflow', { ticket_id: 'X', [AI_MAY_CHANGE_TEMPLATES_PARAM]: true }, false)[AI_MAY_CHANGE_TEMPLATES_PARAM], false, 'the model cannot grant it itself');
		assert.deepStrictEqual(withAiAgentTemplatePermission('anyagent_edit_workflow', {}, true), { [AI_MAY_CHANGE_TEMPLATES_PARAM]: true });
		assert.deepStrictEqual(withAiAgentTemplatePermission('anyagent_update_ticket', { ticket_id: 'X' }, false), { ticket_id: 'X' });
	});
	test('CI-165: the templates a workflow creates tickets from, with the Inputs each misses, and the exact call that fixes them', () => {
		const data = flow('Spec TPL');
		data.nodes[2].pipeline!.push(step({ id: 'ct2', label: 'Create Done', type: 'create_tickets', wfTicketType: 'done-tpl' }));
		data.nodes[2].pipeline!.push(step({ id: 'ct3', label: 'Create Lost', type: 'create_tickets', wfTicketType: 'nowhere' }));
		data.nodes[2].pipeline!.push(step({ id: 'ct4', label: 'Create Flow', type: 'create_tickets', wfTicketType: 'workflow' }));
		const templates = [
			{ id: 'spec-tpl', name: 'Spec TPL', storageScope: 'workspace', fields: spec() },
			{ id: 'done-tpl', name: 'Done', fields: [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'a', name: 'project_name' }] }, { id: 'p', label: 'P', type: 'prompt', defaultContent: 'About {project_name}' }] as ICustomField[] },
			{ id: 'workflow', name: 'Workflow', fields: [] },
			{ id: 'v-model-decoy', name: 'Decoy', fields: spec() }
		];
		const report = describeWorkflowTicketTemplates(data, templates);
		assert.deepStrictEqual(report, [
			{ node: 'Create Specs', node_id: 'mk', card: 'Create Spec', ticket_type: 'Spec TPL', template: 'spec-tpl', template_name: 'Spec TPL', storage: 'workspace', missing_inputs: ['project_name', 'technology_stack'], missing_inputs_used_by: { project_name: ['Generate Spec'], technology_stack: ['Generate Spec'] }, status: 'missing_inputs' },
			{ node: 'Create Specs', node_id: 'mk', card: 'Create Done', ticket_type: 'done-tpl', template: 'done-tpl', template_name: 'Done', storage: 'global', missing_inputs: [], status: 'complete' },
			{ node: 'Create Specs', node_id: 'mk', card: 'Create Lost', ticket_type: 'nowhere', missing_inputs: [], status: 'template_not_found' }
		]);
		const hint = ticketTemplatesHint(report, 'DEMOW')!;
		assert.ok(hint.includes('call anyagent_generate_custom_module once per template with only the workspace and the template id, e.g. {"workspace_id": "DEMOW", "module_id": "spec-tpl", "storage_scope": "workspace"}'), hint);
		assert.match(hint, /Templates to fix: spec-tpl\. Change only these templates\./);
		assert.match(hint, /No template has the Ticket Type "nowhere"/);
		assert.ok(!hint.includes('decoy'));
		assert.strictEqual(ticketTemplatesHint(report.filter(r => r.status === 'complete'), 'DEMOW'), undefined);
		const ambiguous = describeWorkflowTicketTemplates(flow(), [{ id: 'spec-tpl', fields: [title, { id: 'c', label: 'Check Api', type: 'check', checkValue: '{api.status}' } as ICustomField] }]);
		assert.deepStrictEqual([ambiguous[0].status, ambiguous[0].needs_a_card], ['missing_inputs', ['{api.status}']]);
		assert.match(ticketTemplatesHint(ambiguous, undefined)!, /^Template spec-tpl reads a part of a value nothing defines/);
	});
});
