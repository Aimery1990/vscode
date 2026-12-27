/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentToolOutcome } from '../../../common/agentLoop.js';
import { buildEnded, buildsProgram, isTemporary, maybeBuilt } from '../../../common/orchestration/builtProgram.js';
import { claimState, looksBroken, tookOut, unreadableCommand, withLastQuote } from '../../../common/orchestration/checkText.js';
import { callWords, diffsText, JobFacts } from '../../../common/orchestration/jobFacts.js';
import { jobOfEvents } from '../../../common/orchestration/jobModel.js';
import { jobEventsOf } from '../../../common/orchestration/jobLog.js';
import { buildFirstMessage } from '../../../common/orchestration/workerText.js';
import { edit, PlayedJob, read, run } from './jobSamples.js';

suite('Agent engine: what the calls of a job really did', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const READ = 'anyagent_read_file';
	const EDIT = 'anyagent_edit_file';
	const RUN = 'anyagent_run_command';

	/** Our tools answer with JSON over several lines. */
	const json = (o: Record<string, unknown>) => JSON.stringify(o, undefined, 2);
	/** The calls of tasks, numbered in their order. */
	class Calls {
		private no = 0;
		constructor(readonly facts = new JobFacts()) { }
		add(tool: string, args: Record<string, unknown>, outcome: IAgentToolOutcome, task = 'T1'): this {
			const no = ++this.no;
			this.facts.add(task, { id: `call-${no}`, name: tool, args }, outcome, no, tool !== EDIT && tool !== RUN);
			return this;
		}
		read(path: string, content: string, task?: string) {
			return this.add(READ, { path }, { text: json({ success: true, path, content }) }, task);
		}
		edit(path: string, task?: string) {
			return this.add(EDIT, { path, old_text: 'a', new_text: 'b' }, { text: json({ success: true, path }), realChange: true, made: [path.split(/[\\/]/).pop()!], changedFiles: [`/p/${path}`] }, task);
		}
		run(command: string, exit: number, stdout = '', more: Partial<IAgentToolOutcome> = {}, task?: string) {
			return this.add(RUN, { command }, { text: json({ success: true, status: exit ? 'failed (exit code)' : 'succeeded', exit_code: exit, stdout }), ...(exit ? { commandFailed: true } : {}), ...more }, task);
		}
	}
	const calls = (windows = false) => new Calls(new JobFacts(windows));

	test('what a call was made on, in a few words', () => {
		const table: [Record<string, unknown>, string][] = [
			[{ command: ' npm test ' }, 'npm test'], [{ cmd: 'dir', path: 'C:\\work' }, 'dir'],
			[{ path: 'src/a.ts' }, 'src/a.ts'], [{ file_path: 'C:\\work\\a.ts', start_line: 10, end_line: 20 }, 'C:\\work\\a.ts lines 10-20'], [{ path: 'a.ts', start_line: 10 }, 'a.ts lines 10-end'],
			[{ path: 'a.ts', end_line: 5 }, 'a.ts lines 1-5'], [{ path: 'a.ts', symbol: 'run' }, 'a.ts run'],
			[{ query: 'days' }, '"days"'], [{ query: 'days', folder: 'src' }, '"days" in src'], [{ query: 'days', path: 'src/a.ts' }, '"days" in src/a.ts'],
			[{ path: 'a.ts', content: 'the whole file' }, 'a.ts'], [{ ticket_id: 'SHOP-7', fields: { Status: 'Done', Owner: 'me' }, text: 'x'.repeat(81), note: 'two\nlines' }, 'SHOP-7, Status, Owner'], [{}, '']
		];
		assert.deepStrictEqual(table.map(([args]) => callWords({ args })), table.map(([, words]) => words));
	});

	test('AI-34: which command builds the program', () => {
		const yes = ['npm run build', 'cd web && npm run -s transpile-client', 'yarn compile', 'make', 'make -j4 app', 'cargo build --release', 'go build ./...', 'npx tsc -p src', 'node_modules/.bin/tsc', './gradlew assembleDebug', 'mvn package', 'dotnet build', 'python3 setup.py build', 'npm run build:web 2>&1 | tail -5', 'gcc -o app app.c', 'xcodebuild -scheme App', 'npm test; npm run bundle', 'node build.js'];
		const no = ['npm test', 'npx tsc --noEmit', 'npm run build-check', 'npm run compile:watch', 'grep -rn build src', 'cat build/index.html', 'ls dist', 'echo "npm run build"', 'git commit -m "build it"', 'python3 -m py_compile a.py', 'make --version', 'pip install build', 'cat > a.md <<\'EOF\'\nnpm run build\nEOF', 'rm -rf build', 'cd build'];
		assert.deepStrictEqual([yes.filter(c => !buildsProgram(c)), no.filter(buildsProgram)], [[], []]);
	});

	test('AI-34: whether the build in a test surely ran to its end', () => {
		const at = (command: string) => `out of memory\nIt failed at: ${command}\n  with its values: [ 1 = 2 ]`;
		const table: [string, number, string, string | undefined][] = [
			['npm test', 1, '', undefined], ['npm run build', 0, '', 'done'], ['npm run build && node t.js', 0, '', 'done'],
			['npm run build', 2, '', 'half'], ['npm run build && node t.js', 1, at('npm run build'), 'half'], ['npm run build && node t.js', 1, 'no word of where', 'half'],
			['cd web && npm run build > "$D/log" && node t.js | grep -q ok', 1, at('grep -q ok'), 'done'],
			// (what stands behind these runs also when the build failed)
			['npm run build; node t.js', 1, at('node t.js'), 'half'], ['npm run build | tee log && node t.js', 1, at('node t.js'), 'half'], ['npm run build && node a.js; node t.js', 1, at('node t.js'), 'half'],
			['node gen.js && make && node t.js', 1, at('node gen.js'), 'done'], ['npm run build && npm run build:css && node t.js', 1, at('node t.js'), 'done']
		];
		assert.deepStrictEqual(table.map(([c, code, out]) => buildEnded(c, code, out)), table.map(x => x[3]));
	});

	test('AI-28: code that is newer than the built program', () => {
		const c = calls().edit('src/a.ts').edit('README.md').edit('test/a.test.ts');
		const now = (task = 'T1') => c.facts.oldBuild(task);
		// (no build was seen: nobody knows whether there is one)
		assert.strictEqual(now(), undefined);
		c.run('npm run build', 0, 'done', { changedFiles: ['/p/out/a.js'] });
		assert.strictEqual(now(), undefined);
		c.edit('src/b.ts').read('src/b.ts', 'x').edit('README.md').add(EDIT, { path: '/tmp/try.mjs' }, { text: '{}', changedFiles: ['/tmp/try.mjs'], realChange: true });
		assert.deepStrictEqual(now(), { files: ['/p/src/b.ts'], command: 'npm run build', no: 5 });
		// a build that failed is none; what another task built counts, what it changed does not
		c.run('npm run build', 2).edit('src/c.ts', 'T2');
		assert.deepStrictEqual([now()?.files, now('T2')?.files], [['/p/src/b.ts'], ['/p/src/c.ts']]);
		c.run('make', 0, '', {}, 'T2');
		assert.deepStrictEqual([now(), now('T2')], [undefined, undefined]);
		// AI-31: a file that went back is not in the program either, and a build whose files went back is none
		c.facts.putBack(['/p/src/b.ts', '/p/README.md'], 'T1');
		assert.deepStrictEqual([now(), now('T2')], [{ files: ['/p/src/b.ts'], command: 'make', no: 11 }, undefined]);
		c.run('npm run build', 0);
		assert.strictEqual(now(), undefined);
		c.facts.putBack(['/p/out/a.js'], 'T1', 12);
		assert.deepStrictEqual(now(), { files: ['/p/src/b.ts'], command: 'make', no: 11 });
		c.run('sed -i s/a/b/ src/a.ts', 0, '', { changedFiles: ['/p/src/a.ts'] });
		assert.deepStrictEqual(now(), { files: ['/p/src/a.ts', '/p/src/b.ts'], command: 'make', no: 13 });
		// (a test built after files went back, without a call in between: it built them)
		c.facts.builtByTest('make', true);
		assert.strictEqual(now(), undefined);
		c.facts.putBack(['/p/src/b.ts'], 'T1');
		assert.deepStrictEqual(now()?.files, ['/p/src/b.ts']);
		// a project in the temporary folder has code like every other
		const inTemp = (folders: string[]) => { const x = new Calls(new JobFacts(false, () => folders)); x.run('make', 0).add(EDIT, { path: 'a.ts' }, { text: '{}', changedFiles: ['/private/tmp/shop/a.ts'], realChange: true }); return x.facts.oldBuild('T1')?.files; };
		assert.deepStrictEqual([inTemp(['/tmp/shop']), inTemp(['/p'])], [['/private/tmp/shop/a.ts'], undefined]);
	});

	test('AI-43: a test that ran before a file changed did not see that, whoever changed it', () => {
		const c = calls().edit('src/a.ts').run('npm test', 0);
		assert.strictEqual(c.facts.changedAfter(2), false);
		c.run('npx prettier --write .', 0, '', { changedFiles: ['/p/src/b.ts'] });
		assert.deepStrictEqual([c.facts.changedAfter(2), c.facts.changedAfter(3)], [true, false]);
	});

	test('AI-34: the build of a test counts as a build, and one that may have stopped in the middle is remembered until the next one', () => {
		const c = calls().run('npm run build', 0).edit('src/a.ts').edit('src/b.ts', 'T2');
		const now = (task = 'T1') => c.facts.oldBuild(task);
		c.facts.builtByTest('npm run build && node t.js', true);
		assert.deepStrictEqual([now(), now('T2'), c.facts.halfBuilt()], [undefined, undefined, undefined]);
		c.edit('src/c.ts');
		assert.deepStrictEqual(now(), { files: ['/p/src/c.ts'], command: 'npm run build && node t.js', no: 4 });
		c.facts.builtByTest('make && node t.js', false);
		assert.deepStrictEqual([now(), now('T2'), c.facts.halfBuilt()], [{ files: ['/p/src/c.ts'], command: 'make && node t.js', no: 4, half: true }, { files: [], command: 'make && node t.js', no: 4, half: true }, 'make && node t.js']);
		assert.match(buildFirstMessage(now()!), /did not surely run to its end, so the built program may be part old, part new\. \/p\/src\/c\.ts changed since/);
		assert.ok(!buildFirstMessage(now('T2')!).includes('changed since'));
		// (a build of a call that failed changes nothing, and no other command does)
		c.run('make', 2).run('npm test', 0);
		assert.strictEqual(c.facts.halfBuilt(), 'make && node t.js');
		c.run('make', 0);
		assert.deepStrictEqual([now(), c.facts.halfBuilt()], [undefined, undefined]);
		// no build of a call was ever seen
		const d = calls().edit('src/a.ts');
		d.facts.builtByTest('make', false);
		assert.deepStrictEqual(d.facts.oldBuild('T1'), { files: [], command: 'make', no: 1, half: true });
	});

	test('AI-34: what is only temporary, and what a build may have made', () => {
		const temp = ['/tmp/a.log', '/private/tmp/x/a.json', '/var/folders/89/abc/T/a.txt', 'C:\\Users\\me\\AppData\\Local\\Temp\\a.log', '/p/tmp/a.txt'];
		assert.deepStrictEqual([temp.filter(p => !isTemporary(p, ['/p', '/private/tmp'])), ['/p/src/a.ts', '/p/template/a.ts', '/home/me/a.log'].filter(p => isTemporary(p, ['/p']))], [[], []]);
		// a project that lies in the temporary folder is a project
		const inTemp = ['/private/tmp/shop', '/var/folders/89/abc/T/engine1'];
		assert.deepStrictEqual(['/tmp/shop/src/a.ts', '/private/var/folders/89/abc/T/engine1/a.js', '/tmp/shop/tmp/a.ts', '/tmp/shop2/a.ts'].map(p => isTemporary(p, inTemp)), [false, false, true, true]);
		const may = (path: string, command = 'npm run build', folders = ['/p', '/x/build/app']) => { const r = maybeBuilt(path, command, folders); return r && [r.cwd, r.folder, r.builds].join(' '); };
		assert.deepStrictEqual([may('/p/out/a/b.js'), may('/p/web/dist/data.json'), may('/p/out-build/a.js', 'npm test'), may('/p/src/a.js'), may('/x/build/app/src/a.js'), may('/private/tmp/shop/out/a.js', 'make', inTemp)],
			['/p true true', '/p/web true true', '/p true false', '/p/src false true', '/x/build/app/src false true', '/private/tmp/shop true true']);
		assert.deepStrictEqual([may('/p/src/a.ts'), may('/p/.env'), may('/p/data.sqlite'), may('/p/src/a.js', 'npm test'), may('/x/build/app/a.ts'), may('/other/out/a.js')], Array(6).fill(undefined));
	});

	test('files that a command changed by the way: there before, not named by it, no code, nothing a tool keeps, and nobody of the job wrote them before', () => {
		const wrote = (...files: string[]) => ({ changedFiles: files.map(f => `/p/${f}`), overwritten: files.filter(f => !f.includes('new')).map(f => `/p/${f}`) });
		const c = calls().run('npm test', 0, 'ok', wrote('data/books.json', 'data/new.json', 'package-lock.json', 'src/a.ts', 'dist/a.css', 'test/__snapshots__/a.txt'))
			.run('node books.js >> notes.txt', 0, '', wrote('notes.txt')).edit('own.json').run('npm test', 0, 'ok', wrote('own.json', 'data/books.json')).edit('data/books.json')
			.run('node import.js', 0, '', wrote('data/shops.csv', 'data/new.json'), 'T2');
		assert.deepStrictEqual([c.facts.asides(), c.facts.asides('T2')], [
			[{ path: '/p/data/books.json', command: 'npm test' }, { path: '/p/data/shops.csv', command: 'node import.js' }], [{ path: '/p/data/shops.csv', command: 'node import.js' }]
		]);
	});

	test('files that changed while commands of two tasks ran: each task has a word for it, also when the other one names the file; surely changed by one, that counts, and the first one of these stays', () => {
		const path = '/p/data/books.json';
		const both = { changedFiles: [path], overwrittenBeside: [path] };
		const alone = { changedFiles: [path], overwritten: [path] };
		const c = calls().run('npm test', 0, 'ok', both).run('node build.js', 0, '', both, 'T2').run('node gen.js > data/books.json', 0, '', both, 'T3');
		const shared = (command: string) => ({ path, command, shared: true });
		assert.deepStrictEqual([c.facts.asides(), c.facts.asides('T1'), c.facts.asides('T2'), c.facts.asides('T3')], [[shared('npm test')], [shared('npm test')], [shared('node build.js')], []]);
		const d = calls().run('npm test', 0, 'ok', both).run('node try.js', 0, '', alone, 'T2').run('node again.js', 0, '', alone, 'T1');
		assert.deepStrictEqual([d.facts.asides(), d.facts.asides('T1'), d.facts.asides('T2')], [[{ path, command: 'node try.js' }], [shared('npm test')], [{ path, command: 'node try.js' }]]);
	});

	test('AI-43: files nobody knows the author of: not named, not planned, and written by no tool of the run', () => {
		const wrote = (...files: string[]) => ({ changedFiles: files.map(f => `/p/${f}`), overwritten: files.filter(f => !f.includes('new')).map(f => `/p/${f}`) });
		const c = new Calls(new JobFacts(false, () => ['/p'], (task, path) => task === 'T1' && path === '/p/src/planned.ts'))
			.run('node check.js', 0, 'ok', { ...wrote('src/a.ts', 'src/new.ts', 'package.json', 'dist/a.js', 'src/planned.ts', 'src/later.ts'), made: ['a.ts', 'new.ts', 'package.json', 'a.js', 'planned.ts', 'later.ts'] })
			.edit('src/later.ts').run('npm install x', 0, '', wrote('package-lock.json')).run('git checkout main', 0, '', wrote('src/b.ts')).run('npm test', 0, '', wrote('src/planned.ts', 'src/a.ts'), 'T2');
		const at = (path: string, command = 'node check.js', isNew = false) => ({ path: `/p/${path}`, command, ...(isNew ? { isNew: true } : {}) });
		assert.deepStrictEqual(c.facts.unsure('T1'), [at('src/a.ts'), at('src/new.ts', undefined, true), at('package.json'), at('dist/a.js'), at('package-lock.json', 'npm install x'), at('src/b.ts', 'git checkout main')]);
		assert.deepStrictEqual(c.facts.unsure('T2'), [at('src/planned.ts', 'npm test'), at('src/a.ts', 'npm test')]);
		// (of all tasks: what one of them planned is its work)
		assert.deepStrictEqual(c.facts.unsure().map(u => u.path), ['/p/src/a.ts', '/p/src/new.ts', '/p/package.json', '/p/dist/a.js', '/p/package-lock.json', '/p/src/b.ts']);
		assert.strictEqual(c.facts.did('T1', 10_000).split('\n')[0], '1. run_command node check.js -> exit code 0, changed: planned.ts, later.ts, changed meanwhile, nobody knows by whom: a.ts, new.ts, package.json, a.js');
		assert.strictEqual(c.facts.last('T1', 9)[0], '1. CHANGED planned.ts, later.ts with run_command node check.js (changed meanwhile, nobody knows by whom: a.ts, new.ts, package.json, a.js) -> ok: ok');
		// a command in the background is told by its line, not by the number it is looked at with
		const d = calls().add(RUN, { command: 'node long.js', background: true }, { text: '{ "success": true, "background_id": "bg1" }' }).add(RUN, { background_id: 'bg1', wait_sec: 60 }, { text: '{ "success": true, "exit_code": 0 }', ...wrote('src/a.ts') });
		assert.deepStrictEqual(d.facts.unsure(), [at('src/a.ts', 'node long.js')]);
	});

	test('AI-43: a folder "build" holds code too: there only a build makes files; the folder the project lies in says nothing', () => {
		const unsure = (folder: string, command: string, file: string) => {
			const path = `${folder}/${file}`;
			const c = new Calls(new JobFacts(false, () => [folder])).add(RUN, { command }, { text: '{ "success": true, "exit_code": 0 }', changedFiles: [path], overwritten: [path] });
			return c.facts.unsure().length > 0;
		};
		assert.deepStrictEqual([['npm test', 'build/webpack.config.js'], ['npm run build', 'build/app.js'], ['npm test', 'dist/a.js'], ['npm test', 'src/__snapshots__/a.snap'], ['npm test', 'coverage/index.html']].map(([c, f]) => unsure('/p', c, f)), [true, false, true, false, false]);
		assert.deepStrictEqual([unsure('/home/me/build/shop', 'npm test', 'src/a.ts'), unsure('/home/me/build/shop', 'npm run build', 'src/a.ts')], [true, true]);
	});

	test('a file the task makes itself, made again beside a command of another task: it is no surprise in this one', () => {
		const path = '/p/data/out.json';
		const both = { changedFiles: [path], overwrittenBeside: [path] };
		const c = calls().run('node gen.js', 0, 'ok', { made: [path], changedFiles: [path] }).run('node gen.js', 0, 'ok', both).run('npm test', 0, 'ok', both, 'T2');
		assert.deepStrictEqual([c.facts.asides('T1'), c.facts.asides('T2')], [[], [{ path, command: 'npm test', shared: true }]]);
	});

	test('a command in the background: what it works on by name is known when its result is looked at', () => {
		const files = { changedFiles: ['/p/out.csv', '/p/books.json'], overwritten: ['/p/out.csv', '/p/books.json'] };
		const c = calls().add(RUN, { command: 'node gen.js > out.csv', background: true }, { text: '{ "success": true, "background_id": "bg1" }' }).add(RUN, { background_id: 'bg1', wait_sec: 60 }, { text: '{ "success": true, "exit_code": 0 }', ...files });
		assert.deepStrictEqual(c.facts.asides().map(a => a.path), ['/p/books.json']);
	});

	test('what each call did: the exit code, the changed files, why one failed; a skipped repeat is no call', () => {
		const c = calls().read('src/a.ts', '1: let a;').edit('src/a.ts').run('npm test', 1, '2 failing').run('npm run build', 0, 'done', { made: ['out.js', 'out.css'], changedFiles: ['/p/dist/out.js', '/p/dist/out.css'], passed: 'npm run build' })
			.add(READ, { path: 'src/b.ts' }, { text: json({ success: false, error: 'There is no file src/b.ts' }) })
			.add(EDIT, { path: 'src/a.ts' }, { text: 'The user did not allow it', blocked: 'denied', isError: true, notRun: { by: 'user' } })
			.add(READ, { path: 'src/a.ts' }, { text: 'You have this already', notRun: { by: 'skipped' } })
			.add(RUN, { command: 'npm start' }, { text: json({ success: true, status: 'stopped after 120 s', exit_code: -1, stdout: 'listening on 8086' }), commandFailed: true })
			.add('anyagent_update_ticket', { ticket_id: 'SHOP-7' }, { text: json({ success: true }), realChange: true });
		const did = [
			'1. read_file src/a.ts -> ok', '2. edit_file src/a.ts -> ok, changed: a.ts', '3. run_command npm test -> exit code 1', '4. run_command npm run build -> exit code 0, changed: out.js, out.css',
			'5. read_file src/b.ts -> FAILED, nothing changed: There is no file src/b.ts', '6. edit_file src/a.ts -> FAILED, nothing changed: The user did not allow it',
			'8. run_command npm start -> stopped after 120 s', '9. update_ticket SHOP-7 -> ok, changed: SHOP-7'
		];
		assert.strictEqual(c.facts.did('T1', 10_000), did.join('\n'));
		assert.deepStrictEqual(c.facts.of('T1').map(f => [f.no, f.ok, f.readOnly, f.passed]), [
			[1, true, true, undefined], [2, true, false, undefined], [3, false, false, undefined], [4, true, false, 'npm run build'], [5, false, true, undefined], [6, false, false, undefined], [8, false, false, undefined], [9, true, true, undefined]
		]);
		assert.deepStrictEqual(c.facts.changedPaths(), ['/p/src/a.ts', '/p/dist/out.js', '/p/dist/out.css']);
		assert.deepStrictEqual(c.facts.last('T1', 4), [
			'6. edit_file src/a.ts -> FAILED: The user did not allow it', '7. read_file src/a.ts -> not run again: the same was read before', '8. run_command npm start -> FAILED: stopped after 120 s; listening on 8086', '9. CHANGED SHOP-7 with update_ticket -> ok'
		]);
	});

	test('what the calls gave: the newest first, the text out of the JSON, a change only as its diff', () => {
		const c = calls().read('src/a.ts', '1: let a = "x";\n2: let b;').read('src/b.ts', '1: b').edit('src/a.ts').run('npm test', 1, '2 failing\n').run('npm test', 1, '2 failing\n')
			.add('anyagent_search_files', { query: 'days' }, { text: json({ success: true, matches: ['a.ts:1: days', { file: 'b.ts' }] }) }).add('anyagent_search_files', { query: 'weeks' }, { text: json({ success: true, matches: [] }) })
			.add('plain', {}, { text: 'just text' });
		assert.strictEqual(c.facts.gave('T1', 10_000), [
			'--- 8. plain\njust text', '--- 7. search_files "weeks"\n(nothing found)', '--- 6. search_files "days"\na.ts:1: days\n{"file":"b.ts"}',
			'--- 5. run_command npm test\nexit code 1\n2 failing', '--- 2. read_file src/b.ts\n1: b', '--- 1. read_file src/a.ts (before it was changed)\n1: let a = "x";\n2: let b;'
		].join('\n'));
		assert.deepStrictEqual([new JobFacts().gave('T1', 1000), new JobFacts().did('T1', 1000), new JobFacts().last('T1', 5)], ['(nothing)', 'Nothing: no tool was called and nothing was changed.', []]);
	});

	test('each task has its own calls, but a file is old when any task changed it', () => {
		assert.strictEqual(calls().edit('src/a.ts').read('src/a.ts', 'let b').facts.gave('T1', 1000), '--- 2. read_file src/a.ts\nlet b', 'it was read after the change');
		const c = calls().read('src/a.ts', 'let a', 'T1').edit('src/a.ts', 'T2');
		assert.deepStrictEqual([c.facts.did('T1', 1000), c.facts.did('T2', 1000), c.facts.of().length, c.facts.changedPaths('T1'), c.facts.changedPaths('T2'), c.facts.gave('T1', 1000), c.facts.gave('T2', 1000), c.facts.shows('T2', 'let a = anything')], [
			'1. read_file src/a.ts -> ok', '2. edit_file src/a.ts -> ok, changed: a.ts', 2, [], ['/p/src/a.ts'], '--- 1. read_file src/a.ts (before it was changed)\nlet a', '(nothing)', false
		]);
	});

	test('the texts stay below their size, whatever the calls were; the newest calls and the changes stay', () => {
		const c = calls();
		for (let i = 1; i <= 300; i++) {
			c.read(`src/file${i}.ts`, `start ${i} ${'x'.repeat(i % 7 ? 50 : 30_000)} end ${i}`);
			if (i % 3 === 0) {
				c.run(`node test/${i}.mjs ${'y'.repeat(i % 5 ? 0 : 900)}`, i % 2, `result ${i}\n`.repeat(i));
			}
			if (i % 10 === 0) {
				c.edit(`src/file${i}.ts`);
			}
		}
		const sizes = [1000, 3000, 7000, 24_000, 100_000];
		const tooLong = sizes.flatMap(max => [c.facts.did('T1', max).length, c.facts.gave('T1', max).length].filter(n => n > max));
		assert.deepStrictEqual(tooLong, []);
		const did = c.facts.did('T1', 3000).split('\n');
		const gave = c.facts.gave('T1', 24_000);
		assert.deepStrictEqual([did.at(0)?.replace(/\d+/, 'n'), did.at(-2), did.at(-1), did.filter(l => l.includes('read_file')).length], ['[cut: n earlier calls]', '430. edit_file src/file300.ts -> ok, changed: file300.ts', '(300 calls that only read are not listed)', 0]);
		assert.ok(gave.length > 20_000, 'the room is used');
		assert.deepStrictEqual([gave.startsWith('--- 429. run_command node test/300.mjs yyy'), /start 299 x+ end 299/.test(gave), /start 294 x+\n\[cut: \d+ more characters\]\nx+ end 294/.test(gave), /\n\[cut: \d+ earlier results\]$/.test(gave)], [true, true, true, true]);
		assert.strictEqual(c.facts.did('T1', 1_000_000).split('\n').length, 430);
	});

	test('proof: the words must be in what a call gave or did, or in the other texts', () => {
		const { facts } = calls().read('src/save.ts', '12: export function saveDay(day: string) {\n13: \treturn write("data/days.json", day);\n14: }')
			.run('npm test', 0, 'PASS test/save.test.ts\n  saves the day (12 ms)\nTests: 3 passed').add('http', { url: 'http://localhost:8086/x' }, { text: '{"main":"Rain","port":8086}' }).add('doc', {}, { text: '页面显示今天的天气' }).edit('src/other.ts').read('b.ts', '1: let a\n2: let b');
		const others = ['+ const days = readDays();'];
		const shows = (words: string) => facts.shows('T1', words, others);
		assert.deepStrictEqual([
			'export function saveDay(day: string)', '12: export function saveDay(day: string) {', 'EXPORT  function savEday (day:string)', 'Tests: 3 passed', '"saves the day" ... "Tests: 3 passed"', 'exit code 0', 'run_command npm test -> exit code 0',
			'saves the day; that was all I needed', 'const days = readDays()', '显示今天的天气', '8086', 'Rain, 8086', 'changed: other.ts', 'let a let b'
		].filter(w => !shows(w)), [], 'these are there');
		assert.deepStrictEqual([
			'export function dropDays(count: number)', 'Tests: 4 passed', 'exit code 1', '', ' ... ', '808', '086', 'Rain, 8087', 'main2', '显示明天的天气', 'I looked at everything and it is right'
		].filter(w => shows(w)), [], 'these are nowhere');
	});

	test('a claim about a change that no call shows, on macOS and Windows', () => {
		const claims = (c: Calls, ...texts: string[]) => texts.map(t => claimState(t, t, c.facts.calls()));
		const nothing = calls().read('src/a.ts', 'a').run('git status', 0).run('ls -la', 0);
		assert.deepStrictEqual([nothing.facts.calls().succeeded, nothing.facts.calls().ran, ...claims(nothing, 'I changed src/a.ts', 'I sent the mail.')], [0, 0, 'untrue', 'untrue'], 'it only read');
		assert.deepStrictEqual(claims(calls().edit('src/a.ts'), 'I changed src/a.ts.', 'I changed `src/a.ts`.', 'The dates are right in a.ts, src/a.ts...'), [undefined, undefined, undefined], 'the full stop is not part of the name');
		const some = calls().edit('src/a.ts').add(EDIT, { path: 'src/b.ts' }, { text: json({ success: false, error: 'not found' }), isError: true });
		assert.deepStrictEqual([some.facts.calls().failed, ...claims(some, 'I changed src/a.ts', 'I changed src/b.ts', 'I changed src/c.ts')], [1, undefined, 'untrue', 'untrue']);
		assert.deepStrictEqual([some.edit('src/b.ts').facts.calls().failed, ...claims(some, 'I changed src/b.ts')], [0, undefined], 'done later');

		const lines: [string, boolean, 'read' | 'ran'][] = [['cat src/a.ts | grep x', false, 'read'], ['python3 send.py', false, 'ran'], ['type src\\a.ts', true, 'read'], ['dir "C:\\my work\\"', true, 'read'], ['type src\\a.ts | findstr x', true, 'read'], ['del src\\a.ts', true, 'ran'], ['cat src/a.ts > b.ts', false, 'ran'], ['python send.py', true, 'ran']];
		assert.deepStrictEqual(lines.map(([command, windows]) => calls(windows).run(command, 0).facts.calls().ran ? 'ran' : 'read'), lines.map(l => l[2]));
	});

	test('a line that was taken out of a file: a part of it, with the mark of the diff; not one that only moved or never was there', () => {
		const file = { before: 'const PAGE = 20;\nlet a = 1;\nshow(a);', after: 'show(a);\nconst PAGE = 50;' };
		assert.deepStrictEqual(['-const PAGE = 20;', 'PAGE = 20', '-\tlet a = 1; // one', 'show(a);', 'const PAGE = 50;', 'x', '} );'].map(was => tookOut(was, file)), [true, true, false, false, false, false, false]);
		assert.deepStrictEqual([tookOut('let a = 1;', { before: 'let a = 1;' }), tookOut('let a = 1;', { after: 'let a = 1;' })], [true, false], 'a deleted file, and a new one');
	});

	test('a test command whose last quote is missing gets it; what the shell could not read is told from a test that failed', () => {
		const same = (...commands: string[]) => commands.filter(c => withLastQuote(c) !== c);
		assert.deepStrictEqual([
			withLastQuote(`node -e "const a=require('assert');a.ok(f('x \\"y\\"'))`), withLastQuote(`node -e 'console.log("it")`)
		], [`node -e "const a=require('assert');a.ok(f('x \\"y\\"'))"`, `node -e 'console.log("it")'`]);
		assert.deepStrictEqual(same(
			'npm test', `node -e "console.log('a')"`, `grep -c "it's" a.txt`, `echo it\\'s`, `test "$(node -e "console.log(\\"don't\\")")" = "don't"`, `python3 - <<'E'\nprint("don't")\nE`, `npm test # don't`
		), [], 'nothing is missing, or it cannot be told');
		const read = `/bin/bash: -c: line 0: unexpected EOF while looking for matching \`"'\n/bin/bash: -c: line 1: syntax error: unexpected end of file`;
		assert.deepStrictEqual([read, 'bash: -c: line 1: syntax error near unexpected token `)\'', 'zsh:1: unmatched "', 'clean.sh: line 3: syntax error near unexpected token `fi\'', 'SyntaxError: Unexpected token', '1 failed'].map(o => unreadableCommand(o)), [
			'unexpected EOF while looking for matching `"\'', 'syntax error near unexpected token `)\'', 'unmatched "', undefined, undefined, undefined
		]);
	});

	test('a test whose own script nobody can read is broken; that something is missing, or that the project has a mistake, is not', () => {
		const at = '\n    at makeContextifyScript (node:internal/vm:194:14)';
		const broken = [
			`  File "<string>", line 1\n    print('a'\n         ^\nSyntaxError: '(' was never closed`, `  File "<stdin>", line 1\n    x = (\n        ^\nSyntaxError: '(' was never closed`,
			`[eval]:1\nconst a = ;\n          ^\nExpression expected\n\nSyntaxError: Unexpected token ';'${at}`, `[stdin]:1\nconst a = ;\n          ^\n\nSyntaxError: Unexpected token ';'${at}`,
			`file:///p/[eval1]:1\nconst a = ;\n          ^\n\nSyntaxError: Unexpected token ';'${at}`
		];
		const work = [
			`Traceback (most recent call last):\n  File "<string>", line 1, in <module>\n    import bad\n  File "/p/bad.py", line 1\n    def f(:\n          ^\nSyntaxError: invalid syntax`,
			`Traceback (most recent call last):\n  File "<string>", line 1, in <module>\nModuleNotFoundError: No module named 'ledger'`, `/p/bad.js:1\nconst a = ;\n          ^\n\nSyntaxError: Unexpected token ';'${at}`,
			`node:internal/modules/cjs/loader:1372\n  throw err;\n  ^\n\nError: Cannot find module './nothere'\nRequire stack:\n- /p/[eval]${at}`, 'cat: report.md: No such file or directory',
			`<anonymous_script>:1\n{\n\nSyntaxError: Expected property name or '}' in JSON at position 1 (line 1 column 2)\n    at JSON.parse (<anonymous>)\n    at [eval]:1:6`,
			`file:///p/[eval1]:1\nimport {b} from './m.mjs'\n        ^\nSyntaxError: The requested module './m.mjs' does not provide an export named 'b'${at}`
		];
		assert.deepStrictEqual([broken.map(o => looksBroken(o, 1)), work.map(o => looksBroken(o, 1)), looksBroken('bash: pytest: command not found', 127)], [broken.map(() => true), work.map(() => false), true]);
	});

	test('files with Windows paths: the name, and what was read before the change', () => {
		const c = calls(true).add(READ, { path: 'src\\a.ts' }, { text: 'let a' }).add(EDIT, { path: 'src\\a.ts' }, { text: json({ success: true }), made: ['a.ts'], changedFiles: ['C:\\p\\src\\a.ts'] });
		assert.deepStrictEqual([c.facts.gave('T1', 1000), c.facts.changedPaths(), claimState('I changed src\\a.ts', 'I changed src\\a.ts', c.facts.calls())], ['--- 1. read_file src\\a.ts (before it was changed)\nlet a', ['C:\\p\\src\\a.ts'], undefined]);
	});

	test('the diffs of the changed files within their size', () => {
		const many = Array.from({ length: 20 }, (_, i) => ({ path: `/p/f${i}.ts`, before: i ? 'a\n' : undefined, after: `${'b\n'.repeat(i * 200)}c\n` }));
		assert.deepStrictEqual([diffsText([], 1000), diffsText([{ path: 'a.ts', before: 'a', after: 'a' }], 1000)], ['', '']);
		const small = diffsText([{ path: '/p/new.ts', after: 'one\n' }, { path: '/p/gone.ts', before: 'two\n' }, { path: '/p/a.ts', before: 'x\n', after: 'y\n' }], 1000);
		assert.deepStrictEqual([/new\.ts \(new file\)[^]*\+one/, /gone\.ts \(deleted\)[^]*-two/, /a\.ts \(changed\)[^]*-x\n\+y/].filter(r => !r.test(small)), [], small);
		assert.ok(diffsText(many, 12_000).length < 14_000 && many.every(f => diffsText(many, 12_000).includes(f.path)), 'every file is named');
	});

	/** A job of two tasks whose first round was stopped; `again`: it was read from the log. */
	function firstRound(again: boolean) {
		const j = store.add(new PlayedJob('Do it'));
		for (const id of ['T1', 'T2']) {
			j.add({ e: 'task', id, title: id, serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: id, v: 1, by: 'program' }, { e: 'step', id: `${id}/S1`, title: 'Do it', expected: ['x'] });
		}
		const moved = (command: string) => ({ ...run(command), outcome: { ...run(command).outcome, made: ['a.ts', 'c.ts'], changedFiles: ['/p/src/a.ts', '/p/lib/c.ts'] } });
		j.attempt('T1/S1', 1, { calls: [read('src/a.ts'), edit('src/a.ts'), run('npm test', 'failed'), { ...edit('src/b.ts'), state: 'failed', outcome: {} }, { ...edit('x.ts'), state: 'blocked', outcome: {} }], files: [{ path: '/p/src/a.ts', change: 'changed' }], judge: ['judge', 'none', 'retry', 'no'] });
		j.attempt('T1/S1', 2, { calls: [moved('node move.mjs')], files: [{ path: '/p/src/a.ts', change: 'changed' }, { path: '/p/lib/c.ts', change: 'created' }] });
		j.attempt('T2/S1', 1, { calls: [edit('lib/a.ts')], files: [{ path: '/p/lib/a.ts', change: 'changed' }] });
		j.begin('T2/S1', 1, run('npm start'));
		j.add({ e: 'end', state: 'stopped' });
		// (while the program is open the events have the paths beside the names)
		const live = j.events.map(ev => ev.e === 'action' && ev.changed ? { ...ev, changed: [ev.on.startsWith('T1') ? '/p/src/a.ts' : '/p/lib/a.ts', ...(ev.changed.length > 1 ? ['/p/lib/c.ts'] : []), ...ev.changed] } : ev);
		const facts = new JobFacts();
		facts.earlier(jobOfEvents(again ? jobEventsOf(j.lines()) : live)!, tool => tool === READ);
		return facts;
	}

	test('AI-36: a file of results is older than the code until the command that wrote it ran again, also when it wrote the same. A page is code, a page of a report is none', () => {
		const FILE = '/p/results/total.json', makes = { changedFiles: [FILE] };
		const old = (c: Calls, task = 'T1') => c.facts.isOlderThanCode(FILE, task);
		const c = calls();
		assert.strictEqual(old(c), false, 'nothing was changed');
		c.edit('sum.js');
		assert.deepStrictEqual([old(c), old(c, 'T2')], [true, false], 'never written by the task');
		c.run('node sum.js', 0, '', makes);
		assert.strictEqual(old(c), false);
		c.edit('notes.md').edit('sum.js').run('node check.js', 0);
		assert.strictEqual(old(c), true, 'another command says nothing of it');
		c.run('node sum.js', 1);
		assert.strictEqual(old(c), true, 'it did not get to its end');
		c.run('node sum.js', 0);
		assert.strictEqual(old(c), false, 'it wrote the same bytes, so no change was seen');
		c.edit('sum.js').run('sh all.sh', 0);
		assert.strictEqual(old(c), true);
		for (const [file, is] of [['page.css', true], ['page.html', true], ['results/report.html', false], ['src/reports/list.html', true]] as const) {
			const p = new Calls(new JobFacts(false, () => ['/p'])).run('node sum.js', 0, '', makes).edit(file);
			assert.strictEqual(old(p), is, file);
		}
	});

	test('Continue: what the round before did, also when the job was read from its log', () => {
		for (const facts of [firstRound(false), firstRound(true)]) {
			assert.deepStrictEqual([facts.did('T1', 5000).split('\n'), facts.did('T2', 5000).split('\n')], [[
				'1. read_file src/a.ts -> ok', '2. edit_file src/a.ts -> ok, changed: a.ts', '3. run_command npm test -> failed', '4. edit_file src/b.ts -> failed', '5. edit_file x.ts -> not run', '6. run_command node move.mjs -> ok, changed: a.ts, c.ts'
			], ['7. edit_file lib/a.ts -> ok, changed: a.ts', '8. run_command npm start -> interrupted']]);
			assert.deepStrictEqual([facts.changedPaths('T1'), facts.changedPaths('T2')], [['/p/src/a.ts', '/p/lib/c.ts'], ['/p/lib/a.ts']], 'the paths, not only the names');
			assert.deepStrictEqual(facts.last('T1', 3), ['4. edit_file src/b.ts -> failed', '5. edit_file x.ts -> not run', '6. CHANGED a.ts, c.ts with run_command node move.mjs -> ok']);
			assert.strictEqual(facts.gave('T1', 1000), '[what 5 calls of earlier rounds gave is not known any more]');
			assert.deepStrictEqual([facts.calls().succeeded, facts.calls().failed, facts.calls().changedNames], [3, 4, ['a.ts', 'c.ts']]);
			// this round goes on: what failed before is done now
			facts.add('T1', { id: 'c9', name: EDIT, args: { path: 'src/b.ts' } }, { text: json({ success: true }), made: ['b.ts'], changedFiles: ['/p/src/b.ts'] }, 9, false);
			facts.add('T1', { id: 'c10', name: RUN, args: { command: 'npm test' } }, { text: json({ success: true, exit_code: 0, stdout: 'ok' }) }, 10, false);
			assert.deepStrictEqual([facts.calls().failed, facts.gave('T1', 1000)], [2, '--- 10. run_command npm test\nexit code 0\nok\n[what 5 calls of earlier rounds gave is not known any more]']);
		}
	});
});
