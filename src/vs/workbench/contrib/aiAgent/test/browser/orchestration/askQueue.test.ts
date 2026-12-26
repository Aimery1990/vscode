/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { setTimeout0 } from '../../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AskQueue } from '../../../browser/orchestration/askQueue.js';
import { buildLimitRequest } from '../../../common/aiRunLimit.js';
import { buildOnceRequest, buildPermissionRequest, buildProjectRequest, buildProtectedRequest, buildRiskRequest, buildScopeRequest, buildShellConfirmRequest, buildWaitRequest, IPermissionAnswer, IPermissionRequest } from '../../../common/permissionRequest.js';

const None = CancellationToken.None;

/** Everything that can go on has gone on. */
const settled = () => new Promise<void>(resolve => setTimeout0(resolve));

let ids = 0;
const base = () => ({ id: `r${++ids}`, key: 'card1', asker: 'card' as const, who: 'AI Agent "Builder"' });

const READ = 'anyagent_read_file';
const WRITE = 'anyagent_write_file';
const RUN = 'anyagent_run_command';

const folder = (path: string, folders: string | readonly string[], tool = READ, o: object = {}): IPermissionRequest => buildPermissionRequest({
	...base(), tool, args: { path }, folders: typeof folders === 'string' ? [folders] : folders,
	refusal: { kind: 'folder', missing: '/x', whereToAdd: 'the card', error: 'Refused' }, ...o
});
const permission = (id: string, tool: string, args: Record<string, unknown>, o: object = {}): IPermissionRequest => buildPermissionRequest({
	...base(), tool, args, refusal: { kind: 'permission', missing: id, whereToAdd: 'the card', error: 'Refused' }, ...o
});
const scope = (ticket: string, args: object = {}): IPermissionRequest => buildScopeRequest({ ...base(), tool: 'anyagent_update_ticket', args: { ticket_id: ticket, ...args }, error: `${ticket} is not one of its tickets` });
const project = (command: string, folder: string): IPermissionRequest => buildProjectRequest({ ...base(), tool: RUN, args: { command }, project: folder, permission: 'commands.run', command });
const risk = (command: string): IPermissionRequest => buildRiskRequest({ ...base(), tool: RUN, args: { command }, project: '/p', command, reason: 'pushes to a server', risks: ['push'] });
const locked = (path: string, waitMs?: number): IPermissionRequest => buildProtectedRequest({ ...base(), tool: READ, args: { path }, hit: { entry: 'e1', path }, neutralFolder: '/p', waitMs });
const once = (ticket: string, args: object = {}, needs = 'your OK to work in another workspace'): IPermissionRequest => buildOnceRequest({ ...base(), tool: 'anyagent_update_ticket', args: { ticket_id: ticket, ...args }, why: 'This is in another workspace.', needs });
const confirm = (script: string, cardLabel = 'Build'): IPermissionRequest => buildShellConfirmRequest({ ...base(), tool: 'anyagent_run_ticket', shell: { shell: 'bash', script, cardLabel, where: 'ticket "Report"' } });
const wait = (command: string, waitMs = 60_000): IPermissionRequest => buildWaitRequest({ ...base(), tool: RUN, args: { command }, entries: ['e1'], waitMs });
const secret = (): IPermissionRequest => ({ ...once('T-1'), kind: 'private', alwaysLabel: 'For this chat' });
const limited = (what: 'files' | 'git' | 'outside', paths: readonly string[], folders?: readonly string[]): IPermissionRequest => buildLimitRequest({ ...base(), run: { action: 'Run the command: make', text: 'make', cwd: '/p' }, what, paths, folders, ran: true });

/** What is on the card, and what each request got. */
class Card {
	readonly queue = new AskQueue();
	readonly shown: string[] = [];
	private readonly open = new Map<string, DeferredPromise<IPermissionAnswer>>();
	readonly got = new Map<string, IPermissionAnswer | string>();
	readonly all: Promise<unknown>[] = [];
	most = 0;

