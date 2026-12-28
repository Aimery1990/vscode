/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { canReviewQuiz, formatTimeLeft, fromLocalInput, hashQuizPassword, isQuizPassword, normalizeQuizAccess, normalizeQuizPassword, quizAccessProblem, quizGate, quizPasswordName, quizPasswordProblem, QuizPasswordTries, quizTime, toLocalInput } from '../../common/quizAccess.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';
import { effectiveQuizConfig, IQuizQuestion, pickQuizConfig, quizConfigProblems, quizMainOutput, quizOwnSettings, quizTotals, scoreQuiz } from '../../common/quizComponent.js';

const FROM = '2026-12-28T20:00:00.000Z';
const UNTIL = '2026-12-28T21:00:00.000Z';
const from = Date.parse(FROM);
const until = Date.parse(UNTIL);
const PW = { salt: 'c2FsdA==', hash: 'aGFzaA==', iterations: 1000 };

suite('Quiz - times, password and answers (CI-302, CI-305)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the state at the edges of the times', () => {
		const state = (now: number, unlocked = false, password = false) => quizGate({ quizAccess: { from: FROM, until: UNTIL }, ...(password ? { quizPassword: PW } : {}) }, unlocked, now).state;
		assert.deepStrictEqual([state(from - 1), state(from), state(until - 1), state(until)], ['not-open-yet', 'open', 'open', 'closed']);
		// the password is asked only while it is open
		assert.deepStrictEqual([state(from - 1, false, true), state(from, false, true), state(from, true, true), state(until, true, true)], ['not-open-yet', 'password', 'open', 'closed']);
		assert.strictEqual(quizGate({ quizAccess: { from: FROM }, quizPassword: PW }, false, from - 1).locked, true);
		assert.deepStrictEqual(quizGate({}, false, 0), { state: 'open', locked: false });
		assert.strictEqual(quizGate({ quizPassword: null, quizAccess: {} }, false, 0).state, 'open');
		assert.strictEqual(quizGate({ quizAccess: { until: UNTIL } }, false, 0).state, 'open');
	});

	test('a stored value that cannot be read never opens the quiz', () => {
		for (const raw of [{ from: 'tomorrow' }, { until: '2026-12-28' }, { until: 5 }, 'soon', ['x'], { from: UNTIL, until: FROM }, { from: FROM, until: FROM }, { from: { a: 1 } }]) {
			const g = quizGate(pickQuizConfig({ quizAccess: raw }), true, from);
			assert.strictEqual(g.state, 'invalid', JSON.stringify(raw));
			assert.ok(/stays closed/.test(g.problem ?? ''));
		}
		for (const raw of ['secret', {}, { salt: 'a', hash: 'b' }, { salt: 'a', hash: 'b', iterations: 1e12 }, 7]) {
			assert.strictEqual(quizGate(pickQuizConfig({ quizPassword: raw }), true, from).state, 'invalid', JSON.stringify(raw));
		}
		for (const raw of [undefined, null, '', {}, { from: '' }]) {
			assert.strictEqual(quizGate({ quizAccess: normalizeQuizAccess(raw) }, false, 0).state, 'open', JSON.stringify(raw));
		}
		assert.strictEqual(quizAccessProblem({ from: FROM, until: UNTIL }), undefined);
		assert.strictEqual(normalizeQuizPassword(null), null);
	});

	test('the time boxes: this computer\'s time, to the minute', () => {
		assert.strictEqual(quizTime(fromLocalInput('2026-12-28T15:07')), new Date(2026, 11, 28, 15, 7).getTime());
		assert.strictEqual(toLocalInput(fromLocalInput('2026-12-28T15:07')), '2026-12-28T15:07');
		assert.deepStrictEqual([fromLocalInput(''), toLocalInput(undefined), toLocalInput('x')], [undefined, '', '']);
		assert.deepStrictEqual([-5, 1, 59000, 725000, 3600000, 3900000, 97200000].map(formatTimeLeft), ['0:00', '0:01', '0:59', '12:05', '1 hour', '1 hour 5 minutes', '1 day 3 hours']);
	});

	test('the password: only a salted hash is kept, a new salt each time', async () => {
		const a = await hashQuizPassword('Schöne Prüfung', 1000);
		const b = await hashQuizPassword('Schöne Prüfung', 1000);
		assert.ok(!JSON.stringify(a).includes('Prüfung'));
		assert.notStrictEqual(quizPasswordName(a), quizPasswordName(b));
		assert.deepStrictEqual([await isQuizPassword(a, 'Schöne Prüfung'), await isQuizPassword(a, 'Schöne Prüfung'.normalize('NFD')), await isQuizPassword(a, 'schöne Prüfung'), await isQuizPassword(a, ''), await isQuizPassword(a, 'x'.repeat(201)), await isQuizPassword({ salt: '%', hash: '%', iterations: 1 }, 'x'), await isQuizPassword({ salt: '', hash: '', iterations: 0 }, '')], [true, true, false, false, false, false, false]);
		assert.ok((await hashQuizPassword('x')).iterations >= 600_000);
		assert.deepStrictEqual([quizPasswordProblem('  '), quizPasswordProblem('ok')], ['Type a password first.', undefined]);
	});

	test('five wrong tries: one minute; also when they come all at once', () => {
		const t = new QuizPasswordTries();
		assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map(() => t.begin('card', 1000)), [0, 0, 0, 0, 0, 60000]);
		assert.strictEqual(t.waitMs('card', 31000), 30000);
		assert.strictEqual(t.begin('other', 1000), 0);
		assert.strictEqual(t.begin('card', 60999), 1);
		assert.strictEqual(t.begin('card', 61000), 0);
		assert.strictEqual(t.waitMs('card', 61000), 0);
		// a right password starts anew
		for (let i = 0; i < 4; i++) { t.begin('card', 61000); }
		t.right('card');
		assert.strictEqual(t.waitMs('card', 61000), 0);
		assert.strictEqual(t.begin('card', 61000), 0);
	});

	test('a ticket says "none" against its template', () => {
		const template = pickQuizConfig({ quizAccess: { until: UNTIL }, quizPassword: PW, quizShowAnswers: false });
		assert.deepStrictEqual(template, { quizAccess: { until: UNTIL }, quizPassword: PW, quizShowAnswers: false });
		const own = JSON.parse(JSON.stringify(quizOwnSettings(template, { quizAccess: {}, quizPassword: null, quizShowAnswers: true })));
		const used = effectiveQuizConfig(template, pickQuizConfig(own));
		assert.deepStrictEqual([used.quizAccess, used.quizPassword, used.quizShowAnswers], [{}, null, true]);
		assert.strictEqual(quizGate(used, false, until + 1).state, 'open');
		assert.deepStrictEqual(quizOwnSettings(template, template), {});
	});

	test('an AI tool may set the times and the answers, never the password', () => {
		const errors = (config: Record<string, unknown>) => validateComponentConfig('quiz', config, { writableRoles: ['config'], checkRequired: false, aiWrite: true }).map(e => e.prop);
		assert.deepStrictEqual(errors({ quizAccess: { from: '2026-12-28T15:00:00-05:00', until: '2026-12-28T16:00' }, quizShowAnswers: false }), []);
		assert.deepStrictEqual(errors({ quizAccess: {} }), []);
		assert.deepStrictEqual(errors({ quizPassword: PW }), ['quizPassword']);
		assert.deepStrictEqual(errors({ quizPassword: null }), ['quizPassword']);
		assert.deepStrictEqual(errors({ quizAccess: { from: FROM, password: 'x' } }), ['quizAccess']);
		assert.deepStrictEqual(errors({ quizAccess: { from: '3 pm' } }), ['quizAccess']);
		assert.deepStrictEqual(errors({ quizAccess: { from: UNTIL, until: FROM } }), ['quizAccess']);
		assert.ok(/set by a person/.test(quizConfigProblems({ quizAccess: { password: 'x' } })[0].message));
	});

	test('after closing time: look only, when the answers may be seen', () => {
		const at = (now: number, unlocked: boolean) => quizGate({ quizAccess: { until: UNTIL }, quizPassword: PW }, unlocked, now);
		assert.deepStrictEqual([
			canReviewQuiz(at(until, true), {}, true), canReviewQuiz(at(until, false), {}, true), canReviewQuiz(at(until, true), {}, false),
			canReviewQuiz(at(until, true), { quizShowAnswers: false }, true), canReviewQuiz(at(until - 1, true), {}, true)
		], [true, false, false, false, false]);
	});

	test('answers not shown: a run and the totals say nothing of the single questions', () => {
		const q: IQuizQuestion[] = [{ id: 'q1', type: 'open', stem: [{ type: 'text', text: 'Why?' }], keyPoints: ['k'] }];
		const r = scoreQuiz(q, { q1: 'mine' }, { attempt: 1, startedAt: 0, submittedAt: 1000, auto: true });
		assert.strictEqual(r.auto, true);
		assert.deepStrictEqual(Object.keys(quizTotals(r)), ['attempt', 'submittedAt', 'durationMs', 'score', 'maxScore', 'pending']);
		assert.ok(Array.isArray(quizMainOutput({ quizQuestions: q }, { quizLastResult: r }).results));
		assert.strictEqual(quizMainOutput({ quizQuestions: q, quizShowAnswers: false, quizPassword: PW }, { quizLastResult: r }).results, undefined);
		assert.ok(!JSON.stringify(quizMainOutput({ quizQuestions: q, quizPassword: PW }, undefined)).includes(PW.hash));
	});
});
