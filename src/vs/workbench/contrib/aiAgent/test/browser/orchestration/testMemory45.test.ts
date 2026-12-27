/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { folderContents } from '../../../browser/orchestration/folderContents.js';
import { IJobContents } from '../../../browser/orchestration/jobHost.js';
import { TestMemory } from '../../../browser/orchestration/testMemory.js';
import { ICodingToolContext, RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { IAgentToolOutcome } from '../../../common/agentLoop.js';
import { JobFacts } from '../../../common/orchestration/jobFacts.js';

const { None } = CancellationToken;

/** A project in /p with git, and files outside of it. */
class World {
	readonly files = new Map(Object.entries({
		'/p/src/a.js': 'a', '/p/package.json': '{ "scripts": { "check": "node /q/check.mjs", "test": "jest" } }',
		'/q/check.mjs': 'import "./lib/open.mjs";\nconst results = "/q/work/results";', '/q/lib/open.mjs': 'const wait = 10;', '/q/other.mjs': 'x'
	}));
	head = 'c1';
	/** The files at the commit. */
	private base = new Map(this.files);
	readonly facts = new JobFacts(false, () => ['/p']);
	/** `ignored`: files git does not list. */
	constructor(private readonly ignored: readonly string[] = []) { }
	/** It was there from the beginning. */
	has(path: string, text: string): void {
		this.files.set(path, text);
		this.base.set(path, text);
	}
	private no = 0;
	/** What the contents were asked. */
	asked = 0;
	cannotSay = false;

	readonly contents: IJobContents = {
		repository: async (folder, commit) => {
			this.asked++;
			const names = [...new Set([...this.base.keys(), ...this.files.keys()])].filter(p => p.startsWith('/p/') && !this.ignored.includes(p) && this.base.get(p) !== this.files.get(p));
			return this.cannotSay || !`${folder}/`.startsWith('/p/') ? undefined : { root: '/p', head: this.head, commit: commit ?? this.head, files: new Map(names.map(p => [p, this.files.get(p) ?? ''])) };
		},
		of: async paths => this.cannotSay ? undefined : new Map(paths.flatMap(p => p.endsWith('.*') ? [...this.files].filter(([f]) => f.startsWith(p.slice(0, -1))) : [[p, this.files.get(p) ?? ([...this.files.keys()].some(f => f.startsWith(`${p}/`)) || p === '/q/work/results' ? 'folder' : '')] as const]))
	};
	readonly memory = new TestMemory<string>({ contents: this.contents, readFile: async p => this.files.get(p), folders: () => ['/p'], commandsRunIn: '/p' }, this.facts);

	/** The test runs once. `during`: what it changes itself. */
	async test(command: string, ms = 60_000, during?: () => void, passed = true, isEarly = false): Promise<void> {
		const sight = await this.memory.begins(command, None, isEarly);
		during?.();
		(await this.memory.ended(command, ms, passed, sight, false, None))?.('the result');
	}
	known = async (command: string) => (await this.memory.known(command, None))?.run === 'the result';

	/** A tool changed a file. */
	edit(path: string, text = 'new'): void {
		this.files.set(path, text);
		this.call('anyagent_edit_file', { path }, { text: '{"success": true}', realChange: true, changedFiles: [path] });
	}
	run(command: string, more: Partial<IAgentToolOutcome> = {}): void {
		this.call(RUN_COMMAND_TOOL, { command }, { text: '{ "success": true, "status": "succeeded", "exit_code": 0, "stdout": "" }', ...more });
	}
	call(tool: string, args: Record<string, unknown>, outcome: IAgentToolOutcome): void {
		const no = ++this.no;
		this.facts.add('T1', { id: `call-${no}`, name: tool, args }, outcome, no, false);
	}
}

suite('AI-45 a slow test does not run again while nothing it can see has changed', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const CHECK = 'node /q/check.mjs', IN = 'npm run check';
	/** Whether the test is known after something happened. */
	async function after(what: (w: World) => void, command = CHECK, before?: (w: World) => void): Promise<boolean> {
		const w = new World();
		before?.(w);
		await w.test(command);
		what(w);
		return w.known(command);
	}

	test('nothing happened, or nothing it can see: a commit, a file of somebody else it does not name', async () => {
		const table: [string, (w: World) => void][] = [
			['nothing', () => { }], ['a commit', w => { w.run('git add -A && git commit -m "x"'); w.head = 'c2'; }], ['it was only read', w => w.run('cat src/a.js')],
			['a file outside that nobody names', w => w.edit('/q/other.mjs')], ['a ticket', w => w.call('anyagent_edit_ticket', { ticket_id: 'SHOP-0007' }, { text: '{}', realChange: true })]
		];
		assert.deepStrictEqual(await Promise.all(table.map(([, what]) => after(what))), table.map(() => true));
		assert.deepStrictEqual(await Promise.all(table.map(([, what]) => after(what, IN))), table.map(() => true));
	});

	test('what it can see has changed: it runs', async () => {
		const table: [string, (w: World) => void][] = [
			['a file of the project, by a tool', w => w.edit('/p/src/a.js')], ['the same, by the user', w => { w.files.set('/p/src/a.js', 'by hand'); }], ['a new file of the project', w => { w.files.set('/p/src/b.js', 'b'); }],
			['a file is gone', w => { w.files.delete('/p/src/a.js'); }], ['the script outside', w => { w.files.set('/q/check.mjs', 'import "./lib/open.mjs"; //'); }], ['what the script loads', w => { w.files.set('/q/lib/open.mjs', 'const wait = 20;'); }],
			['a tool wrote into the folder a script names', w => w.edit('/q/work/results/new.json')], ['a tool changed a file git does not list', w => { w.call('anyagent_edit_file', { path: '/p/.env' }, { text: '{}', realChange: true, changedFiles: ['/p/.env'] }); }],
			['a server was stopped', w => w.run('kill 4711')], ['packages', w => w.run('npm install')], ['a script of the project that may change what no file shows', w => w.run('node scripts/import.js')],
			['a tool changed what an earlier build made', w => w.edit('/p/out/a.js')], ['a command in the background began', w => w.call(RUN_COMMAND_TOOL, { command: 'node server.js', background: true }, { text: '{ "success": true, "status": "running", "background_id": "bg1" }' })],
			['a ticket ran', w => w.call('anyagent_run_ticket', { ticket_id: 'SHOP-0007' }, { text: '{}' })], ['it cannot be asked any more', w => { w.cannotSay = true; }]
		];
		const got = await Promise.all(table.map(([, what]) => after(what)));
		assert.deepStrictEqual(table.filter((_t, i) => got[i]).map(t => t[0]), []);
	});

	test('it was put back as it was: the contents count, not that somebody wrote', async () => {
		assert.strictEqual(await after(w => { w.edit('/p/src/a.js', 'b'); w.edit('/p/src/a.js', 'a'); }), false, 'a tool wrote in the project, so the program may be another one');
		assert.strictEqual(await after(w => { w.files.set('/p/src/a.js', 'b'); w.files.set('/p/src/a.js', 'a'); }), true);
	});

	test('a test that asks git sees a commit', async () => {
		const command = 'node /q/check.mjs && git diff --quiet HEAD~1';
		assert.deepStrictEqual([await after(() => { }, command), await after(w => { w.head = 'c2'; }, command), await after(w => w.run('git add -A'), command)], [true, false, false]);
	});

	test('a build that made another program, and one that made the same again', async () => {
		const build = (w: World) => w.run('npm run build', { changedFiles: ['/p/out/a.js'] });
		assert.strictEqual(await after(build), false, 'nobody knows what was built before');
		assert.strictEqual(await after(build, CHECK, build), true, 'the same code');
		assert.strictEqual(await after(build, CHECK, w => { build(w); w.edit('/p/src/a.js', 'b'); }), false, 'the program was older than the code');
	});

	test('one that finds its files by itself: a file outside that nobody names may be one of them, one in the temporary folder is not', async () => {
		assert.deepStrictEqual([await after(() => { }, 'npm test'), await after(w => w.edit('/q/other.mjs'), 'npm test'), await after(w => w.edit('/tmp/try.mjs'), 'npm test')], [true, false, true]);
	});

	test('what is named: a file that git ignores, a script loaded without its ending, one that a script of package.json or a Makefile starts', async () => {
		const files = {
			'/p/check.js': 'require("/q/lib/rules"); require("./.env"); require("../q/shop")', '/q/shop.js': 'ok', '/p/.env': 'A=1', '/q/check.py': 'import rules', '/q/rules.py': 'ok', '/q/real.js': 'ok', '/p/Makefile': 'all:\n\tnode ../q/real.js',
			'/p/package.json': '{ "scripts": { "check": "npm run -s real", "real": "node ../q/real.js" } }'
		};
		const changed = async (command: string, path: string, byTool = false) => {
			const w = new World(['/p/.env']);
			Object.entries(files).forEach(([p, text]) => w.has(p, text));
			await w.test(command);
			const before = await w.known(command);
			byTool ? w.edit(path) : w.files.set(path, 'new');
			return [before, await w.known(command)];
		};
		const table: [string, string, boolean?][] = [['node check.js --env .env', '/p/.env'], ['node check.js', '/q/shop.js'], ['node check.js', '/q/shop.js', true], ['python3 /q/check.py', '/q/rules.py'], ['npm run check', '/q/real.js'], ['make all', '/q/real.js']];
		assert.deepStrictEqual(await Promise.all(table.map(t => changed(...t))), table.map(() => [true, false]));
	});

	test('a script that somebody saved while the test ran is not the one that ran', async () => {
		const w = new World();
		await w.test(CHECK, 60_000, () => w.files.set('/q/check.mjs', 'something else'));
		assert.strictEqual(await w.known(CHECK), false);
	});

	test('its own log changes with every run, and that is no news', async () => {
		const w = new World();
		w.files.set('/q/check.mjs', 'writeFileSync("/q/log.txt", now)');
		await w.test(CHECK, 60_000, () => w.files.set('/q/log.txt', 'run 1'));
		assert.strictEqual(await w.known(CHECK), true);
		w.files.set('/q/log.txt', 'by somebody else');
		assert.strictEqual(await w.known(CHECK), false);
	});

	test('a fast test is not remembered, and the next time nothing is asked for it', async () => {
		const w = new World();
		await w.test(CHECK, 900);
		const asked = w.asked;
		assert.strictEqual(await w.known(CHECK), false);
		await w.test(CHECK, 900);
		assert.deepStrictEqual([asked, w.asked], [1, 1]);
	});

	test('one that fails at once may be slow when the work is there; before the work only one that is known to be slow is looked at', async () => {
		const w = new World();
		await w.test(CHECK, 900, undefined, false, true);
		assert.strictEqual(w.asked, 0);
		await w.test(CHECK);
		assert.deepStrictEqual([w.asked, await w.known(CHECK)], [1, true]);
		await w.test(CHECK, 60_000, undefined, false, true);
		assert.deepStrictEqual([w.asked, await w.known(CHECK)], [3, true]);
	});

	test('what is not plain is not remembered: a folder in the command, no git, a variable for the folder', async () => {
		const commands = ['node /q/check.mjs /q/work/results', 'cd /q && node check.mjs', 'cd "$X" && node check.mjs'];
		assert.deepStrictEqual(await Promise.all(commands.map(c => after(() => { }, c))), [false, false, false]);
	});
});

