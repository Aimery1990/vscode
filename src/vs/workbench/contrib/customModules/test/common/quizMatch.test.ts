/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { answerTexts, buildGeneratePrompt, buildRegeneratePrompt, checkQuestionSource, distributeCounts, IQuizQuestion, isQuizAnswered, matchConnect, matchRightItems, normalizeQuestion, parseGeneratedQuestions, pickQuizConfig, questionSummary, quizConfigProblems, quizMediaFiles, QUIZ_GENERATE_SYSTEM, scoreQuestion } from '../../common/quizComponent.js';
import { buildQuizPaperHtml, optionLetter, quizPaperMediaFiles } from '../../common/quizExport.js';

const t = (text: string) => [{ type: 'text' as const, text }];
const Q: IQuizQuestion = {
	id: 'q1', type: 'match', points: 3, stem: t('Match the animals'),
	pairs: [{ id: 'p1', left: t('Cat'), right: t('Meow') }, { id: 'p2', left: t('Dog'), right: t('Bark') }, { id: 'p3', left: [{ type: 'image', file: 'quiz/cow.png' }], right: t('Moo') }],
	extras: [{ id: 'x1', content: t('Tweet') }]
};

suite('Quiz - matching (CI-303)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('scoring: an equal part of the points per right pair; a right item counts once', () => {
		const s = (a: string[] | undefined) => { const r = scoreQuestion(Q, a); return [r.score, r.max, r.correct]; };
		assert.deepStrictEqual([s(['p1', 'p2', 'p3']), s(['p1', 'p3', 'p2']), s(['p1', '', 'p3']), s(['x1', 'p2', '']), s([]), s(undefined), s(['p1', 'p1', 'p1']), s(['p2', 'p2', ''])],
			[[3, 3, true], [1, 3, false], [2, 3, false], [1, 3, false], [0, 3, false], [0, 3, false], [1, 3, false], [0, 3, false]]);
	});

	test('answered only when every left item has a line; one line per item', () => {
		assert.deepStrictEqual([isQuizAnswered(Q, ['p1', '', 'p3']), isQuizAnswered(Q, ['p1', 'p2']), isQuizAnswered(Q, ['x1', 'p2', 'p3'])], [false, false, true]);
		assert.deepStrictEqual([matchConnect([], 1, 'p1', 3), matchConnect(['p1', '', ''], 2, 'p1', 3), matchConnect(['p1', 'p2', ''], 0, 'x1', 3), matchConnect(['p1', 'p2', ''], 1, '', 3)], [['', 'p1', ''], ['', '', 'p1'], ['x1', 'p2', ''], ['p1', '', '']]);
	});

	test('the right side: always the same order, never every item next to its partner', () => {
		assert.deepStrictEqual(matchRightItems(Q), matchRightItems(Q));
		for (let i = 0; i < 60; i++) {
			const q = { ...Q, id: `m${i}`, pairs: Q.pairs!.slice(0, 2), extras: [] };
			assert.notDeepStrictEqual(matchRightItems(q).map(x => x.id), ['p1', 'p2'], q.id);
		}
	});

	test('read from tools and the AI: ids given, short forms; what is wrong is said', () => {
		const ok = normalizeQuestion({ type: 'match', stem: 'S', pairs: [{ left: 'a', right: '1' }, ['b', '2']], extras: ['3', { content: '4' }] }, 0);
		assert.deepStrictEqual(ok.problems, []);
		assert.deepStrictEqual([ok.question?.pairs?.map(p => p.id), ok.question?.extras], [['p1', 'p2'], [{ id: 'x1', content: t('3') }, { id: 'x2', content: t('4') }]]);
		const wrong = (raw: object) => normalizeQuestion({ type: 'match', stem: 'S', ...raw }, 0).problems.join('; ');
		assert.match(wrong({ pairs: [{ left: 'a', right: '1' }] }), /at least 2 pairs/);
		assert.match(wrong({ pairs: [{ left: 'a', right: '1' }, { left: 'b' }] }), /a left and a right side/);
		assert.match(wrong({ pairs: [{ left: 'a', right: 'Red' }, { left: 'b', right: ' red.' }] }), /two right items are the same/);
		assert.match(wrong({ pairs: [{ left: 'a', right: '1' }, { left: 'b', right: '2' }], extras: ['2'] }), /two right items are the same/);
		assert.match(wrong({ pairs: [{ left: 'a', right: '1' }, { left: 'A', right: '2' }] }), /two left items are the same/);
		assert.match(wrong({ pairs: [{ id: 'z', left: 'a', right: '1' }, { id: 'z', left: 'b', right: '2' }] }), /must be different/);
		assert.deepStrictEqual(quizConfigProblems({ quizQuestions: [Q], quizGenerate: { counts: { match: 2 } } }), []);
		assert.deepStrictEqual(quizMediaFiles([Q]), ['quiz/cow.png']);
	});

	test('AI: asked for with its count, parsed, checked against the source, described for Regenerate', () => {
		assert.match(QUIZ_GENERATE_SYSTEM, /6\. "match": "pairs"/);
		assert.match(buildGeneratePrompt([{ material: 'm', location: '', text: 'x' }], { match: 2 }, {}), /Write exactly these questions: 2 x "match"\./);
		assert.deepStrictEqual(pickQuizConfig({ quizGenerate: { counts: { match: 3 } } }).quizGenerate?.counts, { match: 3 });
		assert.deepStrictEqual(distributeCounts({ match: 3 }, [100, 100]).map(c => c.match).sort(), [1, 2]);
		const parsed = parseGeneratedQuestions('```json\n{"questions":[{"type":"match","stem":"Match","pairs":[{"left":"Cat","right":"Meow"},{"left":"Dog","right":"Bark"}],"extras":["Moo"],"source":{"material":"m","quote":"The cat says meow and the dog says bark"}}]}\n```');
		assert.strictEqual(parsed.ok, true);
		const q = parsed.questions[0].question;
		assert.strictEqual(checkQuestionSource(q, new Map([['m', 'We heard it: the cat says meow and the dog says bark.']])), 'ok');
		assert.strictEqual(checkQuestionSource({ ...q, pairs: [...q.pairs!, { id: 'p9', left: t('Fox'), right: t('Ring-ding') }] }, new Map([['m', 'We heard it: the cat says meow and the dog says bark.']])), 'answer-not-in-source');
		assert.deepStrictEqual(answerTexts(q), ['Cat', 'Meow', 'Dog', 'Bark']);
		assert.strictEqual(questionSummary(Q), '[match] Match the animals; pairs: Cat = Meow | Dog = Bark | [image: quiz/cow.png] = Moo; fits nothing: Tweet');
		assert.match(buildRegeneratePrompt(Q, [], {}, []), /1 x "match"/);
	});

	test('download: two columns to write letters in; the pairs only in the answer key', () => {
		const html = (includeAnswers: boolean) => buildQuizPaperHtml([Q], { title: 'T', date: 'D', includeAnswers, format: 'html', media: new Map([['quiz/cow.png', { dataUrl: 'data:image/png;base64,AAAA' }]]) });
		const paper = html(false);
		assert.ok(paper.includes('Matching') && paper.includes('Some letters belong to nothing') && ['Cat', 'Dog', 'Meow', 'Bark', 'Moo', 'Tweet', 'AAAA'].every(x => paper.includes(x)));
		assert.ok(!/Belongs to nothing|key-row"/.test(paper));
		const letter = (id: string) => optionLetter(matchRightItems(Q).findIndex(x => x.id === id));
		const key = html(true);
		for (const [i, id] of ['p1', 'p2', 'p3'].entries()) { assert.ok(key.includes(`<b>${i + 1} - ${letter(id)}</b>`), id); }
		assert.ok(key.includes(`Belongs to nothing: ${letter('x1')}`));
		assert.deepStrictEqual(quizPaperMediaFiles([Q], 'pdf', false), [{ file: 'quiz/cow.png', kind: 'image' }]);
	});
});
