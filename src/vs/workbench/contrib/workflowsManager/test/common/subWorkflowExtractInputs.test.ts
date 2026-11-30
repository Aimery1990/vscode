/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	IExtractLinkLike,
	IExtractNodeLike,
	SUB_WORKFLOW_CALL_NODE_WIDTH,
	addSubWorkflowInputs,
	buildExternalInputBindings,
	describeDownstreamUse,
	detectExtractVariables,
	rewriteTitleReferences,
	selectExtractInputs
} from '../../common/subWorkflowExtract.js';

interface ITestNode extends IExtractNodeLike {
	type?: string;
	outputVariables?: { name: string }[];
}

function node(id: string, x: number, pipeline: unknown[], extra?: Partial<ITestNode>): ITestNode {
	return { id, x, y: 100, width: 100, height: 50, label: id, pipeline, ...extra };
}
const comp = (type: string, label: string, props: Record<string, unknown> = {}) => ({ id: `s_${label}`, type: 'component', label, component: { id: `c_${label}`, type, label, ...props } });
const link = (id: string, from: string, to: string): IExtractLinkLike => ({ id, from, to });

/**
 * Parent: Inputs (job_title = 'Data Engineer', city = '{region}') -> Job Search (python, job_search) -> counter
 * (step search_count) -> region (node variable region_code) -> dup (sets inner_note too) -> [p: prompt Inner Note,
 * py: python, chk: Check] -> after (uses {inner_note}). p, py and chk are selected.
 */
function fixture() {
	const nodes: ITestNode[] = [
		node('in', 0, [comp('parameters', 'Inputs', { parameters: [{ id: 'p1', name: 'job_title', defaultValue: 'Data Engineer', options: ['Data Engineer', 'Designer'] }, { id: 'p2', name: 'city', defaultValue: '{region}' }] })]),
		node('search', 150, [comp('python', 'Job Search', { outputVariableName: 'job_search', pythonCode: 'OUTPUT = 3' })]),
		node('counter', 300, [{ id: 'st', type: 'set_variable', targetVariable: 'search_count', expression: '= 3' }]),
		node('region', 450, [], { outputVariables: [{ name: 'region_code' }] }),
		node('dup', 600, [comp('python', 'Dup', { outputVariableName: 'inner_note', pythonCode: 'OUTPUT = 1' })]),
		node('unused', 650, [comp('prompt', 'Unused', { outputVariableName: 'unused_text', defaultUserPrompt: 'hi' })]),
		node('p', 700, [comp('prompt', 'Inner Note', { outputVariableName: 'inner_note', defaultUserPrompt: 'Write a note about {job_title} in {{city}}.' })]),
		node('py', 850, [comp('python', 'Format', { outputVariableName: 'formatted', pythonCode: 'job = TICKET_CONTEXT["Job Search"]\nOUTPUT = TICKET_CONTEXT[\'job_title\'] + str(region_code) + inner_note' })]),
		node('chk', 1000, [comp('check', 'Enough Results', { checkValue: '{search_count}', checkMode: 'number', checkCriteria: { min: 1 } })]),
		node('after', 1150, [comp('python', 'After', { pythonCode: 'print({inner_note})' })])
	];
	const links = [link('l1', 'in', 'search'), link('l2', 'search', 'counter'), link('l3', 'counter', 'region'), link('l4', 'region', 'dup'), link('l5', 'dup', 'p'), link('l6', 'p', 'py'), link('l7', 'py', 'chk'), link('l8', 'chk', 'after')];
	return { nodes, links };
}