suite('AI-45 what is in the files right now', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40);

	/** `answers`: the output of each command, in their order. */
	function asking(...answers: ({ readonly stdout?: string; readonly stderr?: string; readonly exit?: number; readonly size?: string } | undefined)[]) {
		const commands: string[] = [];
		const contexts: ICodingToolContext[] = [];
		const contents = folderContents({
			context: () => ({ allowedFolders: ['/p', '/private/tmp/shop', '/q'] } as unknown as ICodingToolContext),
			run: async (_tool, args, ctx) => {
				commands.push(String(args.command));
				contexts.push(ctx);
				const a = answers[commands.length - 1];
				return a ? { text: JSON.stringify({ stdout: a.stdout ?? '', stderr: a.stderr ?? '', output_size: a.size }), command: { exitCode: a.exit ?? 0 } } as never : { text: 'Error: not allowed', isError: true } as never;
			}
		})!;
		return { contents, commands, contexts };
	}
	const git = (changed: string[], fresh: string[] = [], base = HEAD) => ({ stdout: `/private/tmp/shop\n${HEAD}\n${base}\n${changed.map(n => `${n}\0`).join('')}\n=== new\n${fresh.map(n => `${n}\0`).join('')}\n=== end\n` });

	test('the files that are not as in the commit, with their sums', async () => {
		const { contents, commands, contexts } = asking(git(['src/a b.js', 'it\'s gone.txt'], ['new [1].js'], OLD), { stdout: '11 2 /private/tmp/shop/src/a b.js\n33 4 /private/tmp/shop/new [1].js\n', stderr: 'cksum: /private/tmp/shop/it\'s gone.txt: No such file or directory\n', exit: 1 });
		const got = await contents.repository('/tmp/shop/src', OLD, None);
		assert.deepStrictEqual(got && { ...got, files: [...got.files] }, { root: '/tmp/shop', head: HEAD, commit: OLD, files: [['/private/tmp/shop/src/a b.js', '11 2'], ['/private/tmp/shop/new [1].js', '33 4'], ['/private/tmp/shop/it\'s gone.txt', '']] });
		assert.ok(commands[0].includes(`HEAD ${OLD} && git diff`) && commands[0].includes(`${OLD} -- &&`), commands[0]);
		assert.strictEqual(commands[1], `cksum -- '/private/tmp/shop/src/a b.js' '/private/tmp/shop/it'\\''s gone.txt' '/private/tmp/shop/new [1].js'`);
		assert.deepStrictEqual(contexts.map(c => [c.allowedFolders, c.byProgram]), [[['/p', '/private/tmp/shop', '/q'], true], [['/p', '/private/tmp/shop', '/q'], true]], 'the limits of the run hold');
	});

	test('nothing is different: git alone is asked', async () => {
		const { contents, commands } = asking(git([]));
		assert.deepStrictEqual([(await contents.repository('/tmp/shop', undefined, None))?.files.size, commands.length], [0, 1]);
	});

	test('what is not said in full is not known', async () => {
		const table = [
			asking({ exit: 128, stderr: 'fatal: not a git repository' }), asking(undefined), asking({ ...git(['a.js']), size: 'the middle was left out' }), asking({ stdout: git(['a.js']).stdout.replace('=== end', '') }),
			asking(git(['a.js']), { stderr: 'cksum: /private/tmp/shop/a.js: Permission denied', exit: 1 }), asking(git(['lib']), { stderr: 'cksum: /private/tmp/shop/lib: Is a directory', exit: 1 }), asking(git(Array.from({ length: 401 }, (_, i) => `f${i}`)))
		];
		assert.deepStrictEqual(await Promise.all(table.map(t => t.contents.repository('/tmp/shop', undefined, None))), table.map(() => undefined));
	});

	test('names outside: "*" stays what it is for the shell, a folder is said to be one', async () => {
		const { contents, commands } = asking({ stdout: '1 1 /q/c/a.mjs\n2 2 /q/c/b.mjs\n', stderr: 'cksum: /q/lib: Is a directory\ncksum: /q/x.js: No such file or directory\n', exit: 1 });
		assert.deepStrictEqual([...await contents.of(['/q/c/*.mjs', '/q/lib', '/q/x.js'], None) ?? []], [['/q/c/a.mjs', '1 1'], ['/q/c/b.mjs', '2 2'], ['/q/lib', 'folder'], ['/q/x.js', '']]);
		assert.strictEqual(commands[0], `cksum -- '/q/c/'*'.mjs' '/q/lib' '/q/x.js'`);
	});

	test('where the run may not look, nobody looks: a name with an ending is a file, so it is not known; one without is taken for a folder, and so is a piece of a path', async () => {
		const { contents, commands } = asking({ stdout: '1 1 /q/a.js\n' });
		assert.deepStrictEqual([await contents.of(['/q/a.js', '/home/me/list.json'], None), commands], [undefined, []]);
		assert.deepStrictEqual([[...await contents.of(['/q/a.js', '/home/me/projects/app', '/data/list.json'], None) ?? []], commands], [[['/q/a.js', '1 1'], ['/home/me/projects/app', 'folder'], ['/data/list.json', 'folder']], [`cksum -- '/q/a.js'`]]);
	});
});
