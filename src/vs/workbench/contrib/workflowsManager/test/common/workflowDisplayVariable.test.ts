/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, checkWorkflowGraph, displayVariables } from '../../common/workflowAiCanvas.js';

/*
 * AI-24: in a run of the builder benchmark a Display card showed {requirements_ticket}, but the card before it sets
 * {customer_ticket}. The tool said nothing, and the flow stopped there with a NameError.
 */

type Json = Record<string, unknown>;

suite('AI-24 a Display card with a variable nothing sets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const node = (id: string, label: string, type: string, extra: Json = {}): Json => ({ id, label, type, x: 0, y: 0, width: 240, height: 80, ...extra });
	const card = (id: string, type: string, extra: Json): Json => ({ id: `s${id}`, type: 'component', label: id, component: { id, type, label: id, ...extra } });
	const flow = (value: string, extra: Json = {}, more: readonly Json[] = []) => ({
		nodes: [node('s', 'Start', 'circle'), node('a', 'Plan', 'round-rect', {
			pipeline: [
				card('in', 'parameters', { parameters: [{ name: 'project', default_value: 'Site' }] }), card('make', 'create_tickets', { outputVariableName: 'customer_ticket', wfTicketType: 'note', wfTicketTitle: 'T' }),
				card('show', 'display', { wfDisplayValue: value, ...extra }), ...more
			]
		})],
		links: [{ id: 'l', from: 's', to: 'a', label: 'always' }]
	});
	const warnings = (data: unknown) => checkWorkflowGraph(data).filter(w => w.problem === 'unknown_variable');

	test('it is warned about, with the names that are there', () => {
		const [w, ...more] = warnings(flow('V1 Customer Requirements drafted: {requirements_ticket} for {project}'));
		assert.deepStrictEqual([w?.node, more.length], ['a', 0]);
		assert.strictEqual(w.message, `Card 'show' in node 'Plan' (a) shows {requirements_ticket}, but nothing in this workflow sets it: a run stops at this card. Correct the name (update_card, wfDisplayValue). The cards of this node set {customer_ticket}.`);
		assert.match(warnings(flow('f"{one} and {two}"'))[0].message, /shows \{one\}, \{two\}, but nothing in this workflow sets them/);
		assert.strictEqual(warnings(flow('requirements_ticket')).length, 1);
	});

	test('the AI reads it right after its change, and it is gone when the name is right', () => {
		const wrong = applyWorkflowEdits(flow('customer_ticket'), [{ op: 'update_card', node: 'a', card: 'show', settings: { wfDisplayValue: 'Made: {customer_tickets}' } }]);
		assert.ok(wrong.ok, wrong.error);
		assert.strictEqual(warnings(wrong.data).length, 1);
		const right = applyWorkflowEdits(wrong.data, [{ op: 'update_card', node: 'a', card: 'show', settings: { wfDisplayValue: 'Made: {customer_ticket}' } }]);
		assert.ok(right.ok, right.error);
		assert.deepStrictEqual(warnings(right.data), []);
	});

	test('no warning for what is set anywhere in the flow, for a card that is switched off, or for what only the run can tell', () => {
		const python = card('count', 'python', { pythonCode: 'total = 3\nOUTPUT = total' });
		assert.deepStrictEqual([
			flow('Made: {customer_ticket}'), flow('f"{customer_ticket.id} {project:>10} {customer_ticket[0]!r}"'), flow('{customer_ticket}'), flow('f"{total} {count}"', {}, [python]), flow('Run {ticketid} of {title}'),
			flow('{nobody}', { disabled: true }), flow(''), flow('"A plain text with {braces}"'), flow('f"{{literal}} {len(rows)}"'), flow('\', \'.join(x for x in names)')
		].map(d => warnings(d).length), Array.from({ length: 10 }, () => 0));
	});

	test('no warning for what an earlier step brings: its Inputs, its cards, a sub-workflow, its variables, an imported ticket', () => {
		const step = (id: string, extra: Json, ...pipeline: readonly Json[]) => node(id, id, 'round-rect', { ...extra, pipeline });
		const data = (value: string) => ({
			nodes: [
				node('s', 'Start', 'circle'),
				step('first', {}, card('in', 'parameters', { parameters: [{ name: 'month' }] }), card('Bank data', 'python', { pythonCode: 'rows = []\nfor r in range(3):\n    rows.append(r)\nOUTPUT = rows' })),
				step('second', { variables: [{ name: 'limit', value: '5' }], importedTickets: [{ ticketId: 'FIN-0004', ticketName: 'Old report' }] },
					card('sub', 'sub_workflow', { label: 'Yearly report', subWorkflowId: 'FIN-0002', outputVariableName: 'yearly' }), card('ask', 'prompt', { outputVariableName: 'summary', defaultContent: 'x' }), card('gate', 'button_group', { label: 'Approval', buttons: [{ id: 'b', label: 'OK' }] })),
				step('third', {}, card('show', 'display', { wfDisplayValue: value }))
			],
			links: [{ id: 'l1', from: 's', to: 'first' }, { id: 'l2', from: 'first', to: 'second' }, { id: 'l3', from: 'second', to: 'third' }]
		});
		for (const name of ['month', 'rows', 'yearly', 'yearly.total', 'yearly["total"]', 'summary', 'limit', 'FIN_0004', 'approval', 'status']) {
			assert.deepStrictEqual(warnings(data(`Now: {${name}} is there`)).map(w => w.message), [], name);
		}
		assert.strictEqual(warnings(data('Now: {total} is there')).length, 1);
	});

	test('no warning for what a Python card defines, and for the names every run starts with', () => {
		const code = 'import datetime\nfrom json import dumps as text_of\nclass Bank:\n    name = "x"\ndef tax(amount):\n    return amount\nfor line in [1, 2]:\n    print(line)\nwith open("a") as source:\n    pass';
		const data = (value: string) => flow(value, {}, [card('work', 'python', { pythonCode: code })]);
		for (const value of ['On {datetime.date.today()}', 'It is {Bank.name} now', 'Last line {line} read', '{source.name}', 'Now {CONTEXT["title"]} runs', '{TICKET_CONTEXT["title"]}', 'Today is {TODAY()} here', 'Tax is {tax(3)} now', '{title}', '{WORKFLOW_OUTPUTS}']) {
			assert.deepStrictEqual(warnings(data(value)).map(w => w.message), [], value);
		}
		assert.strictEqual(warnings(data('The {lines} are read')).length, 1);
	});

	test('the names a value reads for certain', () => {
		assert.deepStrictEqual(['f"{a} {a.b} {c:.2f} {len(d)} {{e}}"', 'Done: {a}', '{a} + {b}', 'a', 'None', '"{a}"', '1 + 2', ''].map(displayVariables),
			[['a', 'c'], ['a'], ['a', 'b'], ['a'], [], [], [], []]);
	});
});
