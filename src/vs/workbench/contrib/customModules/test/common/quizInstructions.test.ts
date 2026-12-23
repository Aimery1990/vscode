/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	buildGeneratePrompt, buildRegeneratePrompt, effectiveQuizConfig, IQuizChunk, IQuizQuestion, normalizeQuizTicketValue, parseGeneratedQuestions,
	pickQuizConfig, quizConfigProblems, quizOwnSettings
} from '../../common/quizComponent.js';

const t = (text: string) => [{ type: 'text' as const, text }];
const chunks: IQuizChunk[] = [{ material: 'contract.md', location: 'section 1', text: 'Clause 3: the tenant pays rent on the first day.' }];
const old: IQuizQuestion = { id: 'q1', type: 'single', stem: t('When is rent paid?'), options: [{ id: 'a', content: t('First day'), correct: true }, { id: 'b', content: t('Last day') }], source: { material: 'contract.md', location: 'section 1', quote: 'Clause 3' } };
const INSTR = 'More scenario questions. Questions 3-5 about the contract clauses.';

suite('quiz instructions for the AI (CI-229)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Make questions: the instructions come after the settings and before the material', () => {
		const p = buildGeneratePrompt(chunks, { single: 2 }, { difficulty: 'hard' }, [], INSTR);
		const settingsAt = p.indexOf('Difficulty: hard.');
		const headAt = p.indexOf('INSTRUCTIONS FROM THE QUIZ AUTHOR');
		const textAt = p.indexOf(INSTR);
		const materialAt = p.indexOf('MATERIAL:');
		assert.ok(settingsAt >= 0 && settingsAt < headAt && headAt < textAt && textAt < materialAt, p);
		assert.match(p, /Do what these instructions ask first\. Anything they do not cover is your choice, within the settings above/);
		assert.match(p, /conflicts with the settings above, follow the instruction and add "note"/);
		assert.match(p, /2 x "single"/, 'the settings stay');
	});

	test('empty or blank instructions: the prompt is unchanged', () => {
		const base = buildGeneratePrompt(chunks, { single: 2 }, {});
		assert.strictEqual(buildGeneratePrompt(chunks, { single: 2 }, {}, [], ''), base);
		assert.strictEqual(buildGeneratePrompt(chunks, { single: 2 }, {}, [], '  \n '), base);
		assert.ok(!base.includes('INSTRUCTIONS FROM THE QUIZ AUTHOR'));
		const regen = buildRegeneratePrompt(old, [], {}, chunks, [], 'easier');
		assert.strictEqual(buildRegeneratePrompt(old, [], {}, chunks, [], 'easier', ''), regen);
		const regenNoMaterial = buildRegeneratePrompt({ ...old, source: undefined }, [], {}, [], []);
		assert.strictEqual(buildRegeneratePrompt({ ...old, source: undefined }, [], {}, [], [], undefined, ' '), regenNoMaterial);
	});

	test('Regenerate: the instructions are sent with the material and without it; the per-question note wins', () => {
		const p = buildRegeneratePrompt(old, [], {}, chunks, [], 'make it easier', INSTR);
		assert.ok(p.indexOf(INSTR) < p.indexOf('MATERIAL:'), 'instructions before the material');
		assert.ok(p.indexOf(INSTR) < p.indexOf('NOTE FROM THE TEACHER'), 'card instructions before the question note');
		assert.match(p, /make it easier/);
		assert.match(p, /follow the note for this question/);
		const noMat = buildRegeneratePrompt({ ...old, source: undefined }, [], {}, [], [], undefined, INSTR);
		assert.ok(noMat.includes(INSTR) && noMat.indexOf(INSTR) < noMat.indexOf('REPLACE THIS QUESTION'));
		assert.ok(!noMat.includes('follow the note'), 'no note: no note line');
	});

	test('the AI note is read from the answer (one line); no note: none', () => {
		const ok = '{"questions":[{"type":"single","stem":"A tenant pays late. What applies?","options":[{"id":"a","content":"Clause 3","correct":true},{"id":"b","content":"None"}]}],"note":"Made 4 scenario questions as asked;\\n that is more than the setting."}';
		assert.strictEqual(parseGeneratedQuestions(ok).note, 'Made 4 scenario questions as asked; that is more than the setting.');
		assert.strictEqual(parseGeneratedQuestions(ok.replace(/,"note":"[^"]*"/, '')).note, undefined);
	});

	test('saved with the card: template value is the ticket default; the ticket keeps only its own change', () => {
		const template = pickQuizConfig({ quizInstructions: INSTR, quizGenerate: { counts: { single: 1 } } });
		assert.strictEqual(template.quizInstructions, INSTR);
		assert.strictEqual(effectiveQuizConfig(template, normalizeQuizTicketValue('{}')).quizInstructions, INSTR, 'new ticket uses the template value');
		assert.strictEqual(quizOwnSettings(template, { ...template }).quizInstructions, undefined, 'same as the template: not copied into the ticket value');
		const own = quizOwnSettings(template, { ...template, quizInstructions: 'Only open questions.' });
		assert.strictEqual(effectiveQuizConfig(template, normalizeQuizTicketValue(JSON.stringify(own))).quizInstructions, 'Only open questions.');
		const cleared = quizOwnSettings(template, { ...template, quizInstructions: '' });
		assert.strictEqual(effectiveQuizConfig(template, normalizeQuizTicketValue(JSON.stringify(cleared))).quizInstructions, '', 'a ticket may clear it');
		assert.deepStrictEqual(quizConfigProblems({ quizInstructions: INSTR }), []);
		assert.strictEqual(quizConfigProblems({ quizInstructions: 5 })[0]?.prop, 'quizInstructions');
	});
});
