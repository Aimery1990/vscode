/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IProblemTicket, IProblemTicketStore, ISeriesProblem, OtherProblemTickets } from '../../browser/otherProblemTickets.js';
import { effectiveAiAgentConfig, IAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { aiAgentSettingsFromAi } from '../../common/aiAgentCardSettings.js';
import { changeSameFolders, foldersRunChanges, IFoundIssue, IIssueRepairList, nextRepair, pauseOf, readRepairList, repairCardSettings, repairGoal, repairsView, withCameBack, withFound, withoutOld, withRest, withState, withStop } from '../../common/issueRepairs.js';
import { IOtherProblem } from '../../common/otherProblems.js';

const issue = (n: number): IFoundIssue => ({ ticket: `P-${n}`, path: `P-1/P-${n}`, title: `Issue ${n}`, key: `k${n}`, what: `What ${n}` });
const none: IIssueRepairList = { of: 'P-1', repairs: [] };
const three = withFound(none, 'agent', 's1', [issue(2), issue(3), issue(4)]);
const states = (l: IIssueRepairList) => l.repairs.map(r => `${r.ticket} ${r.state}`).join();

suite('Fix new issues automatically (CI-321)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('one after another; what a repair finds goes to the end; nothing is there twice', () => {
		assert.strictEqual(nextRepair(three)?.ticket, 'P-2');
		const more = withFound(withState(three, 'P-2', 'done'), 'agent', 's1', [issue(3), issue(5), issue(5)]);
		assert.strictEqual(states(more), 'P-2 done,P-3 waiting,P-4 waiting,P-5 waiting');
		assert.deepStrictEqual(readRepairList(JSON.stringify(more), 'P-1'), more);
		assert.deepStrictEqual(readRepairList(JSON.stringify(more), 'P-9'), { of: 'P-9', repairs: [] });
	});

	test('an issue seen again after its repair is not repaired again', () => {
		const back = withCameBack(withState(three, 'P-2', 'done'), ['P-2', 'P-3']);
		assert.strictEqual(states(back), 'P-2 came_back,P-3 waiting,P-4 waiting');
		assert.strictEqual(states(withRest(withStop(back))), 'P-2 came_back,P-3 waiting,P-4 waiting');
	});

	test('Stop, paused and closed in between: what the card says and which button it has', () => {
		const at = withState({ ...three, workingSince: 'x' }, 'P-2', 'repairing');
		const says = (l: IIssueRepairList, working: boolean, waitsFor?: string) => { const v = repairsView(l, 'agent', working, waitsFor)!; return [v.now, v.canStop, v.canGoOn, v.rows.map(r => r.words).join()]; };
		assert.deepStrictEqual(says(at, true), ['Repairing P-2', true, false, 'Repairing,Waiting,Waiting']);
		assert.deepStrictEqual(says(three, true, 'P-8'), ['Starts when the run of P-8 is over', true, false, 'Waiting,Waiting,Waiting']);
		assert.deepStrictEqual(says(at, false), ['Not repaired: Any Agent was closed', false, true, 'Waiting,Waiting,Waiting']);
		assert.deepStrictEqual(says({ ...three, pause: { sentence: 's' } }, false), ['Paused', false, true, 'Waiting,Waiting,Waiting']);
		assert.deepStrictEqual(says(withStop(at), false), [undefined, false, true, 'Stopped,Stopped,Stopped']);
		assert.strictEqual(withStop(at).workingSince, undefined);
		const over = withState(withState(withState(three, 'P-2', 'done'), 'P-3', 'not_done', 'Goal not reached'), 'P-4', 'done', 'Done conditionally');
		assert.deepStrictEqual(says(over, false), [undefined, false, false, 'Done,Goal not reached,Done conditionally']);
		assert.strictEqual(repairsView(three, 'another card', true), undefined);
	});

	test('the card ran again: only the newest series is shown; an open ticket stays known', async () => {
		const old = withState(withState(withState(three, 'P-2', 'done'), 'P-3', 'not_done'), 'P-4', 'done');
		const next = withFound(await withoutOld(old, 's2', async t => t === 'P-3'), 'agent', 's2', [issue(5)]);
		assert.strictEqual(states(next), 'P-3 not_done,P-5 waiting');
		assert.deepStrictEqual(repairsView(next, 'agent', true)!.rows.map(r => r.ticket), ['P-5']);
	});

	test('what pauses the series: the model, the key, the limit of the provider, the disk, no start; not the result of one repair', () => {
		const at = (error: string, more = {}) => pauseOf({ stopReason: 'error', error, steps: 3, ...more });
		assert.match(at('connect ECONNREFUSED 127.0.0.1:1')!.sentence, /Could not reach the model/);
		assert.match(at('HTTP 401 Unauthorized')!.sentence, /API key/);
		assert.match(at('HTTP 429 too many requests')!.sentence, /quota/);
		assert.deepStrictEqual(at('ENOSPC: no space left on device, write'), { sentence: 'The disk is full. Make room on it.', original: 'ENOSPC: no space left on device, write' });
		assert.ok(at('The credential of this card does not exist.', { steps: 0 }));
		assert.deepStrictEqual([at('Not finished: "The network test" is not met: no'), at('The agent could not do it'), at('HTTP 401', { goalNotReached: true }), pauseOf({ stopReason: 'timeout', error: 'network', steps: 3 }), pauseOf({ stopReason: 'done', steps: 3 })], [undefined, undefined, undefined, undefined, undefined]);
	});

	test('the card of an issue: settings, limits and rules of the card that found it, not its goal', () => {
		const template: IAiAgentConfig = { agentGoal: 'Do {x}', targetModel: 'm1', targetProvider: 'p1', targetCredentialId: 'c1', agentEffort: 'one', agentTools: ['files.read'], agentFolders: ['/a'], agentAnswerFormat: 'json' };
		const ticket: IAiAgentConfig = { agentTools: ['files.read', 'commands.run'], agentToolsVersion: 2, agentFolders: ['/a', '/b'], agentReadOnlyFolders: ['/a'], agentMaxSteps: 50, agentFixNewIssues: false, agentOtherProblems: 'P-7', agentAutoModel: false };
		const made = pickAiAgentConfig(repairCardSettings(template, ticket, 'Do not push.', 'Repair {count}'));
		assert.deepStrictEqual(made, {
			agentGoal: 'Repair {count}', agentGoalBy: 'program', agentInstructions: 'Do not push.', targetProvider: 'p1', targetModel: 'm1', targetCredentialId: 'c1', agentEffort: 'one',
			agentTools: ['files.read', 'commands.run'], agentToolsVersion: 2, agentFolders: ['/a', '/b'], agentReadOnlyFolders: ['/a'], agentMaxSteps: 50, agentOtherProblems: 'P-7', agentAutoModel: false
		});
		assert.strictEqual(effectiveAiAgentConfig(made, {}).agentFixNewIssues, true);
		assert.deepStrictEqual(aiAgentSettingsFromAi({ fix_new_issues: false }), { settings: { agentFixNewIssues: false } });
		const goal = repairGoal({ title: 'The\nlist is empty', what: 'w', howToSee: 'h', seen: '' }, { card: 'Agent', ticket: 'P-1', at: 'now' }, { goal: '', isRepair: false });
		assert.doesNotMatch(goal, /Background/);
		assert.match(goal, /^Repair this one issue, and nothing else: The list is empty\n\nWhat is wrong:\nw\n\nHow to see it:\nh\n\nIt is repaired when/);
	});

	test('the goal of the card that found it is told as background, whole; a repair of a repair has the first one, not a chain', () => {
		const p = { title: 't', what: 'w', howToSee: 'h', seen: 's' }, own = 'Write {x}.\n\nOnly change a.txt. Do not merge.';
		const first = repairGoal(p, { card: 'A', ticket: 'P-1', at: 'now' }, { goal: own, isRepair: false });
		// allow-any-unicode-next-line
		const second = repairGoal({ ...p, title: 't2' }, { card: 'B', ticket: 'P-2', at: 'now', language: 'Chinese' }, { goal: first, isRepair: true });
		const third = repairGoal({ ...p, title: 't3' }, { card: 'C', ticket: 'P-3', at: 'now' }, { goal: second, isRepair: true });
		for (const g of [first, second, third]) {
			assert.ok(g.endsWith(`\n${own}`), g);
			assert.strictEqual(g.split('Write {x}.').length, 2);
		}
		// allow-any-unicode-next-line
		assert.deepStrictEqual([/\n\nBackground only: the task of the card/.test(first), /背景/.test(second), /Background/.test(second), /背景/.test(third)], [true, true, false, false]);
	});

	test('which runs change files in the same folders', () => {
		assert.deepStrictEqual([['/a/b', '/a/b/'], ['/a', '/A/b'], ['/a/b/c', '/a/b'], ['/a/b', '/a/bc']].map(([x, y]) => changeSameFolders([x], [y])), [true, true, true, false]);
		assert.deepStrictEqual([changeSameFolders(undefined, []), changeSameFolders([], ['/a']), changeSameFolders(['/x', '/a/b'], ['/y', '/a'])], [true, false, true]);
		const agent = (more: IAiAgentConfig) => ({ type: 'ai_agent', label: 'A', agentToolsVersion: 2, agentUseWorkspaceFolder: false, agentTools: ['files.read', 'files.change'], agentFolders: ['/p'], ...more });
		const of = (parts: unknown, values?: Record<string, unknown>) => foldersRunChanges(parts, values, false, '/ws');
		assert.deepStrictEqual(of([agent({}), { type: 'text' }]), ['/p']);
		assert.deepStrictEqual(of([agent({ agentUseWorkspaceFolder: true, agentFolders: ['/p', '/q'], agentReadOnlyFolders: ['/q'] })]), ['/ws', '/p']);
		assert.deepStrictEqual(of([agent({ agentTools: ['files.read'] })]), []);
		assert.deepStrictEqual(of([agent({})], { A: JSON.stringify({ agentFolders: ['/other'] }) }), ['/other']);
		assert.deepStrictEqual(of([{ type: 'shell' }]), []);
		assert.deepStrictEqual(of({ nodes: [{ type: 'rect', pipeline: [agent({})] }] }), ['/p']);
		assert.deepStrictEqual([of([{ type: 'run_tickets' }]), of({ nodes: [{ pipeline: [agent({}), { type: 'sub_workflow' }] }] }), of([{ type: 'python', pythonCode: 'RUN_TICKETS(x)' }])], [undefined, undefined, undefined]);
	});

	test('a run that repairs: the issues of the series get no second ticket; a repaired one came back; its own is not told to it', async () => {
		const open: Record<string, boolean> = { 'P-1': true, 'P-2': true, 'P-3': true, 'P-4': false }, lines: string[] = [], cards: (IAiAgentConfig | undefined)[] = [];
		const find = async (id: string): Promise<IProblemTicket | undefined> => Object.hasOwn(open, id) ? { id, path: id, title: `T ${id}`, folder: `/ws/${id}`, open: open[id] } : undefined;
		const store: IProblemTicketStore = {
			find, create: async o => { cards.push(o.repairCard); return { id: 'P-9', path: 'P-2/P-9' }; }, addLine: async t => { lines.push(t.id); }, isProtected: async () => false, readList: async () => undefined, writeList: async () => { }
		};
		const known = (n: number, more: Partial<ISeriesProblem> = {}): ISeriesProblem => ({ card: 'agent', ticket: `P-${n}`, key: `k${n}`, title: `Issue ${n}`, what: 'w', ...more });
		const host = new OtherProblemTickets(store, 'this', { id: 'agent', title: 'Agent' }, () => find('P-2'), 'now', { card: p => ({ agentGoal: p.title }), series: async () => [known(2, { isOwn: true }), known(3), known(4, { isRepaired: true })] });
		assert.deepStrictEqual((await host.known()).map(k => k.ticket), ['P-3']);
		const p = (key: string, sameAs?: string): IOtherProblem => ({ key, title: `New ${key}`, what: 'w', howToSee: 'h', seen: 's', ...(sameAs ? { sameAs } : {}) });
		const saved = await host.save([p('x', 'P-3'), p('k4'), p('k2'), { ...p('new'), byThisRun: true }], undefined);
		assert.deepStrictEqual(saved!.tickets.map(t => `${t.id}${t.cameBack ? ' came back' : t.again ? ' again' : ''}`), ['P-3 again', 'P-4 came back', 'P-2 again', 'P-9']);
		assert.deepStrictEqual([lines, host.cameBack, host.made.map(m => m.ticket), cards], [['P-3', 'P-4', 'P-2'], ['P-4'], ['P-9'], [{ agentGoal: 'New new' }]]);
	});

	test('AI-139: an issue that was there before the work gets a ticket with a card, and is not repaired by itself', async () => {
		const own: IProblemTicket = { id: 'P-1', path: 'P-1', title: 'T', folder: '/ws/P-1', open: true }, cards: (IAiAgentConfig | undefined)[] = [];
		let n = 1;
		const store: IProblemTicketStore = {
			find: async () => undefined, create: async o => { cards.push(o.repairCard); n++; return { id: `P-${n}`, path: `P-1/P-${n}` }; }, addLine: async () => { }, isProtected: async () => false, readList: async () => undefined, writeList: async () => { }
		};
		const host = new OtherProblemTickets(store, 'this', { id: 'agent', title: 'Agent' }, async () => own, 'now', { card: p => ({ agentGoal: p.title }), series: async () => [] });
		const p = (key: string, more: Partial<IOtherProblem> = {}): IOtherProblem => ({ key, title: key, what: 'w', howToSee: 'h', seen: 's', ...more });
		const saved = await host.save([p('before'), p('caused', { byThisRun: true })], undefined);
		assert.deepStrictEqual([saved!.tickets.map(t => t.id), cards, host.made.map(m => m.ticket)], [['P-2', 'P-3'], [{ agentGoal: 'before' }, { agentGoal: 'caused' }], ['P-3']]);
	});
});
