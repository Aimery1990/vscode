/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IQuizQuestion, isQuizAnswered, QuizQuestionType, quizStemLine, quizTypeGroups } from '../../common/quizComponent.js';

const q = (id: string, type: QuizQuestionType, extra: Partial<IQuizQuestion> = {}): IQuizQuestion => ({ id, type, stem: [{ type: 'text', text: id }], ...extra });

suite('UI-213 folded quiz', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('groups by type in the order of first appearance; the questions keep their numbers', () => {
		const groups = quizTypeGroups([q('a', 'fill'), q('b', 'single'), q('c', 'fill')]);
		assert.deepStrictEqual(groups.map(g => [g.type, g.entries.map(e => `${e.index + 1}${e.q.id}`)]), [['fill', ['1a', '3c']], ['single', ['2b']]]);
		assert.deepStrictEqual(quizTypeGroups([]), []);
	});

	test('answered: text, a choice, every blank', () => {
		const fill = q('f', 'fill', { blanks: [{ accepted: ['x'] }, { accepted: ['y'] }] });
		const holes: string[] = new Array(2);
		holes[1] = 'y';
		assert.deepStrictEqual([
			isQuizAnswered(q('s', 'single'), 'a'), isQuizAnswered(q('m', 'multiple'), []), isQuizAnswered(q('m', 'multiple'), ['a']),
			isQuizAnswered(q('o', 'open'), '  '), isQuizAnswered(q('o', 'open'), undefined),
			isQuizAnswered(fill, ['x', '']), isQuizAnswered(fill, holes), isQuizAnswered(fill, ['x', 'y'])
		], [true, false, true, false, false, false, false, true]);
	});

	test('one line of a question', () => {
		assert.strictEqual(quizStemLine([{ type: 'text', text: 'Two\n  lines' }]), 'Two lines');
		assert.strictEqual(quizStemLine([{ type: 'image', file: 'flag.png' }]), '[image: flag.png]');
		assert.strictEqual(quizStemLine([]), 'No text yet');
	});
});
