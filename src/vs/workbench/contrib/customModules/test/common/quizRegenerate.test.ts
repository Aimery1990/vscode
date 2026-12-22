/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildRegeneratePrompt, IQuizChunk, IQuizQuestion, pickRegenerateChunks, questionSummary } from '../../common/quizComponent.js';

const t = (text: string) => [{ type: 'text' as const, text }];
const old: IQuizQuestion = { id: 'q2', type: 'single', stem: t('Which river is the longest in Africa?'), options: [{ id: 'a', content: t('Nile'), correct: true }, { id: 'b', content: t('Congo') }], source: { material: 'notes.pdf', location: 'page 2', quote: 'The Nile is long.' } };
const other: IQuizQuestion = { id: 'q1', type: 'fill', stem: t('The highest mountain is ___.'), blanks: [{ accepted: ['Kilimanjaro'] }] };
const chunks: IQuizChunk[] = [
	{ material: 'summary.md', location: 'section 1', text: 'Summary text.' },
	{ material: 'notes.pdf', location: 'page 1', text: 'Page one text.' },
	{ material: 'notes.pdf', location: 'page 2', text: 'Page two text about the Nile.' }
];

suite('quiz regenerate (CI-226)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('chunks: the cited material only, the cited location first; no source: all; none: empty', () => {
		assert.deepStrictEqual(pickRegenerateChunks(chunks, old.source).map(c => c.location), ['page 2', 'page 1']);
		assert.deepStrictEqual(pickRegenerateChunks(chunks, undefined).length, 3);
		assert.deepStrictEqual(pickRegenerateChunks([], old.source), []);
		assert.deepStrictEqual(pickRegenerateChunks(chunks, { material: 'gone.pdf' }).length, 3);
		assert.deepStrictEqual(pickRegenerateChunks(chunks, old.source, 20).map(c => c.location), ['page 2'], 'one call only');
	});

	test('prompt with material: one question of the same type, the material, the old question, do-not-repeat list, note', () => {
		const p = buildRegeneratePrompt(old, [other], { difficulty: 'hard', language: 'French' }, pickRegenerateChunks(chunks, old.source), [], 'make it easier');
		assert.ok(p.includes('Write exactly these questions: 1 x "single".'));
		assert.ok(p.includes('Difficulty: hard.') && p.includes('in French'));
		assert.ok(p.includes('=== material: notes.pdf | location: page 2 ===') && !p.includes('summary.md'));
		assert.ok(p.includes('REPLACE THIS QUESTION') && p.includes('Which river is the longest in Africa?') && p.includes('(notes.pdf, page 2)'));
		assert.ok(p.includes('DO NOT REPEAT') && p.includes('The highest mountain is ___.') && p.includes('Kilimanjaro'));
		assert.ok(p.includes('NOTE FROM THE TEACHER for the new question: make it easier'));
	});

	test('prompt without material: from the question itself, no note line when empty', () => {
		const p = buildRegeneratePrompt({ ...old, source: undefined }, [], {}, [], [], '  ');
		assert.ok(p.includes('There is no study material') && p.includes('1 x "single"'));
		assert.ok(!p.includes('MATERIAL:') && !p.includes('NOTE FROM') && !p.includes('DO NOT REPEAT'));
		assert.strictEqual(questionSummary(other), '[fill] The highest mountain is ___.; blanks: Kilimanjaro');
	});
});
