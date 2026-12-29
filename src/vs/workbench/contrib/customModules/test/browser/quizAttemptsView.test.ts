/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { mountQuizCard, noteQuizSavedElsewhere } from '../../browser/quizComponentView.js';
import { inQuizTurn } from '../../browser/quizTurns.js';
import { IQuizConfig, IQuizQuestion, IQuizTicketValue, scoreQuiz } from '../../common/quizComponent.js';

const Q: IQuizQuestion[] = [{ id: 'q1', type: 'open', stem: [{ type: 'text', text: 'Why?' }], keyPoints: ['KEYPOINT'] }];

suite('Quiz card - attempts allowed (CI-307)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let n = 0;

	/** A card with a ticket file: what is saved is what is read. */
	function setup(config: IQuizConfig, ticketValue?: IQuizTicketValue, mode: 'ticket' | 'template' = 'ticket') {
		const host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		const cards = store.add(new DisposableStore());
		const folder = URI.file(`/ws/L-${++n}`);
		const file = { text: ticketValue ? JSON.stringify(ticketValue) : undefined as string | undefined, failRead: false, failWrite: false };
		const submitted: number[] = [];
		const mount = () => {
			cards.clear();
			cards.add(mountQuizCard(host, {
				env: { fileService: {} as IFileService, ticketFolder: folder }, templateConfig: { quizQuestions: Q, ...config }, ticketValue: file.text ? JSON.parse(file.text) : undefined, mode, now: () => 100_000, sessionKey: `${folder.toString()}|quiz_1`,
				onSave: v => { if (!file.failWrite) { file.text = JSON.stringify(v); } }, onSubmitted: r => submitted.push(r.attempt),
				readSaved: async () => { await timeout(1); if (file.failRead) { throw new Error('EIO'); } return file.text; }
			}));
		};
		mount();
		const has = (s: string) => !!host.querySelector(s);
		const click = (s: string) => host.querySelector<HTMLElement>(s)!.click();
		const text = (s = '.quiz-card') => host.querySelector(s)?.textContent ?? '';
		const write = (t: string) => { const ta = host.querySelector<HTMLTextAreaElement>('.quiz-open-input')!; ta.value = t; ta.dispatchEvent(new Event('input')); };
		const allow = (v: string) => { const i = host.querySelector<HTMLInputElement>('.quiz-attempts-allowed')!; i.value = v; i.dispatchEvent(new Event('change')); };
		const saved = (): IQuizTicketValue => JSON.parse(file.text ?? '{}');
		const submit = async () => { click('.quiz-submit-btn'); await timeout(20); };
		return { host, folder, file, submitted, mount, has, click, text, write, allow, saved, submit };
	}
	const past = (attempt = 1, submittedAt = 1000): IQuizTicketValue => ({ quizLastResult: scoreQuiz(Q, { q1: 'mine' }, { attempt, startedAt: 0, submittedAt }), quizAttempts: attempt });

	test('no limit: as before, nothing said about attempts, submitted at once', () => {
		const c = setup({}, past(4));
		assert.deepStrictEqual([c.has('.quiz-again-btn'), c.has('.quiz-tries')], [true, false]);
		c.click('.quiz-again-btn');
		c.write('x');
		c.click('.quiz-submit-btn');
		assert.deepStrictEqual([c.saved().quizAttempts, c.has('.quiz-again-btn'), c.has('.quiz-tries')], [5, true, false]);
	});

	test('used up: no further try, the result still shows; how many are left before that', async () => {
		const c = setup({ quizAttemptsAllowed: 2 });
		assert.strictEqual(c.text('.quiz-tries'), 'Attempt 1 of 2, 1 more after this one');
		c.write('one');
		await c.submit();
		assert.deepStrictEqual([c.saved().quizAttempts, c.text('.quiz-tries'), c.submitted], [1, '1 of 2 attempts left', [1]]);
		c.click('.quiz-again-btn');
		assert.strictEqual(c.text('.quiz-tries'), 'Attempt 2 of 2, the last one');
		c.write('two');
		// a double click counts once
		c.click('.quiz-submit-btn');
		await c.submit().catch(() => { });
		assert.deepStrictEqual([c.saved().quizAttempts, c.text('.quiz-tries'), c.has('.quiz-again-btn'), c.has('.quiz-submit-btn'), c.has('.quiz-key-points') || /KEYPOINT/.test(c.text())], [2, '2 of 2 attempts used', false, false, true]);
		c.mount();
		assert.deepStrictEqual([c.has('.quiz-again-btn'), c.has('.quiz-submit-btn'), c.text('.quiz-tries')], [false, false, '2 of 2 attempts used']);
	});

	test('answers not shown: the total, and no Try again when used up', () => {
		const c = setup({ quizAttemptsAllowed: 1, quizShowAnswers: false }, past());
		assert.deepStrictEqual([c.host.querySelector<HTMLElement>('.quiz-gate')?.dataset.gate, c.has('.quiz-again-btn'), c.text('.quiz-tries'), /KEYPOINT/.test(c.text())], ['submitted', false, '1 of 1 attempts used', false]);
	});

	test('used up without a result, or a limit that cannot be read: no questions', () => {
		const c = setup({ quizAttemptsAllowed: 1 }, { quizAttempts: 1 });
		assert.deepStrictEqual([c.host.querySelector<HTMLElement>('.quiz-gate')?.dataset.gate, c.text('.quiz-tries'), /Why\?/.test(c.text()), c.has('.quiz-download-btn')], ['no-attempts', '1 of 1 attempts used', false, false]);
		const d = setup({ quizAttemptsAllowed: 'two' });
		assert.ok(/"Attempts allowed" number of this quiz cannot be read \("two"\)/.test(d.text()) && !/Why\?/.test(d.text()) && !d.has('.quiz-submit-btn'));
		const e = setup({ quizAttemptsAllowed: 0 }, past());
		assert.ok(/cannot be read/.test(e.text()) && !e.has('.quiz-again-btn') && /Score 0 \/ 1/.test(e.text()));
	});

	test('submitted by something else at the same moment: the ticket\'s count decides', async () => {
		const c = setup({ quizAttemptsAllowed: 1 });
		c.write('mine here');
		// the phone's submit has its turn first and this card has not heard of it yet
		const gate = new DeferredPromise<void>();
		const phone = inQuizTurn(c.folder, async () => { await gate.p; c.file.text = JSON.stringify(past(1, 5000)); });
		c.click('.quiz-submit-btn');
		await gate.complete();
		await phone;
		await timeout(20);
		assert.deepStrictEqual([c.saved().quizAttempts, c.saved().quizLastResult?.answers.q1, c.submitted], [1, 'mine', []]);
		assert.ok(/The last attempt was used in the meantime \(1 of 1 attempts used\)\. Your answers here cannot be submitted\./.test(c.text()));
		assert.deepStrictEqual([c.has('.quiz-submit-btn'), c.host.querySelector<HTMLTextAreaElement>('.quiz-open-input')?.value], [false, 'mine here']);
		c.click('.quiz-show-result-btn');
		assert.deepStrictEqual([c.has('.quiz-tries-over'), c.text('.quiz-tries')], [false, '1 of 1 attempts used']);
	});

	test('used up on the phone while answers are given here: said at once', () => {
		const c = setup({ quizAttemptsAllowed: 1 });
		c.write('mine here');
		noteQuizSavedElsewhere(c.folder, 'quiz_1', past(), JSON.stringify(past()));
		assert.deepStrictEqual([c.has('.quiz-tries-over'), c.has('.quiz-submit-btn')], [true, false]);
	});

	test('the count cannot be read from the ticket, or the result not saved: not counted, the answers stay', async () => {
		const c = setup({ quizAttemptsAllowed: 1 });
		c.write('mine');
		c.file.failRead = true;
		await c.submit();
		assert.ok(/could not be read from the ticket/.test(c.text()) && /Original error: EIO/.test(c.text()));
		c.file.failRead = false;
		c.file.failWrite = true;
		await c.submit();
		assert.ok(/could not be saved in the ticket/.test(c.text()), c.text());
		c.file.failWrite = false;
		await c.submit();
		assert.deepStrictEqual([c.saved().quizAttempts, c.saved().quizLastResult?.answers.q1, c.submitted], [1, 'mine', [1]]);
	});

	test('the limit made smaller during an attempt: that attempt may be submitted, no other', async () => {
		const c = setup({}, { quizAttemptsAllowed: 3, ...past() });
		c.click('.quiz-again-btn');
		c.write('second');
		c.click('.quiz-edit-btn');
		c.allow('1');
		assert.strictEqual(c.saved().quizAttemptsAllowed, 1);
		c.click('.quiz-take-btn');
		assert.ok(/Attempt 2\. It was begun before the limit was changed to 1/.test(c.text('.quiz-tries')));
		await c.submit();
		assert.deepStrictEqual([c.saved().quizAttempts, c.has('.quiz-again-btn'), c.text('.quiz-tries')], [2, false, '2 attempts used, 1 allowed']);
	});

	test('set in the card: a whole number, cleared again; a ticket says "no limit" against its template', () => {
		const c = setup({ quizAttemptsAllowed: 2 });
		c.click('.quiz-edit-btn');
		assert.ok(/2 attempts allowed/.test(c.text('.quiz-access-section .quiz-fold-info')));
		for (const bad of ['0', '-1', '1.5']) {
			c.allow(bad);
			assert.ok(/must be a whole number, 1 or more\. This change is not saved/.test(c.text('.quiz-attempts-status')), bad);
		}
		assert.strictEqual(c.file.text, undefined);
		c.allow('5');
		assert.deepStrictEqual([c.saved().quizAttemptsAllowed, c.text('.quiz-attempts-status')], [5, '']);
		c.click('.quiz-attempts-clear');
		assert.strictEqual(c.saved().quizAttemptsAllowed, null);
		assert.strictEqual(c.has('.quiz-attempts-reset'), false);
		const t = setup({ quizAttemptsAllowed: 2 }, past(), 'template');
		assert.deepStrictEqual([t.has('.quiz-attempts-allowed'), t.has('.quiz-attempts-reset')], [true, false]);
	});

	test('Reset attempts asks, says what goes, and starts the count again', async () => {
		const c = setup({}, { quizAttemptsAllowed: 1, quizMaterialText: 'kept', ...past(), quizPlays: { q1: 1 } });
		assert.strictEqual(c.has('.quiz-attempts-reset'), false);
		c.click('.quiz-edit-btn');
		c.click('.quiz-attempts-reset');
		assert.ok(/Set the count of 1 attempt back to 0\?The last result is deleted with its answers: Score 0 \/ 1 \(attempt 1/.test(c.text('.quiz-attempts-confirm')), c.text('.quiz-attempts-confirm'));
		assert.strictEqual(c.saved().quizAttempts, 1);
		c.click('.quiz-attempts-cancel');
		assert.deepStrictEqual([c.has('.quiz-attempts-confirm'), c.saved().quizAttempts], [false, 1]);
		// submitted on the phone after the question was asked: asked again, nothing deleted
		c.click('.quiz-attempts-reset');
		c.file.text = JSON.stringify({ quizAttemptsAllowed: 1, quizMaterialText: 'kept', ...past(2, 9000) });
		c.click('.quiz-attempts-confirm-yes');
		await timeout(20);
		assert.ok(/somewhere else meanwhile/.test(c.text('.quiz-attempts-used')) && /count of 2 attempts/.test(c.text('.quiz-attempts-confirm')));
		c.click('.quiz-attempts-confirm-yes');
		await timeout(20);
		assert.deepStrictEqual(c.saved(), { quizAttemptsAllowed: 1, quizMaterialText: 'kept' });
		assert.ok(/The attempts were reset\./.test(c.text('.quiz-attempts-used')));
		c.click('.quiz-take-btn');
		assert.deepStrictEqual([c.has('.quiz-submit-btn'), c.host.querySelector<HTMLTextAreaElement>('.quiz-open-input')?.value, c.text('.quiz-tries')], [true, '', 'Attempt 1 of 1, the last one']);
		c.write('again');
		await c.submit();
		assert.strictEqual(c.saved().quizAttempts, 1);
	});

	test('reset in another window: the old answers are not given again', async () => {
		const c = setup({ quizAttemptsAllowed: 1 });
		c.write('old');
		await c.submit();
		c.file.text = undefined;
		c.mount();
		assert.deepStrictEqual([c.has('.quiz-submit-btn'), c.host.querySelector<HTMLTextAreaElement>('.quiz-open-input')?.value], [true, '']);
	});
});