suite('subWorkflowExtract inputs (CI-101)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('detects text placeholders, Python, Check and Inputs references set outside the selection', () => {
		const { nodes, links } = fixture();
		const report = detectExtractVariables(nodes, links, ['p', 'py', 'chk']);
		assert.deepStrictEqual(report.inputs.map(v => [v.name, v.kind, v.nodeId]), [
			['job_title', 'input', 'in'], // {job_title} in the prompt, TICKET_CONTEXT['job_title'] in Python
			['city', 'input', 'in'], // {{city}} in the prompt
			['job_search', 'component', 'search'], // TICKET_CONTEXT["Job Search"]: by the card title
			['search_count', 'step', 'counter'], // {search_count} in the Check
			['region_code', 'node', 'region'] // plain Python variable
		]);
		const byName = new Map(report.inputs.map(v => [v.name, v]));
		assert.strictEqual(byName.get('job_title')?.defaultValue, 'Data Engineer', 'a constant default is kept');
		assert.deepStrictEqual(byName.get('job_title')?.options, ['Data Engineer', 'Designer']);
		assert.strictEqual(byName.get('city')?.defaultValue, undefined, 'a default that references a variable is not');
		assert.deepStrictEqual(byName.get('job_title')?.usedIn, ['p > Inner Note (prompt)', 'py > Format (python)']);
		assert.strictEqual(byName.get('job_search')?.byTitle, true);
		assert.strictEqual(byName.get('job_search')?.title, 'Job Search');
		assert.strictEqual(byName.get('job_title')?.byTitle, false);
		assert.deepStrictEqual(byName.get('search_count')?.usedIn, ['chk > Enough Results (Check)']);
	});

	test('a variable produced inside the selection is not an input, even when an outside node sets it too', () => {
		const { nodes, links } = fixture();
		const names = detectExtractVariables(nodes, links, ['p', 'py', 'chk']).inputs.map(v => v.name);
		assert.ok(!names.includes('inner_note'));
		assert.ok(!names.includes('unused_text'), 'set outside but not used inside');
		// Without the prompt in the selection, inner_note comes from outside (the first node that sets it)
		const withoutPrompt = detectExtractVariables(nodes, links, ['py']).inputs.find(v => v.name === 'inner_note');
		assert.strictEqual(withoutPrompt?.nodeId, 'dup');
	});

	test('reports variables set inside and used after the selection, with a warning', () => {
		const { nodes, links } = fixture();
		const report = detectExtractVariables(nodes, links, ['p', 'py', 'chk']);
		assert.deepStrictEqual(report.outputs.map(o => [o.name, o.usedIn, o.resolvesThroughCall]), [['inner_note', ['after > After (python)'], false]]);
		assert.ok(describeDownstreamUse(report.outputs[0], 'notes_sub').startsWith('Warning: {inner_note} will no longer exist'));
		assert.ok(describeDownstreamUse(report.outputs[0], 'notes_sub').includes('{notes_sub}'));
		assert.deepStrictEqual(detectExtractVariables(nodes, links, ['after']).outputs, []);
	});

	test('link conditions between selected nodes count, nothing detected means no inputs', () => {
		const { nodes } = fixture();
		const links = [{ ...link('a', 'p', 'py'), condition: 'search_count > 2' }];
		const fromCondition = detectExtractVariables(nodes, links, ['p', 'py']).inputs.find(v => v.name === 'search_count');
		assert.deepStrictEqual(fromCondition?.usedIn, ['Line p → py (condition)']);
		const lone = [node('a', 0, [comp('python', 'A', { pythonCode: 'OUTPUT = 1' })])];
		assert.deepStrictEqual(detectExtractVariables(lone, [], ['a']), { inputs: [], outputs: [] });
	});

	test('unticked variables are neither added to the sub-workflow nor wired on the call node', () => {
		const { nodes, links } = fixture();
		const report = detectExtractVariables(nodes, links, ['p', 'py', 'chk']);
		const chosen = selectExtractInputs(report.inputs, ['job_title', 'search_count']);
		assert.deepStrictEqual(chosen.map(v => v.name), ['job_title', 'search_count']);
		assert.deepStrictEqual(buildExternalInputBindings(chosen), { job_title: '{job_title}', search_count: '{search_count}' });
		assert.strictEqual(selectExtractInputs(report.inputs).length, report.inputs.length, 'no answer = all');
		assert.deepStrictEqual(selectExtractInputs(report.inputs, []), []);

		let n = 0;
		const factory = {
			newId: (prefix: string) => `${prefix}_${++n}`,
			node: (frame: { x: number; y: number; width: number; height: number }, label: string, pipeline: unknown[]): ITestNode => ({ id: 'inputs', ...frame, label, pipeline }),
			link: (from: string, to: string) => link(`new_${from}_${to}`, from, to)
		};
		const sub = nodes.filter(x => ['p', 'py', 'chk'].includes(x.id));
		const subLinks = links.filter(l => l.id === 'l6' || l.id === 'l7');
		const result = addSubWorkflowInputs(sub, subLinks, chosen, factory);
		assert.strictEqual(result.created, true);
		assert.deepStrictEqual(result.nodes.map(x => x.id), ['inputs', 'p', 'py', 'chk']);
		const params = (result.nodes[0].pipeline?.[0] as { component: { type: string; parameters: { name: string; defaultValue: string; options?: string[] }[] } }).component;
		assert.strictEqual(params.type, 'parameters');
		assert.deepStrictEqual(params.parameters.map(p => [p.name, p.defaultValue]), [['job_title', 'Data Engineer'], ['search_count', '']]);
		assert.deepStrictEqual(params.parameters[0].options, ['Data Engineer', 'Designer']);
		// The Inputs node starts the sub-workflow: linked to the old entry node, the others moved aside
		assert.deepStrictEqual(result.links.map(l => [l.from, l.to]), [['inputs', 'p'], ['p', 'py'], ['py', 'chk']]);
		assert.strictEqual(result.nodes[0].x, 700);
		assert.strictEqual(result.nodes[1].x, 700 + SUB_WORKFLOW_CALL_NODE_WIDTH + 80);
		assert.strictEqual(sub[0].x, 700, 'inputs are not mutated');
	});

	test('an entry node that already has Inputs is extended; a Start circle is followed by the new Inputs node', () => {
		const { nodes, links } = fixture();
		const chosen = selectExtractInputs(detectExtractVariables(nodes, links, ['p', 'py', 'chk']).inputs, ['job_title', 'city']);
		const factory = {
			newId: (prefix: string) => `${prefix}_x`,
			node: (frame: { x: number; y: number; width: number; height: number }, label: string, pipeline: unknown[]): ITestNode => ({ id: 'inputs', ...frame, label, pipeline }),
			link: (from: string, to: string) => link(`new_${from}_${to}`, from, to)
		};
		const entry = node('e', 0, [comp('parameters', 'Inputs', { parameters: [{ id: 'q', name: 'city', defaultValue: 'Paris' }] })]);
		const extended = addSubWorkflowInputs([entry, node('b', 200, [])], [link('k', 'e', 'b')], chosen, factory);
		assert.strictEqual(extended.created, false);
		assert.strictEqual(extended.inputsNodeId, 'e');
		assert.deepStrictEqual(extended.added, ['job_title']);
		const ps = (extended.nodes[0].pipeline?.[0] as { component: { parameters: { name: string; defaultValue: string }[] } }).component.parameters;
		assert.deepStrictEqual(ps.map(p => [p.name, p.defaultValue]), [['city', 'Paris'], ['job_title', 'Data Engineer']]);

		const start = node('s', 0, [], { type: 'circle', label: 'Start' });
		const withStart = addSubWorkflowInputs([start, node('b', 200, [])], [link('k', 's', 'b')], chosen, factory);
		assert.deepStrictEqual(withStart.links.map(l => [l.from, l.to]).sort(), [['inputs', 'b'], ['s', 'inputs']]);
	});

	test('references by an outside card title become references to the input name', () => {
		const { nodes, links } = fixture();
		const report = detectExtractVariables(nodes, links, ['p', 'py', 'chk']);
		const sub = JSON.parse(JSON.stringify(nodes.filter(x => ['p', 'py', 'chk'].includes(x.id)))) as ITestNode[];
		const count = rewriteTitleReferences(sub, [], report.inputs);
		assert.strictEqual(count, 1);
		const code = (sub[1].pipeline?.[0] as { component: { pythonCode: string } }).component.pythonCode;
		assert.ok(code.startsWith('job = TICKET_CONTEXT["job_search"]'), code);
		assert.ok(code.includes('TICKET_CONTEXT[\'job_title\']'), 'other references unchanged');
	});
});