	ask(name: string, request: IPermissionRequest, token: CancellationToken = None): void {
		this.all.push(this.queue.ask(request, token, async () => {
			this.shown.push(name);
			const d = new DeferredPromise<IPermissionAnswer>();
			this.open.set(name, d);
			this.most = Math.max(this.most, this.open.size);
			// (like the real one: Stop answers it)
			const stop = token.onCancellationRequested(() => d.complete({ answer: 'cancelled' }));
			try {
				return await d.p;
			} finally {
				stop.dispose();
				this.open.delete(name);
			}
		}).then(a => this.got.set(name, a), err => this.got.set(name, String(err))));
	}

	async answer(name: string, answer: IPermissionAnswer | IPermissionAnswer['answer']): Promise<void> {
		const d = this.open.get(name);
		assert.ok(d, `${name} is not on the card`);
		void d.complete(typeof answer === 'string' ? { answer } : answer);
		await settled();
	}

	async fail(name: string): Promise<void> {
		void this.open.get(name)!.error(new Error('broke'));
		await settled();
	}

	get onCard(): string {
		return [...this.open.keys()].join(' ');
	}

	/** Nobody waits any more, and two were never shown at once. */
	async done(): Promise<void> {
		await Promise.all(this.all);
		assert.deepStrictEqual([this.onCard, this.most <= 1], ['', true]);
	}
}

