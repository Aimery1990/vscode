/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { bothOf, evidenceFor, evidenceText, ILookCall, lookedAt, mostlyIn, NOT_SAME, SAME_IN_BOTH, SAME_OUTPUT, saysTheSame, textsNamed } from '../../../common/orchestration/evidence.js';
import { hasToPass } from '../../../common/orchestration/lookCalls.js';

suite('AI-85 a verdict is shown by a line of a call', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const at = new Date(2026, 11, 29, 2, 5, 9).getTime();
	const callOf = (no: number, what: string, text: string, more: Partial<ILookCall> = {}): ILookCall => ({ no, what, isCommand: true, runs: true, text, at, ms: 1200, ...more });
	const RUN = callOf(1, 'node check.mjs', '02 the player\n  "pausedHeld": false,\n  status: "Playing a.wav (0:02 / 0:08)"\nscrollTop: -5\nPASS');
	const READ = callOf(2, 'cat facts.json', '{ "pausedHeld": true, "moves": true }', { runs: false });
	const nameOf = (e: ReturnType<typeof evidenceFor>) => typeof e === 'string' ? e : [e.call.no, e.quote];
	/** The lines of an output a quote is found in, or why it shows nothing. */
	const found = (quote: string, text: string, more: Partial<ILookCall> = {}, isRight = false) => {
		const e = evidenceFor({ call: 1, quote }, [callOf(1, 'node a.js', text, more)], { isFact: false, isRight });
		return typeof e === 'string' ? e.replace(/^"[^"]*" stands in nearly every output.*/, 'bare').replace(/^the line stands in nothing.*/, 'nowhere') : e.quote;
	};

	test('a line stands there with its name and its value, also when it is written a little differently; the line as it came out is kept', () => {
		assert.deepStrictEqual(['"pausedHeld": false', 'pausedHeld: false', '`pausedHeld`: false, scrollTop: -5', 'status: "Playing ... 0:08)"', 'scrollTop: -5\npausedHeld: false'].map(l => found(l, RUN.text)), [
			'  "pausedHeld": false,', '  "pausedHeld": false,', '  "pausedHeld": false,\nscrollTop: -5', '  status: "Playing a.wav (0:02 / 0:08)"', '  "pausedHeld": false,\nscrollTop: -5'
		]);
		assert.deepStrictEqual(['pausedHeld: true', 'scrollTop: 5', 'pausedHeld: false, scrollTop: 7', 'false', 'PASS', '', 'Held: false'].map(l => found(l, RUN.text)), ['nowhere', 'nowhere', 'nowhere', 'bare', 'bare', 'no line of what came out is given for it', 'nowhere']);
		assert.deepStrictEqual([mostlyIn('pausedHeld: false | scrollTop: -5 | the end is there', [RUN.text]), mostlyIn('pausedHeld: false | the end is there', [RUN.text])], [true, false], 'most of it is enough to know that nobody made it up');
	});

	test('the values stand in their order, each beside its own name, and signs count', () => {
		const two = '[{"name":"Ann","hours":4},{"name":"Bob","hours":3}]';
		assert.deepStrictEqual([
			found('order: 1, 2, 3', 'order: 1, 3, 2'), found('Total: 1,234.50', 'Total: 1,999.99'), found('Total: 1,234.50', 'Total: 1,234.50 EUR'), found('names: Ann, Bob, Carl', 'names: Ann, Dora'),
			found('{"name":"Ann","hours":3}', two), found('{"name":"Bob","hours":3}', two), found('case 1.1: kind: late, count: 2', 'case 1.1: kind: late, count: 1\ncase 1.2: count: 2'),
			found('\u2713 saves the list', '\u2717 saves the list'), found('\u2713 saves the list', ' \u2713 saves the list (3ms)'), found('x < 3', 'x > 3'), found('a == b', 'a != b')
		], ['nowhere', 'nowhere', 'Total: 1,234.50 EUR', 'nowhere', 'nowhere', two, 'nowhere', 'nowhere', '\u2713 saves the list (3ms)', 'nowhere', 'nowhere']);
		// (what follows a name next is its value)
		assert.deepStrictEqual([found('id: 1, name: Bob', 'id: 1\nname: Ann\nid: 2\nname: Bob'), found('id: 2, name: Bob', 'id: 1\nname: Ann\nid: 2\nname: Bob')], ['nowhere', 'id: 2\nname: Bob']);
	});

	test('a line that says that something went wrong does not show that it is right', () => {
		assert.deepStrictEqual([found('saves the list', '\u2717 saves the list', {}, true), found('ok 1 - saves the list', 'not ok 1 - saves the list', {}, true), found('saves the list', 'FAIL saves the list', {}, true)].map(t => /went wrong/.test(t)), [true, true, true]);
		assert.deepStrictEqual([found('saves the list', '\u2717 saves the list'), found('12 passed', '12 passed, 0 failed', {}, true), found('shows FAILED when it fails', 'shows FAILED when it fails', {}, true), found('Tests 3 passed', 'Tests 3 passed | 0 FAILED', {}, true)], ['\u2717 saves the list', '12 passed, 0 failed', 'shows FAILED when it fails', 'Tests 3 passed | 0 FAILED']);
	});

	test('the number of the case and how it ended are no value, and a true line is found with them', () => {
		const out = 'case 1.1: PASS\ncase 1.2: total: 5';
		assert.deepStrictEqual(['case 1.1: PASS', 'exit_code: 0, PASS', 'exit_code: 0; exit_code: 0', 'case 1.1', 'case 1.2: ...', 'exit_code: 1, total: 5'].map(l => found(l, out, { code: 0 })), ['bare', 'bare', 'bare', 'bare', 'bare', 'nowhere']);
		assert.deepStrictEqual([found('case 1.2: total: 5', out), found('case 1.1: total: 5', 'total: 5'), found('case 1.1: total: 5', `${out}\ntotal: 5`), found('exit_code: 0, total: 5', 'exit_code: 0\nother\ntotal: 5', { code: 0 }), found('# pass 12', '# tests 12\n# pass 12\n# fail 0')], ['case 1.2: total: 5', 'total: 5', 'nowhere', 'total: 5', '# pass 12']);
	});

	test('line numbers, colours and a tab written as two signs are no difference', () => {
		assert.deepStrictEqual([
			found('12: Press stop to end it.', 'Press stop to end it.'), found('README.md:12: Press stop to end it.', 'Press stop to end it.'), found('total: 5', 'total: \u001b[33m5\u001b[39m'),
			found('Tests  2 passed (2)', '\u001b[2m Tests \u001b[22m \u001b[1m\u001b[32m2 passed\u001b[39m\u001b[22m\u001b[90m (2)\u001b[39m'), found('a: 1\\tb: 2\\nc: 3', 'a: 1\tb: 2\nc: 3')
		], ['Press stop to end it.', 'Press stop to end it.', 'total: 5', 'Tests  2 passed (2)', 'a: 1\tb: 2\nc: 3']);
	});

	test('of a very long line the part around the value is kept', () => {
		const long = found('held: 17', `{${'"x":1,'.repeat(200)}"held":17,${'"y":2,'.repeat(200)}}`);
		assert.match(long, /^\u2026[^]*"held":17,[^]*\u2026$/);
		assert.ok(long.length < 300);
	});

	test('the call he names comes first, else the newest one that has the line', () => {
		const again = callOf(3, 'node check.mjs --all', RUN.text);
		assert.deepStrictEqual([
			evidenceFor({ call: 1, quote: 'pausedHeld: false' }, [RUN, READ, again], { isFact: false }),
			evidenceFor({ call: 9, quote: 'pausedHeld: false' }, [RUN, READ, again], { isFact: false }),
			evidenceFor({ quote: 'pausedHeld: false' }, [RUN, READ], { isFact: false })
		].map(nameOf), [[1, '  "pausedHeld": false,'], [3, '  "pausedHeld": false,'], [1, '  "pausedHeld": false,']]);
	});

	test('what the work does is not shown by a file that is read, a text or a file is', () => {
		const shown = { call: 2, quote: 'pausedHeld: true' };
		assert.strictEqual(evidenceFor(shown, [RUN, READ], { isFact: false }), 'call 2 only reads, and this is about what the work does: it has to run in a call of yours');
		assert.deepStrictEqual([found('+*.log', 'out\n+*.log\nx'), found('.log', 'out\n+*.log\nx'), found('PASS', 'a: 1\nPASS')], ['+*.log', 'bare', 'bare'], 'one word, when it is a whole line');
		assert.deepStrictEqual(nameOf(evidenceFor(shown, [RUN, READ], { isFact: true })), [2, '{ "pausedHeld": true, "moves": true }']);
	});

	test('AI-133 a command that was stopped: the whole lines it had printed for a case are true, and nothing else', () => {
		const out = 'case 1.1: 2000g -> 2\ncase 1.2: 500g -> 0.5\nP2 is taken in.\ncase 1.3: 2500g -> 2';
		const more = { failed: 'it was stopped after 120 seconds', isPart: 'any' as const };
		const of = (id: string, quote: string, what = 'node /tmp/p.mjs; node src/cli.js', o: Partial<ILookCall> = more, isRight = true) => nameOf(evidenceFor({ call: 4, quote }, [callOf(4, what, `Stopped after 120 seconds.\n${out}`, o)], { isFact: false, isRight, of: id }));
		assert.deepStrictEqual([of('1.1', 'case 1.1: 2000g -> 2'), of('1.2', '500g -> 0.5')], [[4, 'case 1.1: 2000g -> 2'], [4, 'case 1.2: 500g -> 0.5']]);
		const not = [
			of('1.3', 'case 1.3: 2500g -> 2'), // the last one may be cut
			of('1.2', 'P2 is taken in.'), of('1.2', 'case 1.1: 2000g -> 2'), // of no case, of another one
			of('1.1', 'case 1.1: 2000g -> 2', `printf 'case 1.1: 2000g -> 2\\n'; node src/cli.js`), // the command says it itself
			of('1.1', 'case 1.1: 2000g -> 2', 'npm test', { ...more, isPart: 'numbered' }) // a test has to come to its end
		];
		assert.deepStrictEqual(not.map(n => typeof n), not.map(() => 'string'));
		assert.match(String(not[0]), /^this line of call 4 does not show it: it was stopped after 120 seconds\. Of a command that was stopped only a whole line with the number of this case [^]*do not run it a third time/);
		assert.match(String(not.at(-1)), /^this line of call 4 does not show it: [^]*never one of a test or a check that has to pass/);
		// (what is wrong is shown as before)
		assert.deepStrictEqual(of('1.3', 'case 1.3: 2500g -> 2', undefined, undefined, false), [4, 'case 1.3: 2500g -> 2']);
	});

	test('AI-133 a command that was stopped: its own numbers count beside a test, lines below a heading, and a part that had ended', () => {
		const of = (id: string, quote: string, what: string, out: string, isPart: ILookCall['isPart']) => typeof evidenceFor({ call: 4, quote }, [callOf(4, what, `Stopped after 120 seconds.\n${out}`, { failed: 'it was stopped after 120 seconds', isPart })], { isFact: false, isRight: true, of: id }) !== 'string';
		const own = `node -e 'console.log("case 1.1: 2000g ->", k(2000))' && npm test`;
		const two = `(\nnode a.js\n) > "$OUT/o-1" & P1=$!\n(\nnpm test\n) > "$OUT/o-2" & P2=$!\nwait $P1; echo "=== command 1: exit code $X"\nwait $P2; echo "=== command 2: exit code $X"`;
		const heads = `echo "case 1.1 the board:"; node src/main.js board; echo "case 1.2 the sheet:"; node src/main.js sheet`;
		const board = 'case 1.1 the board:\nHarbour, from 00:40\ncase 1.2 the sheet:\nOmar 06:00\nTue 07';
		const yes = [
			of('1.1', 'case 1.1: 2000g -> 2', own, 'case 1.1: 2000g -> 2\nok 1 adds\nok 2', 'numbered'),
			of('1.3', 'parcel 1250g: 2 kg', two, '=== command 1: exit code 0\nparcel 1250g: 2 kg', 'numbered'),
			of('1.1', 'Harbour, from 00:40', heads, board, 'any'), of('1.1', 'case 1.1 the board:\nHarbour, from 00:40', heads, board, 'any')
		];
		const no = [
			of('1.1', 'ok 1 adds two', own, 'case 1.1: 2000g -> 2\nok 1 adds two\nok 2', 'numbered'), // of the test
			of('1.2', 'case 1.2: 500g -> 0.5', own, 'case 1.1: 2000g -> 2\ncase 1.2: 500g -> 0.5\nok 2', 'numbered'), // a number that the test printed
			of('1.3', 'parcel 1250g: 2 kg', two, '=== command 1: exit code 1\nparcel 1250g: 2 kg\n', 'numbered'), // it had ended badly
			of('1.3', 'parcel 1250g: 2 kg', 'node a.js', '=== command 1: exit code 0\nparcel 1250g: 2 kg', 'any'), // words of the work
			of('1.1', 'Harbour, from 00:40', `${heads}; npm test`, board, 'numbered'), // it may come out of the test
			of('1.1', 'Omar 06:00', heads, board, 'any'), of('1.2', 'Tue 07', heads, board, 'any') // of another case, and the last line
		];
		assert.deepStrictEqual([yes, no], [yes.map(() => true), no.map(() => false)]);
	});

	test('AI-133 which commands have to come to their end', () => {
		const request = 'When you are done, node abnahme.js runs through. The program is src/cli.js.';
		const yes = ['npm test', 'node --test', 'node check/accept.cjs', 'node scripts/reader_material_check.ts dark', 'cd /w && node abnahme.js | tail -3', 'python3 -m pytest -q'];
		const no = ['node src/cli.js add 3', 'node /tmp/check.mjs', `node -e "console.log('case 1.1: ' + 1)"`, 'cat check/cases.json'];
		assert.deepStrictEqual([yes, no].map(all => all.map(c => hasToPass(c, request))), [yes.map(() => true), no.map(() => false)]);
	});

	test('nothing is shown by a value without a name, by no line, by a line that stands nowhere, or by a call that was stopped', () => {
		const stopped = callOf(4, 'node long.mjs', 'case 1 is fine', { failed: 'it was stopped after 60 s' });
		assert.deepStrictEqual([
			evidenceFor({ call: 1, quote: 'PASS' }, [RUN], { isFact: false }),
			evidenceFor({ call: 1, quote: '' }, [RUN], { isFact: false }),
			evidenceFor(undefined, [RUN], { isFact: false }),
			evidenceFor({ call: 1, quote: 'pausedHeld: true' }, [RUN], { isFact: false }),
			evidenceFor({ call: 4, quote: 'case 1 is fine' }, [RUN, stopped], { isFact: false, isRight: true })
		], [
			'"PASS" stands in nearly every output: give the whole line, with the name and the value',
			'no line of what came out is given for it',
			'no line of what came out is given for it',
			'the line stands in nothing that came out of your calls',
			'call 4 shows nothing: it was stopped after 60 s'
		]);
	});

	test('what a tool that looks gave is read as it stands in the file', () => {
		const file = lookedAt(JSON.stringify({ success: true, path: '/p/a.ts', content: '1: function a() {\n2: \tconst big = 5;\n12: }' }));
		assert.deepStrictEqual([file, found('2: \tconst big = 5;', file)], ['function a() {\n\tconst big = 5;\n}\nsuccess: true\npath: /p/a.ts', '\tconst big = 5;']);
		assert.strictEqual(lookedAt(JSON.stringify({ found: 2, files: ['a.ts', 'b.ts'], at: { line: 7 } })), 'found: 2\nfiles: a.ts\nfiles: b.ts\nline: 7');
		assert.deepStrictEqual(['a text', '{ "cut": "in the mid', '[red]'].map(lookedAt), ['a text', '{ "cut": "in the mid', '[red]']);
	});

	test('CI-320: the number of a command that counts, when it is a line of its own and stands there once', () => {
		const count = (what: string, text: string, quote = '122') => { const e = evidenceFor({ call: 3, quote }, [{ no: 3, what, isCommand: true, runs: true, text, code: 0, at: 0, ms: 1 }], { isFact: false }); return typeof e === 'string' ? 'bare' : e.quote; };
		const tsc = 'node tsc.js --noEmit > out.txt; grep -c "error TS" out.txt; tail -2 out.txt';
		assert.deepStrictEqual([count(tsc, '122\na.ts: error\nb.ts: error'), count('node a.js | wc -l; ls', '122\nb.ts'), count('node tsc.js; ls', '122\nb.ts'), count(tsc, '122\n122\nb.ts'), count(tsc, 'a.ts(122): error\nb.ts')],
			['122', '122', 'bare', 'bare', 'bare']);
	});

	test('one word, or how it ended, is enough when nothing else came out, or when its end is all a build or a check of the types has to say', () => {
		const [one, none, tests] = [callOf(1, 'cat a.txt', 'exit_code: 0\ngreen\n', { code: 0 }), callOf(2, 'diff a b', 'exit_code: 0\n(it printed nothing)', { code: 0 }), callOf(3, 'npm test', 'exit_code: 0\n12 passing', { code: 0 })];
		assert.deepStrictEqual([evidenceFor({ call: 1, quote: 'green' }, [one, tests], { isFact: true }), evidenceFor({ call: 2, quote: 'exit_code: 0' }, [none, tests], { isFact: true }), evidenceFor({ call: 3, quote: '12 passing' }, [tests], { isFact: false })].map(nameOf), [[1, 'green'], [2, 'exit_code: 0'], [3, '12 passing']]);
		const bare = '"exit_code: 0" stands in nearly every output: give the whole line, with the name and the value';
		assert.deepStrictEqual([evidenceFor({ call: 3, quote: 'exit_code: 0' }, [none, tests], { isFact: false }), evidenceFor({ call: 7, quote: 'exit_code: 0' }, [one, none], { isFact: true })], [bare, bare], 'only of the call he names');
		const ends = (what: string, code: number) => nameOf(evidenceFor({ call: 1, quote: 'exit_code: 0' }, [callOf(1, what, `exit_code: ${code}\n> app@1.0.0 build\n> tsc -p .`, { code })], { isFact: false }));
		assert.deepStrictEqual([ends('npm run build', 0), ends('npx tsc --noEmit', 0), ends('npm run lint', 0)], [[1, 'exit_code: 0'], [1, 'exit_code: 0'], [1, 'exit_code: 0']]);
		assert.strictEqual(ends('npm run build', 2), 'the line stands in nothing that came out of your calls');
	});

	test('words that stand in the command itself show nothing, but for those that are only printed when something went well', () => {
		const own = 'the line stands in the command itself: nothing ran for it';
		const of = (what: string, text: string, quote: string) => nameOf(evidenceFor({ call: 1, quote }, [callOf(1, what, text)], { isFact: true }));
		assert.deepStrictEqual([
			of('echo "case 1.1: the button is red"', 'case 1.1: the button is red', 'case 1.1: the button is red'), of('echo "case 1.1: the button is red"', 'case 1.1: the button is red', 'the button is red'),
			of('echo "case 1.1: 1 and 2 give 3"; node cli.js all', 'case 1.1: 1 and 2 give 3\n4', 'case 1.1: 1 and 2 give 3'), of('echo "the README names the option"', 'the README names the option', 'the README names the option')
		], [own, own, own, own]);
		assert.deepStrictEqual([
			of('node test.js && echo "case 1.1: the button is red"', 'case 1.1: the button is red', 'case 1.1: the button is red'), of('echo "sum: 3"; node cli.js', 'sum: 3\nsum: 3', 'sum: 3'), of('echo "== sums"; node cli.js', '== sums\nsum: 3', 'sum: 3')
		], [[1, 'case 1.1: the button is red'], [1, 'sum: 3'], [1, 'sum: 3']]);
	});

	test('without a line of his: the one a call printed for this very case; a line that stands nowhere is asked for again', () => {
		const run = callOf(1, 'node check.mjs', 'case 1.1: kind red\ncase 1.2: PASS');
		const printed = (line: string) => (c: ILookCall) => c.no === 1 ? line : undefined;
		assert.deepStrictEqual([
			evidenceFor(undefined, [run, READ], { isFact: false, printed: printed('case 1.1: kind red') }), evidenceFor(undefined, [run, READ], { isFact: false, printed: printed('case 1.2: PASS') }), evidenceFor({ call: 1, quote: 'the kind is blue' }, [run], { isFact: false, printed: printed('case 1.1: kind red') })
		].map(nameOf), [[1, 'case 1.1: kind red'], '"case 1.2: PASS" stands in nearly every output: give the whole line, with the name and the value', 'the line stands in nothing that came out of your calls']);
		assert.match(evidenceFor(undefined, [{ ...run, runs: false }], { isFact: false, printed: printed('case 1.1: kind red') }) as string, /^call 1 only reads/);
	});

	test('a line that grep found in the code shows nothing, also under the head of the case that the command prints itself', () => {
		const had = { from: '"grep -n autoplay a.js"', text: '1:const autoplay = true;' };
		const of = (what: string, text: string, quote: string) => nameOf(evidenceFor({ call: 1, quote }, [callOf(1, what, text, { had })], { isFact: false, of: '1.1' }));
		const was = 'the line comes out of "grep -n autoplay a.js", and that was there before call 1: it does not show what the work does now';
		assert.deepStrictEqual([
			of('node a.js > /dev/null; echo "case 1.1: autoplay"; grep -n autoplay a.js', 'case 1.1: autoplay\n1:const autoplay = true;', 'case 1.1: autoplay\n1:const autoplay = true;'),
			of('node a.js > /dev/null; printf "case 1.1: "; grep -n autoplay a.js', 'case 1.1: 1:const autoplay = true;', 'case 1.1: 1:const autoplay = true;'),
			of('echo "case 1.1: autoplay"; grep -n autoplay a.js; node a.js', 'case 1.1: autoplay\n1:const autoplay = true;\nplays: true', '1:const autoplay = true;\nplays: true')
		], [was, was, [1, '1:const autoplay = true;\nplays: true']]);
	});

	test('the words of AnyAgent about two outputs mean what the command printed for the case; when it printed nothing for it, he is asked for a line', () => {
		const run = callOf(1, 'node check.mjs', 'case 6.3 pay: Ana;12:00\ncase 6.3 sheet: Together 12:00');
		const of = (quote: string, printed?: string) => nameOf(evidenceFor({ call: 1, quote }, [run], { isFact: false, isRight: true, of: '6.3', printed: () => printed }));
		const both = [1, run.text];
		const lines = 'case 6.3 pay: Ana;12:00\ncase 6.3 sheet: Together 12:00';
		assert.deepStrictEqual([of(SAME_OUTPUT, lines), of(`${SAME_IN_BOTH}6.1, 6.3`, lines), of(`${SAME_OUTPUT}\ncase 6.3 sheet: Together 12:00`, lines)], [both, both, [1, 'case 6.3 sheet: Together 12:00']]);
		assert.strictEqual(of(SAME_OUTPUT), 'these are the words of AnyAgent about the output: quote a line your command printed for this case');
		const prints = callOf(1, 'node diff.mjs', `${NOT_SAME}a.txt and b.txt`);
		assert.deepStrictEqual(nameOf(evidenceFor({ call: 1, quote: prints.text }, [prints], { isFact: false })), [1, prints.text], 'the program can say so itself');
	});

	test('a text that the case names is shown by a call that reads it, and by no other one', () => {
		const texts = textsNamed('README.md says that the kept seats are not offered (docs/shop.md too)');
		assert.deepStrictEqual([texts, textsNamed('The player starts at 0 s, seen in facts.json and player.ts')], [['README.md', 'docs/shop.md'], []]);
		const [readme, facts] = [callOf(1, 'read_file README.md', 'the kept seats are not offered', { isCommand: false, runs: false }), callOf(2, 'cat facts.json', 'the kept seats are not offered', { runs: false })];
		assert.deepStrictEqual([readme, facts].map(c => nameOf(evidenceFor({ call: c.no, quote: 'the kept seats are not offered' }, [c], { isFact: false, texts }))), [[1, 'the kept seats are not offered'], 'call 2 only reads, and this is about what the work does: it has to run in a call of yours']);
	});

	test('a picture is shown by what is to be seen in it, when it was made now', () => {
		const picture = callOf(5, 'look_at_image /tmp/x/a.png', '(the picture)', { isCommand: false, picture: '/tmp/x/a.png' });
		assert.deepStrictEqual(nameOf(evidenceFor({ call: 5, quote: 'The third line is yellow' }, [RUN, picture], { isFact: false })), [5, 'The third line is yellow']);
		assert.strictEqual(evidenceFor({ call: 5, quote: 'The third line is yellow' }, [RUN, { ...picture, runs: false, failed: 'no command of yours made this picture' }], { isFact: false }), 'call 5 shows nothing: no command of yours made this picture');
	});

	test('a picture that was there before shows what stands in a file, and nothing of what the work does', () => {
		const old = callOf(1, 'look_at_image logo.png', '(the picture)', { isCommand: false, picture: 'logo.png', runs: false, failed: 'no command of yours made this picture' });
		assert.deepStrictEqual([evidenceFor({ call: 1, quote: 'A blue logo' }, [old], { isFact: true }), evidenceFor({ call: 1, quote: 'A blue logo' }, [old], { isFact: false })].map(nameOf), [[1, 'A blue logo'], 'call 1 shows nothing: no command of yours made this picture']);
	});

	test('after the corrections: the same only when the whole line comes out again, as often as before', () => {
		const same = (quote: string, before: string, after: string, more: Partial<ILookCall> = {}) => saysTheSame({ call: callOf(1, 'x', before, { code: 0 }), quote }, callOf(1, 'x', after, { code: 0, ...more }));
		assert.deepStrictEqual([
			same('plays: true', 'plays: true\nstops: true', 'exit_code: 0\nstops: true\n  plays:  true'), same('3', '3', 'exit_code: 0\n3'), same('exit_code: 0', 'x: 1', 'x: 1'), same('\u2026"held":17,\u2026', '{"a":1,"held":17,"b":2}', '{"a":5,"held":17,"b":3}')
		], [true, true, true, true]);
		assert.deepStrictEqual([
			same('ok 1 - saves', 'ok 1 - saves', 'not ok 1 - saves'), same('3', '3', '4\n3'), same('exit_code: 0', 'x: 1', 'x: 1', { code: 1 }), same('exit_code: 0', 'x: 1', 'x: 2'), same('  paused: true', 'dark\n  paused: true\nlight\n  paused: true', 'dark\n  paused: false\nlight\n  paused: true'),
			same('order: 1, 2, 3', 'order: 1, 2, 3', 'order: 1, 3, 2')
		], [false, false, false, false, false, false]);
	});

	test('whoever compares gets the line, and what came out before the work', () => {
		const call = callOf(1, 'x', 'sum: 3\nkind: new', { old: 'exit_code: 0\nsum: 3\nkind: old' });
		assert.deepStrictEqual([bothOf({ call, quote: 'sum: 3' }), bothOf({ call, quote: 'kind: new' }), bothOf({ call: RUN, quote: 'PASS' })], [{ now: 'sum: 3', before: 'sum: 3' }, { now: call.text, before: call.old }, { now: 'PASS' }]);
	});

	test('AI-95: a line with his own reasons behind it, one that came out only before the work, and the value of another case show nothing', () => {
		const labels = 'case 1.1: weight: 2 kg\ncase 1.2: weight: 5 kg';
		const of = (quote: string) => evidenceFor({ call: 1, quote }, [callOf(1, 'node a.js', labels, { old: 'case 1.1: weight: 1.25 kg\ncase 1.2: weight: 5 kg' })], { isFact: false, isRight: true, of: '1.1' });
		const [nowhere, onlyOld] = ['the line stands in nothing that came out of your calls', 'the line came out of the old files. Copy one that came out of the finished work'];
		assert.deepStrictEqual([
			of('case 1.1: weight: 2 kg (the request names this file, so it may change)'), of('case 1.1: weight: 1.25 kg'), of('weight: 1.25 kg'), of('case 1.1: weight: 5 kg'), nameOf(of('case 1.1: weight: 2 kg'))
		], [nowhere, onlyOld, onlyOld, nowhere, [1, 'case 1.1: weight: 2 kg']]);
	});

	test('AI-95: of the heading that the command prints itself he is told to quote what stands below it; AI-112: with ":" at its end it is read with the lines below it', () => {
		const why = (quote: string, end: string) => evidenceFor({ call: 1, quote }, [callOf(1, `echo "case 2.1 the board${end}"; node board.js; echo "case 2.2 the board${end}"`, `case 2.1 the board${end}\nAnn here since 08:00\ncase 2.2 the board${end}`)], { isFact: false, isRight: true, of: quote.split(' ')[1] });
		assert.match(String(why('case 2.1 the board', '')), /^this is only the heading .* below it$/);
		assert.deepStrictEqual(['case 2.1 the board', 'case 2.1 the board:'].map(q => nameOf(why(q, ':')) as unknown), Array(2).fill([1, 'case 2.1 the board:\nAnn here since 08:00']));
		for (const end of ['', ':']) {
			assert.strictEqual(why('case 2.2 the board', end), 'the line stands in the command itself: nothing ran for it');
		}
	});

	test('the value of another row is not its value, and one that was left out in between is', () => {
		assert.deepStrictEqual([
			found('| Ann | 3 |', '| Ann | 4 |\n| Bob | 3 |'), found('Ann, 3', 'Ann\n4\nBob\n3'), found('Ann ... 3', 'Ann | late | 3\nBob | 4'), found('Ann ... 4', 'Ann | late | 3\nBob | 4'), found('kind: red\nsize: 4', 'kind: red\nother: 1\nsize: 4')
		], ['nowhere', 'nowhere', 'Ann | late | 3', 'nowhere', 'kind: red\nsize: 4']);
	});

	test('how a line ended counts only when the build or the check in it ended so', () => {
		const ends = (what: string) => /ended is not how the build/.test(nameOf(evidenceFor({ call: 1, quote: 'exit_code: 0' }, [callOf(1, what, 'exit_code: 0\nerror TS2322: x', { code: 0 })], { isFact: false })) as string);
		assert.deepStrictEqual(['npx tsc --noEmit | tail -5', 'npx tsc --noEmit || true', 'npx tsc --noEmit; echo done', 'set -o pipefail; npx tsc --noEmit | tail -5', 'cd app && npx tsc --noEmit', 'npm run build && ls out'].map(ends), [true, true, true, false, false, false]);
	});

	test('a number that was printed for this very case is a value, a word that only says that it is right is none', () => {
		const of = (quote: string, id: string) => nameOf(evidenceFor({ call: 1, quote }, [callOf(1, 'node a.js', 'case 1.1: 3\ncase 1.2: ok')], { isFact: false, of: id }));
		assert.deepStrictEqual([of('case 1.1: 3', '1.1'), /nearly every output/.test(of('case 1.1: 3', '2.1') as string), /nearly every output/.test(of('case 1.2: ok', '1.2') as string)], [[1, 'case 1.1: 3'], true, true]);
	});

	test('a value on the line below the number of its case', () => {
		const of = (quote: string, id: string) => nameOf(evidenceFor({ call: 1, quote }, [callOf(1, 'node a.js', 'case 1.1:\n5\ncase 1.2:\n[]\ncase 1.3:\nred\nround\nDone.')], { isFact: false, of: id }));
		assert.deepStrictEqual([of('case 1.1:\n5', '1.1'), of('case 1.1: 5', '1.1'), of('5', '1.1'), of('case 1.3: red', '1.3')], Array.from({ length: 3 }, () => [1, 'case 1.1:\n5'] as unknown).concat([[1, 'case 1.3:\nred']]));
		// (an empty list is a value, for the case it was printed for; a word that only says yes or no is none)
		assert.deepStrictEqual([of('case 1.2: []', '1.2'), typeof of('case 1.2: []', '1.1'), typeof of('[]', '1.2')], [[1, 'case 1.2:\n[]'], 'string', 'string']);
		const empty = (line: string, code = 'node a.js') => nameOf(evidenceFor({ call: 1, quote: line }, [callOf(1, code, `case 1.1: 5 mails\n${line}\ncase 1.3: []`)], { isFact: false, isRight: true, of: '1.2' }));
		for (const line of ['case 1.2: []', 'case 1.2 = {}', 'case 1.2: ""', 'case 1.2: 0']) {
			assert.deepStrictEqual(empty(line), [1, line]);
		}
		for (const line of ['case 1.2:', 'case 1.2: true', 'case 1.2: None', 'case 1.2: PASS']) {
			assert.match(empty(line) as string, /stands in nearly every output/, line);
		}
		assert.match(empty('case 1.2: []', 'node a.js; echo "case 1.2: []"') as string, /the line stands in the command itself/);
		assert.strictEqual(typeof of('5', '1.2'), 'string');
	});

	test('a line out of a file that was there before the call shows nothing of what the work does; that it does not end shows only that', () => {
		const old = { from: '"cat out/facts.json"', text: 'plays: true\nstops: true' };
		const of = (quote: string, more: Partial<ILookCall>, isFact = false, isRight = true) => nameOf(evidenceFor({ call: 1, quote }, [callOf(1, 'node a.js; cat out/facts.json', 'sum: 3\nplays: true', more)], { isFact, isRight }));
		assert.deepStrictEqual([
			of('plays: true', { had: old }), of('sum: 3', { had: old }), of('plays: true', { had: old }, true), of('plays: true', { had: old, text: 'plays: true\nsum: 3\nplays: true' })
		], ['the line comes out of "cat out/facts.json", and that was there before call 1: it does not show what the work does now', [1, 'sum: 3'], [1, 'plays: true'], [1, 'plays: true']], 'a line that comes out once more than it was read is from the run');
		const hangs = (seconds: number, isRight: boolean) => nameOf(evidenceFor({ call: 1, quote: `Stopped after ${seconds} seconds.` }, [callOf(1, 'node a.js', `Stopped after ${seconds} seconds.\nstart: 1`, { failed: `it was stopped after ${seconds} seconds`, seconds })], { isFact: false, isRight }));
		assert.deepStrictEqual([hangs(120, false), hangs(5, false), hangs(120, true)], [[1, 'Stopped after 120 seconds.'], 'call 1 had only 5 seconds: that says nothing. Give it more', 'call 1 shows nothing: it was stopped after 120 seconds']);
	});

	test('a line he copied only in part does not show that it is right when the rest of it says no', () => {
		assert.deepStrictEqual([
			found('the list is saved', 'the list is saved: false', {}, true), found('the list is saved', 'the list is saved: true', {}, true), found('saves the list', '2 passing\n1 failing\n  1) saves the list', {}, true), found('the list is saved', 'the list is saved: false')
		].map(t => /went wrong/.test(t)), [true, false, true, false]);
	});

	test('a true copy is found also when the output has it as JSON, or with another sign for the same', () => {
		assert.deepStrictEqual([found('title: Das Haus', '{"text":"title: Das Haus\\nkind: old"}'), found('name: \u5c0f\u660e', '{"name": "\\u5c0f\\u660e"}'), found('\u2705 saves the list', '\u2713 saves the list')].map(t => t !== 'nowhere' && t !== 'bare'), [true, true, true]);
	});

	test('words of its own that come out whatever happens, also in a group and through a pipe', () => {
		const of = (what: string) => typeof evidenceFor({ call: 1, quote: 'case 1.1: it is red' }, [callOf(1, what, 'case 1.1: it is red')], { isFact: true }) === 'string';
		assert.deepStrictEqual(['set -o pipefail; echo "case 1.1: it is red"', '{ node a.js; echo "case 1.1: it is red"; }', 'echo "case 1.1: it is red" | tee log.txt', 'node a.js && echo "case 1.1: it is red"'].map(of), [true, true, true, false]);
	});

	test('it is kept with the time, how long it took, how it ended and the command', () => {
		assert.strictEqual(evidenceText({ call: { ...RUN, ms: 213_000, code: 0 }, quote: 'pausedHeld: false' }), 'pausedHeld: false\n(The check ran this at 02:05:09, 3 min 33 s, exit code 0)\n$ node check.mjs');
		assert.match(evidenceText({ call: { ...RUN, ms: 119_700 }, quote: 'a: 1' }), /, 2 min 0 s\)/);
		assert.strictEqual(evidenceText({ call: { ...READ, isCommand: false, what: 'read_file a.txt' }, quote: 'It says red' }), 'It says red\n(The check ran this at 02:05:09, 1.2 s)\nread_file a.txt');
		// (what has to be as before: both results)
		const both = (quote: string, old: string) => evidenceText({ call: { ...RUN, old }, quote }).split('\n(The check ran')[0];
		assert.deepStrictEqual([both('case 1.1: 5', 'x\ncase 1.1: 5'), both('case 1.1: 5', 'case 1.1: 4\nmore\ncase 1.2: 7'), both('all well', 'all bad'), both('all well', '')], [
			'case 1.1: 5\n(The same came out on the files from before the work)', 'case 1.1: 5\n(On the files from before the work: case 1.1: 4 more)', 'all well\n(On the files from before the work: all bad)', 'all well\n(On the files from before the work: (it printed nothing))']);
		// (whoever opens it reads all of it)
		const long = `node -e '${'x'.repeat(3000)}'`;
		assert.ok(evidenceText({ call: { ...RUN, what: long }, quote: 'a: '.padEnd(3000, 'y') }).includes(long) && evidenceText({ call: RUN, quote: 'a: '.padEnd(3000, 'y') }).startsWith('a: '.padEnd(3000, 'y')));
	});
});
