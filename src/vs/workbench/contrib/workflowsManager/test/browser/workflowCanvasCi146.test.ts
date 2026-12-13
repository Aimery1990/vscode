/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, checkWorkflowGraph, describeWorkflowForAi, personStepPhrase, separateOverlappingNodes, WHAT_I_ADDED_HEADING, WORKFLOW_BUILD_GUIDANCE } from '../../common/workflowAiCanvas.js';
import { hasIoComponents, IIoContractCanvas, ioContractBlocksRun, resolveWorkflowIoContract } from '../../common/workflowIoContract.js';

/*
 * CI-146 (ANYAG-0632): what a real-model smoke test found in "AI builds a workflow from a description":
 * - the canvas warnings now include the checks that stop a run before it starts (the run engine's own I/O contract);
 * - "a person step without buttons" only for a clear phrase, never on a skeleton or a decision;
 * - nodes that grow when cards are added push the nodes under them down (no overlap), condition labels of links that
 *   leave the same node get different places;
 * - the answer heading is asked for word for word.
 */

type Json = Record<string, unknown>;

const node = (id: string, label: string, type = 'round-rect', extra: Json = {}): Json => ({ id, label, type, x: 0, y: 0, width: 240, height: 80, ...extra });
const comp = (id: string, type: string, extra: Json = {}): Json => ({ pipeline: [{ id: `s_${id}`, type: 'component', label: id, component: { id: `c_${id}`, type, label: id, ...extra } }] });
const py = (id: string) => comp(id, 'python', { pythonCode: 'OUTPUT = 1' });
const out = (id: string) => comp(id, 'output', { outputSpecs: [{ fieldKey: 'r', label: 'r', varName: 'r', enabled: true, isCustom: true, sourceExpression: '{r}' }] });
const link = (from: string, to: string, label?: string): Json => ({ id: `${from}-${to}`, from, to, ...(label ? { label } : {}) });
const problems = (data: Json) => checkWorkflowGraph(data).map(w => w.problem);
function boxesOverlap(nodes: Json[]): string[] {
	const hits: string[] = [];
	for (let i = 0; i < nodes.length; i++) {
		for (let j = i + 1; j < nodes.length; j++) {
			const a = nodes[i], b = nodes[j];
			if (Number(a.x) < Number(b.x) + Number(b.width) && Number(b.x) < Number(a.x) + Number(a.width) && Number(a.y) < Number(b.y) + Number(b.height) && Number(b.y) < Number(a.y) + Number(a.height)) {
				hits.push(`${a.id}/${b.id}`);
			}
		}
	}
	return hits;
}

