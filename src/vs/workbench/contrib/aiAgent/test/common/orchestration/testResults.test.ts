/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { isAskedFor, isNamedFor, maybeResult, otherThan, placesThatVary } from '../../../common/orchestration/testResults.js';

suite('AI-36: what a test leaves', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('which files can be what the program found, and which are work', () => {
		const each = (paths: readonly string[], folders = ['/w/shop']) => paths.filter(p => maybeResult(p, folders));
		const results = [
			'/w/shop/results/facts.json', '/w/shop/harness/results/t4/dark/shot-1.png', '/w/shop/test-results/run.xml', '/w/shop/playwright-report/data.json', '/w/shop/e2e/screenshots/a b.jpeg',
			'/w/shop/coverage/lcov.lcov', '/w/shop/logs/server.log', '/w/shop/Screen-Shots/x.webp', '/w/shop/run_results/numbers.csv'
		];
		assert.deepStrictEqual(each(results), results);
		assert.deepStrictEqual(each([
			// beside such a folder, or outside of what the run works in; the folder of the project itself is called so
			'/w/shop/facts.json', '/w/shop/shot.png', '/w/other/results/facts.json', '/w/results/facts.json', '/w/shop/results',
			// what the program uses or shows
			'/w/shop/src/reports/monthly.json', '/w/shop/public/screenshots/hero.png', '/w/shop/docs/results/table.csv', '/w/shop/app/results/list.json', '/w/shop/assets/shots/1.png',
			// what a test compares with
			'/w/shop/test/__snapshots__/results/a.json', '/w/shop/results/expected.json', '/w/shop/results/baseline/a.png', '/w/shop/fixtures/logs/x.log', '/w/shop/results/golden-1.png',
			// code, pages, documents, configurations, tests
			'/w/shop/results/index.js', '/w/shop/reports/report.html', '/w/shop/reports/summary.md', '/w/shop/results/package.json', '/w/shop/results/tsconfig.json', '/w/shop/results/table.test.json'
		]), []);
		assert.deepStrictEqual(each(['/w/results/shop/a.json'], ['/w/results/shop']), []);
		assert.deepStrictEqual(each([['C:', 'w', 'shop', 'results', 'facts.json'].join('\\')], [['C:', 'w', 'shop'].join('\\')]).length, 1);
	});

	test('whether the words of a job ask for it: its name, or a folder from the one of the results on, also in a language without blanks', () => {
		const path = '/w/shop/harness/results/t4/dark/facts.json';
		const asks = (words: string) => isAskedFor(path, words, '');
		assert.deepStrictEqual(['harness/results/t4/ has the facts', 'facts.json is there', 'Write "t4" with everything', 'the folder results is filled', 'Everything is in results.', 'see results/t4.',
			// allow-any-unicode-next-line
			'程序把facts.json写好', '结果写进results文件夹'].map(asks), new Array(8).fill(true));
		// (a word that is a folder's name as well)
		assert.deepStrictEqual(['The search page shows the results in a list', 'It results in an error', 'in results of the search'].map(asks), [false, false, false]);
		assert.deepStrictEqual(['', 'the harness passes', 'test-results is empty', 'facts.jsonl is there', 'results.txt is there', 'my-results', 'the shop opens'].map(asks), new Array(7).fill(false));
	});

	test('or what is expected of the task says what kind of file it is', () => {
		const asks = (path: string, lines: string) => isAskedFor(`/w/shop/${path}`, '', lines);
		assert.deepStrictEqual([
			asks('results/months.csv', 'There is a CSV with the total for every month'), asks('reports/a.json', 'A report names every order'), asks('e2e/screenshots/1.png', 'A screenshot shows the red button'), asks('logs/a.txt', 'The log has every order'),
			// allow-any-unicode-next-line
			asks('reports/a.json', '写出报告'), asks('shots/1.png', '附上截图'), asks('shots/1.png', '把首页的图片保存下来'), asks('results/bench.json', '把测试结果保存到文件里'),
			asks('shots/1.png', 'A picture of the start page is saved'), asks('shots/1.png', 'Take a picture of the start page'), asks('results/run-1.json', 'All old result files are in format 2'), asks('results/bench.json', 'The results of the benchmark are saved in a file')
		], new Array(12).fill(true));
		assert.deepStrictEqual([asks('results/months.csv', 'The shop shows the months'), asks('results/a.json', 'A report names every order'), asks('e2e/screenshots/1.png', 'The button is red'), asks('logs/a.txt', 'One can log in with a blog'),
		asks('reports/a.json', 'It reports an error when the file is missing'), asks('logs/a.txt', 'The button logs the user out'), asks('shots/1.png', 'The page shows a picture of the user'),
		// allow-any-unicode-next-line
		asks('results/a.json', '搜索结果正确'), asks('results/a.json', 'The page shows the results')], new Array(9).fill(false));
	});

	test('which file a line names: what it wants of it is not for a rule to say', () => {
		const names = (lines: string, path = '/w/shop_202612/results/q3.json') => isNamedFor(path, lines);
		assert.deepStrictEqual([
			'node sum.js writes the total to results/q3.json', '/w/shop_202612/results/q3.json', 'q3.json has the total', './results/q3.json is there', 'The sum is right.\nresults\\q3.json has it', 'Nothing else is changed. "results/q3.json" has the total',
			'Do not write results/q3.json', 'results/q3.json lists every order that is not paid', 'node show.js reads results/q3.json', '~/shop_202612/results/q3.json stays as it is', 'shop_202612/results/q3.json: the total',
			// allow-any-unicode-next-line
			'程序把总数写到results/q3.json', '不要改别的。总数在q3.json里', '页面读取results/q3.json'
		].filter(l => !names(l)), []);
		assert.deepStrictEqual(['', 'The results are saved', 'old/q3.json has the total', 'other/results/q3.json has it', 'q3.jsonl is there', 'my-q3.json is there', 'results/q3.json.bak is there'].filter(l => names(l)), []);
		for (const line of ['/w/my shop/results/May 2026/a.json', 'It is in results/May 2026/a.json', 'May 2026/a.json has it', 'a.json']) {
			assert.ok(names(line, '/w/my shop/results/May 2026/a.json'), line);
		}
		assert.ok(names('C:\\shop\\results\\a.json', 'c:/shop/results/a.json') && names('/tmp/shop/results/a.json', '/private/tmp/shop/results/a.json'));
	});

	test('an id with marks in it is one word, so a program that writes another one each time gives the same file', () => {
		const text = (id: string, total = 30) => `{"id": "${id}", "total": ${total}}`;
		for (const [brought, one, two] of [['smZUPsQ+w7DEuxAl3PV7iw==', 'JUnwwn++7NMY7tunPNzbUA==', 'aB/3dEfGh+jKlMnOpQ/sTu=='], ['YioWZxVZ-krkecfl_9DQC', 'dBsXUpKbLY-41Dsy8YXIn', '9_xKp-Vt3Lm-QwErTyUiO']]) {
			const vary = placesThatVary(text(one), text(two));
			assert.deepStrictEqual([otherThan(text(brought), text(two), vary), otherThan(text(brought, 12), text(two), vary)?.brought.endsWith('total : 12 }')], [undefined, true]);
		}
		// (a path and a long name are no ids)
		assert.ok(otherThan('results/summary/of-the-day/a.json', 'results/summary/of-the-week/a.json', undefined)?.brought.includes('day'));
	});

	test('what the work brought and what a test makes: only the places that are others each time may differ', () => {
		const text = (ms: string, at: string, id: string, total: number) => `{"ms": ${ms}, "at": "${at}", "id": "${id}", "total": ${total}}`;
		const [one, two] = [text('12.5', '2026-12-26T10:11:12.100Z', '9fx1', 1234), text('8', '2026-12-26T10:11:19.7Z', 'ab12', 1234)];
		const vary = placesThatVary(one, two);
		assert.strictEqual(vary?.size, 3);
		assert.strictEqual(otherThan(text('700', '2026-12-25T01:00:00Z', 'zz', 1234), two, vary), undefined);
		assert.deepStrictEqual(otherThan(text('700', '2026-12-25T01:00:00Z', 'zz', 12), two, vary), { brought: ', total : 12 }', made: ', total : 1234 }' });
		// (without two runs nobody knows what is another one each time)
		assert.ok(otherThan(one, two, undefined));
		assert.strictEqual(otherThan(one, one, undefined), undefined);
		// a list that is longer each time: nobody can tell, so only the same text will do
		assert.strictEqual(placesThatVary('[1]', '[1, 2]'), undefined);
		assert.deepStrictEqual(otherThan('[1, 2]', '[1, 2, 3]', undefined), { brought: '[ 1 , 2 ]', made: '[ 1 , 2 , 3 ]' });
	});

	test('lines a program writes in the order they are ready are compared line by line; the clock of the test is another one each time, a time that is meant is not', () => {
		const vary = placesThatVary('Jan,1234\nFeb,877\nMar,905', 'Feb,877\nMar,905\nJan,1234');
		assert.deepStrictEqual([vary?.size, otherThan('Mar,905\nJan,1234\nFeb,877', 'Jan,1234\nFeb,877\nMar,905', vary), !otherThan('Jan,12\nFeb,3\nMar,9', 'Jan,1234\nFeb,877\nMar,905', vary)], [0, undefined, false]);
		const now = new Date(2026, 11, 26, 14, 4, 30).getTime();
		const is = (brought: string, made: string) => !otherThan(brought, made, new Set(), now);
		assert.deepStrictEqual([
			is('Report of 14:01', 'Report of 14:04'), is('Report of 9:30:12', 'Report of 2:04:29'), is('at 2026-12-25 23:50:01', 'at 2026-12-26 14:03:59'),
			is('opens 10:00', 'opens 09:00'), is('Report of 7', 'Report of 14:04'), is('on 2026-12-25', 'on 2026-12-26')
		], [true, true, true, false, false, false]);
	});
});
