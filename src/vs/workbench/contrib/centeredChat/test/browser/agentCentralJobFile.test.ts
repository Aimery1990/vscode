/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileWriteOptions } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ISavedJob, savedJobOfFile } from '../../../aiAgent/browser/orchestration/savedJob.js';
import { IAgentPermissionsService } from '../../../aiAgent/browser/agentPermissionsService.js';
import { RunLogProtection } from '../../../aiAgent/browser/runLogProtection.js';
import { IAgentToolCall } from '../../../aiAgent/common/agentLoop.js';
import { pathFlavor } from '../../../aiAgent/common/agentProtection.js';
import { JobEventInput, JobStore } from '../../../aiAgent/common/orchestration/jobModel.js';
import { PROTECTED_NOT_RECORDED } from '../../../aiAgent/common/protectedRecord.js';
import { smallJob } from '../../../aiAgent/test/common/orchestration/jobSamples.js';
import { CentralJobFile, centralJobFile } from '../../browser/agentCentralJobFile.js';
import { SavedJobView } from '../../browser/agentCentralJobView.js';

/* AI-07: the job of an answer on the disk, and how a saved answer shows it. */
suite('AI-07 the file of an answer\'s job', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class Disk extends InMemoryFileSystemProvider {
		readonly written: string[] = [];
		full = false;
		override async writeFile(resource: URI, content: Uint8Array, opts: IFileWriteOptions): Promise<void> {
			if (this.full) {
				throw new Error('No space left on device');
			}
			this.written.push(VSBuffer.wrap(content).toString());
			return super.writeFile(resource, content, opts);
		}
	}

	let answers = 0;
	/** `folder`: a location the user protected. */
	function open(withRules = false, folder?: string) {
		const files = disposables.add(new FileService(new NullLogService()));
		// (the real rules for protected locations; ".env" is one of the built-in ones)
		const permissions = { flavor: () => pathFlavor('linux', '/home/u'), grants: () => [], entries: () => folder ? [folder] : [], lookup: async () => ({ entryCount: folder ? 1 : 0, isProtected: (path: string) => folder && path.startsWith(folder) ? { path: folder } : undefined, insideAll: () => folder ? [{ path: folder }] : [] }) } as unknown as IAgentPermissionsService;
		const protection = withRules ? new RunLogProtection({ permissions, fileService: files, context: () => ({ allowedFolders: ['/p'], permissions: [], who: '', whereToAdd: '' }), mayShowProtected: async () => true }) : new RunLogProtection();
		const disk = disposables.add(new Disk());
		disposables.add(files.registerProvider(Schemas.file, disk));
		const uri = centralJobFile(URI.file('/chats'), 'chat-1', `answer-${++answers}`)!;
		const chat = { there: true };
		const warned: string[] = [];
		const store = disposables.add(new JobStore('job1', 'Make it blue'));
		const make = () => new CentralJobFile(uri, files, protection, () => chat.there, t => warned.push(t), 60_000);
		const file = make();
		disposables.add(store.onDidAdd(ev => file.job(ev)));
		/** A call of the job: its action, its arguments and its result. */
		const call = (no: number, path: string, text: string) => {
			const c: IAgentToolCall = { id: `T1/call_${no}`, name: 'anyagent_read_file', args: { path } };
			const place = { role: 'executor' as const, task: 'T1', step: 'T1/S1', attempt: 1, no };
			store.add({ e: 'action', on: 'T1/S1', n: 1, no, tool: c.name, target: path, state: 'running' });
			file.event({ kind: 'tool_call', step: no, call: c }, place);
			store.add({ e: 'action', on: 'T1/S1', n: 1, no, tool: c.name, target: path, state: 'ok', ms: 3 });
			file.event({ kind: 'tool_result', step: no, call: c, outcome: { text }, durationMs: 3 }, place);
		};
		const begin: JobEventInput[] = [
			{ e: 'start', id: 'job1', round: 1, request: 'Make it blue' },
			{ e: 'task', id: 'T1', title: 'Make it blue', serves: [], output: 'change', doneWhen: ['it is blue'], size: 'small', by: 'plan' },
			{ e: 'plan', task: 'T1', v: 1, by: 'program' },
			{ e: 'step', id: 'T1/S1', title: 'Make it blue', expected: ['it is blue'] },
			{ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' }
		];
		begin.forEach(e => store.add(e));
		return { files, disk, uri, chat, warned, store, file, make, call, saved: () => savedJobOfFile(files, uri), text: async () => (await files.readFile(uri)).value.toString() };
	}

	test('it is beside the pictures of the chat; ids that are not ours give none', () => {
		const at = (chat: string, answer: string) => centralJobFile(URI.file('/chats'), chat, answer)?.path;
		assert.deepStrictEqual([at('chat-1', 'a_2-b'), at('../x', 'a'), at('chat-1', '../a'), at('chat-1', '')], ['/chats/chat-1/a_2-b.job.jsonl', undefined, undefined, undefined]);
	});

	test('it is written while the answer runs, only what is new each time, and read back as the same job with its calls', async () => {
		const b = open();
		b.call(1, 'a.css', 'color: red');
		await b.file.flush();
		assert.ok((await b.text()).includes('color: red'), 'before the end');
		b.call(2, 'b.css', 'color: green');
		b.store.add({ e: 'task_state', task: 'T1', state: 'completed' });
		b.store.add({ e: 'end', state: 'done' });
		assert.match(await b.file.callText(2) ?? '', /b\.css[\s\S]*color: green/);
		await b.file.end();
		b.call(3, 'c.css', 'after the end');
		await b.file.flush();
		assert.strictEqual(b.disk.written.join(''), await b.text(), 'appended, never written twice');
		assert.ok(!(await b.text()).includes('after the end'));
		const saved = await b.saved();
		assert.deepStrictEqual([saved!.job.tasks.map(t => [t.id, t.title, t.state]), saved!.job.end?.state], [[['T1', 'Make it blue', 'completed']], 'done']);
		assert.match(await saved!.callText(1) ?? '', /a\.css[\s\S]*color: red/);
	});

	test('the same answer tried again takes the place of the first try', async () => {
		const b = open();
		b.call(1, 'first.css', 'x');
		await b.file.end();
		const again = b.make();
		b.store.events.slice(0, 5).forEach(e => again.job(e));
		await again.end();
		assert.deepStrictEqual([(await b.text()).includes('first.css'), (await b.saved())!.job.tasks.length], [false, 1]);
	});

	test('a full disk: the answer goes on, what could not be written comes with the next write', async () => {
		const b = open();
		await b.file.flush();
		b.disk.full = true;
		b.call(1, 'a.css', 'color: red');
		await b.file.flush();
		assert.match(b.warned.join(), /^The job of an Agent Central answer could not be written: .*No space left on device/);
		b.disk.full = false;
		b.store.add({ e: 'task_state', task: 'T1', state: 'completed' });
		await b.file.end();
		assert.deepStrictEqual([(await b.saved())!.job.tasks[0].state, (await b.text()).split('color: red').length], ['completed', 2]);
	});

	test('a chat that was deleted while it answered gets no file again', async () => {
		const b = open();
		await b.file.flush();
		b.chat.there = false;
		b.call(1, 'a.css', 'color: red');
		await b.file.end();
		assert.strictEqual(await b.files.exists(b.uri), false);
		assert.ok(!b.disk.written.join('').includes('color: red'), 'not even for a moment');
		const never = open();
		never.chat.there = false;
		await never.file.end();
		assert.strictEqual(await never.files.exists(never.uri), false);
	});

	test('a call that touched something protected is left out, also what it was made on', async () => {
		const b = open(true);
		b.call(1, 'src/.env', 'TOKEN=the secret value');
		b.call(2, 'a.css', 'color: red');
		await b.file.end();
		const text = await b.text();
		assert.deepStrictEqual([text.includes('the secret value'), text.includes('.env'), text.includes('color: red'), text.includes(PROTECTED_NOT_RECORDED), text.includes('"T1/S1"')], [false, false, true, true, true]);
		const step = (await b.saved())!.job.tasks[0].steps[0];
		assert.deepStrictEqual(step.attempts[0].actions.map(a => [a.no, a.on]), [[1, PROTECTED_NOT_RECORDED], [2, 'a.css']]);
	});

	test('a protected folder with the name of a task takes nothing out of the job itself', async () => {
		const b = open(true, '/p/T1');
		b.call(1, 'T1/secret.txt', 'the secret value');
		b.call(2, 'a.css', 'color: red');
		await b.file.end();
		const step = (await b.saved())!.job.tasks[0].steps[0];
		assert.deepStrictEqual([step?.attempts[0].actions.map(a => [a.no, a.on]), (await b.text()).includes('secret.txt')], [[[1, PROTECTED_NOT_RECORDED], [2, 'a.css']], false]);
	});

	suite('in a saved answer', () => {
		let parent: HTMLElement;
		const copy = () => { };
		setup(() => mainWindow.document.body.appendChild(parent = mainWindow.document.createElement('div')));
		teardown(() => parent.remove());

		async function show(load: () => Promise<ISavedJob | undefined>) {
			const did = { gone: 0, grown: 0 };
			const view = new SavedJobView({ parent, load, host: { copy }, gone: () => did.gone++, grow: draw => { did.grown++; draw(); } });
			for (let i = 0; i < 100 && !did.grown; i++) {
				await timeout(10);
			}
			return { did, view };
		}
		const saved = (): ISavedJob => {
			const { store } = disposables.add(smallJob());
			return { job: store.job, events: store.events, protectedCalls: new Set(), callText: async () => undefined };
		};

		test('the job is read when the answer is near, and shown', async () => {
			let reads = 0;
			const { did, view } = await show(async () => { reads++; return saved(); });
			await timeout(100);
			assert.deepStrictEqual([did, reads, parent.textContent!.includes('The footer shows the year of today')], [{ gone: 0, grown: 1 }, 1, true]);
			view.dispose();
			assert.strictEqual(parent.textContent, '');
		});

		test('without its file, or when it cannot be read, the answer shows what it keeps itself and says why', async () => {
			for (const load of [async () => undefined, async () => { throw new Error('no'); }]) {
				const { did, view } = await show(load);
				assert.deepStrictEqual([did, parent.textContent], [{ gone: 1, grown: 1 }, 'The full record of the work on this answer is missing or damaged, so its details cannot be shown.']);
				view.dispose();
				parent.replaceChildren();
			}
		});

		test('an answer far away is not read; one that is gone meanwhile draws nothing', async () => {
			parent.style.marginTop = '20000px';
			let reads = 0;
			const far = new SavedJobView({ parent, load: async () => { reads++; return saved(); }, host: { copy }, gone: () => { }, grow: d => d() });
			await timeout(100);
			assert.strictEqual(reads, 0);
			far.dispose();
			parent.style.marginTop = '';
			let drawn = 0;
			const gone: SavedJobView = new SavedJobView({ parent, load: async () => { gone.dispose(); return saved(); }, host: { copy }, gone: () => drawn++, grow: () => drawn++ });
			await timeout(100);
			assert.strictEqual(drawn, 0);
		});
	});
});
