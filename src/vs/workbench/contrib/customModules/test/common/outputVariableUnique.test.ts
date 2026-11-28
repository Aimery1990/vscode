/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import {
	findOutputVariableClash, generateUniqueOutputVariableName, getOutputVariableInfo, isExplicitOutputVariableName, outputVariableNameOf, resolveOutputVariableNames,
	validateOutputVariableName
} from '../../common/outputVariable.js';
import { publishStoredComponentResults } from '../../../workflowsManager/common/ticketRunContext.js';

const f = (id: string, label: string, type: string, extra: Partial<ICustomField> = {}): ICustomField => ({ id, label, type, ...extra } as ICustomField);

suite('Output variables are unique within a ticket / template (CI-72)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('"Check Checkout Nope" no longer takes the variable of "Checkout Nope"', () => {
		const git = f('checkout_nope', 'Checkout Nope', 'git');
		const check = f('check_checkout_nope', 'Check Checkout Nope', 'check');
		const names = resolveOutputVariableNames([git, check]);
		assert.strictEqual(names.get(git), 'checkout_nope');
		assert.strictEqual(names.get(check), 'check_checkout_nope', 'the full title key, not the generated checkout_nope');
		assert.strictEqual(getOutputVariableInfo(check)?.name, 'checkout_nope', 'without the list: the generated name (unchanged behavior)');
		assert.strictEqual(getOutputVariableInfo(check, [git, check])?.name, 'check_checkout_nope');
		assert.strictEqual(outputVariableNameOf(check, check.label, names), 'check_checkout_nope');
	});

	test('the earlier card keeps the name; later ones get the title key, then _2, _3', () => {
		const a = f('a', 'Notes', 'textarea');
		const b = f('b', 'Notes', 'textarea');
		const c = f('c', 'Notes', 'textarea');
		const names = resolveOutputVariableNames([a, b, c]);
		assert.deepStrictEqual([names.get(a), names.get(b), names.get(c)], ['notes', 'notes_2', 'notes_3']);
		assert.strictEqual(new Set(names.values()).size, 3);
	});

	test('an explicit name is never renamed: the automatic one moves out of its way', () => {
		const auto = f('a', 'Checkout Nope', 'git');
		const manual = f('b', 'Other', 'text', { outputVariableName: 'checkout_nope', outputVariableManual: true });
		const names = resolveOutputVariableNames([auto, manual]);
		assert.strictEqual(names.get(manual), 'checkout_nope');
		assert.notStrictEqual(names.get(auto), 'checkout_nope');
		// a stored name different from the generated one counts as chosen (YAML / AI), even without the manual flag
		assert.ok(isExplicitOutputVariableName(f('x', 'Automated Check', 'python', { outputVariableName: 'check_result' })));
		assert.ok(!isExplicitOutputVariableName(f('x', 'Notes', 'textarea', { outputVariableName: 'notes' })));
	});

	test('two explicit duplicates stay as they are and are reported (inline error), and picking a used name is refused', () => {
		const a = f('a', 'A', 'text', { outputVariableName: 'same', outputVariableManual: true });
		const b = f('b', 'B', 'text', { outputVariableName: 'same', outputVariableManual: true });
		const names = resolveOutputVariableNames([a, b]);
		assert.deepStrictEqual([names.get(a), names.get(b)], ['same', 'same']);
		assert.strictEqual(findOutputVariableClash(a, [a, b]), b);
		assert.strictEqual(findOutputVariableClash(f('c', 'C', 'text'), [a, f('c', 'C', 'text')]), undefined);
		const git = f('checkout_nope', 'Checkout Nope', 'git');
		const check = f('check_checkout_nope', 'Check Checkout Nope', 'check');
		assert.match(validateOutputVariableName('checkout_nope', [git, check], 'check_checkout_nope') ?? '', /"Checkout Nope" already uses the variable "checkout_nope"/);
		assert.strictEqual(validateOutputVariableName('check_checkout_nope', [git, check], 'check_checkout_nope'), undefined);
	});

	test('a card added or renamed gets a generated name that is unique among the others', () => {
		const git = f('checkout_nope', 'Checkout Nope', 'git');
		const added = f('new', 'Check Checkout Nope', 'check');
		assert.strictEqual(generateUniqueOutputVariableName(added, [git]), 'check_checkout_nope');
		assert.strictEqual(generateUniqueOutputVariableName(added, [git, added]), 'check_checkout_nope', 'its own stored name does not count');
		assert.strictEqual(generateUniqueOutputVariableName(f('n', 'Notes', 'textarea'), [f('m', 'Notes', 'textarea')]), 'notes_2');
		assert.strictEqual(generateUniqueOutputVariableName(f('n', 'Notes', 'textarea'), []), 'notes');
	});

	test('stored results are published under the unique names (a single card run)', () => {
		const git = f('checkout_nope', 'Checkout Nope', 'git');
		const check = f('check_checkout_nope', 'Check Checkout Nope', 'check');
		const meta = {
			'Checkout Nope': JSON.stringify({ gitLastResult: { ok: false, exitCode: 1, stdout: '', stderr: 'error: pathspec', command: 'git checkout nope' } }),
			'Check Checkout Nope': JSON.stringify({ checkValue: '{checkout_nope}', checkLastResult: { passed: true, actual: 'error: pathspec', expected: 'x' } })
		};
		const ctx: Record<string, unknown> = {};
		publishStoredComponentResults(ctx, [git, check], meta);
		assert.strictEqual(ctx['checkout_nope'], 'error: pathspec', 'the git card keeps its variable');
		assert.strictEqual(ctx['check_checkout_nope'], true);
	});
});
