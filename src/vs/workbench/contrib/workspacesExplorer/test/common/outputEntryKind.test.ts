/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { findOutputEntrySource, IOutputEntrySource, outputEntryKind } from '../../common/outputEntryKind.js';

suite('outputEntryKind (UI-55)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const components: IOutputEntrySource[] = [
		{ id: 'job_info_summary', label: 'Linkedin Job Info Summary', type: 'python' },
		{ id: 'working_experience_summary', label: 'Working Experience Summary', type: 'textarea' },
		{ id: 'ai_prompt_1', label: 'AI Prompt 1', type: 'prompt' },
		{ id: 'summary_prompt', label: 'Summarize', type: 'prompt' },
		{ id: 'rapid_table_check', label: 'Rapid Table Check', type: 'text' },
		{ id: 'browser_notes', label: 'Browser Notes', type: 'textarea' },
		{ id: 'fetch', label: 'Fetch', type: 'http_request' },
		{ id: 'rows', label: 'Rows', type: 'table' },
		{ id: 'output_1', label: 'Output', type: 'output' },
	];
	const kindOf = (...names: string[]) => outputEntryKind(findOutputEntrySource(components, names));

	test('a "summary" entry from a non-prompt component is not a prompt', () => {
		assert.strictEqual(kindOf('Linkedin Job Info Summary'), 'python');
		assert.strictEqual(kindOf('working_experience_summary'), 'other');
		assert.strictEqual(kindOf('Working Experience Summary'), 'other');
	});

	test('a real AI prompt entry is a prompt, whatever its name', () => {
		assert.strictEqual(kindOf('AI Prompt 1'), 'prompt');
		assert.strictEqual(kindOf('ai_prompt_1'), 'prompt');
		assert.strictEqual(kindOf('Summarize'), 'prompt');
	});

	test('other names do not decide the kind either (table / api / browser / http substrings)', () => {
		assert.strictEqual(kindOf('Rapid Table Check'), 'other');
		assert.strictEqual(kindOf('Browser Notes'), 'other');
		assert.strictEqual(kindOf('Fetch'), 'http_request');
		assert.strictEqual(kindOf('Rows'), 'table');
	});

	test('an entry with no source component is "other", even if named like a prompt', () => {
		assert.strictEqual(kindOf('My Prompt Summary Instruction'), 'other');
		assert.strictEqual(outputEntryKind(undefined), 'other');
		assert.strictEqual(outputEntryKind({ type: 'constructor' }), 'other');
		assert.strictEqual(findOutputEntrySource(undefined, ['x']), undefined);
	});

	test('the Output component itself is never a source; names are tried in order', () => {
		assert.strictEqual(findOutputEntrySource(components, ['Output']), undefined);
		assert.strictEqual(findOutputEntrySource(components, ['nope', '', 'rows'])?.label, 'Rows');
		assert.strictEqual(findOutputEntrySource(components, ['Fetch', 'Rows'])?.label, 'Fetch');
	});

	test('each runnable type maps to its kind', () => {
		for (const t of ['prompt', 'browser', 'python', 'parameters', 'table', 'ssh', 'http_request'] as const) {
			assert.strictEqual(outputEntryKind({ type: t }), t);
		}
		for (const t of ['text', 'textarea', 'number', 'output', undefined]) {
			assert.strictEqual(outputEntryKind({ type: t }), 'other');
		}
	});
});
