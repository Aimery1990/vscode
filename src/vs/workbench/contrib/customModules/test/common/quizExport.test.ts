/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IQuizQuestion, shuffledFor } from '../../common/quizComponent.js';
import { buildQuizPaperHtml, escapeHtml, IQuizExportMedia, optionLetter, quizExportFileName, quizPaperMediaFiles } from '../../common/quizExport.js';

const t = (text: string) => [{ type: 'text' as const, text }];
const QS: IQuizQuestion[] = [
	{
		id: 'q1', type: 'single', stem: [{ type: 'image', file: 'quiz/flag.png', alt: 'a flag' }, ...t('What color is this flag?')],
		options: [{ id: 'a', content: t('Cobalt'), correct: true }, { id: 'b', content: t('Crimson') }, { id: 'c', content: t('Olive') }],
		explanation: t('EXPLAIN-ONE the flag is cobalt.'), source: { material: 'flags.pdf', location: 'page 2', quote: 'QUOTE-ONE flags are cobalt' }
	},
	{ id: 'q2', type: 'multiple', stem: t('Which are primes?'), points: 2, options: [{ id: 'a', content: t('2'), correct: true }, { id: 'b', content: t('3'), correct: true }, { id: 'c', content: t('4') }] },
	{ id: 'q3', type: 'fill', stem: t('Water boils at ___ degrees <Celsius> & ___.'), blanks: [{ accepted: ['FILLANSWER100', 'one hundred'] }, { accepted: ['FILLANSWERSEA'] }] },
	{ id: 'q4', type: 'open', stem: t('Why does ice float?'), reference: t('REFERENCE-ANSWER it is less dense'), keyPoints: ['KEYPOINT-DENSITY'] },
	{ id: 'q5', type: 'order', stem: t('Order the steps'), items: [{ id: 'i1', content: t('Boil water') }, { id: 'i2', content: t('Pour it') }, { id: 'i3', content: t('Drink') }, { id: 'x1', content: t('Freeze it'), exclude: true }] },
	{ id: 'q6', type: 'single', stem: [{ type: 'audio', file: 'talk.wav', start: 1, end: 3, transcript: 'TRANSCRIPT-SECRET hello' }, { type: 'video', file: 'big.mp4' }, ...t('What did you hear?')], options: [{ id: 'a', content: t('A tone'), correct: true }, { id: 'b', content: t('A song') }] }
];
const MEDIA = new Map<string, IQuizExportMedia>([
	['quiz/flag.png', { dataUrl: 'data:image/png;base64,AAAA', bytes: 3 }],
	['talk.wav', { dataUrl: 'data:audio/wav;base64,BBBB', bytes: 3 }],
	['big.mp4', { tooLarge: true, bytes: 20 * 1024 * 1024 }]
]);
const ANSWER_MARKERS = ['EXPLAIN-ONE', 'QUOTE-ONE', 'flags.pdf', 'FILLANSWER100', 'one hundred', 'FILLANSWERSEA', 'REFERENCE-ANSWER', 'KEYPOINT-DENSITY', 'TRANSCRIPT-SECRET', 'Answer key', 'Leave out'];

function paper(includeAnswers: boolean, format: 'html' | 'pdf' = 'html') {
	return buildQuizPaperHtml(QS, { title: 'Science <Quiz>', date: '2026-12-22', includeAnswers, format, media: MEDIA });
}

