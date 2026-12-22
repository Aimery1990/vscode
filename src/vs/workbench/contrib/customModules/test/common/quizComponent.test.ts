/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	applyOpenScore, batchChunks, formatLocalTime, checkQuestionSource, chunkMaterial, countBlanks, describeQuizResult, distributeCounts, effectiveQuizConfig, extractJson,
	IQuizQuestion, normalizeAnswerText, normalizeContent, normalizeQuestion, normalizeQuestions, normalizeQuizTicketValue, parseGeneratedQuestions,
	parseOpenScore, pickQuizConfig, quizConfigProblems, quizMainOutput, quizMediaFiles, quizOwnSettings, scoreQuestion, scoreQuiz, shuffledFor, textContainsQuote
} from '../../common/quizComponent.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';
import { getComponentSpec } from '../../common/componentRegistry.js';

const single: IQuizQuestion = { id: 'q1', type: 'single', stem: [{ type: 'text', text: 'Capital of France?' }], options: [{ id: 'a', content: [{ type: 'text', text: 'Paris' }], correct: true }, { id: 'b', content: [{ type: 'text', text: 'Rome' }] }] };
const multiple: IQuizQuestion = { id: 'q2', type: 'multiple', stem: [{ type: 'text', text: 'Primes?' }], points: 2, options: [{ id: 'a', content: [{ type: 'text', text: '2' }], correct: true }, { id: 'b', content: [{ type: 'text', text: '3' }], correct: true }, { id: 'c', content: [{ type: 'text', text: '4' }] }] };
const fill: IQuizQuestion = { id: 'q3', type: 'fill', stem: [{ type: 'text', text: 'Water boils at ___ degrees in ___.' }], points: 2, blanks: [{ accepted: ['100', 'one hundred'] }, { accepted: ['Celsius'] }] };
const order: IQuizQuestion = { id: 'q4', type: 'order', stem: [{ type: 'text', text: 'Order the steps' }], points: 3, items: [{ id: 'i1', content: [{ type: 'text', text: 'Boil water' }] }, { id: 'i2', content: [{ type: 'image', file: 'quiz/cup.png' }] }, { id: 'i3', content: [{ type: 'text', text: 'Pour' }] }, { id: 'x1', content: [{ type: 'text', text: 'Freeze' }], exclude: true }] };
const open: IQuizQuestion = { id: 'q5', type: 'open', stem: [{ type: 'text', text: 'Why does ice float?' }], points: 4, keyPoints: ['less dense', 'hydrogen bonds'] };

