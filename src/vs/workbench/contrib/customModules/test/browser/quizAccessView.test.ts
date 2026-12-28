/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { mountQuizCard } from '../../browser/quizComponentView.js';
import { isQuizUnlockedHere, tryQuizPassword } from '../../browser/quizUnlock.js';
import { hashQuizPassword } from '../../common/quizAccess.js';
import { IQuizConfig, IQuizQuestion, IQuizTicketValue, scoreQuiz } from '../../common/quizComponent.js';

const Q: IQuizQuestion[] = [{ id: 'q1', type: 'open', stem: [{ type: 'text', text: 'Why?' }], keyPoints: ['KEYPOINT'], reference: [{ type: 'text', text: 'REFERENCE' }] }];
const iso = (t: number) => new Date(t).toISOString();

suite('Quiz card - times, password and answers (CI-302, CI-305)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let n = 0;

	function setup(config: IQuizConfig, ticketValue?: IQuizTicketValue) {
		const host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		const cards = store.add(new DisposableStore());
		const saved: IQuizTicketValue[] = [];
		const copied: string[] = [];
		const clock = { now: 100_000 };
		const sessionKey = `${URI.file(`/ws/A-${++n}`).toString()}|quiz_1`;
		const mount = (value = ticketValue) => { cards.clear(); cards.add(mountQuizCard(host, { env: { fileService: {} as IFileService }, templateConfig: { quizQuestions: Q, ...config }, ticketValue: value, mode: 'ticket', now: () => clock.now, sessionKey, onSave: v => saved.push(v), copyText: t => { copied.push(t); } })); };
		mount();
		const has = (s: string) => !!host.querySelector(s);
		const click = (s: string) => host.querySelector<HTMLElement>(s)!.click();
		const write = (t: string) => { const ta = host.querySelector<HTMLTextAreaElement>('.quiz-open-input')!; ta.value = t; ta.dispatchEvent(new Event('input')); };
		const gate = () => host.querySelector<HTMLElement>('.quiz-gate')?.dataset.gate;
		const pass = async (text: string) => {
			const before = host.querySelector('.quiz-password-input');
			(before as HTMLInputElement).value = text;
			click('.quiz-password-open');
			for (let i = 0; i < 100 && host.querySelector('.quiz-password-input') === before && host.querySelector<HTMLButtonElement>('.quiz-password-open')!.disabled; i++) { await timeout(10); }
		};
		return { host, saved, copied, clock, mount, has, click, write, gate, pass };
	}
	const second = () => timeout(1100);
	const past = (attempt = 1): IQuizTicketValue => ({ quizLastResult: scoreQuiz(Q, { q1: 'mine' }, { attempt, startedAt: 0, submittedAt: 1000 }), quizAttempts: attempt });

	test('no settings: as before', () => {
		const c = setup({});
		assert.deepStrictEqual([c.gate(), c.has('.quiz-open-input'), c.has('.quiz-time-left'), c.has('.quiz-notice')], [undefined, true, false, false]);
	});

	test('opens by itself; at closing time the answers are submitted once', async () => {
		const c = setup({ quizAccess: { from: iso(110_000), until: iso(200_000) } });
		assert.deepStrictEqual([c.gate(), c.has('.quiz-open-input'), c.host.textContent?.includes('Why?')], ['not-open-yet', false, false]);
		assert.ok(/opens here by itself in 0:10/.test(c.host.textContent ?? ''));
		c.clock.now = 110_000;
		await second();
		assert.deepStrictEqual([c.gate(), c.has('.quiz-open-input'), /Closes in 1:30/.test(c.host.querySelector('.quiz-time-left')?.textContent ?? '')], [undefined, true, true]);
		c.write('late words');
		c.clock.now = 200_400;
		await second();
		await second();
		const r = c.saved.at(-1)!;
		assert.deepStrictEqual([r.quizAttempts, r.quizLastResult?.auto, r.quizLastResult?.submittedAt, r.quizLastResult?.answers.q1], [1, true, iso(200_000), 'late words']);
		assert.deepStrictEqual([c.has('.quiz-again-btn'), c.has('.quiz-submit-btn'), /You can look at your answers/.test(c.host.textContent ?? '')], [false, false, true]);
	});

	test('nothing answered: nothing submitted at closing time', async () => {
		const c = setup({ quizAccess: { until: iso(101_000) } });
		c.clock.now = 101_000;
		await second();
		assert.deepStrictEqual([c.saved.length, c.gate(), /It was not taken/.test(c.host.textContent ?? '')], [0, 'closed', true]);
	});

	test('a time that cannot be read: said on the card, no questions', () => {
		const c = setup({ quizAccess: { from: 'soon' } });
		assert.deepStrictEqual([c.gate(), c.has('.quiz-open-input'), /cannot be read/.test(c.host.textContent ?? '')], ['invalid', false, true]);
	});

	test('the password: Take, Edit, Download and the answers of the Output need it; a changed one asks again', async () => {
		const quizPassword = await hashQuizPassword('open sesame', 1000);
		const c = setup({ quizPassword }, past());
		assert.deepStrictEqual([c.gate(), c.has('.quiz-download-btn'), c.has('.quiz-output-detail'), /Why\?|KEYPOINT|mine/.test(c.host.textContent ?? '')], ['password', false, false, false]);
		c.click('.quiz-output-copy');
		assert.ok(!c.copied[0].includes('mine'));
		c.click('.quiz-edit-btn');
		assert.deepStrictEqual([c.gate(), c.has('.quiz-access-section'), /Why\?/.test(c.host.textContent ?? '')], ['password', false, false]);
		await c.pass('wrong');
		assert.ok(/That password is not right/.test(c.host.textContent ?? ''));
		await c.pass('open sesame');
		assert.deepStrictEqual([c.gate(), c.has('.quiz-access-section'), isQuizUnlockedHere(quizPassword)], [undefined, true, true]);
		// the same password set anew is another password: its unlock does not count
		assert.strictEqual(isQuizUnlockedHere(await hashQuizPassword('open sesame', 1000)), false);
		assert.ok(!JSON.stringify(c.saved).includes('sesame'));
	});

	test('five wrong tries, counted per card on the desktop and the website together', async () => {
		const pw = await hashQuizPassword('x', 1000);
		const at = (t: number, typed: string) => tryQuizPassword(`card-tries-${n}`, pw, typed, () => t);
		for (let i = 0; i < 4; i++) { assert.deepStrictEqual(await at(0, 'no'), { ok: false, waitMs: 0 }); }
		assert.deepStrictEqual(await at(0, 'no'), { ok: false, waitMs: 60_000 });
		assert.deepStrictEqual(await at(30_000, 'x'), { ok: false, waitMs: 30_000 });
		assert.deepStrictEqual(await at(60_000, 'x'), { ok: true, waitMs: 0 });
	});

	test('set in the card: times and a password; only the hash is saved and this window stays unlocked', async () => {
		const c = setup({});
		c.click('.quiz-edit-btn');
		const input = c.host.querySelector<HTMLInputElement>('.quiz-closes-at')!;
		input.value = '2030-01-02T03:04';
		input.dispatchEvent(new Event('blur'));
		assert.strictEqual(c.saved.at(-1)?.quizAccess?.until, new Date(2030, 0, 2, 3, 4).toISOString());
		c.click('.quiz-password-set');
		c.host.querySelector<HTMLInputElement>('.quiz-password-new')!.value = 'the new one';
		c.click('.quiz-password-save');
		for (let i = 0; i < 300 && !c.has('.quiz-password-remove'); i++) { await timeout(10); }
		const pw = c.saved.at(-1)?.quizPassword;
		assert.ok(pw && pw.iterations >= 600_000 && !JSON.stringify(c.saved).includes('the new one'));
		c.click('.quiz-take-btn');
		assert.strictEqual(c.has('.quiz-open-input'), true);
		c.click('.quiz-edit-btn');
		c.click('.quiz-password-remove');
		assert.ok(!c.saved.at(-1)?.quizPassword);
		assert.strictEqual(c.has('.quiz-password-set'), true);
	});

	test('answers not shown: the total only, in the card, its Output, Copy and Download; the editor shows all', () => {
		const c = setup({ quizShowAnswers: false }, past());
		const secret = () => /KEYPOINT|REFERENCE|Key points/.test(c.host.textContent ?? '');
		assert.deepStrictEqual([c.gate(), secret(), c.has('.quiz-output-detail'), c.has('.quiz-again-btn'), c.has('.quiz-ai-score-all-btn')], ['submitted', false, false, true, true]);
		assert.ok(/Score 0 \/ 1 \(attempt 1.*1 written answer not scored yet/.test(c.host.querySelector('.quiz-score-line')?.textContent ?? ''));
		c.click('.quiz-output-copy');
		assert.deepStrictEqual(Object.keys(JSON.parse(c.copied[0])), ['attempt', 'submittedAt', 'durationMs', 'score', 'maxScore', 'pending']);
		c.click('.quiz-download-btn');
		assert.strictEqual(c.has('.quiz-download-answers-input'), false);
		c.click('.quiz-edit-btn');
		assert.deepStrictEqual([c.has('.quiz-output-detail'), c.has('.quiz-download-answers-input')], [true, true]);
		// switched on: the same attempt shows its answers at once
		const box = c.host.querySelector<HTMLInputElement>('.quiz-show-answers-input')!;
		box.checked = true;
		box.dispatchEvent(new Event('change'));
		c.click('.quiz-take-btn');
		assert.deepStrictEqual([c.gate(), secret()], [undefined, true]);
	});

	test('closed and answers not shown: the total only', () => {
		const c = setup({ quizShowAnswers: false, quizAccess: { until: iso(50_000) } }, past());
		assert.deepStrictEqual([c.gate(), c.has('.quiz-again-btn'), c.has('.quiz-open-input'), /Score 0 \/ 1/.test(c.host.querySelector('.quiz-gate')?.textContent ?? '')], ['closed', false, false, true]);
	});
});
