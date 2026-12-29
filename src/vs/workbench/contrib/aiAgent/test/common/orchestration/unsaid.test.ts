/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { LookList } from '../../../common/orchestration/oneAiText.js';
import { Unsaid, unsaidIn } from '../../../common/orchestration/unsaid.js';

const listOf = (...points: object[]) => {
	const list = new LookList();
	list.add({ points }, []);
	return list;
};

suite('AI-92 every sentence of the request is in the list, or somebody said that it asks for nothing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const REQUEST = [
		'The sum on the invoice is wrong. Make it right.', '', 'It has to be like this:', '1. The sum counts every row, also a row with the price 0.', '2) An empty invoice shows 0.00.', '',
		'What works today must not break:', '- The export to CSV keeps its five columns.', '* The print button stays visible; a click on it opens the preview.', '## The numbers have two decimals'
	].join('\n');
	const SUM = { point: 'The sum counts every row, also a row with the price 0', cases: ['three rows, one with the price 0: the sum of all three'] };
	const EMPTY = { point: 'The invoice', cases: ['an empty invoice: it shows 0.00', 'the sum on the invoice is right, not wrong as today'] };

	test('the sentences that no point and no case says, wherever they stand', () => {
		const list = listOf(SUM, EMPTY);
		const open = ['Make it right.', 'The export to CSV keeps its five columns.', 'The print button stays visible;', 'a click on it opens the preview.', 'The numbers have two decimals'];
		assert.deepStrictEqual(unsaidIn(REQUEST, list), open);
		// (a point of AnyAgent itself says nothing of the request)
		list.goesOn([{ point: 'Everything else is as before', cases: [{ text: 'The export to CSV keeps its five columns.' }] }]);
		assert.deepStrictEqual(unsaidIn(REQUEST, list), open);
		list.add({ points: [{ point: 'What works today must not break', as_before: ['the export to CSV has its five columns'], in_files: ['the print button is visible, and a click on it opens the preview'], cases: ['the numbers have two decimals: 3.50'] }] }, []);
		assert.deepStrictEqual(unsaidIn(REQUEST, list), ['Make it right.']);
	});

	test('a text without spaces between its words; a line that names what follows is none, a long one with a colon at its end is', () => {
		// allow-any-unicode-next-line
		const list = listOf({ point: '修好合计', cases: ['三行的合计是 6', '没有点开笔记时，界面和现在一样'] });
		// allow-any-unicode-next-line
		assert.deepStrictEqual(unsaidIn('修好合计。\n\n原来做对的不能坏：\n- 发送按钮看得到；聊天内容至少有 80 像素高。\n- 没有点开笔记时，界面和现在一样。\n点选模型的地方会出现列表，列表里能选到每一个账号的模型，包括：', list), ['发送按钮看得到；', '聊天内容至少有 80 像素高。', '点选模型的地方会出现列表，列表里能选到每一个账号的模型，包括：']);
	});

	test('a sentence that shares its common words with a point is not in the list by that', () => {
		const pairs = ['The print button opens the preview.\nThe print button stays visible.', 'The export has five columns.\nThe import has five columns.', 'The button is blue.\nThe button is wide.', 'At least 5 rows are visible.\nAt least 8 rows are kept.', 'Make it red.\nNo ads.', '\u4e0d\u80fd\u5220\u9664\u65e7\u7684\u6807\u7b7e\u3002\n\u4e0d\u80fd\u5220\u9664\u65e7\u7684\u7b14\u8bb0\u3002'];
		assert.deepStrictEqual(pairs.map(request => request.split('\n').map(point => unsaidIn(request, listOf({ point, cases: [] })))), pairs.map(request => request.split('\n').map((_, i, both) => [both[1 - i]])));
	});

	test('an example belongs to the line above it, and a short item to the line above the items', () => {
		const list = listOf({ point: 'Add a total line to report.txt', cases: ['the button Export in the menu says Download; the search still works'] });
		const request = ['Add a total line to report.txt.', 'It looks exactly like this:', '```', 'Total: 3.50 EUR', '```', 'Do not rename:', '- Export menu', '', 'These keep working as today:', '', '- Search', '- The import of old files with a header.', 'The rest is free.', '~~~', 'npm test', '~~~', '## Never delete', '* the search', 'A log:', '```'].join('\n');
		assert.deepStrictEqual(unsaidIn(request, list), ['It looks exactly like this: Total: 3.50 EUR', 'Do not rename: Export menu', 'These keep working as today: Search', 'The import of old files with a header.', 'The rest is free.', 'npm test', 'Never delete', 'Never delete the search', 'A log:']);
	});

	test('nothing is lost by the way it is written', () => {
		const [phone, bold, blue, today, stay] = ['On the small phone the page changes its order like this:', 'The title is red and bold', 'The box is blue', 'Today it is so:', 'What must stay as it is:'];
		const long = Array.from({ length: 30 }, (_, i) => `Room${i} gets the door${i} and the lamp${i}`);
		const all: [request: string[], point: string, cases: string[], open: string[]][] = [
			// a short item, when the line above it is a point of its own
			[['These functions keep working:', '- Search', '- Export'], 'These functions keep working', ['the export works'], ['These functions keep working: Search']],
			// what stands between code fences, wherever these are; a long block line by line
			[['Do what is written here.', '', '```', bold, blue, '```', '```text', 'Total: 3', '```'], 'Do what is written here', [], [`${bold} ${blue}`, 'Total: 3']],
			[['```', ...long, '```'], 'Room3 gets the door3 and the lamp3', [], long.filter((_, i) => i !== 3)],
			[['```npm test``` must pass.', blue, '```npm run lint``` must pass.'], 'npm test must pass', [], [blue, '```npm run lint``` must pass.']],
			// a line with a colon that says something itself, and one that nothing follows
			[[phone, `- ${bold}`], bold, [], [phone]],
			[[bold, 'The box too:'], bold, [], ['The box too:']],
			// the same words under two lines
			[[today, `- ${blue}`, '', stay, `- ${blue}`], 'Something else', [], [`${today} ${blue}`, `${stay} ${blue}`]],
			// only short words
			[['Make it bold.', 'No JS.'], 'Make it bold', [], ['No JS.']]
		];
		assert.deepStrictEqual(all.map(([request, point, cases]) => unsaidIn(request.join('\n'), listOf({ point, cases }))), all.map(([, , , open]) => open));
	});

	const FIVE = '1. Make it right.\n\nWhat works today must not break:\n2. The export to CSV keeps its five columns.\n3. The print button stays visible;\n4. a click on it opens the preview.\n\n5. The numbers have two decimals\n';
	const asks = (list: LookList, request = REQUEST) => {
		const unsaid = new Unsaid(request, list);
		return { unsaid, next: (args: object = {}) => { unsaid.read(args as Record<string, unknown>); return unsaid.ask(); } };
	};

	test('he reads each sentence under the line it stands under, also without a mark before it, until a new paragraph', () => {
		const request = ['Look at this first: a.txt', 'Today it is wrong:', '- the total is 5', 'Make it six.', '', '**Must not break:**', '', 'The send button is there', 'The chat is 80 pixels high', 'Menu', '', 'Write a report.', '**Limits**', '\uff081\uff09only this file is changed'].join('\n');
		assert.strictEqual(new Unsaid(request, listOf(SUM)).ask()?.split('\n').slice(1, -4).join('\n'), [
			'', '1. Look at this first: a.txt', '', 'Today it is wrong:', '2. the total is 5', '', '3. Make it six.', '', 'Must not break:', '4. The send button is there', '5. The chat is 80 pixels high', '6. Menu', '', '7. Write a report.', '8. Limits', '9. only this file is changed'
		].join('\n'));
	});

	test('only the sentences have a number, and an item belongs to the line above it, not to the item before it', () => {
		const asked = (...request: string[]) => new Unsaid(request.join('\n'), listOf(SUM)).ask()?.split('\n').slice(1, -4).join('\n');
		assert.strictEqual(asked('## 1. Goal:', '- The window closes by itself', '', '**2. What is wrong today:**', '- The box is blue', '### 3. Limits', '- Only this file is changed'),
			['', 'Goal:', '1. The window closes by itself', '', 'What is wrong today:', '2. The box is blue', '', '3. Limits', '4. Only this file is changed'].join('\n'));
		assert.strictEqual(asked('What I want:', '1. The button does nothing:', '   - a click changes nothing at all', '   - it is grey and cannot be read', '2. The title is red and bold', 'Today it prints this:', '```', 'Total: 5', '```', 'It has to print two decimals.'),
			['', 'What I want: The button does nothing:', '1. a click changes nothing at all', '2. it is grey and cannot be read', '', 'What I want:', '3. The title is red and bold', '', 'Today it prints this:', '4. Total: 5', '', '5. It has to print two decimals.'].join('\n'));
	});

	test('he is asked about each by its number, and once more when he says of none that it only tells something; then they are left', () => {
		const list = listOf(SUM, EMPTY);
		const { unsaid, next } = asks(list);
		// (stopped before he was asked)
		assert.strictEqual(unsaid.left.length, 5);
		const first = next();
		assert.ok(first?.startsWith(`The words of these sentences of the request are nowhere in your list:\n\n${FIVE}\nCall list_points once more`), first);
		assert.strictEqual(unsaid.left.length, 5);
		// (some are added, and nothing is said of the others)
		list.add({ points: [{ point: 'The export to CSV keeps its five columns', cases: [] }] }, []);
		assert.match(next({ only_told: [] }) ?? '', /^The words[^\n]*\n\n1\. Make it right\.\n\nWhat works[^\n]*\n2\. The print button stays visible;\n3\. a click[^\n]*\n\n4\. The numbers[^\n]*\n\nCall/);
		assert.deepStrictEqual([next(), unsaid.left.length, unsaid.left[0], next(), list.points.length], [undefined, 4, 'Make it right.', undefined, 3]);
		// all of them only tell something, or are written down
		const all = asks(list);
		all.next();
		list.add({ points: [{ point: 'The numbers have two decimals', cases: [] }] }, []);
		assert.deepStrictEqual([all.next({ only_told: [1, '2', 3, 99] }), all.unsaid.left, list.points.length], [undefined, [], 4]);
	});

	test('by his own count some ask for something: he adds them, or they go in with the words of the user', () => {
		const [csv, button] = ['The export to CSV keeps its five columns.', 'The print button stays visible;'];
		const so = (s: string) => [`What the request asks for with these words is so: "What works today must not break: ${s}"`];
		const adds = (l: LookList) => { l.add({ points: [{ point: 'The print button stays visible', cases: ['it is there'] }] }, []); };
		const asked: (string | undefined)[] = [];
		const ends = ([() => undefined, () => ({ only_told: [1] }), adds, l => { adds(l); return { only_told: [1] }; }] as ((l: LookList) => object | void)[]).map(end => {
			const list = listOf(SUM, EMPTY);
			const { unsaid, next } = asks(list);
			next();
			assert.match(next({ only_told: [1, 4, 5] }) ?? '', /^You did not account[^\n]*:\n\nWhat works today must not break:\n1\. The export to CSV keeps its five columns\.\n2\. The print button stays visible;\n\nAdd each/);
			// (as long as they get fewer he is asked about the others)
			const more = next(end(list) ?? {});
			assert.deepStrictEqual([more && next(), unsaid.left], [undefined, []]);
			asked.push(more?.match(/^1\. .*/m)?.[0]);
			return list.points.slice(2).map(p => [p.from, p.point, p.cases.map(c => c.text)]);
		});
		assert.deepStrictEqual(ends, [
			[['request', csv, so(csv)], ['request', button, so(button)]],
			[['request', button, so(button)]],
			[['request', 'The print button stays visible', ['it is there']], ['request', csv, so(csv)]],
			[['request', 'The print button stays visible', ['it is there']]]
		]);
		assert.deepStrictEqual(asked, [undefined, `1. ${button}`, `1. ${csv}`, undefined]);
	});

	test('nobody is asked when everything is in the list; of very many sentences those that are not in it in the end are left', () => {
		const list = listOf(SUM);
		assert.strictEqual(new Unsaid('The sum counts every row.', list).ask(), undefined);
		const { unsaid, next } = asks(list, Array.from({ length: 90 }, (_, i) => `Room${i} gets door${i}.`).join('\n'));
		assert.deepStrictEqual([next()?.match(/^\d+\. Room/gm)?.length, unsaid.left.length], [80, 90]);
		list.add({ points: [{ point: 'Room81 gets door81', cases: ['Room82 gets door82'] }] }, []);
		assert.deepStrictEqual([next({ only_told: Array.from({ length: 80 }, (_, i) => i + 1) }), unsaid.left.length, unsaid.left[0], unsaid.left[1]], [undefined, 8, 'Room80 gets door80.', 'Room83 gets door83.']);
	});

	test('a call that only says which sentences ask for nothing adds nothing, and is no mistake', () => {
		const list = listOf(SUM);
		assert.deepStrictEqual([list.add({ only_told: [1] }, []).isError, list.add({ points: [], only_told: [1, 2] }, []).isError, list.add({ points: [] }, []).isError, list.add({}, []).isError, list.size], [undefined, undefined, true, true, 1]);
	});
});