suite('quizComponent (CI-220)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('content lists: strings, media parts, bad parts reported', () => {
		assert.deepStrictEqual(normalizeContent('Hi'), [{ type: 'text', text: 'Hi' }]);
		const problems: string[] = [];
		const c = normalizeContent([{ type: 'image', file: 'quiz/a.png', alt: 'map' }, { type: 'audio', file: 'talk.mp3', start: 30, end: 70, transcript: 'hello' }, { type: 'video', file: '../x.mp4' }, { type: 'gif' }, 'tail'], problems);
		assert.deepStrictEqual(c, [{ type: 'image', file: 'quiz/a.png', alt: 'map' }, { type: 'audio', file: 'talk.mp3', start: 30, end: 70, transcript: 'hello' }, { type: 'text', text: 'tail' }]);
		assert.strictEqual(problems.length, 2, problems.join('|'));
		assert.ok(problems[0].includes('attachments'));
		const bad: string[] = [];
		normalizeContent([{ type: 'audio', file: 'a.mp3', start: 50, end: 10 }], bad);
		assert.ok(bad[0].includes('"end"'));
	});

	test('question validation: every type, in plain words', () => {
		for (const q of [single, multiple, fill, order, open]) {
			assert.deepStrictEqual(normalizeQuestion(q, 0).problems, [], q.type);
		}
		assert.match(normalizeQuestion({ type: 'single', stem: 'x', options: [{ content: 'a', correct: true }, { content: 'b', correct: true }] }, 0).problems.join(), /exactly 1 correct/);
		assert.match(normalizeQuestion({ type: 'fill', stem: 'no blank', blanks: [{ accepted: ['a'] }] }, 1).problems.join(), /Question 2: mark each blank/);
		assert.match(normalizeQuestion({ type: 'fill', stem: 'a ___ b ___', blanks: [{ accepted: ['a'] }] }, 0).problems.join(), /2 blank\(s\).*1 answer list/);
		assert.match(normalizeQuestion({ type: 'order', stem: 'x', items: ['a', { content: 'b', exclude: true }] }, 0).problems.join(), /at least 2 items/);
		assert.match(normalizeQuestion({ type: 'open', stem: 'x' }, 0).problems.join(), /reference answer or key points/);
		assert.match(normalizeQuestion({ type: 'essay', stem: 'x' }, 0).problems.join(), /"type" must be one of/);
		// string shorthand of options / items and ids filled in
		const q = normalizeQuestion({ type: 'single', stem: 'x', options: ['a', { content: 'b', correct: true }] }, 0).question!;
		assert.deepStrictEqual(q.options!.map(o => o.id), ['a', 'b']);
		// duplicate question ids get a suffix
		assert.deepStrictEqual(normalizeQuestions([single, single]).questions.map(x => x.id), ['q1', 'q1_2']);
		assert.strictEqual(countBlanks(fill.stem), 2);
	});

	test('scoring: single, multiple (partial), fill (case / space / width tolerant), open pending then AI score', () => {
		assert.strictEqual(scoreQuestion(single, 'a').score, 1);
		assert.strictEqual(scoreQuestion(single, 'b').score, 0);
		assert.deepStrictEqual([scoreQuestion(multiple, ['a', 'b']).score, scoreQuestion(multiple, ['a']).score, scoreQuestion(multiple, ['a', 'c']).score, scoreQuestion(multiple, ['c']).score], [2, 1, 0, 0]);
		assert.strictEqual(scoreQuestion(multiple, ['a', 'b']).correct, true);
		assert.strictEqual(scoreQuestion(fill, ['  One   Hundred ', 'ｃｅｌｓｉｕｓ.']).score, 2, 'case, spaces, full width and a final dot do not matter');
		assert.strictEqual(scoreQuestion(fill, ['100', 'Kelvin']).score, 1);
		assert.strictEqual(normalizeAnswerText(' Ａ  b。'), 'a b');
		const p = scoreQuestion(open, 'because');
		assert.ok(p.pending && p.score === 0 && p.max === 4);
		const s = scoreQuestion(open, 'because', { score: 9, feedback: 'ok' });
		assert.strictEqual(s.score, 4, 'capped at max');
	});

	test('order scoring: exact order, a distractor put in, a wrong order, items left out', () => {
		assert.strictEqual(scoreQuestion(order, ['i1', 'i2', 'i3']).score, 3);
		assert.strictEqual(scoreQuestion(order, ['i1', 'i2', 'i3']).correct, true);
		assert.strictEqual(scoreQuestion(order, ['i1', 'i2', 'i3', 'x1']).score, 2, 'the distractor costs one third');
		assert.strictEqual(scoreQuestion(order, ['i1', 'i3', 'i2']).score, 2, 'longest right run 2 of 3');
		assert.strictEqual(scoreQuestion(order, ['i1']).score, 1);
		assert.strictEqual(scoreQuestion(order, ['x1']).score, 0, 'never below 0');
		assert.strictEqual(scoreQuestion(order, []).correct, false);
	});

	test('a whole attempt: totals, pending open question, AI score applied, sentence', () => {
		const qs = [single, multiple, fill, order, open];
		const r = scoreQuiz(qs, { q1: 'a', q2: ['a'], q3: ['100', 'celsius'], q4: ['i1', 'i2', 'i3'], q5: 'less dense water' }, { attempt: 2, startedAt: 0, submittedAt: 65000 });
		assert.deepStrictEqual([r.score, r.maxScore, r.pending, r.durationMs], [7, 12, 1, 65000]);
		assert.strictEqual(describeQuizResult(r), 'Score 7 / 12 (attempt 2, 1:05) - 1 written answer not scored yet');
		const r2 = applyOpenScore(r, open, { score: 3, feedback: 'Mention hydrogen bonds.', scoredBy: 'p / m' });
		assert.deepStrictEqual([r2.score, r2.pending], [10, 0]);
		assert.strictEqual(r2.questions[4].feedback, 'Mention hydrogen bonds.');
		const out = quizMainOutput({ quizQuestions: qs }, { quizLastResult: r2 });
		assert.strictEqual(out.score, 10);
		assert.match(String(out.summary), /^Score 10 \/ 12/);
	});

	test('card value: template + ticket, only what differs kept, media references survive a copy', () => {
		const template = pickQuizConfig({ type: 'quiz', quizQuestions: [single, order], quizGenerate: { counts: { single: 2, bogus: 3 }, difficulty: 'hard' } });
		assert.deepStrictEqual(template.quizGenerate, { counts: { single: 2 }, difficulty: 'hard' });
		// a ticket made from the template (template data are defaults): same questions, same media files
		const copied = effectiveQuizConfig(template, normalizeQuizTicketValue(JSON.stringify(quizOwnSettings(template, template))));
		assert.deepStrictEqual(copied.quizQuestions, template.quizQuestions);
		assert.deepStrictEqual(quizMediaFiles(copied.quizQuestions), ['quiz/cup.png']);
		// the ticket changes the questions and is taken: those are kept on the ticket
		const result = scoreQuiz([single], { q1: 'a' }, { attempt: 1, startedAt: 0, submittedAt: 1000 });
		const own = quizOwnSettings(template, { ...template, quizQuestions: [single] }, { quizLastResult: result, quizAttempts: 1, quizPlays: { 'q1#0': 2 } });
		assert.deepStrictEqual(Object.keys(own).sort(), ['quizAttempts', 'quizLastResult', 'quizPlays', 'quizQuestions']);
		const back = normalizeQuizTicketValue(JSON.stringify(own))!;
		assert.strictEqual(back.quizLastResult!.score, 1);
		assert.deepStrictEqual(back.quizPlays, { 'q1#0': 2 });
		assert.deepStrictEqual(effectiveQuizConfig(template, back).quizQuestions, [single]);
	});

	test('AI answer parsing: fenced JSON, bad answer -> problems (for the one retry), unknown media refused, tts kept', () => {
		const good = '```json\n{"questions":[{"type":"single","stem":"2+2?","options":[{"id":"a","content":"4","correct":true},{"id":"b","content":"5"}],"source":{"material":"m","quote":"two and two make four"},"tts":"Listen: two and two."}]}\n```';
		const p = parseGeneratedQuestions(good, new Set());
		assert.ok(p.ok);
		assert.strictEqual(p.questions[0].tts, 'Listen: two and two.');
		const bad = parseGeneratedQuestions('Sure! Here you go: {"questions":[{"type":"single","stem":"x","options":["a","b"]}]}');
		assert.strictEqual(bad.ok, false);
		assert.match(bad.problems.join(), /exactly 1 correct/);
		assert.strictEqual(parseGeneratedQuestions('no json at all').ok, false);
		const media = parseGeneratedQuestions('{"questions":[{"type":"open","stem":[{"type":"image","file":"quiz/x.png"},"What is shown?"],"reference":"a cat"}]}', new Set(['quiz/y.png']));
		assert.match(media.problems.join(), /unknown media file\(s\) quiz\/x\.png/);
		assert.deepStrictEqual(extractJson('text {"a": "}"} more'), { a: '}' });
		assert.deepStrictEqual(parseOpenScore('{"score": 7, "feedback": "Good"}', 4), { score: 4, feedback: 'Good' });
		assert.strictEqual(parseOpenScore('great answer', 4), undefined);
	});

	test('material chunking, batches and the share of questions per batch', () => {
		const long = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}. ${'word '.repeat(60)}`).join('\n\n');
		const chunks = chunkMaterial({ name: 'book.pdf', sections: [{ location: 'page 1', text: long }, { location: 'page 2', text: 'short' }, { location: 'page 3', text: '   ' }] }, 3000);
		assert.ok(chunks.length >= 4);
		assert.ok(chunks.every(c => c.text.length <= 3000));
		assert.strictEqual(chunks[0].location, 'page 1, part 1');
		assert.strictEqual(chunks[chunks.length - 1].location, 'page 2');
		assert.strictEqual(chunks.map(c => c.text).join(' ').replace(/\s+/g, ' ').length >= long.replace(/\s+/g, ' ').length - 10, true, 'no text lost');
		const batches = batchChunks(chunks, 6000);
		assert.ok(batches.every(b => b.reduce((s, c) => s + c.text.length, 0) <= 6000 || b.length === 1));
		const shares = distributeCounts({ single: 5, order: 1, fill: 0 }, [6000, 3000, 1000]);
		assert.strictEqual(shares.reduce((s, x) => s + (x.single ?? 0), 0), 5);
		assert.strictEqual(shares.reduce((s, x) => s + (x.order ?? 0), 0), 1);
		assert.ok(shares.every(x => x.fill === undefined));
		assert.ok((shares[0].single ?? 0) >= (shares[2].single ?? 0));
	});

	test('source check: quote found, quote missing, answer not in the source, unknown material', () => {
		const materials = new Map([['notes.md', 'Water boils at 100 degrees Celsius at sea level. Ice floats because it is less dense than water.']]);
		const q: IQuizQuestion = { ...fill, source: { material: 'notes.md', quote: 'water boils at 100 degrees celsius' } };
		assert.strictEqual(checkQuestionSource(q, materials), 'ok');
		assert.strictEqual(checkQuestionSource({ ...q, source: { material: 'notes.md', quote: 'Water freezes at minus forty' } }, materials), 'quote-not-found');
		assert.strictEqual(checkQuestionSource({ ...single, source: { material: 'notes.md', quote: 'Water boils at 100 degrees' } }, materials), 'answer-not-in-source');
		assert.strictEqual(checkQuestionSource({ ...q, source: { material: 'other.pdf', quote: 'x' } }, materials), 'material-not-found');
		assert.ok(textContainsQuote('水在海平面上一百度沸腾。', '一百度沸腾'), 'CJK without spaces');
		// a word repeated in the text counts once (found by the CI-220 harness)
		assert.ok(!textContainsQuote('Light is red, green and blue. Photosynthesis needs sunlight, water and carbon dioxide.', 'Photosynthesis needs moonlight and sugar.'));
		assert.ok(textContainsQuote('Photosynthesis needs sunlight, water and carbon dioxide.', 'photosynthesis needs sunlight water and CO2 dioxide'), 'a near quote');
	});

	test('registry and config validation know Quiz', () => {
		const spec = getComponentSpec('quiz')!;
		assert.ok(spec && spec.usableIn.includes('ticket') && !spec.usableIn.includes('node'));
		assert.deepStrictEqual(validateComponentConfig('quiz', { quizQuestions: [single, order], quizGenerate: { counts: { single: 1 } } }), []);
		const errs = validateComponentConfig('quiz', { quizQuestions: [{ type: 'single', stem: 'x', options: ['a'] }], quizGenerate: { difficulty: 'insane' } }).map(e => e.message).join(' | ');
		assert.match(errs, /needs at least 2 options/);
		assert.match(errs, /difficulty is easy, medium or hard/);
		assert.deepStrictEqual(quizConfigProblems({ quizQuestions: '[not json' }).map(p => p.prop), ['quizQuestions']);
	});

	test('the submit time is shown in local time like the "Executed: ..." lines', () => {
		const d = new Date(2026, 11, 21, 20, 52, 6);
		assert.strictEqual(formatLocalTime(d.toISOString()), '2026-12-21 20:52:06');
		assert.strictEqual(formatLocalTime('not a time'), 'not a time');
	});

	test('the learner order of options is the same each time and keeps every option', () => {
		const a = shuffledFor('q9', ['a', 'b', 'c', 'd', 'e']);
		assert.deepStrictEqual(a, shuffledFor('q9', ['a', 'b', 'c', 'd', 'e']));
		assert.deepStrictEqual([...a].sort(), ['a', 'b', 'c', 'd', 'e']);
	});
});
