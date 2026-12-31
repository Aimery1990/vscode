/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentConfigProblems, buildAiAgentTicketValue, effectiveAiAgentConfig, IAiAgentRunRecord, pickAiAgentConfig, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { aiAgentSettingsFromAi } from '../../common/aiAgentCardSettings.js';
import { IOtherProblem, IOtherProblemsRecord, issueLines, issuesTitle, otherProblemDescription, otherProblemsPlaceOf } from '../../common/otherProblems.js';
import { withoutRunDetailsForWeb } from '../../../anyagentWeb/common/anyagentWebAiAgent.js';
import { IProblemTicket, IProblemTicketStore, OtherProblemTickets } from '../../browser/otherProblemTickets.js';

const problem = (key: string, more: Partial<IOtherProblem> = {}): IOtherProblem => ({ key, title: `Title ${key}`, what: `What ${key}`, howToSee: `How ${key}`, seen: `Seen ${key}`, ...more });

/** Tickets in memory: path -> status. */
class Tickets implements IProblemTicketStore {
	readonly status = new Map<string, 'Todo' | 'Done' | 'Removed'>();
	readonly text = new Map<string, string>();
	readonly lists = new Map<string, string>();
	readonly links: string[] = [];
	readonly closed = new Set<string>();
	fail: string | undefined;
	next = 10;
	constructor(...paths: string[]) { paths.forEach(p => this.status.set(p, 'Todo')); }
	async find(ref: string): Promise<IProblemTicket | undefined> {
		const path = [...this.status.keys()].find(p => p === ref || p.split('/').pop() === ref);
		const status = path && this.status.get(path);
		return path && status !== 'Removed' ? { id: path.split('/').pop()!, path, title: `T of ${path}`, folder: `/ws/${path}`, open: status === 'Todo' } : undefined;
	}
	async create(o: { parent: IProblemTicket; title: string; description: string; linkTo?: string }) {
		if (o.title === this.fail) {
			throw new Error('disk full');
		}
		const id = `P-${this.next++}`, path = `${o.parent.path}/${id}`;
		this.status.set(path, 'Todo');
		this.text.set(id, o.description);
		if (o.linkTo) {
			this.links.push(`${id}>${o.linkTo}`);
		}
		return { id, path };
	}
	async addLine(t: IProblemTicket, line: string) { this.text.set(t.id, `${this.text.get(t.id)}\n${line}`); }
	async isProtected(folder: string) { return this.closed.has(folder); }
	async readList(t: IProblemTicket) { return this.lists.get(t.path); }
	async writeList(t: IProblemTicket, text: string) { this.lists.set(t.path, text); }
}

