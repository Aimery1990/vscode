/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildTicketTypeChoice, canonicalTicketType, findTicketTypeTemplate, ticketTypeLabel, ticketTypeNotFoundError } from '../../common/ticketTypeChoice.js';
import { applyWorkflowEdits } from '../../../workflowsManager/common/workflowAiCanvas.js';

/*
 * CI-154 (ANYAG-0662): the Ticket Type dropdown of the ticket cards shows the stored type whatever form it is in
 * (template id, name, other spelling); a type no template has is shown as "(not found)"; the AI stores the id.
 */
suite('CI-154 ticket card Ticket Type', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const templates = [
		{ id: 'vmodel-spec', name: 'V-Model Spec Document' },
		{ id: 'task', name: 'Task' },
		{ id: 'freestyle', name: 'Freestyle' }
	];
	const opts = { placeholder: '-- Select Ticket Type --', consequence: 'Running this card will fail and create no ticket.', allowSubWorkflow: true };
	const selected = (stored: string) => buildTicketTypeChoice(templates, stored, opts).options.filter(o => o.selected).map(o => o.value);

	test('id, name and other spellings find the same template; the stored form is the id', () => {
		for (const v of ['vmodel-spec', 'VMODEL-SPEC', 'V-Model Spec Document', 'vmodel_spec', 'vmodel spec']) {
			assert.strictEqual(findTicketTypeTemplate(templates, v)?.id, 'vmodel-spec', v);
			assert.strictEqual(canonicalTicketType(templates, v), 'vmodel-spec', v);
		}
		assert.strictEqual(findTicketTypeTemplate(templates, 'ghost'), undefined);
		assert.strictEqual(canonicalTicketType(templates, 'ghost'), 'ghost', 'an unknown type is kept as given');
		assert.strictEqual(canonicalTicketType(templates, '{kind}'), '{kind}', 'a variable is kept');
		assert.strictEqual(canonicalTicketType(templates, 'Sub-Workflow'), 'sub_workflow');
	});

	test('the dropdown: options are template ids labelled by name; the stored type is selected in any form', () => {
		const choice = buildTicketTypeChoice(templates, 'vmodel-spec', opts);
		assert.deepStrictEqual(choice.options.map(o => o.value), ['', 'vmodel-spec', 'task', 'job', 'project', 'case', 'issue', 'note', 'workflow'], 'Freestyle is not offered; built-in types are (CI-228: no Analysis)');
		assert.strictEqual(choice.options[1].label, 'V-Model Spec Document (vmodel-spec)');
		assert.strictEqual(ticketTypeLabel({ id: 'task', name: 'Task' }), 'Task');
		assert.strictEqual(choice.warning, undefined);
		assert.deepStrictEqual(selected('vmodel-spec'), ['vmodel-spec']);
		assert.deepStrictEqual(selected('V-Model Spec Document'), ['vmodel-spec'], 'old cards store the name');
		assert.deepStrictEqual(selected(''), ['']);
	});

	test('a type no template has: its own "(not found)" option, selected, and a plain warning', () => {
		const choice = buildTicketTypeChoice(templates, 'ghost-type', opts);
		assert.deepStrictEqual(choice.options.filter(o => o.selected), [{ value: 'ghost-type', label: 'ghost-type (not found)', selected: true }]);
		assert.strictEqual(choice.missing, 'ghost-type');
		assert.match(String(choice.warning), /^No template has the Ticket Type "ghost-type".*Running this card will fail and create no ticket\. Choose a Ticket Type from the list/);
		assert.ok(choice.options.some(o => o.value === 'task'), 'the templates are still offered');
		assert.strictEqual(buildTicketTypeChoice(templates, 'sub_workflow', opts).warning, undefined, 'Sub-Workflow is a built-in type');
		assert.strictEqual(buildTicketTypeChoice(templates, '{kind}', opts).warning, undefined, 'a variable is set when the workflow runs');
		assert.match(ticketTypeNotFoundError('ghost-type', templates), /^Ticket type "ghost-type" was not found: .*no ticket was created\. Choose an existing Ticket Type \(vmodel-spec, task, job, .*workflow\)/);
	});

	test('the AI workflow tool stores the template id; a type no template has is refused (nothing changed)', () => {
		const base = { nodes: [{ id: 'n1', type: 'round-rect', label: 'Spec', x: 0, y: 0, width: 240, height: 80, pipeline: [] }], links: [] };
		const ok = applyWorkflowEdits(base, [{ op: 'add_card', node: 'n1', type: 'create_tickets', title: 'Create SRS Ticket', settings: { wfTicketType: 'V-Model Spec Document', wfTicketTitle: 'SRS' } }], { ticketTypes: templates });
		assert.ok(ok.ok, ok.error);
		const card = (ok.data!.nodes[0].pipeline as { component: Record<string, unknown>; expression: string }[])[0];
		assert.strictEqual(card.component.wfTicketType, 'vmodel-spec');
		assert.match(card.expression, /ticket_type="vmodel-spec"/);
		const bad = applyWorkflowEdits(base, [{ op: 'add_card', node: 'n1', type: 'create_tickets', title: 'Create', settings: { wfTicketType: 'ghost-type' } }], { ticketTypes: templates });
		assert.strictEqual(bad.ok, false);
		assert.match(String(bad.error), /wfTicketType 'ghost-type': no template has this id or name\. Use a template id: vmodel-spec, task/);
		const noList = applyWorkflowEdits(base, [{ op: 'add_card', node: 'n1', type: 'create_tickets', title: 'Create', settings: { wfTicketType: 'Anything' } }]);
		assert.ok(noList.ok, 'without the template list the type is stored as given');
	});
	test('CI-228: creating a retired type (Analysis, AI Agent) gives its own plain message', () => {
		assert.match(ticketTypeNotFoundError('analysis', []), /^Nothing was created: the "Analysis" ticket type \(analysis\) was removed\./);
		assert.match(ticketTypeNotFoundError('Agent', []), /"AI Agent" ticket type \(agent\) was removed/);
		assert.match(ticketTypeNotFoundError('ghost', []), /Ticket type "ghost" was not found/);
	});
});
