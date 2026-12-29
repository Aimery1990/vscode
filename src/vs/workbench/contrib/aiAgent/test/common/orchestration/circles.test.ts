/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { notRunHead, notRunReason, notRunRowReason } from '../../../common/notRun.js';
import { Circles, ICircle } from '../../../common/orchestration/circles.js';
import { LongChecks, onlyLooks, otherPlaces } from '../../../common/orchestration/longChecks.js';

const APP = '/work/shop/src/basket.ts';
const CSS = '/work/shop/src/basket.css';
const check = (out: string) => `cd /work/shop && OUT=results/${out} node scripts/basket_check.mjs 2>&1 | tail -2`;
const read = (out: string) => `cd /work/shop/results/${out} && python3 -c "import json; print(json.load(open('facts.json')))"`;
const printed = (stdout: string) => JSON.stringify({ success: true, exit_code: 0, status: 'succeeded', stdout, stderr: '' });
const facts = (total: number, name = 'EUR') => ['basket', 'invoice', 'mail'].map(p => `${p} {'total': ${total}, 'items': 3, 'shown': False, 'tax': 19, 'currency': '${name}', 'took': ${Math.floor(total * 7.3)}}`).join('\n');
const SAYS = 'The total is 118 but it has to be 120. The discount of 2 is taken off after the tax, so the total never gets there. I will change the order of the two again.';

/** The calls of One AI, with files that are only their contents. */
class Work {
	readonly long = new LongChecks();
	readonly circles = new Circles();
	readonly files = new Map<string, string>();
	readonly asked: string[] = [];
	private no = 0;

	edit(path: string, content: string, words?: string): void {
		this.files.set(path, content);
		this.after('anyagent_edit_file', { path }, '{"success":true}', 30, [path], words);
	}

	/** What is asked instead of the run; 'ran': it ran, and there is a folder with its results. */
	run(command: string, stdout: string, ms = 100_000, sums = (f: string) => this.files.get(f) ?? '', gives = printed(stdout), words?: string): string {
		const asked = this.before(command, sums);
		if (asked) {
			return asked;
		}
		const out = /OUT=(\S+)/.exec(command)?.[1];
		if (out) {
			this.files.set(`/work/shop/${out}`, 'folder');
		}
		this.after('anyagent_run_command', { command }, gives, ms, [], words);
		return 'ran';
	}

	/** In the background, and waited for twice. */
	behind(command: string, id: string, between = () => { }, more: object = {}): string {
		const asked = this.before(command);
		if (asked) {
			return asked;
		}
		const goesOn = JSON.stringify({ success: true, background_id: id, status: 'running in the background', command });
		this.after('anyagent_run_command', { command, background: true }, goesOn, 20);
		this.after('anyagent_run_command', { background_id: id, wait_sec: 30 }, goesOn, 30_000);
		between();
		this.after('anyagent_run_command', { background_id: id, wait_sec: 120 }, JSON.stringify({ success: true, background_id: id, command, exit_code: 0, status: 'succeeded', duration_ms: 100_000, stdout: 'CHECK DONE', ...more }), 70_000);
		return 'ran';
	}

	/** It is started, and goes on. */
	server(command: string, id: string): void {
		this.before(command);
		this.after('anyagent_run_command', { command, background: true }, JSON.stringify({ success: true, background_id: id, status: 'running in the background' }), 20);
	}

	/** Undefined: it may run; whether it does, others say too. */
	before(command: string, sums = (f: string) => this.files.get(f) ?? ''): string | undefined {
		const call = this.long.callIn(command, undefined);
		return this.note(call && this.circles.before(call, new Map(this.circles.filesOf(call).map(f => [f, sums(f)]))));
	}

	look(command: string, stdout: string, words?: string): void {
		this.before(command);
		this.after('anyagent_run_command', { command }, printed(stdout), 40, [], words);
	}

	other(): void {
		const command = 'curl -X POST http://localhost:3000/reset';
		this.before(command);
		this.after('anyagent_run_command', { command }, printed('ok'), 500);
	}

	private after(tool: string, args: Record<string, unknown>, text: string, ms: number, changed: readonly string[] = [], words?: string): void {
		this.long.result(++this.no, tool, args, text, ms, changed);
		const last = this.long.lastCall;
		if (!last) {
			return;
		}
		const isCommand = tool.endsWith('run_command');
		const isLine = isCommand && !last.goesOn;
		const looks = isLine && onlyLooks(last.command);
		this.circles.result({ ...last, isLook: looks || isLine && !!last.check, isOther: isCommand && !looks && !last.check && !(last.goesOn && !!args.background_id), text, ...(words ? { words } : {}) });
	}