/* CI-313: the tickets an AI Agent card's run makes for the problems that were not its task. */
suite('Tickets for other problems (CI-313)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const host = (t: Tickets, place = 'this', card = 'agent', own = 'P-1', at = '2026-12-30 07:00:00') => new OtherProblemTickets(t, place, { id: card, title: 'Agent' }, () => t.find(own), at);
	const ids = (r: IOtherProblemsRecord | undefined) => r?.tickets.map(x => `${x.path}${x.again ? ' again' : ''}`);

	test('under the ticket of the card, no link; the description says all of it', async () => {
		const t = new Tickets('P-1');
		assert.deepStrictEqual(await host(t).save([problem('a', { title: ' Two\nlines ' }), problem('b')], undefined), { tickets: [{ id: 'P-10', path: 'P-1/P-10', title: 'Two lines' }, { id: 'P-11', path: 'P-1/P-11', title: 'Title b' }] });
		assert.deepStrictEqual(t.links, []);
		assert.strictEqual(t.text.get('P-10'), 'What is wrong:\nWhat a\n\nHow to see it:\nHow a\n\nWhat was seen:\nSeen a\n\nFound by the card "Agent" of P-1, run of 2026-12-30 07:00:00');
		assert.strictEqual(await host(t).save([], undefined), undefined);
	});

	test('the words around it are Chinese for a Chinese task', () => {
		const text = otherProblemDescription(problem('a', { seen: '' }), { card: '卡片', ticket: 'P-1', at: 'T', language: 'Chinese' });
		assert.strictEqual(text, '问题:\nWhat a\n\n怎样看到:\nHow a\n\n由 P-1 的卡片「卡片」发现，运行时间 T');
	});

	test('CI-320: the ticket says when the work of the run brought the problem', () => {
		const text = (language?: 'Chinese') => otherProblemDescription(problem('a', { seen: '', howToSee: '', byThisRun: true }), { card: 'C', ticket: 'P-1', at: 'T', language });
		assert.strictEqual(text(), 'What is wrong:\nWhat a\n\nIt came with the changes of this run, as far as the check could see.\n\nFound by the card "C" of P-1, run of T');
		// allow-any-unicode-next-line
		assert.ok(text('Chinese').includes('\n\n就检查看到的，它是这次运行的改动带来的。\n\n'));
	});

	test('under another ticket: a link back to the ticket of the card', async () => {
		const t = new Tickets('P-0/P-1', 'P-5');
		assert.deepStrictEqual(ids(await host(t, 'P-5').save([problem('a')], undefined)), ['P-5/P-10']);
		assert.deepStrictEqual(t.links, ['P-10>P-0/P-1']);
		assert.deepStrictEqual([...t.lists.keys()], ['P-0/P-1'], 'what a card made is known in its own ticket');
	});

	test('a later run: the same key, or what the AI calls the same, is a line in the ticket; a changed place does not matter', async () => {
		const t = new Tickets('P-1', 'P-5');
		await host(t).save([problem('a'), problem('b')], undefined);
		assert.deepStrictEqual(await host(t).known(), [{ ticket: 'P-10', key: 'a', title: 'Title a', what: 'What a' }, { ticket: 'P-11', key: 'b', title: 'Title b', what: 'What b' }]);
		const second = await host(t, 'P-5', 'agent', 'P-1', '2026-12-31 08:00:00').save([problem('a'), problem('x', { sameAs: 'P-11' }), problem('y', { sameAs: 'P-11' }), problem('c')], undefined);
		assert.deepStrictEqual(ids(second), ['P-1/P-10 again', 'P-1/P-11 again', 'P-5/P-12']);
		assert.ok(t.text.get('P-11')!.endsWith('\nFound again by the card "Agent", run of 2026-12-31 08:00:00') && t.text.get('P-11')!.match(/Found again/g)!.length === 1);
	});

	test('the same title is not the same problem; one key twice in one result is', async () => {
		const t = new Tickets('P-1');
		assert.deepStrictEqual(ids(await host(t).save([problem('a', { title: 'Same' }), problem('b', { title: 'Same' }), problem('a')], undefined)), ['P-1/P-10', 'P-1/P-11']);
	});

	test('a ticket that is done or gone does not count: a new one; another card and a copied ticket have their own', async () => {
		const t = new Tickets('P-1', 'P-2');
		await host(t).save([problem('a'), problem('b')], undefined);
		t.status.set('P-1/P-10', 'Done');
		t.status.set('P-1/P-11', 'Removed');
		assert.deepStrictEqual(await host(t).known(), []);
		assert.deepStrictEqual(ids(await host(t).save([problem('a'), problem('b', { sameAs: 'P-11' })], undefined)), ['P-1/P-12', 'P-1/P-13']);
		assert.deepStrictEqual((await host(t).known()).map(k => k.ticket), ['P-12', 'P-13']);
		assert.deepStrictEqual(await host(t, 'this', 'other card').known(), []);
		t.lists.set('P-2', t.lists.get('P-1')!);
		assert.deepStrictEqual(await host(t, 'this', 'agent', 'P-2').known(), []);
	});

	test('the chosen ticket is gone or protected: under the ticket of the card, and it is said', async () => {
		const t = new Tickets('P-1', 'P-5');
		assert.deepStrictEqual(await host(t, 'P-9').save([problem('a')], undefined), { tickets: [{ id: 'P-10', path: 'P-1/P-10', title: 'Title a' }], notes: ['P-9, the ticket chosen on this card, does not exist any more. New tickets go under P-1, the ticket of this card.'] });
		t.closed.add('/ws/P-5');
		const r = await host(t, 'P-5').save([problem('b')], undefined);
		assert.deepStrictEqual([ids(r), r!.notes!.length, /protected/.test(r!.notes![0])], [['P-1/P-11'], 1, true]);
		assert.deepStrictEqual(t.links, []);
	});

	test('all protected, or the own ticket gone: nothing is made, what was found is said', async () => {
		const t = new Tickets('P-1');
		t.closed.add('/ws/P-1');
		const r = await host(t).save([problem('a')], undefined);
		assert.ok(!r!.tickets.length && /protected location\.$/.test(r!.notes![0]) && r!.noTicket?.[0].title === 'Title a', JSON.stringify(r));
		const gone = await host(t, 'this', 'agent', 'P-77').save([problem('a')], undefined);
		assert.ok(!gone!.tickets.length && /was not found\.$/.test(gone!.notes![0]) && gone!.noTicket?.[0].title === 'Title a');
		assert.strictEqual(t.status.size, 1);
	});

	test('one that fails does not stop the others; two cards that end together do not lose one of the list', async () => {
		const t = new Tickets('P-1');
		t.fail = 'Title a';
		const r = await host(t).save([problem('a'), problem('b')], undefined);
		assert.deepStrictEqual([ids(r), r!.noTicket, r!.notes], [['P-1/P-10'], [{ title: 'Title a' }], ['The ticket for "Title a" was not finished. Original error: disk full']]);
		await Promise.all([host(t, 'this', 'c1').save([problem('x')], undefined), host(t, 'this', 'c2').save([problem('x')], undefined)]);
		assert.deepStrictEqual([(await host(t, 'this', 'c1').known()).length, (await host(t, 'this', 'c2').known()).length, (await host(t).known()).length], [1, 1, 1]);
	});

	test('the setting: an old card is "this"; what the ticket says wins; from an AI; a wrong value is an error', () => {
		assert.deepStrictEqual(['this', 'This ticket', 'NONE', 'ANYAG-12', '/ANYAG-0001/ANYAG-12/', 'some words', '', 5, undefined].map(otherProblemsPlaceOf), ['this', 'this', 'none', 'ANYAG-12', 'ANYAG-0001/ANYAG-12', undefined, undefined, undefined, undefined]);
		const of = (template: object, ticket: object) => effectiveAiAgentConfig(pickAiAgentConfig(template), pickAiAgentConfig(ticket)).agentOtherProblems;
		assert.deepStrictEqual([of({}, {}), of({ agentOtherProblems: 'none' }, {}), of({ agentOtherProblems: 'none' }, { agentOtherProblems: 'this' }), of({}, { agentOtherProblems: 'A-1' })], ['this', 'none', 'this', 'A-1']);
		assert.deepStrictEqual(aiAgentSettingsFromAi({ other_problems: 'ANYAG-12' }), { settings: { agentOtherProblems: 'ANYAG-12' } });
		assert.match(JSON.stringify(aiAgentSettingsFromAi({ other_problems: 'somewhere' })), /^\{"error":/);
		assert.deepStrictEqual([aiAgentConfigProblems({ agentOtherProblems: 'none' }).length, aiAgentConfigProblems({ agentOtherProblems: 'a b' }).length], [0, 1]);
	});

	test('CI-320: the words of the red lines; what this run caused is marked', async () => {
		const t = new Tickets('P-1');
		const first = await host(t).save([problem('a', { byThisRun: true })], undefined);
		assert.deepStrictEqual([issuesTitle(first!), issueLines(first)], ['New issue found', ['P-10 Title a (caused by this run)']]);
		const again = await host(t).save([problem('a')], undefined);
		assert.deepStrictEqual([issuesTitle(again!), issueLines(again)], ['Known issue found again', ['P-10 T of P-1/P-10']]);
		const both = await host(t).save([problem('a'), problem('b')], undefined);
		assert.deepStrictEqual([issuesTitle(both!), issueLines(both)], ['New issues found', ['P-10 T of P-1/P-10 (found again)', 'P-11 Title b']]);
		assert.deepStrictEqual([issuesTitle({ tickets: [], noTicket: [{ title: 'c' }] }), issueLines({ tickets: [], noTicket: [{ title: 'c' }] }), issueLines(undefined)], ['New issue found', ['c'], []]);
	});

	test('saved with the run, read again, and AnyAgent Web gets it', () => {
		const otherProblems: IOtherProblemsRecord = { tickets: [{ id: 'P-10', path: 'P-1/P-10', title: 'x', again: true, byThisRun: true }], noTicket: [{ title: 'y' }], notes: ['n'] };
		const record = { output: 'ok', trace: [], usage: { input: 0, output: 0, total: 0 }, stopReason: 'done', notices: [], lastExecuted: '', steps: 1, toolCalls: 0, durationMs: 1, otherProblems } as IAiAgentRunRecord;
		const value = JSON.stringify(buildAiAgentTicketValue({ agentOtherProblems: 'P-5' }, record));
		assert.deepStrictEqual([pickAiAgentRunRecord(value)!.otherProblems, pickAiAgentConfig(JSON.parse(value)).agentOtherProblems], [otherProblems, 'P-5']);
		const shown = withoutRunDetailsForWeb({ self_defined_data: { Agent: value } }).self_defined_data as Record<string, string>;
		assert.deepStrictEqual(JSON.parse(shown.Agent).otherProblems, otherProblems);
	});
});
