/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, WORKFLOW_EDIT_OPS } from '../../common/workflowAiCanvas.js';
import { canvasSelectionOf } from '../../browser/agentCanvasSelection.js';

/*
 * CI-147 (ANYAG-0637): selection-scoped canvas edits from Agent Central in the side bar: "make this box bigger"
 * (update_node width / height / scale), colours, "split this box into two" (split_node), and the selection the canvas
 * publishes (nodes and links with their titles).
 */

type Json = Record<string, unknown>;

const card = (id: string): Json => ({ id: `s_${id}`, type: 'component', label: id, component: { id: `c_${id}`, type: 'python', label: id, pythonCode: 'OUTPUT = 1' } });

function canvas(): Json {
	return {
		nodes: [
			{ id: 'start', type: 'circle', label: 'Start', x: 260, y: 40, width: 64, height: 64 },
			{ id: 'n1', type: 'round-rect', label: '1. Process Pipeline', x: 200, y: 160, width: 240, height: 140, pipeline: [card('Fetch'), card('Clean'), card('Report')] },
			{ id: 'n2', type: 'round-rect', label: '2. Send', x: 200, y: 600, width: 240, height: 80 },
			{ id: 'end', type: 'circle', label: 'End', x: 288, y: 800, width: 64, height: 64 }
		],
		links: [
			{ id: 'l1', from: 'start', to: 'n1' },
			{ id: 'l2', from: 'n1', to: 'n2', label: 'success', condition: 'success' },
			{ id: 'l3', from: 'n2', to: 'end' }
		]
	};
}

const byId = (data: Json | undefined, id: string) => ((data?.nodes as Json[]) ?? []).find(n => n.id === id) as Json;
const ids = (prefix: string) => { let i = 0; return (p: string) => `${p}_${prefix}${++i}`; };