suite('quizExport (CI-225)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('header: title (escaped), date, question count, points; every question numbered with its type', () => {
		const html = paper(false);
		assert.ok(html.includes('<title>Science &lt;Quiz&gt;</title>'));
		assert.ok(html.includes('<h1>Science &lt;Quiz&gt;</h1>'));
		assert.ok(html.includes('Date: 2026-12-22'));
		assert.ok(html.includes('6 questions'));
		assert.ok(html.includes('7 points'));
		for (let i = 1; i <= 6; i++) {
			assert.ok(html.includes(`<span class="q-num">${i}.</span>`), `question ${i}`);
		}
		for (const label of ['One answer', 'Several answers', 'Fill in the blanks', 'Written answer', 'Put in order']) {
			assert.ok(html.includes(label), label);
		}
		assert.ok(html.includes('Water boils at <span class="blank">'), 'blank lines');
		assert.ok(html.includes('&lt;Celsius&gt; &amp;'), 'text escaped');
		assert.strictEqual((html.match(/class="rule"/g) ?? []).length, 6, 'answer space of the open question');
	});

	test('options lettered in the order a learner sees; order items shuffled the same way', () => {
		const html = paper(false);
		const shown = shuffledFor('q1', QS[0].options!);
		const pos = shown.map(o => html.indexOf(`<div class="text">${(o.content[0] as { text: string }).text}</div>`));
		assert.ok(pos.every(p => p > 0) && pos.every((p, i) => i === 0 || p > pos[i - 1]), 'shown order');
		const items = shuffledFor('q5', QS[4].items!);
		const ipos = items.map(o => html.indexOf(`<div class="text">${(o.content[0] as { text: string }).text}</div>`));
		assert.ok(ipos.every((p, i) => i === 0 || p > ipos[i - 1]), 'items in the shuffled order');
		assert.strictEqual(optionLetter(0), 'A');
		assert.strictEqual(optionLetter(25), 'Z');
		assert.strictEqual(optionLetter(26), 'AA');
	});

	test('answers off: no answer anywhere in the file', () => {
		const html = paper(false);
		for (const m of ANSWER_MARKERS) {
			assert.ok(!html.includes(m), `"${m}" must not be in the paper`);
		}
		assert.ok(!/correct/i.test(html));
	});

	test('answers on: an Answer key at the end, after every question, with answers, explanations and sources', () => {
		const html = paper(true);
		const key = html.indexOf('<h2>Answer key</h2>');
		assert.ok(key > html.lastIndexOf('class="q"'), 'key after the questions');
		for (const m of ANSWER_MARKERS.filter(x => x !== 'Answer key')) {
			const at = html.indexOf(m);
			assert.ok(at > key, `"${m}" only in the answer key`);
		}
		const letter = optionLetter(shuffledFor('q1', QS[0].options!).findIndex(o => o.correct));
		assert.ok(html.slice(key).includes(`<b>${letter}.</b>`), 'right letter of question 1');
		const items = shuffledFor('q5', QS[4].items!);
		const order = ['i1', 'i2', 'i3'].map(id => optionLetter(items.findIndex(x => x.id === id))).join(', ');
		assert.ok(html.slice(key).includes(`<b>${order}</b>`), 'right order as letters');
	});

	test('media: images embedded; HTML plays small audio, notes large video; PDF names audio / video', () => {
		const html = paper(false);
		assert.ok(html.includes('<img src="data:image/png;base64,AAAA"'));
		assert.ok(html.includes('<audio controls preload="metadata" src="data:audio/wav;base64,BBBB#t=1,3"'));
		assert.ok(html.includes('big.mp4') && html.includes('too large to put in this page'));
		const pdf = paper(false, 'pdf');
		assert.ok(pdf.includes('<img src="data:image/png;base64,AAAA"'));
		assert.ok(!pdf.includes('<audio') && !pdf.includes('<video'));
		assert.ok(pdf.includes('Audio: talk.wav (0:01-0:03)') && pdf.includes('Video: big.mp4'));
		const missing = buildQuizPaperHtml([QS[0]], { title: 'x', date: 'd', includeAnswers: false, format: 'html' });
		assert.ok(missing.includes('Image quiz/flag.png is missing'));
	});

	test('self-contained: no external URLs, CSP allows nothing outside, always light', () => {
		for (const html of [paper(true), paper(false), paper(true, 'pdf')]) {
			assert.ok(!/(src|href)="(https?:)?\/\//i.test(html));
			assert.ok(!/https?:\/\//i.test(html));
			assert.ok(html.includes(`default-src 'none'`));
			assert.ok(html.includes('color-scheme: light') && html.includes('background: #ffffff'));
			assert.ok(html.includes('break-inside: avoid'), 'a question is not split across pages');
		}
	});

	test('media to read and file name', () => {
		assert.deepStrictEqual(quizPaperMediaFiles(QS, 'html', false).map(m => m.file), ['quiz/flag.png', 'talk.wav', 'big.mp4']);
		assert.deepStrictEqual(quizPaperMediaFiles(QS, 'pdf', true).map(m => m.file), ['quiz/flag.png']);
		assert.strictEqual(quizExportFileName('Unit 3: "Rivers" / Lakes', 'pdf'), 'Unit 3 Rivers Lakes.pdf');
		assert.strictEqual(quizExportFileName('  ', 'html'), 'Quiz.html');
		assert.strictEqual(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
	});
});