suite('AI-07 permission questions of several tasks', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let card: Card;
	setup(() => card = new Card());

	test('one question at a time, in the order they came', async () => {
		card.ask('a', risk('git push a'));
		card.ask('b', risk('git push b'));
		card.ask('c', folder('/x/n.md', '/x'));
		await settled();
		assert.strictEqual(card.onCard, 'a');
		await card.answer('a', 'once');
		assert.strictEqual(card.onCard, 'b');
		await card.answer('b', 'deny');
		assert.strictEqual(card.onCard, 'c');
		await card.answer('c', 'always');
		await card.done();
		assert.deepStrictEqual([...card.got], [['a', { answer: 'once' }], ['b', { answer: 'deny' }], ['c', { answer: 'always' }]]);
		// and the next one does not wait for anybody
		card.ask('d', risk('git push d'));
		await settled();
		await card.answer('d', 'once');
		await card.done();
	});

	test('who comes while the turn goes on does not get it', async () => {
		card.ask('a', risk('a'));
		card.ask('b', risk('b'));
		const late = card.all[0].then(() => card.ask('late', risk('late')));
		await settled();
		await card.answer('a', 'once');
		await late;
		assert.strictEqual(card.onCard, 'b');
		await card.answer('b', 'once');
		await card.answer('late', 'once');
		await card.done();
		assert.deepStrictEqual(card.shown, ['a', 'b', 'late']);
	});

	/** The answer to `asked`, given while `next` waits. What `next` gets for it, or 'asked'. */
	async function afterAnswer(asked: IPermissionRequest, answer: IPermissionAnswer | IPermissionAnswer['answer'], next: IPermissionRequest): Promise<IPermissionAnswer | 'asked'> {
		const c = new Card();
		c.ask('asked', asked);
		c.ask('next', next);
		await settled();
		await c.answer('asked', answer);
		const got = c.got.get('next') as IPermissionAnswer | undefined;
		if (!got) {
			await c.answer('next', 'once');
		}
		await c.done();
		return got ?? 'asked';
	}

	const ASKED_ONCE = /^(?:the same(?: command(?:, asked by another task)?| call| script| high-risk command| protected file)?|private memories|the 10 s card)$/;

	async function check(rows: readonly (readonly [string, IPermissionRequest, IPermissionRequest, deny: boolean, always: boolean])[]): Promise<void> {
		for (const [name, asked, next, deny, always] of rows) {
			assert.deepStrictEqual({ name, deny: await afterAnswer(asked, 'deny', next), always: await afterAnswer(asked, 'always', next) },
				{ name, deny: deny ? { answer: 'deny' } : 'asked', always: always ? { answer: 'always' } : 'asked' });
			// these are never for another call
			for (const answer of ['once', 'cancelled', '15m', '1h', 'today'] as const) {
				assert.strictEqual(await afterAnswer(asked, answer, next), 'asked', `${name}: ${answer}`);
			}
			// CI-284: nobody answered: the same question is not asked again
			assert.deepStrictEqual(await afterAnswer(asked, 'timeout', next), ASKED_ONCE.test(name) ? { answer: 'timeout' } : 'asked', `${name}: nobody answered`);
		}
	}

	test('a folder', () => check([
		// asked, next, "Don't allow" counts, "Always allow" counts
		['two files of one folder', folder('/x/a.md', '/x'), folder('/x/b.md', '/x'), true, true],
		['another folder', folder('/x/a.md', '/x'), folder('/y/a.md', '/y'), false, false],
		['a folder inside it: it may be "Read only"', folder('/x/a.md', '/x'), folder('/x/in/a.md', '/x/in'), false, false],
		['the folder around it', folder('/x/in/a.md', '/x/in'), folder('/x/a.md', '/x'), false, false],
		['read, then change', folder('/x/a.md', '/x'), folder('/x/a.md', '/x', WRITE), false, false],
		['change, then read', folder('/x/a.md', '/x', WRITE), folder('/x/a.md', '/x'), false, true],
		['the same two folders', folder('x', ['/x', '/y'], RUN), folder('y', ['/y', '/x'], RUN), true, true],
		['one of two folders', folder('x', ['/x', '/y'], RUN), folder('y', '/y', RUN), false, false],
		['two folders, one was asked for', folder('x', '/x', RUN), folder('y', ['/x', '/y'], RUN), false, false],
		['a program that was stopped there', folder('/x/a.md', '/x', WRITE), limited('files', ['/x/b.md'], ['/x']), true, true],
		['another card', folder('/x/a.md', '/x'), folder('/x/a.md', '/x', READ, { key: 'card2' }), false, false],
		['Agent Central', folder('/x/a.md', '/x'), folder('/x/a.md', '/x', READ, { asker: 'central' }), false, false]
	]));

	test('a permission', () => check([
		['the same command', permission('commands.run', RUN, { command: 'npm test' }), permission('commands.run', RUN, { command: 'npm test' }), true, true],
		['the same command, asked by another task', permission('commands.run', RUN, { command: 'npm test' }, { who: 'T1' }), permission('commands.run', RUN, { command: 'npm test' }, { who: 'T2' }), true, true],
		['another command', permission('commands.run', RUN, { command: 'npm test' }), permission('commands.run', RUN, { command: 'npm install' }), false, true],
		['the same command in another folder', permission('commands.run', RUN, { command: 'make', cwd: 'a' }), permission('commands.run', RUN, { command: 'make', cwd: 'b' }), false, true],
		['another permission', permission('files.change', WRITE, { path: 'a.ts' }), permission('files.create', WRITE, { path: 'a.ts' }), false, false],
		// it would get "Run commands" too for this call
		['a script that only reads files', permission('files.read', READ, { path: 'a.ts' }), permission('files.read', 'anyagent_run_component', { type: 'shell', config: { shellScript: 'cat a.ts' } }), false, false],
		['a command that only reads files', permission('files.read', READ, { path: 'a.ts' }), permission('files.read', RUN, { command: 'cat a.ts' }), false, true]
	]));

	test('tickets outside its own', () => check([
		['the same call', scope('T-1'), scope('T-1'), true, true],
		['another change of the ticket', scope('T-1', { title: 'a' }), scope('T-1', { title: 'b' }), false, true],
		['another ticket', scope('T-1'), scope('T-2'), false, true]
	]));

	test('a change in a project', () => check([
		['the same command', project('npm install', '/p'), project('npm install', '/p'), true, true],
		['another command', project('npm install', '/p'), project('touch a', '/p'), false, true],
		['another project', project('npm install', '/p'), project('npm install', '/q'), false, false],
		['a project inside it', project('npm install', '/p'), project('npm install', '/p/q'), false, false]
	]));

	test('one call', () => check([
		['the same', once('T-1', { title: 'a' }), once('T-1', { title: 'a' }), true, false],
		['another change of the ticket', once('T-1', { title: 'a' }), once('T-1', { title: 'b' }), false, false],
		['the same call for another reason', once('T-1'), once('T-1', {}, 'your OK to unlock the canvas'), false, false],
		['the same script', confirm('make'), confirm('make'), true, false],
		['another script', confirm('make'), confirm('make clean'), false, false],
		['the same script of another card', confirm('make'), confirm('make', 'Deploy'), false, false],
		['a program that wants two things', limited('git', ['/p/.git/hooks/x']), limited('outside', ['open Mail']), false, false],
		['a program that wants other files', limited('files', ['/a']), limited('files', ['/b']), false, false]
	]));

	test('never: a high-risk command, a protected location, private memories, the 10 s card, another kind', () => check([
		['the same high-risk command', risk('git push'), risk('git push'), false, false],
		['the same protected file', locked('/p/.env'), locked('/p/.env'), false, false],
		['private memories', secret(), secret(), false, false],
		['the 10 s card', wait('ls -R'), wait('ls -R'), false, false],
		['a folder and a permission', folder('/x/a.md', '/x'), permission('files.read', READ, { path: '/x/a.md' }), false, false],
		['a folder and a high-risk command in it', folder('/x/a.md', '/x', WRITE), risk('git push'), false, false]
	]));

	test('the details of an answer stay with its call', async () => {
		const details: IPermissionAnswer = { answer: 'always', level: 'change', marks: ['e1:change'], waitedSec: 3, ssh: true, web: true, noWaitAgain: true };
		assert.deepStrictEqual(await afterAnswer(folder('/x/a.md', '/x'), details, folder('/x/b.md', '/x')), { answer: 'always' });
		assert.strictEqual(await afterAnswer(locked('/p/.env'), details, locked('/p/.env')), 'asked');
	});

	test('"Don\'t ask again in this run" on the 10 s card is for all of them, the access is for one call', async () => {
		assert.deepStrictEqual(await afterAnswer(wait('ls -R'), { answer: 'once', noWaitAgain: true, marks: ['e1'] }, wait('grep -r x')), { answer: 'once' });
		assert.strictEqual(await afterAnswer(wait('ls -R'), { answer: 'once', marks: ['e1'] }, wait('ls -R')), 'asked');
		assert.strictEqual(await afterAnswer(wait('ls -R'), { answer: 'once', noWaitAgain: true }, locked('/p/.env')), 'asked');
	});

	test('an answer is there at once for everybody who waits for it, also behind another question', async () => {
		card.ask('x1', folder('/x/1', '/x'));
		card.ask('push', risk('git push'));
		card.ask('x2', folder('/x/2', '/x'));
		card.ask('y', folder('/y/1', '/y'));
		card.ask('x3', folder('/x/3', '/x'));
		await settled();
		await card.answer('x1', 'always');
		assert.strictEqual(card.onCard, 'push');
		assert.deepStrictEqual([...card.got.keys()].sort(), ['x1', 'x2', 'x3']);
		await card.answer('push', 'once');
		await card.answer('y', 'deny');
		await card.done();
		assert.deepStrictEqual(card.shown, ['x1', 'push', 'y']);
	});

	test('an answer is not kept for questions that come later: the user can take a permission back', async () => {
		for (const answer of ['always', 'deny'] as const) {
			card.ask('a', folder('/x/a', '/x'));
			card.ask('b', risk('git push'));
			await settled();
			await card.answer('a', answer);
			card.ask('c', folder('/x/a', '/x'));
			await card.answer('b', 'once');
			assert.strictEqual(card.onCard, 'c');
			await card.answer('c', 'once');
			await card.done();
		}
	});

	test('CI-284: nobody answered: the same question gets the same answer later too, an allowed one asks again', async () => {
		card.ask('a', risk('git push'));
		await settled();
		await card.answer('a', { answer: 'timeout', waitedSec: 10 });
		card.ask('b', risk('git push'));
		card.ask('c', risk('git push --force'));
		await settled();
		assert.deepStrictEqual([card.got.get('b'), card.onCard], [{ answer: 'timeout', waitedSec: 10 }, 'c']);
		await card.answer('c', 'deny');
		card.ask('d', folder('/x/a', '/x'));
		await settled();
		await card.answer('d', { answer: 'once', alone: true, waitedSec: 10 });
		card.ask('e', folder('/x/a', '/x'));
		await settled();
		assert.strictEqual(card.onCard, 'e');
		await card.answer('e', 'deny');
		await card.done();
	});

	suite('Stop', () => {
		let cts: CancellationTokenSource;
		setup(() => cts = new CancellationTokenSource());
		teardown(() => cts.dispose());

		test('ends a question that waits, the others go on', async () => {
			card.ask('a', risk('a'));
			card.ask('b', folder('/x/b', '/x'), cts.token);
			card.ask('c', risk('c'));
			await settled();
			cts.cancel();
			await settled();
			// (the first one is still open)
			assert.deepStrictEqual([...card.got], [['b', { answer: 'cancelled' }]]);
			await card.answer('a', 'once');
			await card.answer('c', 'once');
			await card.done();
			assert.deepStrictEqual(card.shown, ['a', 'c']);
		});

		test('ends the one on the card and all that wait', async () => {
			card.ask('a', risk('a'), cts.token);
			card.ask('b', folder('/x/b', '/x'), cts.token);
			card.ask('c', wait('ls'), cts.token);
			card.ask('other run', risk('d'));
			await settled();
			cts.cancel();
			await settled();
			assert.deepStrictEqual(['a', 'b', 'c'].map(n => card.got.get(n)), [{ answer: 'cancelled' }, { answer: 'cancelled' }, { answer: 'cancelled' }]);
			assert.deepStrictEqual(card.shown, ['a', 'other run']);
			await card.answer('other run', 'once');
			await card.done();
		});

		test('nothing is asked after it', async () => {
			cts.cancel();
			card.ask('a', risk('a'), cts.token);
			card.ask('b', risk('b'), CancellationToken.Cancelled);
			await card.done();
			assert.deepStrictEqual([card.shown, card.got.get('a'), card.got.get('b')], [[], { answer: 'cancelled' }, { answer: 'cancelled' }]);
		});
	});

	test('a question that cannot be shown fails for its call only', async () => {
		card.ask('a', folder('/x/a', '/x'));
		card.ask('b', folder('/x/b', '/x'));
		const thrown = card.queue.ask(risk('c'), None, () => { throw new Error('no card'); });
		card.ask('d', risk('d'));
		await settled();
		await card.fail('a');
		assert.strictEqual(card.got.get('a'), 'Error: broke');
		assert.strictEqual(card.onCard, 'b');
		await Promise.all([assert.rejects(thrown, /no card/), card.answer('b', 'once')]);
		assert.strictEqual(card.onCard, 'd');
		await card.answer('d', 'once');
		await card.done();
	});

	suite('requests that end by themselves', () => {
		test('the 10 s card is not held up by a question nobody answers', async () => {
			card.ask('push', risk('git push'));
			card.ask('ls', wait('ls -R', 10));
			card.ask('find', wait('find .', 60_000));
			await timeout(40);
			assert.deepStrictEqual([...card.got], [['ls', { answer: 'once' }]]);
			await card.answer('push', 'once');
			assert.strictEqual(card.onCard, 'find');
			await card.answer('find', 'once');
			await card.done();
			assert.deepStrictEqual(card.shown, ['push', 'find']);
		});

		test('once it is shown, its own countdown counts', async () => {
			card.ask('a', risk('a'));
			card.ask('ls', wait('ls -R', 20));
			await settled();
			await card.answer('a', 'once');
			await timeout(50);
			assert.deepStrictEqual([card.onCard, card.got.has('ls')], ['ls', false]);
			await card.answer('ls', { answer: 'once', marks: ['e1'] });
			await card.done();
			assert.deepStrictEqual(card.got.get('ls'), { answer: 'once', marks: ['e1'] });
		});

		test('a protected location waits until the user has seen it, but not when the setting is not to ask', async () => {
			card.ask('push', risk('git push'));
			card.ask('seen', locked('/p/.env', 10));
			card.ask('not asked', locked('/p/key.pem', 0));
			await timeout(40);
			assert.deepStrictEqual([...card.got], [['not asked', { answer: 'timeout', waitedSec: 0 }]]);
			await card.answer('push', 'once');
			assert.strictEqual(card.onCard, 'seen');
			await card.answer('seen', '15m');
			await card.done();
		});
	});
});