suite('CI-147 selection-scoped canvas edits', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the new operations are listed', () => {
		assert.ok(WORKFLOW_EDIT_OPS.includes('split_node'));
	});

	test('"make this box bigger": scale grows only that node, keeps its place, nothing else changes', () => {
		const before = canvas();
		const r = applyWorkflowEdits(before, [{ op: 'update_node', node: 'n1', scale: 1.5 }]);
		assert.ok(r.ok, r.error);
		const n1 = byId(r.data, 'n1');
		assert.deepStrictEqual([n1.x, n1.y, n1.width, n1.height], [200, 160, 360, 210]);
		for (const id of ['start', 'n2', 'end']) {
			assert.deepStrictEqual(byId(r.data, id), byId(before, id), `${id} unchanged`);
		}
		assert.deepStrictEqual((r.data?.links as Json[]).map(l => [l.id, l.from, l.to, l.label]), (before.links as Json[]).map(l => [l.id, l.from, l.to, l.label]));
		assert.match(r.done[0], /size 360x210/);
	});

	test('width / height set the size; a circle stays round; limits and bad values are refused', () => {
		const r = applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', width: 400, height: 160 }, { op: 'update_node', node: 'start', width: 100 }]);
		assert.ok(r.ok, r.error);
		assert.deepStrictEqual([byId(r.data, 'n1').width, byId(r.data, 'n1').height], [400, 160]);
		assert.deepStrictEqual([byId(r.data, 'start').width, byId(r.data, 'start').height], [100, 100]);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', width: 5 }]).error ?? '', /"width" must be a number of canvas pixels from 40 to 1600/);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', scale: 9 }]).error ?? '', /"scale" must be a number from 0.25 to 4/);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', scale: 2, width: 300 }]).error ?? '', /either "scale" or "width"/);
	});

	test('a bigger node that would cover the node under it pushes that one down (no overlap)', () => {
		const r = applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', height: 500 }]);
		assert.ok(r.ok, r.error);
		assert.ok(Number(byId(r.data, 'n2').y) >= 160 + 500, 'n2 moved below');
		assert.deepStrictEqual(r.moved.includes('n2'), true);
	});

	test('colours: fill and text colour as hex', () => {
		const r = applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', color: '#10B981', text_color: '#ffffff' }]);
		assert.ok(r.ok, r.error);
		assert.deepStrictEqual([byId(r.data, 'n1').color, byId(r.data, 'n1').textColor], ['#10b981', '#ffffff']);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'update_node', node: 'n1', color: 'green' }]).error ?? '', /hex colour/);
	});

	test('"split this box into two": the new node takes the later cards and the outgoing links, the first links to it', () => {
		const before = canvas();
		const r = applyWorkflowEdits(before, [{ op: 'split_node', node: 'n1', id: 'n1b', title: '1b. Report', first_title: '1a. Prepare', move_cards_from: 2 }], { newId: ids('t') });
		assert.ok(r.ok, r.error);
		const a = byId(r.data, 'n1');
		const b = byId(r.data, 'n1b');
		assert.strictEqual(a.label, '1a. Prepare');
		assert.deepStrictEqual((a.pipeline as Json[]).map(s => s.label), ['Fetch', 'Clean']);
		assert.deepStrictEqual((b.pipeline as Json[]).map(s => s.label), ['Report']);
		assert.ok(Number(b.y) >= Number(a.y) + Number(a.height), 'the new node is under the first');
		const links = r.data?.links as Json[];
		assert.ok(links.some(l => l.from === 'n1' && l.to === 'n1b'), 'n1 -> n1b');
		assert.ok(links.some(l => l.id === 'l2' && l.from === 'n1b' && l.to === 'n2' && l.label === 'success'), 'outgoing link moved, condition kept');
		assert.ok(links.some(l => l.id === 'l1' && l.from === 'start' && l.to === 'n1'), 'incoming link unchanged');
		for (const id of ['start', 'end']) {
			assert.deepStrictEqual(byId(r.data, id), byId(before, id), `${id} unchanged`);
		}
		assert.strictEqual(byId(r.data, 'n2').label, '2. Send');
		assert.match(r.done[0], /split node n1 '1a. Prepare' into n1, n1b \('1b. Report'; 1 card\(s\) and 1 outgoing link\(s\) moved; linked n1 -> n1b\)/);
		assert.deepStrictEqual(r.created.nodes, { n1b: 'n1b' });
	});

	test('split_node: cards by title, no cards, and the refusals', () => {
		const r = applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'n1', title: 'Second', move_cards: ['Clean', 'c_Report'] }], { newId: ids('u') });
		assert.ok(r.ok, r.error);
		const second = ((r.data?.nodes as Json[]).find(n => n.label === 'Second'))!;
		assert.deepStrictEqual((second.pipeline as Json[]).map(s => s.label), ['Clean', 'Report']);
		assert.deepStrictEqual((byId(r.data, 'n1').pipeline as Json[]).map(s => s.label), ['Fetch']);
		const plain = applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'n2', title: 'Notify' }], { newId: ids('v') });
		assert.ok(plain.ok, plain.error);
		assert.strictEqual((plain.data?.nodes as Json[]).length, 5);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'start', title: 'x' }]).error ?? '', /only a step can be split/);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'n1' }]).error ?? '', /needs a "title"/);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'n1', title: 'x', move_cards: ['Nope'] }]).error ?? '', /has no card 'Nope'/);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'n1', title: 'x', move_cards_from: 7 }]).error ?? '', /"move_cards_from" must be a card index from 0 to 3/);
		assert.match(applyWorkflowEdits(canvas(), [{ op: 'split_node', node: 'n1', title: 'x', id: 'n2' }]).error ?? '', /already used/);
	});

	test('the canvas selection: nodes in picked order with titles, size and cards; links with both titles', () => {
		const data = canvas();
		const sel = canvasSelectionOf(data.nodes as never, data.links as never, ['n2', 'n1', 'gone'], ['l2']);
		assert.deepStrictEqual(sel, {
			kind: 'canvas',
			nodes: [
				{ id: 'n2', title: '2. Send', shape: 'step', width: 240, height: 80 },
				{ id: 'n1', title: '1. Process Pipeline', shape: 'step', width: 240, height: 140, cards: ['Fetch', 'Clean', 'Report'] }
			],
			links: [{ id: 'l2', from: 'n1', to: 'n2', fromTitle: '1. Process Pipeline', toTitle: '2. Send', condition: 'success' }]
		});
		assert.strictEqual(canvasSelectionOf(data.nodes as never, data.links as never, [], []), undefined);
	});

	// ---------------- CI-147 scope addition: richer selection edits ----------------

	/** start -> a -> b -> c -> end, a/b/c with cards, b also linked a -> c on "skip". */
	function chain(): Json {
		const step = (id: string, label: string, y: number, cards: string[]): Json => ({ id, type: 'round-rect', label, x: 200, y, width: 240, height: 120, pipeline: cards.map(card) });
		return {
			nodes: [
				{ id: 'start', type: 'circle', label: 'Start', x: 288, y: 20, width: 64, height: 64 },
				step('a', 'A', 140, ['A1', 'A2']), step('b', 'B', 340, ['B1']), step('c', 'C', 540, ['C1']),
				{ id: 'end', type: 'circle', label: 'End', x: 288, y: 760, width: 64, height: 64 }
			],
			links: [
				{ id: 's-a', from: 'start', to: 'a' }, { id: 'a-b', from: 'a', to: 'b' }, { id: 'b-c', from: 'b', to: 'c' },
				{ id: 'a-c', from: 'a', to: 'c', label: 'skip', condition: 'skip' }, { id: 'c-end', from: 'c', to: 'end' }
			]
		};
	}
	const edges = (d: Json | undefined) => ((d?.links as Json[]) ?? []).map(l => `${l.from}>${l.to}${l.label ? `:${l.label}` : ''}`).sort();
	const cardsOf = (d: Json | undefined, id: string) => ((byId(d, id)?.pipeline as Json[]) ?? []).map(st => (st.component as Json).label);
	const ok = (ops: Json[], data: Json = chain()) => { const r = applyWorkflowEdits(data, ops, { newId: ids('x') }); assert.ok(r.ok, r.error); return r; };

	test('update_node: move_by, text style, shape', () => {
		const r = ok([{ op: 'update_node', node: 'b', move_by: { dx: 40, dy: -20 }, text_style: { bold: true, italic: true, align: 'left', vertical_align: 'middle' }, shape: 'rect' }]);
		const b = byId(r.data, 'b');
		assert.deepStrictEqual([b.x, b.y, b.isBold, b.isItalic, b.textAlign, b.verticalAlign, b.type], [240, 320, true, true, 'left', 'center', 'rect']);
		assert.match(applyWorkflowEdits(chain(), [{ op: 'update_node', node: 'b', text_style: { bold: 'yes' } }]).error ?? '', /bold must be true or false/);
	});

	test('split_node into three parts: cards divided, chain a -> a2 -> a3, outgoing links from the last part', () => {
		const r = ok([{ op: 'split_node', node: 'a', parts: [{ title: 'A part 1' }, { id: 'a2', title: 'A part 2', cards: ['A2'] }, { id: 'a3', title: 'A part 3' }] }]);
		assert.deepStrictEqual([cardsOf(r.data, 'a'), cardsOf(r.data, 'a2'), cardsOf(r.data, 'a3')], [['A1'], ['A2'], []]);
		assert.deepStrictEqual(edges(r.data), ['a2>a3', 'a3>b', 'a3>c:skip', 'a>a2', 'b>c', 'c>end', 'start>a'].sort());
		assert.strictEqual(byId(r.data, 'a').label, 'A part 1');
	});

	test('merge_nodes: cards in flow order, links re-attached, inside links and duplicates removed', () => {
		const r = ok([{ op: 'merge_nodes', nodes: ['c', 'b'], title: 'B and C' }]);
		assert.strictEqual(byId(r.data, 'c'), undefined, 'c is gone');
		assert.strictEqual(byId(r.data, 'b').label, 'B and C');
		assert.deepStrictEqual(cardsOf(r.data, 'b'), ['B1', 'C1']);
		assert.deepStrictEqual(edges(r.data), ['a>b', 'a>b:skip', 'b>end', 'start>a'].sort());
		assert.match(applyWorkflowEdits(chain(), [{ op: 'merge_nodes', nodes: ['start', 'a'] }]).error ?? '', /cannot be merged/);
		assert.match(applyWorkflowEdits(chain(), [{ op: 'merge_nodes', nodes: ['a'] }]).error ?? '', /at least 2/);
	});

	test('merge_nodes: an unlinked copy comes after the node in the flow (the node is kept)', () => {
		const d = ok([{ op: 'duplicate_nodes', nodes: ['b'] }]);
		const copy = d.created.nodes.b;
		const r = ok([{ op: 'merge_nodes', nodes: [copy, 'b'] }], d.data);
		assert.ok(byId(r.data, 'b') && !byId(r.data, copy));
		assert.deepStrictEqual(cardsOf(r.data, 'b'), ['B1', 'B1 (2)']);
	});

	test('merge_nodes: two cards with the same title get different titles', () => {
		const d = chain();
		((byId(d, 'b').pipeline as Json[])[0].component as Json).label = 'A1';
		const r = ok([{ op: 'merge_nodes', nodes: ['a', 'b'] }], d);
		assert.deepStrictEqual(cardsOf(r.data, 'a'), ['A1', 'A2', 'A1 (2)']);
	});

	test('insert_node between two connected nodes keeps the condition on the first half', () => {
		const r = ok([{ op: 'insert_node', from: 'a', to: 'c', id: 'chk', title: 'Check skip', description: 'Make sure skipping is fine' }]);
		assert.deepStrictEqual(edges(r.data).filter(e => e.includes('chk')), ['a>chk:skip', 'chk>c']);
		assert.ok(!edges(r.data).includes('a>c:skip'));
		const r2 = ok([{ op: 'insert_node', link: 'b-c', title: 'Between', cards: [{ type: 'python', title: 'Mid', settings: { pythonCode: 'OUTPUT = 2' } }] }]);
		const mid = (r2.data?.nodes as Json[]).find(n => n.label === 'Between')!;
		assert.deepStrictEqual(cardsOf(r2.data, String(mid.id)), ['Mid']);
		assert.match(applyWorkflowEdits(chain(), [{ op: 'insert_node', from: 'a', to: 'end', title: 'x' }]).error ?? '', /no link from a to end/);
	});

	test('remove_node keep_flow: the flow stays connected around the removed step', () => {
		const r = ok([{ op: 'remove_node', node: 'b', keep_flow: true }]);
		assert.deepStrictEqual(edges(r.data), ['a>c', 'a>c:skip', 'c>end', 'start>a'].sort());
		const plain = ok([{ op: 'remove_node', node: 'b' }]);
		assert.deepStrictEqual(edges(plain.data), ['a>c:skip', 'c>end', 'start>a'].sort());
	});

	test('duplicate_nodes: copies with new ids, cards with new variables, inner links copied', () => {
		const r = ok([{ op: 'duplicate_nodes', nodes: ['b', 'c'] }]);
		const nb = r.created.nodes.b;
		const nc = r.created.nodes.c;
		assert.ok(nb && nc && nb !== 'b');
		assert.deepStrictEqual(cardsOf(r.data, nb), ['B1']);
		const comp = (byId(r.data, nb).pipeline as Json[])[0].component as Json;
		assert.notStrictEqual(comp.id, 'c_B1');
		assert.ok(edges(r.data).includes(`${nb}>${nc}`));
		assert.ok(Number(byId(r.data, nb).x) >= 200 + 240, 'beside the originals');
		assert.match(applyWorkflowEdits(chain(), [{ op: 'duplicate_nodes', nodes: ['start'] }]).error ?? '', /Start node cannot be duplicated/);
	});

	test('align, distribute and lay out only the selection', () => {
		const d = chain();
		byId(d, 'b').x = 260;
		byId(d, 'c').x = 320;
		const r = ok([{ op: 'align_nodes', nodes: ['a', 'b', 'c'], align: 'left' }], d);
		assert.deepStrictEqual(['a', 'b', 'c'].map(id => byId(r.data, id).x), [200, 200, 200]);
		const r2 = ok([{ op: 'align_nodes', nodes: ['a', 'b'], align: 'center' }], chain());
		assert.strictEqual(byId(r2.data, 'a').x, 200);
		const spread = chain();
		byId(spread, 'b').y = 280;
		const r3 = ok([{ op: 'distribute_nodes', nodes: ['a', 'b', 'c'], direction: 'vertical' }], spread);
		assert.deepStrictEqual(['a', 'b', 'c'].map(id => byId(r3.data, id).y), [140, 340, 540]);
		const r4 = ok([{ op: 'layout_nodes', nodes: ['c', 'a', 'b'], direction: 'horizontal', gap: 40 }]);
		assert.deepStrictEqual(['a', 'b', 'c'].map(id => byId(r4.data, id).x), [200, 480, 760]);
		assert.deepStrictEqual([byId(r4.data, 'start').x, byId(r4.data, 'end').y], [288, 760], 'other nodes stay');
		assert.match(applyWorkflowEdits(chain(), [{ op: 'align_nodes', nodes: ['a', 'b'], align: 'diagonal' }]).error ?? '', /"align" must be one of/);
	});

	test('move_card / copy_card: between nodes and reorder in a node', () => {
		const r = ok([{ op: 'move_card', node: 'a', card: 'A2', to_node: 'b', index: 0 }, { op: 'move_card', node: 'b', card: 'B1', index: 0 }]);
		assert.deepStrictEqual([cardsOf(r.data, 'a'), cardsOf(r.data, 'b')], [['A1'], ['B1', 'A2']]);
		const c = ok([{ op: 'copy_card', node: 'a', card: 'A1', to_node: 'c' }]);
		assert.deepStrictEqual(cardsOf(c.data, 'c'), ['C1', 'A1']);
		assert.strictEqual(c.created.cards.length, 1);
		assert.match(applyWorkflowEdits(chain(), [{ op: 'move_card', node: 'a', card: 'A1', to_node: 'end' }]).error ?? '', /Start \/ End node/);
	});

	test('update_link: reconnect, reverse, relabel, style', () => {
		const r = ok([{ op: 'update_link', link: 'a-c', new_to: 'end', condition: 'quick', style: 'dashed', color: '#ff0000' }]);
		const l = (r.data?.links as Json[]).find(x => x.id === 'a-c')!;
		assert.deepStrictEqual([l.from, l.to, l.label, l.style, l.color], ['a', 'end', 'quick', 'dashed', '#ff0000']);
		const rev = ok([{ op: 'update_link', from: 'b', to: 'c', reverse: true }]);
		assert.ok(edges(rev.data).includes('c>b'));
		assert.match(applyWorkflowEdits(chain(), [{ op: 'update_link', link: 'a-b' }]).error ?? '', /changes nothing/);
		assert.match(applyWorkflowEdits(chain(), [{ op: 'update_link', link: 'a-b', new_to: 'a' }]).error ?? '', /to itself/);
	});

	test('add_loop around the selection: counter, back link and exit condition', () => {
		const r = ok([{ op: 'add_loop', start: 'b', end: 'c', max: 4, until: 'ok == True' }]);
		assert.deepStrictEqual(byId(r.data, 'b').outputVariables, [{ name: 'attempt', initialValue: '0', expression: '+= 1' }]);
		assert.ok(edges(r.data).includes('c>b:not (ok == True) and attempt < 4'));
		assert.ok(edges(r.data).includes('c>end:(ok == True) or attempt >= 4'));
		const noExit = chain();
		noExit.links = (noExit.links as Json[]).filter(l => l.id !== 'c-end');
		assert.match(applyWorkflowEdits(noExit, [{ op: 'add_loop', start: 'b', end: 'c' }]).error ?? '', /give "exit_to"/);
		const withExit = ok([{ op: 'add_loop', start: 'b', end: 'c', exit_to: 'end', variable: 'tries' }], noExit);
		assert.ok(edges(withExit.data).includes('c>end:tries >= 3'));
	});

	test('add_branch: a new step on a condition, the other way gets the else condition, rejoins', () => {
		const r = ok([{ op: 'add_branch', from: 'b', id: 'err', title: 'Report error', condition: 'fail', else_condition: 'success', rejoin: 'end' }]);
		assert.ok(edges(r.data).includes('b>err:fail'));
		assert.ok(edges(r.data).includes('b>c:success'));
		assert.ok(edges(r.data).includes('err>end'));
		assert.match(applyWorkflowEdits(chain(), [{ op: 'add_branch', from: 'b', title: 'x' }]).error ?? '', /needs a "condition"/);
	});

	test('all or nothing: a bad operation after good ones changes nothing', () => {
		const r = applyWorkflowEdits(chain(), [{ op: 'merge_nodes', nodes: ['b', 'c'] }, { op: 'align_nodes', nodes: ['a', 'zz'], align: 'left' }]);
		assert.ok(!r.ok);
		assert.match(r.error ?? '', /Operation 2 \(align_nodes\).*no node 'zz'.*Nothing was changed/);
	});
});
