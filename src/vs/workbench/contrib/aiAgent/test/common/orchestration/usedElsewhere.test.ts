/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { changedFunctions, importedFiles, isOwnCode, notImported, openPlaces, usersOfChanges, usersSearch } from '../../../common/orchestration/usedElsewhere.js';

const lines = (...l: string[]) => l.join('\n');

suite('AI-07 what the program sees in a change', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const DATES = { path: 'src/dates.js', text: lines('function bookingDates(b) {', '	return [b.date];', '}', 'function occursOn(b, date) {', '	return bookingDates(b).includes(date);', '}', 'module.exports = { DATE, bookingDates, occursOn };') };

	test('a function that is called and not imported (the line no test had reached)', () => {
		const conflicts = (first: string) => ({
			path: 'src/conflicts.js', text: lines(first, 'function findConflict(list, booking) {', '	return list.find(b => overlap(b, booking));', '}',
				'function overlap(a, b) {', '	for (const date of bookingDates(a)) {', '		if (occursOn(b, date)) { return true; }', '	}', '	return a.date === b.date;', '}', 'module.exports = { findConflict };')
		});
		assert.deepStrictEqual(notImported(conflicts(`const { occursOn } = require('./dates');`), [DATES]), [{ name: 'bookingDates', from: 'src/dates.js' }]);
		assert.deepStrictEqual(notImported(conflicts(`const { occursOn, bookingDates } = require('./dates');`), [DATES]), []);
		assert.deepStrictEqual(notImported(conflicts(`import { occursOn } from './dates.js';`), [{ path: 'src/dates.ts', text: 'export function bookingDates(b: Booking) { }' }]), [{ name: 'bookingDates', from: 'src/dates.ts' }]);
		assert.deepStrictEqual(notImported({ path: 'app/week.py', text: lines('from . import durations', '', 'def total(entries):', '    return show(sum(durations.parse(e) for e in entries))') },
			[{ path: 'app/durations.py', text: lines('def parse(text):', '    return 1', 'def show(minutes):', '    return ""') }]), [{ name: 'show', from: 'app/durations.py' }]);
	});

	test('nothing is said when the file itself, or nobody, has the name', () => {
		const other = [{ path: 'src/a.js', text: 'export const draw = () => 1; export function load() { } export { read, save }; exports.sort = 1;' }];
		const code = (text: string, path = 'src/b.js') => notImported({ path, text }, other).map(n => n.name);
		assert.deepStrictEqual([
			// its own: a function, a variable, a parameter, a method, a name after "as"
			code(`import x from './x'; function draw() { } draw();`), code(`import x from './x'; const load = x.load; load();`), code(`import x from './x'; export const f = (save, y) => save(y);`),
			code(`import x from './x'; class A { read(a) { return a; } sort(a, b): number { return this.read(a); } }`), code(`import { q as draw } from './x'; draw();`),
			// only called on something, only in a text or a comment
			code(`import x from './x'; x.draw(); this.load();`), code(`import x from './x'; // draw()\n/* load() */ log('save()');`),
			// a script of a page has no imports: everything is there
			code(`draw(); load();`),
			// unknown to the others
			code(`import x from './x'; fetch('/'); parseInt('1');`),
			// another language
			code(`import x from './x'; draw();`, 'src/b.go'),
			code(lines('from .a import *', 'draw()'), 'src/b.py')
		], [[], [], [], [], [], [], [], [], [], [], []]);
		assert.deepStrictEqual(code(`import x from './x'; draw(); load(); if (save(1)) { sort(2); }`), ['draw', 'load', 'save', 'sort']);
	});

	test('which functions are different', () => {
		const before = lines('import re', '', 'def parse(text):', '    """The minutes."""', '    return int(text)', '', '', 'def show(', '    minutes,', '):', '    return f"{minutes}"', '', 'def gone():', '    pass');
		const after = lines('import re', '', 'def parse(text):', '    """The minutes."""', '    # strict', '    if not text.isdigit():', '        raise ValueError(text)', '    return int(text)', '', 'def show(', '    minutes,', '):', '    return f"{minutes}"', '', 'def added():', '    pass');
		assert.deepStrictEqual(changedFunctions(before, after), ['parse', 'gone']);
		const js = (body: string, method: string) => lines('export const total = (items) => {', `	${body}`, '};', 'export async function load(path) {', '	return read(path);', '}', 'class Cart {', '	add(item) {', `		${method}`, '	}', '	clear() {', '		if (this.items) {', '			this.items = [];', '		}', '	}', '}');
		assert.deepStrictEqual([changedFunctions(js('return 1;', 'a();'), js('return 1;', 'a();')), changedFunctions(js('return 1;', 'a();'), js('return 2;', 'a();')), changedFunctions(js('return 1;', 'a();'), js('return 1;', 'b();'))], [[], ['total'], ['add']]);
		// (a comment is no change)
		assert.deepStrictEqual(changedFunctions('function a() {\n	return 1;\n}', 'function a() {\n	// one\n	return 1;\n}'), []);
	});

	test('the code that uses what is different now', () => {
		const change = { path: 'timelog/durations.py', before: 'def parse(text):\n    return 1\n\ndef show(m):\n    return ""', after: 'def parse(text):\n    raise ValueError(text)\n\ndef show(m):\n    return ""' };
		const importer = { path: 'timelog/importer.py', text: lines('import json', 'from . import durations', '', 'def read_line(line):', '    date, rest = line.split(" ", 1)', '    # durations.parse is strict', '    return date, durations.parse(rest), json.parse(rest)', '', 'def parse(x):', '    return x') };
		assert.deepStrictEqual(usersOfChanges([change], [
			importer, { path: 'timelog/week.py', text: 'from .durations import show\nshow(1)' }, { path: 'timelog/other.py', text: 'from . import config\nconfig.parse(1)' }
		]), [{ path: 'timelog/importer.py', of: 'timelog/durations.py', names: ['parse'], lines: ['7: return date, durations.parse(rest), json.parse(rest)'] }]);
		// a file that is new has no old users, and a style has no functions
		assert.deepStrictEqual(usersOfChanges([{ path: 'timelog/durations.py', after: 'def parse(text):\n    return 1' }, { path: 'a.css', before: 'a', after: 'b' }], [importer]), []);
	});

	test('the search for them', () => {
		const { query, glob } = usersSearch(['src/cart.ts', 'shop/index.js', 'src/cart.test.ts', 'README.md', 'my-app/__init__.py'])!;
		const find = new RegExp(query);
		assert.deepStrictEqual([`import { add } from './cart.js';`, `const shop = require('../shop');`, '} from "./cart";', 'from my-app import x', `import { add } from './cart-view.js';`, 'cart.add(1)', `import x from './scart'`].map(l => find.test(l)), [true, true, true, true, false, false, false]);
		assert.ok(glob.includes('py') && usersSearch(['README.md', 'a.css', 'a.test.ts']) === undefined);
		assert.deepStrictEqual(['a.ts', 'a.test.ts', 'a.md', 'test_a.py'].map(isOwnCode), [true, false, false, false]);
	});

	test('the files a file imports by their place', () => {
		assert.deepStrictEqual(importedFiles({ path: 'src/shop/cart.py', text: 'from . import prices, tax as t\nfrom ..lib.text import x\nimport os' }), ['src/shop/prices.py', 'src/shop/tax.py', 'src/lib/text.py']);
		const js = importedFiles({ path: '/p/src/a.js', text: `const x = require('../lib/b');\nimport y from './c.js';\nimport 'fs';` });
		assert.deepStrictEqual([js.includes('/p/lib/b.js'), js.includes('/p/lib/b/index.js'), js.includes('/p/src/c.js'), js.includes('/p/src/c.ts'), js.some(f => f.includes('fs'))], [true, true, true, true, false]);
	});

	test('what the worker reads', () => {
		assert.strictEqual(openPlaces([], []), undefined);
		assert.strictEqual(openPlaces([{ path: 'a.js', name: 'x', from: 'b.js' }], [{ path: 'c.py', of: 'd.py', names: ['parse'], lines: ['7: parse(1)'] }]), lines(
			'Not taken yet. The program looked at what changed:',
			'- a.js calls x(), which b.js has, but it does not import it: that line fails as soon as it is reached.',
			'- c.py uses parse() of d.py, which is different now, and nobody has looked at it yet:',
			'    7: parse(1)',
			'Import what is missing. Read each of these places and run it once with an input it really gets: what worked there must still work, unless the request changes it.'
		));
		assert.strictEqual(openPlaces([], [], [{ path: '/p/data/books.json', command: 'npm test 2>&1 |\n  tail -40' }]), lines(
			'Not taken yet. The program looked at what changed:',
			'- /p/data/books.json was there before, and you did not write it: it changed while this ran: npm test 2>&1 | tail -40',
			'Look at what is different in a file like that. When a test or a try-out of yours wrote it, it wrote into real data: take that out again, and let the test work on a copy. When it was asked for, or somebody else may have saved the file, leave it as it is and say so in your report.'
		));
	});
});
