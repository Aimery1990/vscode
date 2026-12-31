/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { AiAgentRunHistory, readRunLogRounds } from '../../browser/aiAgentRunHistory.js';
import { AiAgentRunLogWriter } from '../../browser/aiAgentRunLogWriter.js';
import { IAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { IAiAgentRunInProgress } from '../../common/aiAgentRunInProgress.js';
import { buildRunList, IRunListEntry, IRunListFacts, IRunLogFacts, ISavedRun, runListWords, savedRunOfRecord, whatWasDoneOnly } from '../../common/aiAgentRunList.js';
import { IRunLogLine, parseRunLogLines, runLogFiles, runLogLineText, RUN_LOGS_KEPT, runLogsToRemove } from '../../common/aiAgentRunLog.js';
import { AiAgentRunRecorder, IRunLogStart } from '../../common/aiAgentRunRecorder.js';
import { RunLogRounds, scanRunLog } from '../../common/aiAgentRunRounds.js';

/* UI-211 (ANYAG-1057): every run of an AI Agent card is listed, with its rounds; also from logs of before this change. */
suite('UI-211 the runs of an AI Agent card', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const ticket = URI.file('/ws/T-0001');
	const runs = URI.joinPath(ticket, '.agents/ai_agent_runs');
	const T0 = Date.UTC(2026, 11, 24, 10, 0, 0);
	const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
	const MARKER = '[Protected content, not recorded.]';

	const memoryFiles = () => {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		return files;
	};
	const start: Omit<IRunLogStart, 'round'> = { card: 'Builder', ticket: 'T-0001', goal: 'g', model: 'm', provider: 'p', limits: {} };

	/** A round of `turns` steps of a minute each, from minute `from`. */
	async function round(files: IFileService, from: number, turns: number, o: { n?: number; reason?: string; crash?: boolean; earlier?: IRunLogStart['earlier']; onLast?: () => Promise<void> } = {}): Promise<void> {
		let now = T0 + from * 60_000;
		const n = o.n ?? 1;
		const w = new AiAgentRunLogWriter('agent_1', async () => ticket, n > 1, files, new NullLogService(), undefined, { write: 60_000, readable: 60_000 });
		const rec = new AiAgentRunRecorder(raw => w.add(raw), () => now);
		rec.start({ ...start, round: n, ...(o.earlier ? { earlier: o.earlier } : {}) });
		for (let i = 1; i <= turns; i++) {
			rec.event({ kind: 'step_start', step: i } as never);
			const call = { id: `c${i}`, name: 'anyagent_read_file', args: { path: `/p/r${n}_${i}.ts` } };
			rec.event({ kind: 'tool_call', step: i, call } as never);
			now += 60_000;
			rec.event({ kind: 'tool_result', step: i, call, outcome: { text: 'text' }, durationMs: 60_000 } as never);
		}
		await w.flush();
		await o.onLast?.();
		if (!o.crash) {
			rec.end({ reason: o.reason ?? 'done', reasonText: 'x', steps: turns, toolCalls: turns, durationMs: turns * 60_000, input: 1, output: 1, notices: [] });
		}
		await w.end();
		await timeout(10); // (its lock is let go)
	}
	const permissionsOf = (files: IFileService) => {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		return store.add(inst.createInstance(AgentPermissionsService));
	};
	const history = (files: IFileService, saved: { record?: IAiAgentRunRecord; interrupted?: IAiAgentRunInProgress } = {}, permissions: IAgentPermissionsService = permissionsOf(files), said: string[] = [], opened: URI[] = []) => new AiAgentRunHistory(
		{ folder: ticket, base: 'agent_1', card: 'Builder', ticket: 'T-0001', saved: () => saved }, files,
		{ openEditor: async (e: { resource: URI }) => { opened.push(e.resource); return undefined; } } as unknown as IEditorService,
		{ info: (m: string) => said.push(m), error: (m: string) => said.push(m) } as unknown as INotificationService,
		permissions);
	const short = (f: IRunListFacts & { label?: string }) => [f.label ?? 'Run', f.state ?? '-', f.steps ?? '-', f.ms === undefined ? '-' : Math.round(f.ms / 60_000), ...(f.short ? ['short'] : [])].join(' ');
	const shown = (list: readonly IRunListEntry[]) => list.map(r => [short(r), ...r.rounds.map(short)]);
	const record = (o: Partial<IAiAgentRunRecord>): IAiAgentRunRecord => ({ output: '', trace: [], usage: { input: 0, output: 0, total: 0 }, stopReason: 'done', notices: [], lastExecuted: at(0), steps: 1, toolCalls: 1, durationMs: 60_000, ...o });

	test('Run, Continue twice, Run: two runs, newest first, the rounds under theirs; each opens where it begins', async () => {
		const files = memoryFiles();
		await round(files, 0, 5, { reason: 'max_steps' });
		await round(files, 10, 2, { n: 2, reason: 'error', earlier: { rounds: 1, steps: 5, durationMs: 300_000, savedAt: at(5), text: 'SHORT TEXT' } });
		await round(files, 20, 3, { n: 3 });
		await round(files, 60, 1);
		const h = history(files);
		const list = await h.list();
		assert.deepStrictEqual(shown(list.runs), [
			['Run done 1 1'],
			['Run done 10 10', 'Round 3 done 3 3', 'Round 2 failed 2 2', 'Round 1 stopped 5 5']
		]);
		assert.deepStrictEqual([list.runs[1].started, list.runs[1].rounds[0].started], [at(0), at(20)]);
		const [last, middle, first] = list.runs[1].rounds;
		const whole = await h.text(list.runs[1].id);
		assert.strictEqual(whole.line, 1);
		assert.ok(!whole.text.includes('SHORT TEXT'), 'the log has the earlier round itself');
		const lineOf = async (id: string) => { const t = await h.text(id); return t.text.split('\n')[t.line - 1]; };
		assert.match(await lineOf(last.id), /Continued by the user \(round 3\)/);
		assert.match(await lineOf(middle.id), /Continued by the user \(round 2\)/);
		assert.strictEqual(await lineOf(first.id), '## Steps in time order');
		for (const wrong of ['../../secret', '/etc/passwd', `${list.runs[1].id}.log.jsonl`, '']) {
			await assert.rejects(h.text(wrong), /not in the list/);
		}
	});

	test('the list reads only the end of a finished log; an old one without the list of rounds is read once', async () => {
		const files = memoryFiles();
		await round(files, 0, 3, { reason: 'cancelled' });
		await round(files, 10, 2, { n: 2 });
		const file = (await files.resolve(runs)).children!.find(c => c.name.endsWith('.jsonl'))!.resource;
		const text = (await files.readFile(file)).value.toString();
		// as it was written before UI-211
		const old = parseRunLogLines(text).map(({ rounds: _r, earlier: _e, ...l }) => JSON.stringify(l)).join('\n') + '\n';
		const filler = `${JSON.stringify({ t: 'step', at: at(1), step: 1, turn: 1, call: 'x', result: 'y'.repeat(9000) })}\n`.repeat(400);
		const reads: number[] = [];
		const counting = new Proxy(files, { get: (t, k) => k === 'readFile' ? async (r: URI, o?: { length?: number }) => { reads.push(o?.length ?? Infinity); return t.readFile(r, o); } : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as Function).bind(t) : Reflect.get(t, k) }) as IFileService;
		const put = async (name: string, value: string) => { const r = URI.joinPath(runs, name); await files.writeFile(r, VSBuffer.fromString(value)); return { r, size: VSBuffer.fromString(value).byteLength }; };
		const cut = text.indexOf('\n') + 1;
		const fresh = await put('n.jsonl', text.slice(0, cut) + filler + text.slice(cut));
		const facts = (r: RunLogRounds) => r.rounds.map(x => [x.n, x.state, x.steps, x.ms]);
		const expected = [[1, 'stopped', 3, 180_000], [2, 'done', 2, 120_000]];
		assert.deepStrictEqual(facts(await readRunLogRounds(counting, fresh.r, fresh.size, 1)), expected);
		assert.deepStrictEqual(reads, [64 * 1024]);
		const cutOld = old.indexOf('\n') + 1;
		const before = await put('o.jsonl', old.slice(0, cutOld) + filler + old.slice(cutOld));
		assert.deepStrictEqual(facts(await readRunLogRounds(counting, before.r, before.size, 1)), expected);
		const count = reads.length;
		await readRunLogRounds(counting, before.r, before.size, 1);
		assert.strictEqual(reads.length, count, 'not read again');
		// it grew: only the new part
		const more = `${JSON.stringify({ t: 'continue', at: at(30), round: 3 })}\n{"t":"step","at":"${at(31)}","step":6,"turn":1,"call":"torn`;
		const grown = await put('o.jsonl', old.slice(0, cutOld) + filler + old.slice(cutOld) + more);
		assert.deepStrictEqual(facts(await readRunLogRounds(counting, grown.r, grown.size, 2)), [...expected, [3, undefined, undefined, undefined]]);
		assert.ok(reads.slice(count).every(n => n <= 64 * 1024), `${reads}`);
	});

	test('a running run, an interrupted one, and Continue after it', async () => {
		const files = memoryFiles();
		await round(files, 0, 2, { crash: true });
		assert.deepStrictEqual(shown((await history(files).list()).runs), [['Run interrupted 2 2']]);
		let running: string[][] = [];
		await round(files, 10, 1, { n: 2, onLast: async () => { running = shown((await history(files).list()).runs); } });
		assert.strictEqual(running[0][1].split(' ').slice(0, 4).join(' '), 'Round 2 running 1');
		assert.strictEqual(running[0][2], 'Round 1 interrupted 2 2');
		assert.deepStrictEqual(shown((await history(files).list()).runs), [['Run done 3 3', 'Round 2 done 1 1', 'Round 1 interrupted 2 2']]);
	});

	test('a run from before there were logs: its short record is listed and opens; Continue keeps it in the new log', async () => {
		const files = memoryFiles();
		const text = '=== WHAT WAS DONE IN ROUND 1 ===\n1. Read 2 files: a.ts; b.ts.';
		const stopped = record({ stopReason: 'max_steps', steps: 690, toolCalls: 690, durationMs: 60 * 60_000, lastExecuted: at(60), progress: { version: 1, rounds: 1, text, totals: { steps: 690, toolCalls: 690, durationMs: 60 * 60_000 }, savedAt: at(60) } as never });
		const h = history(files, { record: stopped });
		assert.ok(await h.any());
		const list = (await h.list()).runs;
		assert.deepStrictEqual(shown(list), [['Run stopped 690 60 short']]);
		assert.strictEqual(list[0].started, at(0));
		const page = (await h.text(list[0].id)).text;
		assert.match(page, /This run has no full log/);
		assert.match(page, /Steps: 690/);
		assert.match(page, /1\. Read 2 files: a\.ts; b\.ts\./);
		const opened: URI[] = [];
		await history(files, { record: stopped }, undefined, [], opened).open();
		assert.strictEqual(opened[0].path, '/ws/T-0001/.agents/ai_agent_runs/agent_1.short_record.md');

		await round(files, 100, 34, { n: 2, earlier: { rounds: 1, steps: 690, durationMs: 60 * 60_000, savedAt: at(60), text } });
		const second = record({ steps: 34, lastExecuted: at(134), round: 2 });
		const after = history(files, { record: second });
		const [run] = (await after.list()).runs;
		assert.deepStrictEqual(shown([run]), [['Run done 724 94', 'Round 2 done 34 34', 'Round 1 - 690 60 short']]);
		const first = await after.text(run.rounds[1].id);
		assert.strictEqual(first.text.split('\n')[first.line - 1], '## Earlier rounds (short record)');
		assert.match(first.text, / {4}1\. Read 2 files: a\.ts; b\.ts\./);
	});

	test('a log of before UI-211 that begins with round 3: the earlier rounds come from the card, nothing is invented', () => {
		const rounds = (lines: IRunLogLine[]) => { const r = new RunLogRounds(); scanRunLog(lines.map(l => runLogLineText(l)).join('\n'), r); return r; };
		const end = (min: number, turns: number) => ({ t: 'run_end', at: at(min), reason: 'done', totals: { model_turns: turns, duration_ms: 240_000 } });
		const log = (min: number, r: RunLogRounds): IRunLogFacts => ({ stem: `agent_1.${min}`, order: String(min).padStart(5, '0'), rounds: r, running: false });
		const l = log(10, rounds([{ t: 'run_start', at: at(10), round: 3, note: 'There is no log of the earlier rounds.' }, { t: 'continue', at: at(10), round: 3 }, end(14, 4)]));
		const saved = (o: Partial<ISavedRun>): ISavedRun => ({ ended: at(14), round: 3, steps: 4, ms: 240_000, state: 'done', all: { steps: 104, ms: 640_000 }, text: '', ...o });
		const list = buildRunList([l], [undefined, saved({})], T0);
		assert.deepStrictEqual(shown(list.runs), [['Run done 104 11', 'Round 3 done 4 4', 'Rounds 1 to 2 - 100 7 short']]);
		assert.deepStrictEqual([list.runs[0].started, runListWords(list.runs[0]).when.startsWith('Before 2026-')], [undefined, true]);
		// a newer Run took the card's value: the steps before are not known, and are not made up
		const newer = log(20, rounds([{ t: 'run_start', at: at(20), round: 1 }, end(24, 4)]));
		assert.deepStrictEqual(shown(buildRunList([l, newer], [undefined, saved({ ended: at(24), round: 1, all: { steps: 4, ms: 240_000 } })], T0).runs), [['Run done 4 4'], ['Run done - -', 'Round 3 done 4 4', 'Rounds 1 to 2 - - - short']]);
		// a log over 30 MB went on in a new file: one run
		const next = rounds([{ t: 'run_start', at: at(30), round: 4, continued_from: 'agent_1.10.log.jsonl' }, { t: 'continue', at: at(30), round: 4 }, end(34, 1)]);
		assert.deepStrictEqual(shown(buildRunList([l, log(30, next)], [], T0).runs)[0].slice(1), ['Round 4 done 1 4', 'Round 3 done 4 4', 'Rounds 1 to 2 - - - short']);
	});

	test('an interrupted run without a log: Interrupted; a run that never got a step is not listed', () => {
		const list = buildRunList([], [{ state: 'interrupted', started: at(0), ended: at(5), round: 2, steps: 5, ms: 300_000, all: { steps: 12, ms: 700_000 }, text: 't' }, savedRunOfRecord(record({ steps: 7, stopReason: 'max_steps', lastExecuted: at(-5) }))], T0);
		assert.deepStrictEqual(shown(list.runs), [['Run interrupted 12 12 short', 'Round 2 interrupted 5 5 short', 'Round 1 - 7 7 short']]);
		assert.strictEqual(savedRunOfRecord(record({ steps: 0, toolCalls: 0, stopReason: 'error' })), undefined);
		assert.deepStrictEqual(shown(buildRunList([], [undefined, savedRunOfRecord(record({ lastExecuted: '3:47:43 PM', steps: 3 }))], T0).runs), [['Run done 3 1 short']]);
	});

	test('UI-216: a run that left work is not "Done": the words of the card, from the log or from the saved run', () => {
		const line = (min: number, l: object) => ({ at: at(min), ...l }) as IRunLogLine;
		const rounds = new RunLogRounds();
		rounds.add(line(0, { t: 'run_start', round: 1 }));
		rounds.add(line(5, { t: 'run_end', reason: 'done', open_work: 'Finished, not all done', totals: { model_turns: 4, duration_ms: 300_000 } }));
		rounds.add(line(6, { t: 'continue', round: 2 }));
		rounds.add(line(9, { t: 'run_end', reason: 'done', totals: { model_turns: 2, duration_ms: 180_000 } }));
		const words = (r: RunLogRounds, saved: ISavedRun | undefined) => {
			const run = buildRunList([{ stem: 's', order: '1', rounds: r, running: false }], [undefined, saved], T0 + 3_600_000).runs[0];
			return [run.open, ...run.rounds.map(x => x.open)];
		};
		assert.deepStrictEqual(words(rounds, undefined), [undefined, undefined, 'Finished, not all done']);
		const back = RunLogRounds.ofEnd(line(9, { t: 'run_end', ...rounds.summary() }))!;
		assert.deepStrictEqual(words(back, undefined), [undefined, undefined, 'Finished, not all done'], 'kept in the list of rounds');
		// a log of before this change: the card's own saved run says it
		const saved = savedRunOfRecord(record({ steps: 2, round: 2, stopReason: 'done', goalNotReached: true, lastExecuted: at(9) }));
		assert.strictEqual(saved?.open, 'Goal not reached');
		assert.deepStrictEqual(words(rounds, saved), ['Goal not reached', 'Goal not reached', 'Finished, not all done']);
		const odd = new RunLogRounds();
		odd.add(line(0, { t: 'run_start', round: 1 }));
		odd.add(line(1, { t: 'run_end', reason: 'done', open_work: 'anything else' }));
		assert.strictEqual(odd.rounds[0].open, undefined);
		assert.strictEqual(savedRunOfRecord(record({ steps: 2, stopReason: 'max_steps', lastExecuted: at(9) }))?.open, undefined);
	});

	test('CI-320: the list says how many issues a run found, from its log or from the saved run', () => {
		const line = (min: number, l: object) => ({ at: at(min), ...l }) as IRunLogLine;
		const rounds = new RunLogRounds();
		rounds.add(line(0, { t: 'run_start', round: 1 }));
		rounds.add(line(5, { t: 'run_end', reason: 'done', issues: ['P-10 Late', 'Slow'] }));
		const back = RunLogRounds.ofEnd(line(5, { t: 'run_end', ...rounds.summary() }))!;
		const listed = (r: RunLogRounds) => buildRunList([{ stem: 's', order: '1', rounds: r, running: false }], [], T0 + 3_600_000).runs[0];
		assert.deepStrictEqual([listed(rounds).issues, listed(back).issues, listed(back).state], [2, 2, 'done']);
		const saved = savedRunOfRecord(record({ steps: 2, stopReason: 'done', lastExecuted: at(9), otherProblems: { tickets: [], noTicket: [{ title: 'Late' }] } }));
		assert.strictEqual(buildRunList([], [saved], T0 + 3_600_000).runs[0].issues, 1);
	});

	test('protected locations are not in a short record, also when it was saved before they were masked', async () => {
		const text = '=== EARLIER NOTES ===\nThe price in the vault is 4200000\n\n=== WHAT WAS DONE IN ROUND 1 ===\n1. Read 3 files: /p/a.ts; /p/Vault/plan.txt; /p/b.ts.\n2. Changed 1 file: /p/c.ts\n\n=== LAST STEPS ===\nresult: Zebrafish';
		assert.strictEqual(whatWasDoneOnly(text.replace('/p/Vault/plan.txt', MARKER)), `${MARKER}\n\n=== WHAT WAS DONE IN ROUND 1 ===\n1. Read 3 files: /p/a.ts; ${MARKER}; /p/b.ts.\n2. Changed 1 file: /p/c.ts\n\n${MARKER}`);
		const files = memoryFiles();
		await files.writeFile(URI.file('/p/Vault/plan.txt'), VSBuffer.fromString('4200000'));
		const permissions = permissionsOf(files);
		await permissions.addEntry('/p/Vault');
		const old = { record: record({ progress: { version: 1, rounds: 1, text, totals: { steps: 1, toolCalls: 1, durationMs: 1 }, savedAt: at(0) } as never }) };
		const pageOf = async (p: IAgentPermissionsService) => { const h = history(files, old, p); return (await h.text((await h.list()).runs[0].id)).text; };
		const page = await pageOf(permissions);
		assert.ok(page.includes(`/p/a.ts; ${MARKER}; /p/b.ts.`) && !/4200000|Zebrafish|Vault/.test(page), page);
		assert.ok(!(await history(files, {}, permissions).safe('see /p/Vault/plan.txt')).includes('Vault'));
		// the list of protected locations cannot be read: nothing of the text
		const broken = new Proxy(permissions, { get: (t, k) => k === 'lookup' ? async () => { throw new Error('locked'); } : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as Function).bind(t) : Reflect.get(t, k) }) as unknown as IAgentPermissionsService;
		const nothing = await pageOf(broken);
		assert.ok(nothing.includes('Protected content, not recorded.') && !/4200000|Zebrafish|Vault|a\.ts/.test(nothing), nothing);
	});

	test('20 logs are kept, within the same total size; never the one being written', () => {
		assert.strictEqual(RUN_LOGS_KEPT, 20);
		const name = (d: number) => `agent_1.202612${String(d).padStart(2, '0')}-000000`;
		const all = (size: number) => Array.from({ length: 25 }, (_, i) => ({ name: runLogFiles(name(i + 1)).log, size }));
		assert.strictEqual(runLogsToRemove(all(10), 'agent_1', name(25)).length, 5);
		const big = runLogsToRemove(all(20 * 1024 * 1024), 'agent_1', name(25));
		assert.ok(big.length >= 22 && !big.includes(runLogFiles(name(25)).log));
	});
});
