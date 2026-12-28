/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { Args, command, Computer, edit, read, write } from './orchestration/cardOnComputer.js';

/** AI-07: a file is not replaced as a conversation knew it before somebody else changed it (browser/knownFiles.ts). */
suite('AI-07 a whole file is only replaced by who has read it as it is now', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());

	const ALL = ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'];
	const REMOVE = 'anyagent_delete_file';

	/** The files, and a conversation with the file tools: "ok", or why the call was not run (the only reason there is here). */
	async function begin(files: Readonly<Record<string, string>>) {
		const on = store.add(new Computer());
		await on.begin(files);
		const agent = (more: Partial<ICodingToolContext> = {}) => async ([tool, args]: [string, Args]): Promise<string> => {
			const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ALL, commandsConsent: true, commandRunId: 'run-1', reader: 'T1/1', watchedFiles: [], who: 'this AI Agent', whereToAdd: 'the card', ...more };
			const r = await on.coding.run(tool, args, ctx, CancellationToken.None);
			const { error } = JSON.parse(r.text);
			assert.deepStrictEqual([r.isError, r.notRun], error ? [true, { by: 'read_first' }] : [false, undefined], r.text);
			return error ?? 'ok';
		};
		return { on, agent, call: agent() };
	}
	const CHANGED = 'Not written: "a.md" is not as you last read or wrote it. Somebody else, another program or one of your own commands changed it. Read all of it again and keep what was changed, then write it. To change only a part use anyagent_edit_file.';
	const NOT_READ = 'Not written: "a.md" exists and you have not read it with anyagent_read_file. Read all of it first, so that nothing in it is lost, then write it. To change only a part use anyagent_edit_file.';

	test('the user saves the file after the AI read it, or after the AI wrote it: it is read again first', async () => {
		const { on, call } = await begin({ 'a.md': 'one' });
		assert.strictEqual(await call(read('a.md')), 'ok');
		await on.put('a.md', 'one, and the words of the user');
		assert.deepStrictEqual([await call(write('a.md', 'two')), await call(write('/p/a.md', 'two')), await on.text('a.md')], [CHANGED, CHANGED.replace('a.md', '/p/a.md'), 'one, and the words of the user']);
		assert.deepStrictEqual([await call(read('a.md')), await call(write('a.md', 'two')), await call(write('a.md', 'three'))], ['ok', 'ok', 'ok'], 'read again, and its own text needs no reading');
		await on.put('a.md', 'of the user');
		assert.deepStrictEqual([await call(write('a.md', 'four')), await on.text('a.md')], [CHANGED, 'of the user']);
	});

	test('what the user changed is not deleted unseen either', async () => {
		const { on, call } = await begin({ 'a.md': 'one', 'b.md': 'never read' });
		await call(read('a.md'));
		await on.put('a.md', 'of the user');
		assert.strictEqual(await call([REMOVE, { path: 'a.md' }]), 'Not deleted: "a.md" is not as you last read or wrote it. Somebody else, another program or one of your own commands changed it. Read it again, and delete it only when nothing of that change is needed.');
		assert.deepStrictEqual([await call(read('a.md')), await call([REMOVE, { path: 'a.md' }]), await call([REMOVE, { path: 'b.md' }]), await on.names()], ['ok', 'ok', 'ok', []], 'the user may want many files deleted: they are not read for it');
	});

	test('another card, another chat, another task or an earlier conversation changed it', async () => {
		const { on, agent, call } = await begin({ 'a.md': 'one' });
		const others = [{ commandRunId: 'run-2' }, { commandRunId: undefined, chatId: 'chat-1' }, { commandRunId: undefined, chatId: 'chat-2' }, { reader: 'T2/1' }, { reader: 'T1/2' }].map(agent);
		assert.strictEqual(await call(read('a.md')), 'ok');
		for (const [i, other] of others.entries()) {
			assert.deepStrictEqual([await other(write('a.md', 'no')), await other(read('a.md')), await other(write('a.md', `text ${i}`)), await call(write('a.md', 'no')), await call(read('a.md'))], [NOT_READ, 'ok', 'ok', CHANGED, 'ok']);
		}
		assert.strictEqual(await on.text('a.md'), 'text 4');
	});

	test('one of its own commands changed or deleted it: nobody else is blamed', async () => {
		const { on, call } = await begin({ 'a.md': 'one', 'b.md': 'one' });
		await call(read('a.md'));
		await call(read('b.md'));
		assert.strictEqual(await call(command('put a.md formatted && erase b.md')), 'ok');
		assert.deepStrictEqual([await call(write('a.md', 'two')), await call(read('a.md')), await call(write('a.md', 'two'))], [CHANGED, 'ok', 'ok']);
		assert.deepStrictEqual([await call(write('b.md', 'new')), await on.text('b.md')], ['ok', 'new'], 'it knows that it deleted this one');
	});

	test('somebody deleted it: that is said once, then the AI may make it anew', async () => {
		const { on, call } = await begin({ 'a.md': 'one', 'b.md': 'one', 'c.md': 'one' });
		for (const name of ['a.md', 'b.md', 'c.md']) {
			await call(read(name));
			await on.files.del(URI.file(`/p/${name}`));
		}
		const GONE = 'Not written: "a.md" was deleted or moved since you last read or wrote it. Is it still needed? Then send this call again: it makes the file anew.';
		assert.deepStrictEqual([await call(write('a.md', 'two')), await on.text('a.md'), await call(write('a.md', 'two')), await on.text('a.md')], [GONE, undefined, 'ok', 'two']);
		await assert.rejects(call(read('b.md')), /does not exist/);
		assert.strictEqual(await call(write('b.md', 'two')), 'ok', 'reading told it already');
		assert.strictEqual((await call(write('c.md', 'two'))).slice(0, 36), GONE.replace('a.md', 'c.md').slice(0, 36));
		await on.put('c.md', 'somebody made it anew');
		assert.deepStrictEqual([await call(write('c.md', 'two')), await on.text('c.md')], [CHANGED.replace('a.md', 'c.md'), 'somebody made it anew']);
	});

	test('it never read the file: read first; where nothing can be lost, or it cannot read, it writes', async () => {
		const { on, agent, call } = await begin({ 'a.md': 'one', 'empty.md': '', 'same.md': 'two', '.env': 'KEY=1' });
		assert.deepStrictEqual([await call(write('a.md', 'two')), await on.text('a.md')], [NOT_READ, 'one']);
		assert.deepStrictEqual([await call(write('new.md', 'two')), await call(write('empty.md', 'two')), await call(write('same.md', 'two'))], ['ok', 'ok', 'ok']);
		assert.deepStrictEqual([await agent({ approvedProtected: ['builtin:env:change'] })(write('.env', 'KEY=2')), await on.text('.env')], ['ok', 'KEY=2'], 'the user allowed this very call: the AI does not have to read secrets for it');
		assert.strictEqual(await agent({ permissions: ['files.create', 'files.change'] })(write('a.md', 'two')), 'ok', 'it may not read');
		await on.put('a.md', 'three');
		assert.strictEqual(await agent({ reader: undefined })(write('a.md', 'four')), 'ok', 'a call of the program itself');
	});

	test('it is asked to read before the user is asked for a permission', async () => {
		const { agent } = await begin({ 'a.md': 'one' });
		const mayRead = agent({ permissions: ['files.read'] });
		assert.deepStrictEqual([await mayRead(write('a.md', 'two')), await mayRead(read('a.md'))], [NOT_READ, 'ok']);
		await assert.rejects(mayRead(write('a.md', 'two')), /Change files/);
	});

	test('it read only a part: the rest would be lost; after a change all of it counts anew', async () => {
		const lines = (n: number, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join('\n');
		const { on, call } = await begin({ 'a.md': lines(100) });
		const part = (start_line: number, end_line: number): [string, Args] => ['anyagent_read_file', { path: 'a.md', start_line, end_line }];
		const unread = (what: string) => `Not written: you have not read lines ${what} of "a.md", and they would be lost. Read them too, then write the file. To change only a part use anyagent_edit_file.`;
		await call(part(11, 40));
		assert.strictEqual(await call(write('a.md', 'short')), unread('1-10, 41-100'));
		await call(part(1, 10));
		await call(part(30, 99));
		assert.strictEqual(await call(write('a.md', 'short')), unread('100'));
		// its own change of a part: what is above is known as before, the lines below have moved
		assert.strictEqual(await call(edit('a.md', 'line 50\n', 'line 50\nmore\n')), 'ok');
		assert.strictEqual(await call(write('a.md', 'short')), unread('51-101'));
		await call(part(51, 101));
		assert.strictEqual(await call(edit('a.md', 'line 60', 'line sixty')), 'ok');
		await on.put('a.md', `${lines(100)}\nof the user`);
		await call(part(1, 50));
		assert.strictEqual(await call(write('a.md', 'short')), unread('51-101'), 'what the user wrote may be in any line');
		await call(part(51, 101));
		assert.deepStrictEqual([await call(write('a.md', 'short')), await on.text('a.md')], ['ok', 'short']);
	});

	test('a file it was just asked to read is not deleted and made anew instead', async () => {
		const { on, agent, call } = await begin({ 'a.md': 'one', 'b.md': 'one\ntwo', 'c.md': 'one' });
		const remove = (path: string): [string, Args] => [REMOVE, { path }];
		const NOT_ALL = 'Not deleted: you have not read all of "a.md" yet. Read it first, and delete it only when nothing in it is needed.';
		assert.deepStrictEqual([await call(write('a.md', 'two')), await call(remove('a.md')), await call(remove('a.md')), await on.text('a.md')], [NOT_READ, NOT_ALL, NOT_ALL, 'one']);
		assert.deepStrictEqual([await call(read('a.md')), await call(remove('a.md')), await call(write('a.md', 'two'))], ['ok', 'ok', 'ok']);
		await call(['anyagent_read_file', { path: 'b.md', start_line: 1, end_line: 1 }]);
		assert.match(await call(write('b.md', 'short')), /you have not read lines 2 /);
		assert.strictEqual(await call(remove('b.md')), NOT_ALL.replace('a.md', 'b.md'));
		await on.put('b.md', 'three');
		assert.match(await call(remove('b.md')), /is not as you last read/);
		assert.deepStrictEqual([await call(read('b.md')), await call(remove('b.md'))], ['ok', 'ok']);
		// another conversation was not asked anything
		await call(write('c.md', 'two'));
		assert.strictEqual(await agent({ reader: 'T2/1' })(remove('c.md')), 'ok');
	});

	test('the end of a very long line is not shown: that is said once, and it knows what it does when it writes all the same', async () => {
		const long = `{"a":"${'x '.repeat(9000)}"}`;
		const { on, call } = await begin({ 'a.md': long });
		const CUT = 'Not written: "a.md" has a very long line, and you saw only its start ("[line cut: ...]"). The rest of it would be lost. To change only a part use anyagent_edit_file. If nothing of the rest is needed, send this call again.';
		await call(read('a.md'));
		await on.put('a.md', `${long.slice(0, -1)},"of_the_user":1}`);
		assert.deepStrictEqual([await call(write('a.md', '{}')), await call(read('a.md')), await call(write('a.md', '{}')), await on.text('a.md')], [CHANGED, 'ok', CUT, `${long.slice(0, -1)},"of_the_user":1}`]);
		assert.strictEqual(await call(edit('a.md', '{"a":"x', '{"a":"y')), 'ok');
		assert.deepStrictEqual([await call(write('a.md', '{}')), await call(read('a.md')), await call(write('a.md', '{}')), await on.text('a.md')], [CUT, 'ok', 'ok', '{}'], 'its own change of a part shows nothing more of it');
		// it reads the other lines after that one
		await on.put('b.md', `${long}\nsecond`);
		for (const start_line of [1, 2]) {
			await call(['anyagent_read_file', { path: 'b.md', start_line }]);
		}
		assert.strictEqual(await call(write('b.md', '{}')), CUT.replace('a.md', 'b.md'));
	});

	test('it cannot read the file somebody changed: it is told so, and there is a way on', async () => {
		const { on, agent } = await begin({ '.env': 'KEY=1' });
		const CANNOT = ' If you cannot read it and nothing of that change is needed, send this call again.';
		const blind = agent({ permissions: ['files.create', 'files.change', 'files.delete'] });
		assert.strictEqual(await blind(write('a.md', 'one')), 'ok');
		await on.put('a.md', 'of the user');
		assert.deepStrictEqual([await blind(write('a.md', 'two')), await on.text('a.md'), await blind(write('a.md', 'two')), await on.text('a.md')], [CHANGED + CANNOT, 'of the user', 'ok', 'two']);
		await on.put('a.md', 'of the user');
		await blind(write('a.md', 'three'));
		await on.put('a.md', 'of the user, and more');
		assert.deepStrictEqual([await blind(write('a.md', 'three')), await on.text('a.md')], [CHANGED + CANNOT, 'of the user, and more'], 'a newer change is told of too');
		assert.match(await blind([REMOVE, { path: 'a.md' }]), /^ok$/, 'told already');
		// a file with secrets: the user filled in the key, and allows the next write
		const allowed = agent({ approvedProtected: ['builtin:env:change'] });
		assert.strictEqual(await allowed(write('.env', 'KEY=')), 'ok');
		await on.put('.env', 'KEY=of-the-user');
		assert.deepStrictEqual([await allowed(write('.env', 'KEY=\nB=1')), await on.text('.env'), await allowed(write('.env', 'KEY=\nB=1')), await on.text('.env')], [(CHANGED + CANNOT).replace('a.md', '.env'), 'KEY=of-the-user', 'ok', 'KEY=\nB=1']);
	});

	test('it changes a part of a file somebody else changed: that is no reading of the rest', async () => {
		const { on, call } = await begin({ 'a.md': 'one\ntwo\nthree' });
		await call(read('a.md'));
		await on.put('a.md', 'one\ntwo\nthree\nof the user');
		assert.deepStrictEqual([await call(edit('a.md', 'one', 'ONE')), await on.text('a.md')], ['ok', 'ONE\ntwo\nthree\nof the user']);
		assert.deepStrictEqual([await call(write('a.md', 'ONE\ntwo\nthree\nfour')), await on.text('a.md')], [CHANGED, 'ONE\ntwo\nthree\nof the user']);
	});

	test('a file that cannot be read as text: looking at it is enough, and a change is still seen', async () => {
		const { on, call } = await begin({});
		const put = (n: number) => on.files.writeFile(URI.file('/p/a.md'), VSBuffer.wrap(new Uint8Array([0, 1, 2, 0, n])));
		await put(1);
		assert.strictEqual(await call(write('a.md', 'text')), NOT_READ);
		await assert.rejects(call(read('a.md')), /binary file/);
		await put(2);
		assert.strictEqual(await call(write('a.md', 'text')), CHANGED);
		await assert.rejects(call(read('a.md')), /binary file/);
		assert.deepStrictEqual([await call(write('a.md', 'text')), await on.text('a.md')], ['ok', 'text']);
	});

	test('AnyAgent puts the file back to what the AI knew: it goes on; with words of the user in it, it reads them first', async () => {
		const { on } = await begin({ 'a.md': 'one', 'b.md': 'one' });
		const base: ICodingToolContext = { allowedFolders: ['/p'], permissions: ALL, commandsConsent: true, commandRunId: 'run-1', reader: 'T1/1', watchedFiles: [], who: 'this AI Agent', whereToAdd: 'the card' };
		const points = await on.coding.restorePoints('card', undefined, () => base);
		const job = points.forJob(() => { });
		const call = async ([tool, args]: [string, Args]) => {
			const kept = points.begin('T1');
			const r = await on.coding.run(tool, args, { ...base, restore: kept }, CancellationToken.None);
			await kept.after([...(r.file ? [r.file] : []), ...(r.commandFiles ?? [])]);
			return JSON.parse(r.text).error ?? 'ok';
		};
		assert.deepStrictEqual([await call(read('a.md')), await call(read('b.md')), await call(write('b.md', 'two')), await call(write('new.md', 'two'))], ['ok', 'ok', 'ok', 'ok']);
		const point = (await job.keep('before the work'))!;
		assert.deepStrictEqual([await call(write('a.md', 'two')), await call(write('b.md', 'three')), await call(write('new2.md', 'two'))], ['ok', 'ok', 'ok']);
		assert.strictEqual(await job.putBack(point, ['/p/a.md', '/p/b.md', '/p/new2.md'], true), undefined);
		assert.deepStrictEqual([await on.text('a.md'), await on.text('b.md'), await on.text('new2.md')], ['one', 'two', undefined]);
		assert.deepStrictEqual([await call(write('a.md', 'three')), await call(write('b.md', 'four')), await call(write('new2.md', 'three'))], ['ok', 'ok', 'ok']);
		// the user saves it, a test changes it, and AnyAgent puts it back to the text of the user
		await on.put('a.md', 'of the user');
		const before = (await job.keep('before the test', true))!;
		const kept = points.begin('T1');
		const test = await on.coding.run(...command('put a.md no'), { ...base, watchedFiles: ['/p/a.md'], restore: kept }, CancellationToken.None);
		await kept.after(test.commandFiles ?? []);
		assert.deepStrictEqual([await on.text('a.md'), await job.putBack(before, ['/p/a.md'], true), await on.text('a.md')], ['no', undefined, 'of the user']);
		assert.deepStrictEqual([await call(write('a.md', 'four')), await on.text('a.md')], [CHANGED, 'of the user']);
	});
});
