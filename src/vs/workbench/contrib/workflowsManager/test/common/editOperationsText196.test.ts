/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { coerceArgsToSchema, parseJsonValueText } from '../../../aiAgent/common/toolArgs.js';
import { applyWorkflowEdits } from '../../common/workflowAiCanvas.js';
import { braceCall7, concatCall10, extraBracketCall17 } from './fixtures/ci196BadOperations.js';

/*
 * CI-196 (ANYAG-0856): in the CI-173 benchmark run CI196-A1 the model sent anyagent_edit_workflow "operations" as a JSON
 * string 14 times; the error only said "must be a non-empty list", so it kept guessing. Now a string (also
 * double-escaped) is read as the list, and text that is not valid JSON says where it breaks, with one short example.
 */
suite('CI-196 anyagent_edit_workflow: operations sent as JSON text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const canvas = () => ({ nodes: [{ id: 'start', type: 'circle', label: 'Start', x: 0, y: 0, width: 64, height: 64 }], links: [] });
	const ops = [{ op: 'add_node', id: 'spec', title: 'Write Spec' }, { op: 'add_link', from: 'start', to: 'spec' }];

	test('a JSON string, a double-escaped one and one with a leading newline are read as the list', () => {
		for (const text of [JSON.stringify(ops), `\n${JSON.stringify(ops)}\n`, JSON.stringify(JSON.stringify(ops))]) {
			const r = applyWorkflowEdits(canvas(), text, { newId: p => `${p}_x` });
			assert.ok(r.ok, r.error);
			assert.ok(r.data!.nodes.some(n => n.id === 'spec') && r.data!.links.length === 1, text.slice(0, 40));
		}
		// the shared loop does the same for any list parameter (CI-175 coercion), double-escaped included
		const schema = { type: 'object', properties: { operations: { type: 'array' } } };
		assert.deepStrictEqual(coerceArgsToSchema({ operations: JSON.stringify(JSON.stringify(ops)) }, schema).args.operations, ops);
	});

	test('the exact bad values of CI196-A1: refused with the parser error, the position, the text around it and one example', () => {
		for (const [name, text, at] of [['braceCall7', braceCall7, 1103], ['concatCall10', concatCall10, 845], ['extraBracketCall17', extraBracketCall17, 412]] as const) {
			const read = parseJsonValueText(text);
			assert.strictEqual(read.ok, false, name);
			if (read.ok) {
				continue;
			}
			assert.strictEqual(read.at, at, name);
			const r = applyWorkflowEdits(canvas(), text);
			assert.strictEqual(r.ok, false, name);
			assert.match(r.error!, new RegExp(`^Nothing was changed: "operations" is not valid JSON \\(.*position ${at}; near: .* <HERE> .*\\)\\. Send "operations" as a JSON list, not a string; every value must be plain JSON \\(no \\+ between strings\\)\\. Example: \\[\\{"op": "add_node"`), name);
			assert.ok(r.error!.length < 700, `${name}: the message stays short (${r.error!.length})`);
		}
		// the concatenation is shown where it breaks
		const c = parseJsonValueText(concatCall10);
		assert.ok(!c.ok && c.near!.includes('<HERE>') && /projectDomain/.test(c.near!));
	});
});
