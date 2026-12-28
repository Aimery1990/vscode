/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { mountQuizCard, noteQuizSavedElsewhere } from '../../browser/quizComponentView.js';
import { IQuizQuestion, IQuizTicketValue, scoreQuiz } from '../../common/quizComponent.js';

const Q: IQuizQuestion[] = [{ id: 'q1', type: 'open', stem: [{ type: 'text', text: 'Why?' }], keyPoints: ['k'] }];
const stateOf = (attempt: number, plays?: Record<string, number>): IQuizTicketValue => ({ quizLastResult: scoreQuiz(Q, { q1: 'phone' }, { attempt, startedAt: 0, submittedAt: attempt * 1000 }), quizAttempts: attempt, ...(plays ? { quizPlays: plays } : {}) });

suite('Quiz card - a result saved elsewhere (UI-214)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let n = 0;

	function setup() {
		const folder = URI.file(`/ws/T-${++n}`);
		const host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		const cards = store.add(new DisposableStore());
		const saved: IQuizTicketValue[] = [];
		const elsewhere: string[] = [];
		const mount = (ticketValue?: IQuizTicketValue) => { cards.clear(); cards.add(mountQuizCard(host, { env: { fileService: {} as IFileService }, templateConfig: { quizQuestions: Q }, ticketValue, mode: 'ticket', now: () => 5000, sessionKey: `${folder.toString()}|quiz_1`, onSave: v => saved.push(v), onSavedElsewhere: v => elsewhere.push(v) })); };
		const write = (t: string) => { const ta = host.querySelector<HTMLTextAreaElement>('.quiz-open-input')!; ta.value = t; ta.dispatchEvent(new Event('input')); };
		const shows = () => ({ score: host.querySelector('.quiz-score-line')?.textContent?.slice(0, 22), text: host.querySelector<HTMLTextAreaElement>('.quiz-open-input')!.value, output: host.querySelector('.quiz-output-line')?.textContent?.slice(0, 22) });
		return { folder, host, saved, elsewhere, mount, write, shows };
	}
	const line = (attempt: number) => `Score 0 / 1 (attempt ${attempt}`;

	test('an open card shows it at once, and after a redraw from the older ticket', () => {
		const c = setup();
		c.mount();
		noteQuizSavedElsewhere(c.folder, 'quiz_1', stateOf(1), 'stored');
		assert.deepStrictEqual(c.shows(), { score: line(1), text: 'phone', output: line(1) });
		c.mount();
		assert.strictEqual(c.shows().score, line(1));
		c.mount(stateOf(1));
		assert.strictEqual(c.shows().score, line(1));
	});

	test('answers being given stay, and the next submit counts on', () => {
		const c = setup();
		c.mount();
		c.write('mine');
		noteQuizSavedElsewhere(c.folder, 'quiz_1', stateOf(1), 'stored');
		assert.deepStrictEqual(c.shows(), { score: undefined, text: 'mine', output: line(1) });
		// the page gets the value the ticket has now, so its next save is not taken for a conflict
		assert.deepStrictEqual(c.elsewhere, ['stored']);
		c.mount(stateOf(1));
		assert.deepStrictEqual(c.shows(), { score: undefined, text: 'mine', output: line(1) });
		c.host.querySelector<HTMLButtonElement>('.quiz-submit-btn')!.click();
		assert.strictEqual(c.saved.at(-1)?.quizAttempts, 2);
		assert.strictEqual(c.saved.at(-1)?.quizLastResult?.answers.q1, 'mine');
	});

	test('a file change from another window: same, without the notice', () => {
		const c = setup();
		c.mount();
		c.mount(stateOf(1, { 'q1#0': 2 }));
		assert.strictEqual(c.shows().score, line(1));
		c.host.querySelector<HTMLButtonElement>('.quiz-again-btn')!.click();
		c.write('second try');
		c.mount(stateOf(2));
		assert.deepStrictEqual(c.shows(), { score: undefined, text: 'second try', output: line(2) });
	});

	test('the plays counted elsewhere are kept when the card saves', () => {
		const c = setup();
		c.mount(stateOf(1));
		noteQuizSavedElsewhere(c.folder, 'quiz_1', stateOf(1, { 'q1#0': 1 }), 'stored');
		c.host.querySelector<HTMLButtonElement>('.quiz-again-btn')!.click();
		c.write('x');
		noteQuizSavedElsewhere(c.folder, 'quiz_1', { ...stateOf(1), quizPlays: { 'q1#0': 2 } }, 'stored');
		c.host.querySelector<HTMLButtonElement>('.quiz-submit-btn')!.click();
		assert.deepStrictEqual(c.saved.at(-1)?.quizPlays, { 'q1#0': 2 });
	});
});
