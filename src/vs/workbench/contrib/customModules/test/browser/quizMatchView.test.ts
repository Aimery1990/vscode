/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { mountQuizCard } from '../../browser/quizComponentView.js';
import { IQuizConfig, IQuizQuestion, IQuizTicketValue } from '../../common/quizComponent.js';

const t = (text: string) => [{ type: 'text' as const, text }];
const Q: IQuizQuestion[] = [{ id: 'q1', type: 'match', points: 2, stem: t('Match'), pairs: [{ id: 'p1', left: t('Cat'), right: t('Meow') }, { id: 'p2', left: t('Dog'), right: t('Bark') }], extras: [{ id: 'x1', content: t('Moo') }] }];

suite('Quiz card - matching (CI-303)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(config: IQuizConfig = {}) {
		const host = mainWindow.document.createElement('div');
		host.style.width = '500px';
		mainWindow.document.body.appendChild(host);
		store.add(toDisposable(() => host.remove()));
		const saved: IQuizTicketValue[] = [];
		store.add(mountQuizCard(host, { env: { fileService: {} as IFileService }, templateConfig: { quizQuestions: Q, ...config }, mode: 'ticket', onSave: v => saved.push(v) }));
		const all = (s: string) => [...host.querySelectorAll<HTMLElement>(s)];
		const item = (side: 'left' | 'right', text: string) => all(`.quiz-match-${side} .quiz-match-item`).find(e => e.textContent?.includes(text))!;
		const connect = (l: string, r: string) => { item('left', l).click(); item('right', r).click(); };
		return { host, saved, all, item, connect, lines: () => all('.quiz-match-line').map(l => l.getAttribute('class')!.replace('quiz-match-line', '').trim()), answered: () => all('.quiz-answered-line')[0].textContent };
	}

	test('click left then right, change, take away, the other way round; the button of the item does the same', () => {
		const c = setup();
		c.connect('Cat', 'Bark');
		assert.deepStrictEqual([c.lines().length, c.answered(), c.item('right', 'Bark').querySelector('.quiz-match-dot')!.textContent], [1, '0 of 1 answered', '1']);
		// the right item goes to another left item: its old line is gone
		c.connect('Dog', 'Bark');
		assert.strictEqual(c.lines().length, 1);
		c.item('right', 'Meow').click();
		c.item('left', 'Cat').click();
		assert.deepStrictEqual([c.lines().length, c.answered()], [2, '1 of 1 answered']);
		c.item('left', 'Cat').querySelector<HTMLElement>('.quiz-match-remove')!.click();
		assert.deepStrictEqual([c.lines().length, c.answered()], [1, '0 of 1 answered']);
		c.item('left', 'Cat').querySelector<HTMLElement>('.quiz-match-dot')!.click();
		c.item('right', 'Moo').querySelector<HTMLElement>('.quiz-match-dot')!.click();
		assert.match(c.item('left', 'Cat').querySelector('.quiz-match-dot')!.getAttribute('aria-label')!, /Left item 1: Cat\. Connected to Moo/);
	});

	test('submitted: right and wrong in words, the lines differ, the right pairs; nothing can be changed', () => {
		const c = setup();
		c.connect('Cat', 'Moo');
		c.connect('Dog', 'Bark');
		c.all('.quiz-submit-btn')[0].click();
		assert.deepStrictEqual([c.saved.at(-1)?.quizLastResult?.answers.q1, c.saved.at(-1)?.quizLastResult?.score], [['x1', 'p2'], 1]);
		c.all('button.quiz-fold-toggle[data-fold^="t:"]').filter(b => b.getAttribute('aria-expanded') !== 'true').forEach(b => b.click());
		assert.deepStrictEqual([c.item('left', 'Cat').querySelector('.quiz-match-mark')!.textContent, c.item('left', 'Dog').querySelector('.quiz-match-mark')!.textContent, c.lines(), /Belongs to nothing/.test(c.item('right', 'Moo').textContent!)], ['Wrong', 'Right', ['quiz-match-wrong-line', 'quiz-match-right-line'], true]);
		assert.match(c.all('.quiz-right-pairs')[0].textContent!, /1\) Cat - Meow2\) Dog - Bark/);
		c.connect('Cat', 'Meow');
		assert.strictEqual(c.lines()[0], 'quiz-match-wrong-line');
	});

	test('answers not shown: no mark, line or pair after submitting', () => {
		const c = setup({ quizShowAnswers: false });
		c.connect('Cat', 'Moo');
		c.all('.quiz-submit-btn')[0].click();
		assert.deepStrictEqual([c.lines(), c.all('.quiz-match, .quiz-right-pairs').length, /Meow|Bark/.test(c.host.textContent!)], [[], 0, false]);
	});

	test('the editor: a new matching question, pairs and wrong items; two that are the same are pointed out', () => {
		const c = setup();
		c.all('.quiz-edit-btn')[0].click();
		c.all('button.quiz-fold-toggle').filter(b => b.getAttribute('aria-expanded') !== 'true').forEach(b => b.click());
		c.all('.quiz-edit-add-pair')[0].click();
		assert.strictEqual(c.all('.quiz-edit-pair').length, 3);
		const box = c.all('.quiz-edit-pair-right textarea.quiz-content-text')[2] as HTMLTextAreaElement;
		box.value = 'bark';
		box.dispatchEvent(new Event('input'));
		assert.match(c.all('.quiz-match-same')[0].textContent!, /Two items on the right are the same/);
		c.all('.quiz-edit-extra-remove')[0].click();
		assert.strictEqual(c.all('[data-extra-id]').length, 0);
		const sel = c.all('select.quiz-add-type')[0] as HTMLSelectElement;
		sel.value = 'match';
		c.all('.quiz-add-btn')[0].click();
		assert.strictEqual(c.all('.quiz-edit-q[data-question-type="match"]').length, 2);
	});
});
