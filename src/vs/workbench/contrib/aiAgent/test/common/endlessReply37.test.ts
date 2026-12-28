/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EndlessReply, ReplyPart } from '../../common/endlessReply.js';

/** AI-37: a reply that says the same for ever is noticed while it is written; one that is only long, or whose lines are alike, is not. */
suite('AI-37 endless replies', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const of = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join('');
	/** Always the same "random" numbers. */
	const dice = (seed = 7) => (n: number) => (seed = seed * 48271 % 2147483647) % n;
	const WORDS = 'open close page picture button window folder reader book mark line title color theme light dark start stop save load search find result state wait check image text table row name value first last next before after'.split(' ');
	const texts = (n: number, seed?: number) => { const d = dice(seed); return of(n, () => `${WORDS[d(WORDS.length)]} `); };
	/** The characters after which it was noticed, as they come from a model: a few at a time; undefined: never. */
	const noticed = (text: string, part: ReplyPart = 'text', size: () => number = () => 7) => {
		const reply = new EndlessReply();
		for (let i = 0, n = size(); i < text.length; i += n, n = size()) {
			if (reply.push(part, text.slice(i, i + n))) {
				return reply.chars;
			}
		}
		return undefined;
	};
	const within = (text: string, least: number, most: number, part?: ReplyPart) => {
		const at = noticed(text, part) ?? Infinity;
		assert.ok(at >= least && at <= most, `noticed after ${at} characters, expected ${least} to ${most}`);
	};

	test('the same sentence, or the same page, again and again', () => {
		within(of(9000, () => 'I will check the window again. '), 16_000, 25_000);
		within(of(9000, () => 'I will check the window again. '), 16_000, 25_000, 'thinking');
		const page = `${texts(400)}\n`;
		within(of(60, () => page), 16_000, 40_000);
		const long = `${texts(3000)}\n`;
		within(of(20, () => long), 60_000, 120_000);
		within(of(9000, () => '再检查一次窗口，然后继续。'), 16_000, 30_000);
	});

	test('a word that never ends, and a line without spaces', () => {
		within('a'.repeat(300_000), 16_000, 150_000);
		within('ab-'.repeat(100_000), 16_000, 30_000);
		within('ab-'.repeat(100_000), 64_000, 80_000, 'arguments');
		// (however few letters come at a time: a model often writes one digit after the other)
		for (const word of [`It is 0.${'0'.repeat(200_000)}`, '142857'.repeat(30_000), 'a'.repeat(200_000), '_'.repeat(200_000)]) {
			for (const size of [1, 4, 16, 64]) {
				const at = noticed(word, 'text', () => size) ?? Infinity;
				assert.ok(at >= 16_000 && at <= 18_000, `${word.slice(0, 20)} in pieces of ${size}: ${at}`);
			}
		}
	});

	test('a loop with a slip now and then is one too', () => {
		const d = dice();
		within(of(8000, () => `Wait, let me read the file once more before I go on. ${d(110) ? '' : `${WORDS[d(WORDS.length)]} `}`), 16_000, 80_000);
	});

	test('a list that only counts on: later, for it may be meant', () => {
		within(of(30_000, i => `Line ${i} is fine. `), 64_000, 110_000);
		within(of(30_000, i => `| ${i} | ${i * 3 + 5} | ok |\n`), 64_000, 130_000);
		assert.strictEqual(noticed(of(2500, i => `Line ${i} is fine. `)), undefined);
	});

	test('a long table with rows that are alike goes on', () => {
		const d = dice();
		assert.strictEqual(noticed(of(12_000, i => `| ${i} | ${d(900)} | ok | ${d(100)} |\n`)), undefined);
		assert.strictEqual(noticed(of(9000, () => `| run | ${WORDS[d(WORDS.length)]}${d(999)} | dark | passed | no error | 0 |\n`)), undefined);
	});

	test('a long file and a list of similar tests go on', () => {
		const d = dice(), w = () => WORDS[d(WORDS.length)];
		assert.strictEqual(noticed(texts(60_000), 'arguments'), undefined);
		assert.strictEqual(noticed(of(900, () => `test('${w()} ${w()} ${w()} ${w()}', async () => {\n\tconst b = bench({ 'a.txt': 'white' });\n\tawait b.run();\n\tassert.deepStrictEqual(b.files.get('a.txt'), 'red');\n\tassert.ok(b.store.job.tasks.every(t => t.state === 'completed'));\n});\n`), 'arguments'), undefined);
		assert.strictEqual(noticed(of(600, i => `<div class="card"><div class="card-body"><img class="card-img" src="img/${w()}-${i}.png" alt="picture"/><h3 class="card-title">${w()} ${w()}</h3><p class="card-text">Read more about it here.</p><a class="btn btn-primary" href="#">Open</a></div></div>\n`), 'arguments'), undefined);
	});

	test('a file that is thought about three times and then written goes on: the parts are looked at one by one', () => {
		const file = texts(6000), reply = new EndlessReply();
		assert.deepStrictEqual([...['thinking', 'thinking', 'thinking', 'text', 'arguments'] as const].map(p => reply.push(p, file)), [false, false, false, false, false]);
	});

	test('a drawing and a grid of zeros have many equal signs, and go on', () => {
		assert.strictEqual(noticed(of(60, () => `${'0,'.repeat(100)}\n`), 'arguments'), undefined);
		assert.strictEqual(noticed(`${'#'.repeat(120)}\n${of(60, () => `#${'.'.repeat(118)}#\n`)}${'#'.repeat(120)}\n`, 'arguments'), undefined);
	});

	test('a long file whose rows differ only in how a few values come together goes on; so does an empty table', () => {
		const d = dice(), one = (...a: string[]) => a[d(a.length)];
		const flags = of(4000, () => `{"open": ${one('true', 'false')}, "day": "${one('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')}", "level": ${d(4)}, "color": "${one('red', 'green', 'blue')}"},\n`);
		const table = of(3000, () => `<tr><td class="cell">${one('yes', 'no', '-')}</td><td class="cell">${one('yes', 'no', '-')}</td><td class="cell">${d(10)}</td></tr>\n`);
		const empty = of(400, () => '<tr><td class="cell"></td><td class="cell"></td><td class="cell"></td></tr>\n');
		assert.deepStrictEqual([noticed(flags), noticed(flags, 'arguments'), noticed(table), noticed(table, 'arguments'), noticed(empty, 'arguments')], [undefined, undefined, undefined, undefined, undefined]);
	});

	test('a few sentences in any order: in thoughts that is a loop', () => {
		const d = dice();
		within(of(9000, () => `${['Let me check it again.', 'Actually, wait.', 'I will write the file now.', 'Is that right?'][d(4)]} `), 64_000, 100_000, 'thinking');
	});

	test('a table is often drafted in thoughts before it is written: rows that are put together from a few values go on there', () => {
		const d = dice(), one = (...a: string[]) => a[d(a.length)];
		assert.strictEqual(noticed(of(700, () => `{"open": ${one('true', 'false')}, "day": "${one('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')}", "level": ${d(4)}, "color": "${one('red', 'green', 'blue')}"},\n`), 'thinking'), undefined);
	});

	test('a long word in what it repeats does not hide the loop, however the pieces are cut', () => {
		for (const word of ['anyagent_save_workflow_template_component_parts', '_'.repeat(60), '\u0e2a\u0e27\u0e31\u0e2a\u0e14\u0e35'.repeat(9), '8d5c0ce1'.repeat(6)]) {
			for (const part of ['text', 'thinking'] as const) {
				const d = dice();
				within(of(3000, () => `Wait, let me look at ${word} once more before I go on. `), 16_000, 60_000, part);
				const at = noticed(of(3000, () => `Wait, let me look at ${word} once more before I go on. `), part, () => 1 + d(12)) ?? Infinity;
				assert.ok(at < 60_000, `${part}, ${word}: noticed after ${at} characters`);
			}
		}
		const d = dice();
		assert.ok((noticed('a'.repeat(300_000), 'text', () => 1 + d(12)) ?? Infinity) < 150_000);
	});

	test('a piece with a very long word takes no time (a picture in the arguments of a call)', () => {
		const d = dice(), picture = of(200_000, () => 'AbCdEfGh'[d(8)]);
		const reply = new EndlessReply(), start = Date.now();
		assert.strictEqual(reply.push('arguments', `${picture}"`), false);
		assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
	});

	test('a block of code in an answer may hold many rows that are all alike; the same rows without a block do not go on so long', () => {
		const board = of(1500, () => '<div class="cell"></div>\n');
		const answer = `Here is the board:\n\n\`\`\`html\n${board}\`\`\`\nDone.`;
		assert.deepStrictEqual([noticed(answer), noticed(answer, 'text', () => answer.length)], [undefined, undefined]);
		within(board, 16_000, 30_000);
		// (the block is closed: what follows is said, not shown)
		within(`\`\`\`js\nlet a;\n\`\`\`\n${of(3000, () => 'I will check the window again. ')}`, 16_000, 25_000);
	});

	test('what it said before it went round, with its round once', () => {
		const before = (text: string, part: ReplyPart = 'text') => {
			const reply = new EndlessReply();
			for (let i = 0; i < text.length && !reply.push(part, text.slice(i, i + 7)); i += 7) { }
			return reply.repeats?.before;
		};
		const answer = 'All three files are there: a.txt, b.txt and c.txt. The page opens, and its title is right.';
		assert.strictEqual(before(`${answer}\n${'\n'.repeat(50_000)}`), answer);
		assert.strictEqual(before(`${answer}${'<|im_end|>\n'.repeat(9000)}`), `${answer}<|im_end|>`);
		assert.strictEqual(before(`${answer}\n\n`.repeat(2000)), answer);
		assert.strictEqual(before('I will check the window again. '.repeat(3000)), 'I will check the window again.');
		// (it only counts on: there is no round to leave out)
		assert.ok(before(of(30_000, i => `Line ${i} is fine. `))!.startsWith('Line 0 is fine. Line 1 is fine.'));
		assert.strictEqual(before('I will check the window again. '.repeat(3000), 'thinking'), undefined);
	});

	test('nothing of a right answer is cut where the same words stand in it twice', () => {
		const before = (text: string) => {
			const reply = new EndlessReply();
			for (let i = 0; i < text.length && !reply.push('text', text.slice(i, i + 7)); i += 7) { }
			return reply.repeats?.before;
		};
		// only blanks follow: it was whole
		const steps = ['dev', 'test', 'staging', 'production'].map(e => `Then ${e}:\n\`\`\`bash\nexport ENV=${e}\n${'npm ci && npm run build && npm test && npm run deploy\n'.repeat(5)}\`\`\`\n`).join('');
		assert.strictEqual(before(`${steps}${'\n'.repeat(20_000)}`), steps.trimEnd());
		const verdict = JSON.stringify({ rows: Array.from({ length: 14 }, (_, i) => ({ id: `C${i}`, seen: 'The page opens, its title is right, and nothing is written into the console of the window. '.repeat(3) })) });
		assert.strictEqual(before(`${verdict}${' '.repeat(20_000)}`), verdict);
		// what it repeats at its end stands far above it once too
		const line = '='.repeat(220), text = `Title\n${line}\n${texts(900)}\n`;
		const kept = before(`${text}${'='.repeat(40_000)}`)!;
		assert.ok(kept.startsWith(text) && kept.length < text.length + 400, `${kept.length} of ${text.length}`);
		// a line of signs within what it repeats is not all it repeats
		const page = `${texts(300)}\n${'-'.repeat(300)}\n`;
		assert.strictEqual(before(page.repeat(60)), page.trimEnd());
		// and the same words may stand in it more than once
		const all = `The page opens. ${steps}The page opens. ${steps}That is all.\n\n`;
		assert.strictEqual(before(all.repeat(40)), all.trimEnd());
	});

	test('blanks and empty lines without end; not those between two parts of a file', () => {
		within(`Here it is.\n${'\n'.repeat(100_000)}`, 16_000, 17_000);
		within(`{"path": "a.txt",${' \n'.repeat(50_000)}`, 16_000, 17_000, 'arguments');
		assert.strictEqual(noticed(of(40, i => `${WORDS[i]} ${i}${' '.repeat(9000)}`), 'arguments'), undefined);
		const reply = new EndlessReply();
		reply.push('text', `Done.${'\n'.repeat(20_000)}`);
		assert.strictEqual(reply.repeats?.says, '');
	});

	test('the sample begins where a sentence or a line begins, and says that it goes on: a value that has blanks in it is not cut at its beginning', () => {
		const NAME = 'Anna Maria Schmidt-Weber';
		for (const line of [`The name of the owner is ${NAME} and I check that again now. `, `owner: ${NAME}, checked again and again, as before\n`]) {
			const all = of(3000, () => line);
			for (let cut = 0; cut < line.length; cut++) {
				const reply = new EndlessReply();
				assert.ok(reply.push('thinking', all.slice(0, 60_000 + cut)));
				const { says } = reply.repeats!;
				assert.ok(says.length <= 123 && /^(The name|owner:)/.test(says) && !/Schmidt|Weber/.test(says.split(NAME).join('').replace(/Anna( Maria( Schmidt)?)?\.\.\.$/, '')), `${cut}: ${says}`);
			}
		}
	});

	test('what it says at the end can be shown', () => {
		const reply = new EndlessReply();
		assert.strictEqual(reply.repeats, undefined);
		const all = of(3000, () => 'I will check the\nwindow again. ');
		assert.strictEqual(reply.push('text', all), true);
		const { part, chars, says } = reply.repeats!;
		assert.deepStrictEqual([part, chars, says.startsWith('I will check the window again. I will'), says.endsWith('...'), says.length <= 123], ['text', all.length, true, true, true], says);
	});

	test('the sample has only whole words: half of a key would not be known as one, and be shown', function () {
		// (some 80 long replies: that takes a while on a busy computer)
		this.timeout(30000);
		const KEY = `sk-${'Ab9'.repeat(12)}`;
		for (const line of [`Use ${KEY} now. `, `\u5bc6\u94a5\u662f${KEY}\uff0c`]) {
			const all = of(3000, () => line);
			for (let cut = 0; cut < line.length; cut++) {
				const reply = new EndlessReply();
				assert.ok(reply.push('thinking', all.slice(0, 60_000 + cut)));
				const rest = reply.repeats!.says.split(KEY).join('');
				assert.ok(!/sk-|Ab9/.test(rest), `${cut}: ${reply.repeats!.says}`);
			}
		}
		const reply = new EndlessReply();
		assert.ok(reply.push('arguments', 'abc'.repeat(100_000)));
		assert.strictEqual(reply.repeats!.says, '');
	});
});