	private note(circle: ICircle | undefined): string | undefined {
		if (circle) {
			this.asked.push(circle.why);
		}
		return circle?.text;
	}
}

suite('AI-96 the work goes round and nothing fails', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LINE = 'cd /work/shop && node scripts/basket_check.mjs';
	const back = (w: Work) => { w.edit(APP, 'b'); w.edit(APP, 'a'); };

	test('the very same code is asked about before it is tried once more; the same command sent again runs', () => {
		const w = new Work();
		w.edit(APP, 'a');
		assert.strictEqual(w.run(check('run-1'), 'CHECK DONE'), 'ran');
		w.edit(APP, 'a }');
		w.edit(APP, 'a');
		assert.strictEqual(w.run(check('run-2'), 'CHECK DONE'), [
			'Not started yet, and nothing else of this command line either. AnyAgent compared, and this is what it found:',
			'- The changed files are to the letter as they were when "basket_check.mjs" ran the last time: basket.ts. What was changed in between cancels itself out, so this run would try the same once more.',
			'What is different this time that will change the result? Write the answer in one or two lines at the beginning of your next reply, and make your next call in the same reply.',
			'You decide. The same command sent again runs. What is still open at the end is told as open in your answer, never as done.'
		].join('\n'));
		assert.deepStrictEqual([w.run(check('run-2'), 'CHECK DONE'), w.asked], ['ran', ['The changed files are to the letter as they were when "basket_check.mjs" ran the last time']]);
	});

	test('another folder for the results is no other check, whatever it is called: the earlier one is there, and nothing is at the new one yet', () => {
		const asked = (first: string, then: string, isThere = true) => {
			const w = new Work();
			w.edit(APP, 'a');
			w.run(first, 'CHECK DONE');
			w.edit(APP, 'b');
			w.edit(APP, 'a');
			if (!isThere) {
				w.files.delete('/work/shop/results/dark-1');
			}
			return w.run(then, 'CHECK DONE') !== 'ran';
		};
		assert.deepStrictEqual({
			number: asked(check('dark-1'), check('dark-2')),
			name: asked(check('dark-1'), check('dark-final')),
			sameFolder: asked(check('dark-1'), check('dark-1')),
			sameLine: asked('cd /work/shop && node scripts/basket_check.mjs dark', 'cd /work/shop && node scripts/basket_check.mjs dark'),
			earlierOneGone: asked(check('dark-1'), check('dark-2'), false),
			// (a page and a test are named like a place, but nothing is there)
			anotherPage: asked('cd /work/shop && node scripts/basket_check.mjs http://localhost:3000/page-1', 'cd /work/shop && node scripts/basket_check.mjs http://localhost:3000/page-2'),
			anotherTest: asked('cd /work/shop && node scripts/basket_check.mjs --only basket/step-1', 'cd /work/shop && node scripts/basket_check.mjs --only basket/step-2')
		}, { number: true, name: true, sameFolder: true, sameLine: true, earlierOneGone: false, anotherPage: false, anotherTest: false });
	});

	test('once something new was tried, a new circle is asked about at once', () => {
		const w = new Work();
		const run = (n: number, content: string) => { w.edit(APP, `${content} }`); w.edit(APP, content); return w.run(check(`run-${n}`), 'CHECK DONE') === 'ran' || w.run(check(`run-${n}`), 'CHECK DONE') && false; };
		assert.deepStrictEqual([run(1, 'a'), run(2, 'a'), run(3, 'a'), run(4, 'a'), run(5, 'b'), run(6, 'b'), run(7, 'b'), run(8, 'b')], [true, false, true, false, true, false, true, false]);
	});

	test('it is asked again after two more rounds, then after four', () => {
		const w = new Work();
		const at: number[] = [];
		w.edit(APP, 'a');
		for (let i = 1; i <= 9; i++) {
			if (w.run(check(`run-${i}`), 'CHECK DONE') !== 'ran') {
				at.push(i);
				assert.strictEqual(w.run(check(`run-${i}`), 'CHECK DONE'), 'ran');
			}
			w.edit(APP, `a ${i}`);
			w.edit(APP, 'a');
		}
		assert.deepStrictEqual(at, [2, 4, 8]);
	});

	test('nothing is asked when it is not certain that all is as it was', () => {
		const again = (between: (w: Work) => void, { sums, next = check('run-2'), ms, first = check('run-1'), gives }: { sums?: (w: Work, f: string) => string; next?: string; ms?: number; first?: string; gives?: object } = {}) => {
			const w = new Work();
			w.edit(APP, 'a');
			w.run(first, 'CHECK DONE', ms, undefined, gives && JSON.stringify({ stdout: '', ...gives }));
			between(w);
			return w.run(next, 'CHECK DONE', ms, sums && (f => sums(w, f))) !== 'ran';
		};
		const also = (command: string) => (w: Work) => { back(w); w.run(`cd /work/shop && ${command}`, 'ok', 300); };
		assert.deepStrictEqual({
			asked: again(back),
			// (another check that was asked about, or not allowed, and did not run)
			askedAllTheSame: again(w => { w.before(`${LINE} --all`); w.look('cat src/basket.ts', 'x'); back(w); }),
			otherCode: again(w => w.edit(APP, 'b')),
			nothingChanged: again(() => { }),
			newFileToo: again(w => { back(w); w.edit(CSS, 'x'); }),
			unreadable: again(back, { sums: () => 'folder' }),
			somethingElseDone: again(w => { back(w); w.other(); }),
			installed: again(also('npm install sharp')),
			installedInTheLine: again(back, { next: 'cd /work/shop && npm install sharp && node scripts/basket_check.mjs', first: LINE }),
			installedInTheLineBefore: again(w => { w.run('cd /work/shop && npm install sharp && node scripts/basket_check.mjs', 'CHECK DONE'); back(w); }, { first: LINE, next: LINE }),
			seeded: again(also('node scripts/seed.mjs --items 500')),
			restarted: again(also('docker compose restart api')),
			otherCheck: again(also('npx jest basket')),
			serverStarted: again(w => { back(w); w.server('cd /work/shop && npm run dev', 'bg1'); }),
			resultsThereAlready: again(back, { sums: (w, f) => w.files.get(f) ?? (f.includes('results') ? '4711 12' : '') }),
			otherArguments: again(back, { next: check('run-2').replace('basket_check.mjs', 'basket_check.mjs --only tax') }),
			otherInput: again(back, { sums: (w, f) => w.files.get(f) ?? '4711 12', next: `${LINE} data/large.json`, first: `${LINE} data/small.json` }),
			moreTime: again(back, { next: 'cd /work/shop && timeout 600 node scripts/basket_check.mjs | tail -5', first: 'cd /work/shop && timeout 60 node scripts/basket_check.mjs | tail -5' }),
			quickCheck: again(back, { ms: 4000 }),
			timeWasOver: again(back, { gives: { exit_code: 143, status: 'stopped after the time limit of 120 s (it and its child processes were killed)' } }),
			stoppedByTheUser: again(back, { gives: { exit_code: 130, status: 'stopped by the user (Stop)' } }),
			couldNotStart: again(back, { gives: { exit_code: -1, status: 'could not start' } }),
			changedMeanwhile: again(back, { gives: { exit_code: 0, status: 'succeeded', changed_meanwhile: 'While it ran you changed src/basket.ts: it may have used the older version.' } }),
			// (it was not started, for its time limit is too short: nothing ran)
			notStarted: again(w => { w.run(LINE, '', 5, undefined, JSON.stringify({ success: false, error: 'Not started: the time limit of 120 s is likely too short.' })); back(w); })
		}, {
			asked: true, askedAllTheSame: true, otherCode: false, nothingChanged: false, newFileToo: false, unreadable: false, somethingElseDone: false, installed: false, installedInTheLine: false,
			installedInTheLineBefore: false, seeded: false, restarted: false, otherCheck: false, serverStarted: false, resultsThereAlready: false, otherArguments: false, otherInput: false, moreTime: false,
			quickCheck: false, timeWasOver: false, stoppedByTheUser: false, couldNotStart: false, changedMeanwhile: false, notStarted: true
		});
	});

	test('what the check compares with was changed too: also a file that it wrote itself once', () => {
		const w = new Work();
		w.edit(APP, 'a');
		w.long.result(0, 'anyagent_run_command', { command: LINE }, printed('CHECK DONE'), 100_000, ['/work/shop/expected.json']);
		w.run(LINE, 'CHECK DONE');
		w.edit('/work/shop/expected.json', '{ "total": 120 }');
		back(w);
		assert.strictEqual(w.run(LINE, 'CHECK DONE', undefined, f => w.files.get(f) ?? '1'), 'ran');
	});

	test('another program is built now, or none is any more', () => {
		const built = (first: string | undefined, then: string | undefined, isInLine = false, between?: string) => {
			const w = new Work();
			const run = (build: string | undefined) => {
				if (build && !isInLine) {
					w.look(`cd /work/shop && ${build}`, '');
				}
				return w.run(`cd /work/shop && ${build && isInLine ? `${build} && ` : ''}node scripts/basket_check.mjs`, 'CHECK DONE') !== 'ran';
			};
			w.edit(APP, 'a');
			run(first);
			w.edit(APP, 'b');
			if (between) {
				w.look(`cd /work/shop && ${between}`, '');
			}
			w.edit(APP, 'a');
			return run(then);
		};
		assert.deepStrictEqual({
			onlyNow: [built(undefined, 'npm run build'), built(undefined, 'npm run build', true)], noMore: built('npm run build', undefined), another: built('npx tsc -p tsconfig.json', 'npm run build'), thatOfB: built(undefined, undefined, false, 'npm run build'),
			both: [built('npm run build', 'npm run build'), built('npx tsc', 'npx tsc', true)], none: built(undefined, undefined), onlyLookedAt: [built(undefined, 'npm run lint'), built(undefined, 'npx tsc --noEmit', true)]
		}, { onlyNow: [false, false], noMore: false, another: false, thatOfB: false, both: [true, true], none: true, onlyLookedAt: [true, true] });
	});

	test('two states tried by turns bring no question: broken on purpose, or measured before and after', () => {
		for (const states of ['abababa', 'aabbaabba', 'abaca']) {
			const w = new Work();
			for (const [i, content] of [...states].entries()) {
				if (content !== states[i - 1]) {
					w.edit(APP, content);
				}
				assert.strictEqual(w.run(LINE, content === 'a' ? '0 failing' : '3 failing'), 'ran', states);
			}
		}
	});

	test('a check in the background is a run like any other, when nothing else ran and nothing was changed beside it', () => {
		const asked = (between?: (w: Work) => void, more?: object) => {
			const w = new Work();
			w.edit(APP, 'a');
			w.behind(LINE, 'bg1', () => between?.(w), more);
			back(w);
			return w.behind(LINE, 'bg2') !== 'ran';
		};
		assert.deepStrictEqual({
			alone: asked(), looked: asked(w => w.look('cat src/basket.ts', 'x')), changed: asked(back), reset: asked(w => w.other()), otherCheck: asked(w => w.run('cd /work/shop && npx jest', 'ok')), stopped: asked(undefined, { exit_code: 143, status: 'stopped as you asked' })
		}, { alone: true, looked: true, changed: false, reset: false, otherCheck: false, stopped: false });
	});

	/** The code is broken and mended before each run but the first; the question before the last run, without its first line and its end. */
	const facts4 = (says: (n: number) => string, reads: (n: number) => string, prints = (_n: number) => 'CHECK DONE') => {
		const w = new Work();
		let asked = '';
		for (let n = 1; n <= 4; n++) {
			w.edit(APP, 'b', says(n));
			w.edit(APP, 'a', says(n));
			asked = w.run(check(`run-${n}`), prints(n));
			if (asked !== 'ran') {
				w.run(check(`run-${n}`), prints(n));
			}
			w.look(read(`run-${n}`), reads(n));
		}
		return asked.split('\n').filter(l => l.startsWith('- ')).map(l => l.slice(2));
	};
	const CODE = 'The changed files are to the letter as they were when "basket_check.mjs" ran the last time: basket.ts. What was changed in between cancels itself out, so this run would try the same once more. It ran 3 times with this code.';

	test('the words that were said again, and the values that they speak of, are told with it', () => {
		assert.deepStrictEqual(facts4(() => SAYS, () => facts(118)), [
			CODE,
			'After each of the last 3 runs these values were the same: basket.total 118, invoice.total 118, mail.total 118.',
			`You wrote the same words 4 times, with changes and runs in between: "${SAYS}"`
		]);
	});

	test('only what is so is told with it', () => {
		const told = (reads: (n: number) => string, says = (_n: number) => SAYS, prints?: (n: number) => string) => facts4(says, reads, prints).slice(1).map(l => /^After each of the last (\d)/.exec(l)?.[1] ?? /^You wrote the same words (\d)/.exec(l)?.[1]);
		const model = (n: number) => ['tree', 'forest', 'linear'].map(m => `${m}: accuracy=0.7${n}23456, recall=0.6123456, f1=0.6612345`).join('\n');
		assert.deepStrictEqual({
			both: told(() => facts(118)),
			printedByTheCheck: told(() => '', undefined, () => facts(118)),
			otherWords: told(() => facts(118), n => `${SAYS} (${n})`),
			shortWords: told(() => '', () => 'It is still 118.'),
			valuesMove: told(n => facts(100 + n)),
			movedOnce: told(n => facts(n === 1 ? 117 : 118)),
			notReadLastTime: told(n => n === 3 ? '' : facts(118)),
			notReadBefore: told(n => n === 2 ? '' : facts(118)),
			saidBefore: told(() => '', n => n < 3 ? SAYS : `${SAYS} (${n})`),
			fewValues: told(() => 'total: 118, items: 3'),
			// (a file of settings that is read each time)
			nobodySpokeOfThem: told(() => 'strict: true, noEmit: false, target: 9, module: 7, lib: 3, jsx: 1, watch: false, depth: 4'),
			longNumbers: told(model, () => 'The accuracy of the forest is 0.7123456 now, and that is not enough. I will take more trees and see what comes out.'),
			timesOnly: told(n => `${facts(118)}\nparse_ms: ${9000 / n}`)
		}, { both: ['3', '4'], printedByTheCheck: ['3', '4'], otherWords: ['3'], shortWords: [], valuesMove: ['4'], movedOnce: ['2', '4'], notReadLastTime: ['4'], notReadBefore: ['4'], saidBefore: [], fewValues: ['4'], nobodySpokeOfThem: ['4'], longNumbers: ['4'], timesOnly: ['3', '4'] });
	});

	test('healthy work brings no question, whatever is said or printed again and again', () => {
		const w = new Work();
		for (let n = 1; n <= 9; n++) {
			w.edit(`/work/shop/src/part${n}.ts`, 'x', 'Everything still works after this step. I will move the next function into a module of its own and run the tests once more.');
			assert.strictEqual(w.run('cd /work/shop && go test ./...', facts(118)), 'ran');
			w.look(read('all'), facts(118));
		}
	});

	test('another question in this round is enough', () => {
		const w = new Work();
		w.edit(APP, 'a');
		w.run(LINE, 'CHECK DONE');
		w.circles.askedOther();
		back(w);
		assert.strictEqual(w.run(LINE, 'CHECK DONE'), 'ran');
		back(w);
		assert.notStrictEqual(w.run(LINE, 'CHECK DONE'), 'ran');
	});

	test('in what a call differs from an earlier one', () => {
		const places = (a: string[], b: string[], folder: string | undefined = '/work') => otherPlaces(['cd', '/work', ...a], { check: 'check.mjs', words: ['cd', '/work', ...b], ...(folder ? { folder } : {}) });
		assert.deepStrictEqual([
			places(['OUT=out/dark-1', 'check.mjs'], ['OUT=out/done', 'check.mjs']), places(['check.mjs', '/tmp/a/1.txt'], ['check.mjs', '/tmp/a/2.txt']), places(['check.mjs'], ['check.mjs']),
			places(['OUT=out/1', 'check.mjs'], ['OUT=out/2', 'check.mjs'], ''), places(['check.mjs', '--step', '3'], ['check.mjs', '--step', '4']), places(['check.mjs'], ['check.mjs', '--all']), places(['OUT=a/1'], ['OUT=b/1']), places(['OUT=a/1'], ['LOG=a/1'])
		], [[{ before: '/work/out/dark-1', now: '/work/out/done' }], [{ before: '/tmp/a/1.txt', now: '/tmp/a/2.txt' }], [], undefined, undefined, undefined, undefined, undefined]);
	});

	test('the page says why it was not run', () => {
		const n = { by: 'asked_first' as const };
		assert.deepStrictEqual([notRunHead(n), notRunReason(n), notRunRowReason(n)], [
			'Not run yet (the code is the same as at an earlier run)',
			'The changed files are exactly as they were when this check ran before, so it would show the same. The AI was asked what is different this time. If it sends the same command again, it runs.',
			'the code is the same as at an earlier run'
		]);
	});

	test('what a line leaves as it is', () => {
		assert.deepStrictEqual([
			'cd /work && npm run build 2>&1 | tail -2', 'cat facts.json | head -5', read('a'), 'sed -n 10,20p src/a.ts; grep -c x src/a.ts',
			'node scripts/seed.mjs', 'rm -rf results', 'python3 -c "open(\'a\',\'w\').write(\'x\')"', 'npm run build > /tmp/a.log', 'cat a.txt & rm b.txt', ''
		].map(onlyLooks), [true, true, true, true, false, false, false, true, false, false]);
	});
});
