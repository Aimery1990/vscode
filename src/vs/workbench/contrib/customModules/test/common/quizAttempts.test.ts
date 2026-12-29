/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';
import { describeQuizTries, normalizeQuizAttemptsAllowed, quizAttemptName, quizTries } from '../../common/quizAccess.js';
import { effectiveQuizConfig, normalizeQuizTicketValue, pickQuizConfig, QUIZ_CONFIG_KEYS, quizOwnSettings, quizValueWrittenByTool } from '../../common/quizComponent.js';
import { freestyleCardSettings, splitFreestyleCardValue } from '../../common/freestyleCardSettings.js';

suite('Quiz - attempts allowed (CI-307)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const may = (allowed: unknown, state: Parameters<typeof quizTries>[1] = {}, begunAfter?: string) => {
		const t = quizTries(pickQuizConfig({ quizAttemptsAllowed: allowed }), state, begunAfter);
		return [t.mayStart, t.maySubmit, !!t.problem];
	};

	test('not set: no limit; set: until it is used up', () => {
		for (const raw of [undefined, null, '', '  ']) {
			assert.deepStrictEqual(may(raw, { quizAttempts: 99 }), [true, true, false], JSON.stringify(raw));
		}
		assert.deepStrictEqual([may(1), may(1, { quizAttempts: 1 }), may(3, { quizAttempts: 2 }), may('3', { quizAttempts: 3 })], [[true, true, false], [false, false, false], [true, true, false], [false, false, false]]);
		// an old result without a count
		assert.deepStrictEqual(may(2, { quizLastResult: { attempt: 2, submittedAt: 'x' } }), [false, false, false]);
	});

	test('a limit or a count that cannot be read never means "no limit"', () => {
		for (const raw of [0, -1, 1.5, 1e300, 'two', '1.5', '-1', true, false, [], {}, [3]]) {
			assert.deepStrictEqual(may(raw), [false, false, true], JSON.stringify(raw));
			// and it is not lost when the card is saved
			const own = JSON.parse(JSON.stringify(quizOwnSettings({}, pickQuizConfig({ quizAttemptsAllowed: raw }))));
			assert.deepStrictEqual(may(own.quizAttemptsAllowed), [false, false, true], JSON.stringify(raw));
		}
		for (const raw of ['many', -5, 1.5, null, {}]) {
			const state = normalizeQuizTicketValue({ quizAttempts: raw })!;
			assert.deepStrictEqual(may(2, state), [false, false, true], JSON.stringify(raw));
			assert.deepStrictEqual(may(undefined, state), [true, true, false]);
			assert.deepStrictEqual((quizOwnSettings({}, {}, state) as Record<string, unknown>).quizAttempts, raw);
		}
		assert.strictEqual(normalizeQuizTicketValue({ quizAttempts: '2' })!.quizAttemptsUnreadable, undefined);
	});

	test('begun before the limit was made smaller: that one attempt may still be submitted', () => {
		const one = { quizAttempts: 1, quizLastResult: { attempt: 1, submittedAt: 'T1' } };
		const begun = quizAttemptName(one);
		assert.deepStrictEqual([may(1, one), may(1, one, begun)], [[false, false, false], [false, true, false]]);
		assert.deepStrictEqual(may(1, { quizAttempts: 2, quizLastResult: { attempt: 2, submittedAt: 'T2' } }, begun), [false, false, false]);
		// after a reset another first attempt is not the one it was begun after
		assert.deepStrictEqual(may(1, { quizAttempts: 1, quizLastResult: { attempt: 1, submittedAt: 'T9' } }, begun), [false, false, false]);
		assert.deepStrictEqual(may('x', one, begun), [false, false, true]);
	});

	test('in words', () => {
		const say = (allowed: number, used: number, answering: boolean, begun = false) => describeQuizTries(quizTries({ quizAttemptsAllowed: allowed }, { quizAttempts: used }, begun ? `${used}|` : undefined), answering);
		assert.deepStrictEqual([say(3, 0, true), say(3, 2, true), say(1, 1, true, true), say(3, 1, false), say(1, 1, false), say(1, 3, false)], [
			'Attempt 1 of 3, 2 more after this one', 'Attempt 3 of 3, the last one', 'Attempt 2. It was begun before the limit was changed to 1, so it still counts.',
			'2 of 3 attempts left', '1 of 1 attempts used', '3 attempts used, 1 allowed'
		]);
		assert.strictEqual(describeQuizTries(quizTries({}, { quizAttempts: 1 }), false), undefined);
	});

	test('where it is kept: a ticket over its template, a Freestyle card in its structure', () => {
		assert.ok(QUIZ_CONFIG_KEYS.includes('quizAttemptsAllowed'));
		const template = pickQuizConfig({ quizAttemptsAllowed: 2 });
		const own = JSON.parse(JSON.stringify(quizOwnSettings(template, { quizAttemptsAllowed: null })));
		assert.strictEqual(effectiveQuizConfig(template, pickQuizConfig(own)).quizAttemptsAllowed, null);
		assert.deepStrictEqual(quizOwnSettings(template, template), {});
		assert.strictEqual(effectiveQuizConfig(template, undefined).quizAttemptsAllowed, 2);
		const split = splitFreestyleCardValue('quiz', { quizAttemptsAllowed: 1, quizAttempts: 1 });
		assert.deepStrictEqual([split.structure.quizAttemptsAllowed, split.value], [1, { quizAttempts: 1 }]);
		assert.strictEqual(freestyleCardSettings('quiz', { quizAttemptsAllowed: 0 }, {}).quizAttemptsAllowed, 0);
		assert.strictEqual(normalizeQuizAttemptsAllowed(' 4 '), 4);
	});

	test('an AI tool may set it; a card value it writes whole keeps the count, the password and what it left out', () => {
		const errors = (v: unknown) => validateComponentConfig('quiz', { quizAttemptsAllowed: v }, { writableRoles: ['config'], checkRequired: false, aiWrite: true }).map(e => e.prop);
		assert.deepStrictEqual([errors(1), errors(null), errors(0), errors(1.5), errors('many')], [[], [], ['quizAttemptsAllowed'], ['quizAttemptsAllowed'], ['quizAttemptsAllowed']]);
		const stored = JSON.stringify({ quizMaterialText: 'old', quizAttemptsAllowed: 1, quizShowAnswers: false, quizAttempts: 1, quizLastResult: { attempt: 1 }, quizPassword: { salt: 's' } });
		assert.deepStrictEqual(quizValueWrittenByTool(stored, { quizMaterialText: 'new', quizAttempts: 0, quizPassword: null }, false), { quizMaterialText: 'new', quizAttempts: 1, quizLastResult: { attempt: 1 }, quizPassword: { salt: 's' }, quizShowAnswers: false, quizAttemptsAllowed: 1 });
		assert.strictEqual(quizValueWrittenByTool(stored, { quizAttemptsAllowed: 3 }, false).quizAttemptsAllowed, 3);
		// Freestyle: the settings are in the structure, an old copy in the value is not brought back
		assert.deepStrictEqual(quizValueWrittenByTool(stored, { quizAttempts: 0, quizPassword: null }, true), { quizAttempts: 1, quizLastResult: { attempt: 1 } });
		assert.deepStrictEqual(quizValueWrittenByTool(undefined, { quizAttempts: 5, quizMaterialText: 'x' }, false), { quizMaterialText: 'x' });
	});
});