suite('CI-146 AI workflow builder fixes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// the shape of the CI-145 real-model flow: a success branch and an error branch, each with an Output card
	const twoOutputs = {
		nodes: [node('start', 'Start', 'circle'), node('read', 'Read orders', 'round-rect', py('read')), node('record', 'Record run time', 'round-rect', out('record')), node('err', 'Report error', 'round-rect', out('err')), node('end', 'End', 'circle')],
		links: [link('start', 'read'), link('read', 'record', 'success'), link('read', 'err', 'fail'), link('record', 'end'), link('err', 'end')]
	};

	test('two Output nodes: the same error as the run engine / I/O CONTRACT panel, reported as multiple_outputs', () => {
		const contract = resolveWorkflowIoContract(twoOutputs as unknown as IIoContractCanvas);
		assert.strictEqual(contract.isValid, false);
		assert.match(contract.outputError!, /^Ambiguous Workflow Output node: found 2 output nodes \('Record run time', 'Report error'\)/);
		assert.ok(ioContractBlocksRun(twoOutputs as unknown as IIoContractCanvas));
		const w = checkWorkflowGraph(twoOutputs).find(x => x.problem === 'multiple_outputs')!;
		assert.ok(w.message.startsWith('A run will NOT start: Ambiguous Workflow Output node: found 2 output nodes'), w.message);
		assert.match(w.message, /Keep the Output card in ONE final step/);
		// get_workflow reads the same warning
		assert.ok((describeWorkflowForAi(twoOutputs, 'workflow').warnings as Json[]).some(x => x.problem === 'multiple_outputs'));
		// one Output: no warning
		const one = { nodes: twoOutputs.nodes.map(n => n.id === 'err' ? node('err', 'Report error', 'round-rect', py('err')) : n), links: twoOutputs.links };
		assert.ok(!problems(one).includes('multiple_outputs'));
	});

	test('Start branching into two first steps with an Inputs card elsewhere: unclear_input (run blocked); without Inputs / Output cards no contract warning', () => {
		const data = {
			nodes: [node('start', 'Start', 'circle'), node('a', 'A', 'round-rect', comp('a', 'parameters', { parameters: [{ name: 'x' }] })), node('b', 'B', 'round-rect', comp('b', 'parameters', { parameters: [{ name: 'y' }] })), node('end', 'End', 'circle')],
			links: [link('start', 'a'), link('start', 'b'), link('a', 'end'), link('b', 'end')]
		};
		const w = checkWorkflowGraph(data).find(x => x.problem === 'unclear_input')!;
		assert.match(w.message, /^A run will NOT start: Ambiguous Workflow Input node: Start node branches into 2 nodes/);
		const plain = { nodes: [node('start', 'Start', 'circle'), node('a', 'A', 'round-rect', py('a')), node('b', 'B', 'round-rect', py('b')), node('end', 'End', 'circle')], links: data.links };
		assert.ok(!hasIoComponents(plain as unknown as IIoContractCanvas));
		assert.ok(!problems(plain).some(p => p === 'unclear_input' || p === 'multiple_outputs'), 'the run engine only logs it then, it does not stop the run');
	});

	test('person step: no warning on a skeleton, on a decision, or for a bare word; a clear phrase on a filled flow warns', () => {
		const skeleton = {
			nodes: [node('start', 'Start', 'circle'), node('appr', 'Get approval', 'round-rect', { description: 'The manager approves the flagged orders.' }), node('end', 'End', 'circle')],
			links: [link('start', 'appr'), link('appr', 'end')]
		};
		assert.ok(!problems(skeleton).includes('person_step_without_buttons'), 'a skeleton may only describe the person step');
		const filled = {
			nodes: [
				node('start', 'Start', 'circle'),
				node('check', 'Check against limit', 'round-rect', py('check')),
				node('big', 'Any big orders?', 'diamond', { description: 'If flagged_count > 0 the run must wait for your approval; route on flagged_count.' }),
				node('email', 'Email summary', 'round-rect', { description: 'Send the summary after the approval, with the review notes.', ...py('email') }),
				node('appr', 'Get approval', 'round-rect', { description: 'Show the flagged orders.' }),
				node('end', 'End', 'circle')
			],
			links: [link('start', 'check'), link('check', 'big'), link('big', 'appr', 'flagged_count > 0'), link('big', 'email', 'flagged_count == 0'), link('appr', 'email'), link('email', 'end')]
		};
		const w = checkWorkflowGraph(filled).filter(x => x.problem === 'person_step_without_buttons');
		assert.deepStrictEqual(w.map(x => x.node), ['appr'], 'only the step that is the person\'s task (not the decision, not the email)');
		// the phrases
		assert.strictEqual(personStepPhrase('Send report', 'Email the summary after approval.'), '');
		assert.strictEqual(personStepPhrase('Review limits', 'Compare each order with the limit.'), '');
		assert.strictEqual(personStepPhrase('Notify', 'Ask the manager to approve the release.'), 'Ask the manager to approve');
		assert.strictEqual(personStepPhrase('Release', 'Wait for the user before deploying.'), 'Wait for the user');
		assert.strictEqual(personStepPhrase('Manager review', ''), 'Manager review');
		assert.strictEqual(personStepPhrase('Approve orders', ''), 'Approve');
		assert.strictEqual(personStepPhrase('Load', 'Needs manual approval.'), 'manual approval');
		// the buttons silence it
		const withButtons = { ...filled, nodes: filled.nodes.map(n => n.id === 'appr' ? node('appr', 'Get approval', 'round-rect', comp('appr', 'button_group', { buttons: [{ id: 'b1', label: 'Approve' }] })) : n) };
		assert.ok(!problems(withButtons).includes('person_step_without_buttons'));
	});

	test('nodes that grow when cards are added push the nodes under them down: no overlap, nothing moves sideways', () => {
		// a skeleton laid out by the tool (nodes 60px apart), then the "fill it in" edit adds cards to every step
		const sk = applyWorkflowEdits({ nodes: [node('start', 'Start', 'circle', { x: 260, y: 40, width: 64, height: 64 })], links: [] }, [
			{ op: 'add_node', id: 'read', title: 'Read new orders', description: 'Read orders.csv and keep only orders created since the last run (last_run in config.json). Publish the new orders and their count.' },
			{ op: 'add_node', id: 'any', title: 'Any new orders?', shape: 'decision' },
			{ op: 'add_node', id: 'check', title: 'Check against limit', description: 'Read the USD limit from notes.md and flag every order above it.' },
			{ op: 'add_node', id: 'email', title: 'Email summary', description: 'Send the summary.' },
			{ op: 'add_node', id: 'end', title: 'End' },
			{ op: 'add_link', from: 'start', to: 'read' }, { op: 'add_link', from: 'read', to: 'any' },
			{ op: 'add_link', from: 'any', to: 'check', condition: 'new_count > 0' }, { op: 'add_link', from: 'any', to: 'end', condition: 'new_count == 0' },
			{ op: 'add_link', from: 'check', to: 'email' }, { op: 'add_link', from: 'email', to: 'end' }
		], { newId: p => `${p}_1` });
		assert.ok(sk.ok, sk.error);
		// a person placed a note beside the flow: it overlaps nothing and must stay put
		sk.data!.nodes.push(node('note', 'Sticky note', 'rect', { x: 900, y: 200, width: 200, height: 80 }));
		const before = new Map(sk.data!.nodes.map(n => [String(n.id), { x: Number(n.x), y: Number(n.y) }]));
		const card = (n: string, k: number) => ({ op: 'add_card', node: n, type: 'python', title: `Step ${n} ${k}`, settings: { pythonCode: 'OUTPUT = 1' } });
		const full = applyWorkflowEdits(sk.data, [card('read', 1), card('read', 2), card('check', 1), card('check', 2), card('check', 3), card('email', 1), card('email', 2), card('email', 3)], { newId: p => `${p}_2` });
		assert.ok(full.ok, full.error);
		const nodes = full.data!.nodes;
		assert.ok(Number(nodes.find(n => n.id === 'check')!.height) >= Number(sk.data!.nodes.find(n => n.id === 'check')!.height) + 3 * 28, 'the node grew');
		assert.deepStrictEqual(boxesOverlap(nodes), [], 'no two nodes overlap');
		for (const n of nodes) {
			assert.strictEqual(Number(n.x), before.get(String(n.id))!.x, `${String(n.id)} did not move sideways`);
		}
		assert.deepStrictEqual({ x: nodes.find(n => n.id === 'note')!.x, y: nodes.find(n => n.id === 'note')!.y }, { x: 900, y: 200 }, 'a node that overlaps nothing stays where the person put it');
		assert.ok(full.moved.includes('any') && full.moved.includes('check'), JSON.stringify(full.moved));
		// order top to bottom is kept
		const y = (id: string) => Number(nodes.find(n => n.id === id)!.y);
		assert.ok(y('read') < y('any') && y('any') < y('check') && y('check') < y('email'));
	});

	test('an overlap people made themselves (nothing this edit touched) is left alone', () => {
		const data = { nodes: [node('a', 'A', 'round-rect', { x: 0, y: 0 }), node('b', 'B', 'round-rect', { x: 10, y: 10 }), node('c', 'C', 'round-rect', { x: 600, y: 0 })] };
		assert.deepStrictEqual(separateOverlappingNodes(data, new Set(['c'])), []);
		assert.deepStrictEqual(separateOverlappingNodes(data, new Set(['a'])), ['b']);
		assert.strictEqual(data.nodes[1].y, 120);
	});

	test('conditions of links leaving the same node get places that do not overlap; a place set by a person is kept', () => {
		// UI-118: places come from placeLinkLabels (label boxes off nodes and off each other), saved with labelPositionAuto
		const r = applyWorkflowEdits({ nodes: [node('start', 'Start', 'circle'), node('d', 'Ok?', 'diamond'), node('a', 'A'), node('b', 'B'), node('c', 'C')], links: [{ id: 'keep', from: 'd', to: 'c', label: 'x == 3', labelPosition: 0.42 }] }, [
			{ op: 'add_link', from: 'd', to: 'a', condition: 'x == 1' }, { op: 'add_link', from: 'd', to: 'b', condition: 'x == 2' }, { op: 'add_link', from: 'start', to: 'd' }
		], { newId: (() => { let n = 0; return (p: string) => `${p}_3_${++n}`; })() });
		assert.ok(r.ok, r.error);
		const linkTo = (to: string) => r.data!.links.find(l => l.from === 'd' && l.to === to)!;
		assert.strictEqual(linkTo('c').labelPosition, 0.42);
		assert.strictEqual(linkTo('c').labelPositionAuto, undefined);
		for (const to of ['a', 'b']) {
			assert.ok(typeof linkTo(to).labelPosition === 'number' && linkTo(to).labelPositionAuto === true, JSON.stringify(linkTo(to)));
		}
		assert.strictEqual(r.data!.links.find(l => l.from === 'start')!.labelPosition, undefined, 'a single link without a condition is not touched');
	});

	test('the answer heading is asked for word for word; the Output rule is in the plan step', () => {
		assert.strictEqual(WHAT_I_ADDED_HEADING, 'What I added that you didn\'t mention');
		assert.ok(WORKFLOW_BUILD_GUIDANCE.includes(`word for word: ${WHAT_I_ADDED_HEADING}`));
		assert.match(WORKFLOW_BUILD_GUIDANCE, /not "Things I added"/);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /ONE Output card, in ONE last step/);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /"A run will NOT start" must be fixed/);
	});
});
