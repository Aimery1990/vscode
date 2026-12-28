/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyExactEdit } from '../../common/codingTools.js';

/** CI-297: an edit whose old text is not exactly in the file changes the only place that fits, or nothing. */
suite('CI-297 edits that forgive small slips', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const isError = (r: object): r is { readonly error: string } => typeof (r as { error?: unknown }).error === 'string';
	/** The new content, or "no": nothing was changed. */
	const edit = (content: string, old: string, now: string, all = false) => {
		const r = applyExactEdit(content, old, now, all);
		assert.ok(isError(r) || r.notExact, 'none of these is exact');
		return isError(r) ? 'no' : r.content;
	};
	const note = (content: string, old: string, now: string) => {
		const r = applyExactEdit(content, old, now, false);
		return isError(r) ? r.error : r.notExact!;
	};

	test('spaces at the end of lines, line breaks, and the indent', () => {
		assert.strictEqual(edit('a();  \nb();\nc();\n', 'a();\nb();', 'a();\nB();'), 'a();  \nB();\nc();\n', 'a line that is not changed keeps its spaces');
		assert.strictEqual(edit('a();\r\nb();\r\nc();\r\n', 'a();\nb();\n', 'a();\nx();\nB();\n'), 'a();\r\nx();\r\nB();\r\nc();\r\n');
		// moved by the same indent, in both directions; an empty line stays empty
		assert.strictEqual(edit('{\n\t\tif (a) {\n\t\t\tb();\n\t\t}\n}\n', 'if (a) {\n\tb();\n}', 'if (a) {\n\tc();\n\n\tb();\n}'), '{\n\t\tif (a) {\n\t\t\tc();\n\n\t\t\tb();\n\t\t}\n}\n');
		assert.strictEqual(edit('if (a) {\n  b();\n}', '    if (a) {\n      b();\n    }', '    if (a) {\n      c();\n    }'), 'if (a) {\n  c();\n}', 'and the file still ends without a line break');
		assert.match((note('{\n\t\ta();  \n\t\tb();\n}\n', 'a();\nb();', 'a();\nc();') as { note: string }).note, /spaces .*were different.*line 2 to 3\. new_text was moved by the same indent/);
	});

	test('the lines are not all moved by the same indent, or a new line cannot be: nothing is changed', () => {
		assert.strictEqual(edit('\tif (a) {\n\t\tb();\n', '\t\tif (a) {\n\t\tb();', '\t\tif (a) {\n\t\tc();'), 'no');
		assert.strictEqual(edit('\tif (a) {\n\t\tb();\n', '    if (a) {\n        b();', '    if (a) {\n        c();'), 'no', 'tabs and spaces');
		assert.strictEqual(edit('a();\nb();\n', '\ta();\n\tb();', '\ta();\nlabel:\n\tb();'), 'no');
	});

	test('whole lines are taken out with their line break; nothing is glued together', () => {
		assert.strictEqual(edit('a();\n  b();\nc();\n', 'b();  \n', ''), 'a();\nc();\n');
		assert.strictEqual(edit('a();\n  b();\nc();\n', 'b();  \n', 'x();'), 'no');
		assert.strictEqual(edit('a();\n  b();\nc();\n', '\nb();  ', ''), 'no', 'it begins in the middle of a line');
	});

	const block = (name: string, n: number) => `function ${name}(list: string[]): number {\n\tconst total = list.length;\n\tif (total > ${n}) {\n\t\treturn total;\n\t}\n\treturn 0;\n}\n`;

	test('at least 95% alike: the wrong line stays as the file has it', () => {
		const file = `// top\n${block('countOrders', 10)}// end\n`;
		const slip = block('countOrder', 10);
		assert.strictEqual(edit(file, slip, slip.replace('return 0', 'return -1')), file.replace('return 0', 'return -1'));
		const said = note(file, slip, slip.replace('return 0', 'return -1')) as { note: string; lines: string };
		assert.match(said.note, /at least 95% alike was changed: line 2 to 8\. The lines that were not the same stayed as the file has them/);
		assert.match(said.lines, /^1 of 7 lines are not the same there:\nLine 2 of the file: "function countOrders\(.*\nYou wrote: {10}"function countOrder\(/);
		// lines put before and after the wrong one, and the file with \r\n
		const more = slip.replace('\tconst', '\tlog();\n\tconst');
		assert.strictEqual(edit(file.replace(/\n/g, '\r\n'), slip, `// new\n${more}`), file.replace('\tconst', '\tlog();\n\tconst').replace('function', '// new\nfunction').replace(/\n/g, '\r\n'));
	});

	test('the very line that is wrong is changed: nothing is changed, since the AI does not know what stands there', () => {
		const file = block('countOrders', 10);
		const slip = block('countOrders', 1);
		assert.strictEqual(edit(file, slip, slip.replace('total > 1', 'total >= 1')), 'no');
		assert.match(note(file, slip, slip.replace('total > 1', 'total >= 1')) as string, /0 matches.*nearest place is line 1 to 7\. 1 of 7 lines/);
		assert.strictEqual(edit(file, slip, ''), 'no', 'nor taken out');
	});

	test('two places that fit: nothing is changed', () => {
		const two = `${block('countOrders', 10)}\n${block('countOrder_', 10)}`;
		assert.strictEqual(edit(two, block('countOrderz', 10), 'x'), 'no');
		assert.strictEqual(edit(two, block('countOrderz', 10), block('countOrderz', 10).replace('return 0', 'return 1')), 'no');
		// the same line with another indent; nested blocks that end alike
		assert.strictEqual(edit('  a();\n    a();\n', '\ta();', '\tb();'), 'no');
		const nested = '{\n\t{\n\t\t{\n\t\t\tgo();\n\t\t}\n\t}\n}\n';
		assert.strictEqual(edit(nested, '  }\n}', '  }\n  stop();\n}'), 'no');
		// a repeated block, moved by some of its lines
		const row = '\titems.push(createTheItem(name, value));\n\titems.push(createTheItem(name, value));\n';
		assert.strictEqual(edit(`${row}${row}`, row.replace('Item(name', 'Itm(name'), `${row.replace('Item(name', 'Itm(name')}\tdone();\n`), 'no');
	});

	test('a similar place that is not meant is left alone', () => {
		// (one name of another length is more than 5% of a short text)
		assert.strictEqual(edit(block('countOrders', 10), block('sumPrices', 10), block('sumPrices', 10).replace('return 0', 'return 1')), 'no');
		assert.strictEqual(edit('return true;\n', 'return tru;', 'return tru;\nx();'), 'no', 'very short');
		assert.strictEqual(edit('a = 1;\nb = 2;\n', 'a = 1;\nb = 3;', 'a = 1;\nc();\nb = 3;'), 'no');
		assert.strictEqual(edit('}\n', '  ]', '  ]\n  x'), 'no');
		// empty lines and brackets around another line prove nothing
		const empty = '\n'.repeat(18);
		assert.strictEqual(edit(`start();${empty}end();\n`, `start();${empty}finish(all);`, `start();\nx();${empty}finish(all);`), 'no');
		const brackets = '\t}\n'.repeat(18);
		assert.strictEqual(edit(`{\n${brackets}deleteAllTheOrders();\n`, `{\n${brackets}readOneOrder();`, `{\nx();\n${brackets}readOneOrder();`), 'no');
	});

	test('the limits: 20 lines, 1000 characters, files of 1000 lines; not with replace_all', () => {
		const slip = block('countOrder', 10);
		const now = slip.replace('return 0', 'return 1');
		const file = (lines: number) => `${'// line\n'.repeat(lines - 7)}${block('countOrders', 10)}`;
		assert.deepStrictEqual([edit(file(1000), slip, now) === 'no', edit(file(1001), slip, now)], [false, 'no']);
		assert.strictEqual(edit(file(20), slip, now, true), 'no');
		assert.strictEqual(edit('  a();\n', '\ta();', '\tb();', true), 'no');
		const long = (n: number, name: string) => Array.from({ length: n }, (_, i) => `const value${i} = ${name}(${i});`).join('\n');
		const slipIn = (n: number) => long(n, 'read').replace('value0', 'valu0');
		assert.deepStrictEqual([20, 21].map(n => edit(long(n, 'read'), slipIn(n), `${slipIn(n)}\nend();`) === 'no'), [false, true]);
		const wide = 'x'.repeat(1000);
		assert.strictEqual(edit(`${wide}y\n`, `${wide}z`, `${wide}z\nend();`), 'no');
		// a file of very long lines is not compared letter by letter
		const began = Date.now();
		assert.strictEqual(edit(Array.from({ length: 1000 }, (_, i) => `${i}`.repeat(1000).slice(0, 990)).join('\n'), 'ab'.repeat(495), 'c'), 'no');
		assert.ok(Date.now() - began < 5000);
	});

	test('what does not change anything is not a change', () => {
		assert.strictEqual(edit('a();  \n', '\ta();', '\ta();'), 'no');
		assert.strictEqual(edit('b();\n', 'b();  ', 'b();'), 'no');
	});
});
