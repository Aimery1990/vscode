/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ITicketGetResult, ITicketRunResult, ITicketRunOptions, ITicketWorkflowRuntimeService } from '../../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { IWorkspacesExplorerService } from '../../../../workspacesExplorer/common/workspacesExplorer.js';
import { aiAgentLiveRuns } from '../../../browser/aiAgentLiveRuns.js';
import { AiAgentRunLogWriter } from '../../../browser/aiAgentRunLogWriter.js';
import { JobEditorInput, JobEditorInputSerializer, JobWindow, replyTo } from '../../../browser/orchestration/jobEditor.js';
import { IJobPlaceNow, JobPanel, JobPanelState, shownPathOf } from '../../../browser/orchestration/jobPanel.js';
import { IAiAgentChange } from '../../../common/aiAgentChanges.js';
import { failedAiAgentRunRecord } from '../../../common/aiAgentConfig.js';
import { runInProgressPath } from '../../../common/aiAgentRunInProgress.js';
import { RUN_LOG_FOLDER } from '../../../common/aiAgentRunLog.js';
import { JobEvent, JobStore } from '../../../common/orchestration/jobModel.js';
import { bigJob, PlayedJob, secondRound, smallJob } from '../../common/orchestration/jobSamples.js';

/* AI-07: where the job on the screen comes from: the run, its log, or nowhere; the tab with it; an answer to a run that is over. */
suite('Agent engine: the job of a run on the screen', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const LOG = 'agent_1.20261225-090000';
	let tickets = 0;

	/** A new ticket (the jobs read last are kept by their path). */
	function ticket() {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const folder = URI.file(`/ws/job-panel/T-${++tickets}`);
		return { files, folder, write: (job: PlayedJob, log = LOG) => files.writeFile(URI.joinPath(folder, ...RUN_LOG_FOLDER, `${log}.log.jsonl`), VSBuffer.fromString(job.text())) };
	}

	function panel(files: FileService | undefined) {
		const drawn: JobPanelState[] = [];
		let now: IJobPlaceNow;
		const p = store.add(new JobPanel({ place: 'card', files, copy: () => { }, read: () => drawn.push(p.draw(now)) }));
		const texts = (selector: string) => Array.from(p.element.querySelectorAll(selector)).map(el => el.textContent);
		return { p, drawn, texts, draw: (next: IJobPlaceNow) => { now = next; return p.draw(next); } };
	}
	const play = (job: PlayedJob) => store.add(job);
	const tick = () => timeout(20);

	test('a run that goes on and then ends is the same view with the same rows; the texts of its calls come from its log', async () => {
		const { files, folder } = ticket();
		const job = play(smallJob());
		const w = new AiAgentRunLogWriter('agent_1', async () => folder, false, files, new NullLogService(), undefined, { write: 60_000, readable: 60_000 });
		job.raws.forEach(raw => w.add(raw));
		const { p, draw, texts, drawn } = panel(files);
		const live = { store: job.store, folder, logs: 'agent_1' };
		assert.strictEqual(draw({ running: true, ...live }), 'shown');
		p.revealCall(2);
		await tick();
		const row = p.element.querySelector('.job-target');
		assert.deepStrictEqual([texts('.job-target pre'), await p.logName()], [['Arguments: {"path":"web/footer.js","old_text":"a","new_text":"b"}\nResult:\n{"success":true}'], w.file]);
		assert.deepStrictEqual([draw({ running: false, ref: { id: 'job-1', log: w.file }, folder }), drawn, texts('.job-state'), p.element.contains(row), p.job], ['shown', [], ['Done'], true, 'job-1']);
		await w.end();
	});

	test('a run from before is read from its log: until then nothing is shown, and the next page has it at once', async () => {
		const { files, folder, write } = ticket();
		await write(play(bigJob()));
		const now: IJobPlaceNow = { running: false, ref: { id: 'job-1', log: LOG }, folder, at: '2026-12-25T09:10:00Z' };
		const first = panel(files);
		assert.deepStrictEqual([first.draw(now), first.draw(now), first.p.job], ['reading', 'reading', undefined]);
		await tick();
		assert.deepStrictEqual([first.drawn, first.texts('.job-state, .job-kind')], [['shown'], ['Goal not reached', 'Tasks4 of 7 tasks done, 1 conditionally, 2 waiting, 1 not needed1 requirement partly met1 requirement not met']]);
		assert.strictEqual(panel(files).draw(now), 'shown');
	});

	test('the next round of the same job is read anew', async () => {
		const { files, folder, write } = ticket();
		const one = play(bigJob());
		await write(one);
		const ref = { id: 'job-1', log: LOG };
		const v = panel(files);
		v.draw({ running: false, ref, folder, at: 'one' });
		await tick();
		await files.writeFile(URI.joinPath(folder, ...RUN_LOG_FOLDER, `${LOG}.log.jsonl`), VSBuffer.fromString(one.text() + play(secondRound(one)).text()));
		assert.strictEqual(v.draw({ running: false, ref, folder, at: 'two' }), 'reading');
		await tick();
		assert.deepStrictEqual([v.drawn, v.texts('.job-state')], [['shown', 'shown'], ['Done conditionally']]);
	});

	test('the log is gone, was never there, or cannot be read here', async () => {
		const { files, folder } = ticket();
		const v = panel(files);
		assert.strictEqual(v.draw({ running: false, ref: { id: 'job-1', log: LOG }, folder }), 'reading');
		await tick();
		assert.deepStrictEqual([v.drawn, v.draw({ running: false, ref: { id: 'job-1', log: LOG }, folder }), v.draw({ running: false, ref: { id: 'job-1' }, folder }), panel(undefined).draw({ running: false, ref: { id: 'job-1', log: LOG }, folder })], [['gone'], 'gone', 'gone', 'gone']);
	});

	test('a changed file has the name it has in the folder of the agent', () => {
		const change = (title: string, target: string): IAiAgentChange => ({ kind: 'file_changed', id: target, title, open: 'file', target, tool: 't' });
		const changes = [change('src/a.ts', '/work/shop/src/a.ts')];
		assert.deepStrictEqual(['/work/shop/src/a.ts', '/work/shop/b.ts', '/other/c.ts'].map(p => shownPathOf(p, changes)), ['src/a.ts', 'b.ts', '/other/c.ts']);
	});

	test('the tab is there again after a restart, and one job has one tab', () => {
		const tab = { id: 'job-1', folder: URI.file('/ws/T-1'), log: LOG, title: 'SHOP-0012 Builder', card: 'agent_1' };
		const input = store.add(new JobEditorInput(tab));
		const serializer = new JobEditorInputSerializer();
		const again = store.add(serializer.deserialize(undefined!, serializer.serialize(input)!)!);
		assert.deepStrictEqual([{ ...again.tab, folder: again.tab.folder.toString() }, again.getName(), again.matches(input), store.add(new JobEditorInput({ ...tab, id: 'job-2' })).matches(input)],
			[{ ...tab, folder: 'file:///ws/T-1' }, 'SHOP-0012 Builder', true, false]);
		assert.deepStrictEqual(['', '{}', '{"id":1,"folder":"file:///x","title":"t"}'].map(raw => serializer.deserialize(undefined!, raw)), [undefined, undefined, undefined]);
	});

	test('an answer to a run that goes on is in its job; when the run has ended meanwhile it is not lost in it', async () => {
		const key = aiAgentLiveRuns.cardKey('/ws/SHOP-0012', 'live');
		const live = aiAgentLiveRuns.start(key, 0, store.add(new CancellationTokenSource()));
		const job = play(bigJob());
		live.job = store.add(new JobStore('job-1', 'r', job.events.filter(ev => ev.e !== 'end')));
		await replyTo(live)({ id: 'Q2' }, 'The one in the south');
		aiAgentLiveRuns.finish(key, failedAiAgentRunRecord('x'));
		assert.deepStrictEqual([await replyTo(live)({ id: 'Q2' }, 'The one in the north').catch(err => err.message), live.job.job.questions.map(q => q.answer)], ['The run has ended meanwhile.', [undefined, 'The one in the south']]);
	});

	suite('an answer to a run that is over', () => {
		const folder = URI.file('/ws/SHOP-0012');
		const events = () => play(bigJob()).events;

		/** `begin`: the run as the ticket runtime starts it. `saved`: the job of the progress that is saved for the card; `cutOff`: of a run after it that was cut off. */
		function answer(card: string, begin: (options: ITicketRunOptions) => Promise<string | undefined>, saved = 'job-1', cutOff?: string) {
			const services = store.add(new TestInstantiationService());
			const asked: ITicketRunOptions[] = [];
			services.stub(IWorkspacesExplorerService, { findWorkspaceRootUri: async () => URI.file('/ws') });
			const { files } = ticket();
			const at = '2026-12-25T10:00:00.000Z';
			const progressOf = (id: string) => ({ version: 1, rounds: 1, text: 'x', totals: { steps: 1, toolCalls: 1, input: 1, output: 1, cached: 0, durationMs: 1 }, savedAt: at, job: { id, log: LOG } });
			const written = cutOff && files.writeFile(URI.joinPath(folder, ...runInProgressPath(card)), VSBuffer.fromString(JSON.stringify({ version: 1, startedAt: at, savedAt: at, steps: 3, toolCalls: 2, whatWasDone: '', progress: progressOf(cutOff) })));
			services.stub(ITicketWorkflowRuntimeService, {
				getTicket: async () => ({ success: true, customMetadata: { Notes: 'x', Builder: JSON.stringify({ ...failedAiAgentRunRecord('x'), progress: progressOf(saved) }) } }) as unknown as ITicketGetResult,
				runTicket: async options => {
					asked.push(options);
					const error = await begin(options);
					return { success: error === undefined, error, stepResults: [], ticketId: 'SHOP-0012', durationMs: 1 } as unknown as ITicketRunResult;
				}
			});
			const jobs = store.add(new JobWindow(files, undefined!, services));
			return { asked, given: Promise.resolve(written).then(() => jobs.goOn({ folder, card, job: 'job-1' }, 'Q2', 'The one in the south')).then(() => 'given', err => err.message) };
		}
		/** What runAiAgentCard does up to the point where the tasks are taken up again. */
		function round(key: string, id: string, before: readonly JobEvent[]): JobStore {
			const live = aiAgentLiveRuns.start(key, 0, store.add(new CancellationTokenSource()));
			const job = live.job = store.add(new JobStore(id, 'r', before));
			store.add(job.onDidAdd(() => aiAgentLiveRuns.changed(key)));
			job.add({ e: 'start', id, round: 2, request: 'r' });
			return job;
		}

		test('it starts Continue, and is in the job before the tasks are taken up again', async () => {
			const key = aiAgentLiveRuns.cardKey(folder.fsPath, 'agent_1');
			// (the run before, as it ended)
			round(key, 'job-1', events());
			aiAgentLiveRuns.finish(key, failedAiAgentRunRecord('x'));
			let seen: unknown;
			const { asked, given } = answer('agent_1', async () => {
				// (the run before is there until then)
				aiAgentLiveRuns.changed(key);
				await timeout(0);
				const job = round(key, 'job-1', events());
				seen = [job.job.questions.map(q => q.answer), job.events.slice(-2).map(ev => ev.e), aiAgentLiveRuns.isStarting(key)];
				aiAgentLiveRuns.finish(key, failedAiAgentRunRecord('x'));
				return undefined;
			});
			assert.deepStrictEqual([await given, seen], ['given', [[undefined, 'The one in the south'], ['start', 'reply'], false]]);
			assert.deepStrictEqual(asked.map(o => ({ ...o, workspaceUri: o.workspaceUri.toString() })), [{ workspaceUri: 'file:///ws', ticketIdOrPath: 'file:///ws/SHOP-0012', onlyFieldId: 'agent_1', runBy: 'User', aiAgentContinue: true }]);
		});

		test('a run that was cut off: its job is in the progress saved while it ran', async () => {
			const key = aiAgentLiveRuns.cardKey(folder.fsPath, 'e');
			const { given } = answer('e', async () => { round(key, 'job-1', events()); aiAgentLiveRuns.finish(key, failedAiAgentRunRecord('x')); return undefined; }, 'job-0', 'job-1');
			assert.strictEqual(await given, 'given');
		});

		test('when it cannot be given the reason is said', async () => {
			const key = (card: string) => aiAgentLiveRuns.cardKey(folder.fsPath, card);
			const other = answer('b', async () => { round(key('b'), 'job-9', []); aiAgentLiveRuns.finish(key('b'), failedAiAgentRunRecord('x')); return undefined; });
			const fails = answer('c', async () => 'The model key is not valid.');
			const again = answer('c', async () => undefined);
			const older = answer('d', async () => undefined, 'job-2');
			assert.deepStrictEqual([await other.given, await again.given, await fails.given, await older.given, older.asked], [
				'The goal of the card was changed after the question was asked, so the work begins anew and does not know the question.', 'The card is running already.', 'The model key is not valid.',
				'The card has no saved progress of this work any more: it was run anew, or its result was removed.', []
			]);
			assert.deepStrictEqual([aiAgentLiveRuns.startOf(key('c'))?.error, aiAgentLiveRuns.isStarting(key('c')), again.asked], ['The model key is not valid.', false, []]);
		});
	});
});
