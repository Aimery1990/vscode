/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { addVariablesToInputs, extractVariableReferences, findUndefinedCardVariables, inputNamesOf, inputsFromRunContext, runnableCardTexts, TICKET_BUILT_IN_VARIABLES, undefinedVariableNames, undefinedVariablesWarning, usedByMap } from '../../common/selfContainedInputs.js';

/* CI-159: every {variable} a runnable card uses comes from the ticket's Inputs or its own cards. */
suite('CI-159 self-contained ticket Inputs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const title: ICustomField = { id: 'title', label: 'Title', type: 'text', required: true };
	/** The V-model spec template the AI built (DEMOW-0012): no Inputs card. */
	const vmodel = (): ICustomField[] => [
		title,
		{ id: 'spec_type', label: 'Spec Type', type: 'select', options: ['Requirements Analysis', 'System Design Document'] },
		{ id: 'description', label: 'Specification Content', type: 'textarea' },
		{ id: 'ai_agent_1', label: 'Generate Spec (AI Agent)', type: 'ai_agent', agentGoal: 'Write the spec for ({project_name}, {project_description}, {technology_stack}, {spec_type}).' },
		{ id: 'output_1', label: 'Output', type: 'output', outputSpecs: [{ fieldKey: 'ai_agent_1', label: 'spec_content', enabled: true }] }
	];

	test('the V-model template: three variables are undefined; {spec_type} (a card) is fine', () => {
		const cards = findUndefinedCardVariables(vmodel());
		assert.deepStrictEqual(cards.map(c => c.fieldLabel), ['Generate Spec (AI Agent)']);
		assert.deepStrictEqual(cards[0].variables, ['project_name', 'project_description', 'technology_stack']);
		assert.deepStrictEqual(cards[0].ambiguous, []);
	});

	test('defined: Inputs (name / label, Inputs.x), card titles, ids, output variables, built-ins; case and punctuation ignored', () => {
		const fields: ICustomField[] = [
			title,
			{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'p1', name: 'project_name' }, { id: 'p2', name: 'repo', label: 'Repo Path' }] },
			{ id: 'fetch', label: 'Fetch Page', type: 'browser', defaultUrl: 'https://x.test/{token}', credentials: [{ id: 'c', key: 'token', value: '{{credential:Site/key}}' }] },
			{ id: 'sum', label: 'Summarize', type: 'prompt', defaultContent: '{Project_Name} {Inputs.repo} {Parameters["project_name"]} {fetch_page} {Fetch Page} {fetch} {title} {ticketId} {status} {description} {ticketName} {{credential:Site/key}} {"a": 1}' },
			{ id: 'sh', label: 'List', type: 'shell', shellScript: 'echo ${HOME} {summarize} {sum}' },
			{ id: 'py', label: 'Py', type: 'python', pythonCode: 'name = "x"\nfor k in range(3):\n    print(f"{name} {k} {undefined_in_fstring}")\nprint({name})\nprint({py_missing})' }
		];
		const cards = findUndefinedCardVariables(fields);
		assert.deepStrictEqual(cards.map(c => [c.fieldLabel, c.variables]), [['Py', ['py_missing']]]);
		assert.deepStrictEqual([...TICKET_BUILT_IN_VARIABLES], ['title', 'description', 'ticketId', 'ticketName', 'status']);
	});

	test('{x.y} with x undefined is ambiguous; {Inputs.x} needs Input x; disabled cards and non-runnable cards are not checked', () => {
		const fields: ICustomField[] = [
			title,
			{ id: 'notes', label: 'Notes', type: 'textarea', defaultValue: '{not_checked}' },
			{ id: 'chk', label: 'Check', type: 'check', checkValue: '{api.status} {Inputs.limit}', checkCriteria: { conditions: [{ op: 'equals', value: '{expected}' }] } },
			{ id: 'off', label: 'Off', type: 'shell', disabled: true, shellScript: 'echo {off_var}' }
		];
		const cards = findUndefinedCardVariables(fields);
		assert.strictEqual(cards.length, 1);
		assert.deepStrictEqual(cards[0].variables, ['limit', 'expected']);
		assert.deepStrictEqual(cards[0].ambiguous, ['api.status']);
	});

	test('a ticket: its own AI Agent goal wins over the template; stored keys without a card are values too', () => {
		const fields = vmodel();
		const stored = { 'Generate Spec (AI Agent)': JSON.stringify({ agentGoal: 'Use {project_name} and {budget}.' }), project_name: 'Shop' };
		const cards = findUndefinedCardVariables(fields, { storedValues: stored });
		assert.deepStrictEqual(cards[0].variables, ['budget']);
	});

	test('the reference syntax is the run\'s ({name}, {{name}}, @{name}, {x.y}); ${NAME}, JSON and credentials are not references', () => {
		const text = 'a {x} b {{y}} c @{z} d {w.k} e {"j": 1} f ${SHELL} g {{credential:A/b}}';
		assert.deepStrictEqual(extractVariableReferences(text).map(r => [r.text, r.root, r.hasPath]), [['x', 'x', false], ['y', 'y', false], ['z', 'z', false], ['w.k', 'w', true]]);
	});

	test('the warning is one plain sentence', () => {
		assert.strictEqual(undefinedVariablesWarning(['project_name']), 'This card uses {project_name}, but this ticket has no Input or card with that name, so it gets an empty value when run.');
		assert.strictEqual(undefinedVariablesWarning(['a', 'b', 'c'], 'template'), 'This card uses {a}, {b} and {c}, but this template has no Input or card with those names, so they get empty values when run.');
	});

	test('Add to Inputs: creates the Inputs card after Title / Description, descriptions, defaults only when given; never mutates', () => {
		const fields = vmodel();
		const before = JSON.stringify(fields);
		const cards = findUndefinedCardVariables(fields);
		const res = addVariablesToInputs(fields, undefinedVariableNames(cards), { defaults: { Project_Name: 'Demo Shop' }, usedBy: usedByMap(cards) });
		assert.strictEqual(JSON.stringify(fields), before);
		assert.ok(res.createdCard);
		assert.deepStrictEqual(res.fields.map(f => f.id), ['title', 'inputs', 'spec_type', 'description', 'ai_agent_1', 'output_1']);
		assert.deepStrictEqual(res.added.map(p => [p.id, p.name, p.defaultValue]), [['param_1', 'project_name', 'Demo Shop'], ['param_2', 'project_description', ''], ['param_3', 'technology_stack', '']]);
		assert.strictEqual(res.added[0].description, 'Used by {project_name} in "Generate Spec (AI Agent)". Fill it in on the ticket, or pass it when a workflow creates the ticket.');
		assert.deepStrictEqual(findUndefinedCardVariables(res.fields), []);
		// an existing Inputs card gets the new ones after its own; names it has are skipped
		const withInputs: ICustomField[] = [title, { id: 'in', label: 'Params', type: 'parameters', parameters: [{ id: 'param_1', name: 'project_name', defaultValue: 'keep' }] }, ...vmodel().slice(1)];
		const res2 = addVariablesToInputs(withInputs, ['project_name', 'technology_stack']);
		assert.ok(!res2.createdCard);
		assert.deepStrictEqual(res2.fields[1].parameters!.map(p => [p.id, p.name, p.defaultValue]), [['param_1', 'project_name', 'keep'], ['param_2', 'technology_stack', '']]);
		assert.strictEqual(withInputs[1].parameters!.length, 1);
		// nothing to add: same cards, no empty Inputs card
		const res3 = addVariablesToInputs(vmodel(), []);
		assert.strictEqual(res3.fields.length, 5);
		assert.ok(!res3.createdCard);
	});

	test('Create Tickets: the run\'s own variables fill the new ticket\'s declared Inputs that the params do not give', () => {
		const tpl: ICustomField[] = [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'p1', name: 'project_name' }, { id: 'p2', name: 'technology_stack' }, { id: 'p3', name: 'spec_type' }, { id: 'p4', name: 'budget' }, { id: 'p5', name: 'title' }] }];
		const names = inputNamesOf(tpl);
		assert.deepStrictEqual(names, ['project_name', 'technology_stack', 'spec_type', 'budget', 'title']);
		const given = { 'Spec-Type': 'System Design Document', description: 'body' };
		const context = { Project_Name: 'Demo Shop', technology_stack: 'TS', spec_type: 'Requirements Analysis', budget: '', title: 'The workflow ticket', unrelated: 'x', big: { __anyagentVarRef__: true } };
		assert.deepStrictEqual(inputsFromRunContext(names, given, context), { project_name: 'Demo Shop', technology_stack: 'TS' });
		assert.deepStrictEqual(inputsFromRunContext([], given, context), {});
	});

	test('Create Tickets: an Input with a template default is NOT replaced by a same-named run variable; an empty one IS filled', () => {
		const params = [
			{ id: 'p1', name: 'search_city', defaultValue: 'Boston' },
			{ id: 'p2', name: 'max_results', defaultValue: '0' },
			{ id: 'p3', name: 'keyword', defaultValue: '' },
			{ id: 'p4', name: 'resume_path' },
			{ id: 'p5', name: 'blank', defaultValue: '   ' }
		];
		const tpl: ICustomField[] = [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: params }];
		const names = inputNamesOf(tpl, { withoutDefault: true });
		assert.deepStrictEqual(names, ['keyword', 'resume_path', 'blank']);
		assert.deepStrictEqual(inputNamesOf(tpl), ['search_city', 'max_results', 'keyword', 'resume_path', 'blank']);
		const context = { search_city: 'Paris', max_results: 50, keyword: 'engineer', resume_path: '/r.pdf' };
		assert.deepStrictEqual(inputsFromRunContext(names, {}, context), { keyword: 'engineer', resume_path: '/r.pdf' });
	});

	test('UI-178 Reader (T9): the reader card reads its file paths; the stored ticket value wins over the template', () => {
		const reader: ICustomField = { id: 'reader_1', label: 'Reader', type: 'reader', readerFilePath: 'attachments/template.pdf', readerFileName: 'Template' };
		assert.deepStrictEqual(runnableCardTexts(reader), ['attachments/template.pdf', 'Template']);
		// the ticket's stored value uses filePath / fileName / kind (IReaderCardValue); its paths win
		const stored = JSON.stringify({ filePath: 'attachments/stored.md', fileName: 'Stored', kind: 'markdown', page: 3, zoom: 120 });
		assert.deepStrictEqual(runnableCardTexts(reader, stored), ['attachments/stored.md', 'Stored']);
	});
});
