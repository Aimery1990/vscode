/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { canStartNow, checkIntake, checkSplit, conditionsDue, fallbackIntake, givenResult, IIntake, IIntakeTask, intakeEvents, mayRunTogether, mayWaitFor, namesIn, needEvents, nextCaseId, nextStepId, nextTaskId, nextTasks, quotedIn, readIntake, samePlace, splitEvents, startNow, stateEvents } from '../../../common/orchestration/jobGraph.js';
import { applyJobEvent, childrenOf, IJob, IJobTask, isEnded, JobEvent, JobEventInput, newJob, stepOf, taskOf, TaskState } from '../../../common/orchestration/jobModel.js';

const AT = '2026-01-05T00:00:00.000Z';

/** A job whose tasks are worked on, with the scheduler of section 5: who is running is kept here, everything else comes from the job. */
class Play {
	readonly job: IJob;
	readonly running = new Set<string>();

	/** `tasks` as a model writes them; the program checks nothing here. */
	constructor(tasks: readonly object[], readonly workers = 4, requirements: readonly object[] = [{ id: 'R1', title: 'r1' }], id = 'job 1') {
		this.job = newJob(id, AT, 'the request');
		this.add(...intakeEvents(readIntake({ goal: 'g', requirements, tasks: tasks.map((t, i) => ({ id: `T${i + 1}`, title: `t${i + 1}`, for: ['R1'], changes: [], output: 'change', ...t })) })));
		this.refresh();
	}

	add(...events: readonly JobEventInput[]): void {
		for (const ev of events) {
			assert.ok(applyJobEvent(this.job, { ...ev, at: AT } as JobEvent), `it changes nothing: ${JSON.stringify(ev)}`);
		}
	}

	task(id: string): IJobTask {
		return taskOf(this.job, id)!;
	}

	/** Needs and states follow from what happened; one look is enough, or they would go back and forth. */
	refresh(): this {
		const needs = needEvents(this.job);
		this.add(...needs);
		const states = stateEvents(this.job, this.running, this.workers);
		this.add(...states);
		const more = [...needEvents(this.job), ...stateEvents(this.job, this.running, this.workers)];
		assert.deepStrictEqual(more, [], `${this.job.id}: more follows after ${JSON.stringify([...needs, ...states])}`);
		return this;
	}

	/** Starts who can start; gives their ids. */
	start(): string[] {
		const next = nextTasks(this.job, this.running, this.workers).map(t => t.id);
		next.forEach(id => this.running.add(id));
		this.refresh();
		return next;
	}

	/** The worker of the task leaves with these events. */
	leave(id: string, ...events: readonly JobEventInput[]): this {
		this.add(...events);
		this.running.delete(id);
		return this.refresh();
	}

	end(id: string, state: TaskState = 'completed', why?: string): this {
		return this.leave(id, ...(state === 'completed' ? [{ e: 'result' as const, task: id, text: `result of ${id}`, files: [] }] : []), { e: 'task_state', task: id, state, ...(why ? { why } : {}) });
	}

	give(id: string, name: string, text?: string): this {
		this.add({ e: 'artifact', task: id, name, from: `${id}/S1`, ...(text ? { text } : {}) });
		return this.refresh();
	}

	holds(id: string, on: string, holds: boolean, why?: string): this {
		const need = this.task(id).needs.find(n => n.kind === 'condition' && n.on === on)!;
		this.add({ e: 'need', task: id, on, kind: 'condition', what: need.what, state: holds ? 'met' : 'not_met', ...(why ? { why } : {}) });
		return this.refresh();
	}

	/** "T1 blocked: Waits for T2" */
	states(...ids: readonly string[]): string[] {
		return this.job.tasks.filter(t => !ids.length || ids.includes(t.id)).map(t => `${t.id} ${t.state}${t.stateWhy ? `: ${t.stateWhy}` : ''}`);
	}

	due(): string[] {
		return conditionsDue(this.job).map(({ task, need }) => `${task.id}: ${need.when} (${need.on})`);
	}
}

const aside = (task: string, what = 'nothing helped'): JobEventInput => ({ e: 'blocker', task, kind: 'aside', what });
const needs = (t: IIntakeTask) => t.needs.map(n => [n.on, n.kind, ...(n.what ? [n.what] : []), ...(n.when ? [n.when] : [])].join(' '));

suite('AI-07 jobGraph: the plan a model wrote', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const REQUEST = 'Write a weather service. Then show the weather on the home page!';
	const plan = (tasks: readonly object[], more: object = {}) => readIntake({
		goal: 'The weather is on the page', constraints: [], unclear: [], commits: false,
		requirements: [{ id: 'R1', title: 'The weather is shown', quote: 'show the weather', done_when: ['the page shows it'] }],
		tasks: tasks.map((t, i) => ({ id: `T${i + 1}`, title: `task ${i + 1}`, why: 'because', for: ['R1'], output: 'change', done_when: ['done'], gives: [], needs: [], changes: [], size: 'small', ...t })), ...more
	});
	const checked = (tasks: readonly object[], more?: object, request = REQUEST) => checkIntake(plan(tasks, more), request);

	test('reading: other forms than asked for, and what is missing', () => {
		assert.deepStrictEqual(readIntake({
			goal: ' Two \n lines ', constraints: 'only one', commits: 'true',
			requirements: ['Only a title', { id: 7, title: 'With a number', done_when: 'one line' }],
			tasks: [
				{ id: 'A', title: 'Look', for: 'R1, 7', output: 'Answer', done_when: ['x', 'x', ''], needs: null, size: 'LARGE' },
				{ title: 'Edit', gives: 'the file', needs: ['A', { task: 'A', what: 'x' }, { task: 'A', what: 'x', if: 'it is so' }], changes: ['a.ts'] },
				{ title: 'Nothing said', needs: 'A; T2' },
				{ title: 'Edits nothing', changes: ['none'] }
			],
			unclear: ['Which one?', { question: 'Where?', assume: 'here' }, { assume: 'no question' }]
		}), {
			goal: 'Two lines', constraints: ['only one'], commits: true,
			requirements: [{ id: 'R1', title: 'Only a title', doneWhen: [] }, { id: '7', title: 'With a number', doneWhen: ['one line'] }],
			tasks: [
				{ id: 'A', title: 'Look', why: '', serves: ['R1', '7'], output: 'answer', doneWhen: ['x'], gives: [], needs: [], changes: [], size: 'large' },
				{ id: 'T2', title: 'Edit', why: '', serves: [], output: 'change', doneWhen: [], gives: ['the file'], needs: [{ on: 'A', kind: 'completion' }, { on: 'A', kind: 'data', what: 'x' }, { on: 'A', kind: 'condition', what: 'x', when: 'it is so' }], changes: ['a.ts'], size: 'small' },
				{ id: 'T3', title: 'Nothing said', why: '', serves: [], output: 'change', doneWhen: [], gives: [], needs: [{ on: 'A', kind: 'completion' }, { on: 'T2', kind: 'completion' }], changes: ['unknown'], size: 'small' },
				{ id: 'T4', title: 'Edits nothing', why: '', serves: [], output: 'answer', doneWhen: [], gives: [], needs: [], changes: [], size: 'small' }
			],
			questions: [{ question: 'Which one?' }, { question: 'Where?', assume: 'here' }]
		} satisfies IIntake);
		assert.deepStrictEqual(readIntake({}), { goal: '', constraints: [], requirements: [], tasks: [], questions: [], commits: false });
	});

	test('a good plan stays as it is, with ids made anew, and becomes events', () => {
		const raw = readIntake({
			goal: 'The weather is on the page', constraints: ['no new packages'], commits: true, unclear: [{ question: 'Which city?', assume: 'Toronto' }],
			requirements: [{ id: 'A', title: 'A service', quote: 'Write a weather service', done_when: ['it answers'] }, { id: 'B', title: 'On the page', done_when: ['it is seen'] }],
			tasks: [
				{ id: 'x', title: 'Service', why: 'w1', for: ['a'], output: 'change', done_when: ['it answers'], gives: ['getWeather'], needs: [], changes: ['src/weather.ts'], size: 'large' },
				{ id: 'y', title: 'Page', why: 'w2', for: ['B'], output: 'change', done_when: ['it is seen'], gives: [], needs: [{ task: 'X', what: 'getWeather', if: 'it is there' }], changes: ['src/home.ts'], size: 'small' }
			]
		});
		const { intake, problems, notes } = checkIntake(raw, REQUEST);
		assert.deepStrictEqual({ problems, notes, events: intakeEvents(intake) }, {
			problems: [], notes: [], events: [
				{ e: 'goal', goal: 'The weather is on the page', constraints: ['no new packages'], commits: true },
				{ e: 'question', id: 'Q1', question: 'Which city?', assume: 'Toronto' },
				{ e: 'req', id: 'R1', title: 'A service', quote: 'Write a weather service', doneWhen: ['it answers'] },
				{ e: 'req', id: 'R2', title: 'On the page', doneWhen: ['it is seen'] },
				{ e: 'task', id: 'T1', title: 'Service', why: 'w1', serves: ['R1'], output: 'change', doneWhen: ['it answers'], gives: ['getWeather'], changes: ['src/weather.ts'], size: 'large', by: 'plan' },
				{ e: 'task', id: 'T2', title: 'Page', why: 'w2', serves: ['R2'], output: 'change', doneWhen: ['it is seen'], gives: [], changes: ['src/home.ts'], size: 'small', by: 'plan' },
				{ e: 'need', task: 'T2', on: 'T1', kind: 'condition', what: 'getWeather', when: 'it is there', state: 'open' }
			]
		});
	});

	test('tasks that wait for each other or for themselves: said to the model, and the plan can run all the same', () => {
		const { intake, problems } = checked([{ needs: ['T3'] }, { needs: ['T1', 'T2'] }, { needs: ['T2'] }]);
		assert.deepStrictEqual({ problems, needs: intake.tasks.map(needs) }, {
			problems: [
				'T2 needs itself.',
				'T1 needs T3, T3 needs T2, T2 needs T1: they wait for each other, none of them could begin. Take out the need that is not necessary.'
			],
			// (the need against the order of the plan is the one that is left out)
			needs: [[], ['T1 completion'], ['T2 completion']]
		});
	});

	test('what the plan names but does not have', () => {
		const { intake, problems, notes } = checked([{ needs: ['T9'], for: ['R1', 'R8'] }, { for: ['R7'], why: '' }], {
			requirements: [{ id: 'R1', title: 'one', done_when: ['a'] }, { id: 'R5', title: 'nobody does it', done_when: ['b'] }]
		});
		assert.deepStrictEqual({ problems, notes, tasks: intake.tasks.map(t => [t.serves, t.needs]) }, {
			problems: ['No task takes care of R5 "nobody does it": put its id into "for" of the task that does it, or add a task.'],
			notes: ['T1 needed T9, which is not in the plan'],
			tasks: [[['R1'], []], [[], []]]
		});
	});

	test('no requirement, no task, empty entries', () => {
		const empty = checkIntake(readIntake({ requirements: [{}], tasks: [{ id: 'T1' }] }), 'Do it\nnow');
		assert.deepStrictEqual({ problems: empty.problems, requirements: empty.intake.requirements, tasks: empty.intake.tasks, goal: empty.intake.goal }, {
			problems: ['There is no requirement: say what the user wants.', 'There is no task: say which work has to be done.'],
			requirements: [{ id: 'R1', title: 'Do it', quote: 'Do it', doneWhen: ['Everything the request asks for is done'] }], tasks: [], goal: 'Do it'
		});
		// one requirement only: a task that names none can only be for this one
		const { intake, problems } = checked([{ for: [], why: '', done_when: [] }, { title: '', done_when: ['only this'] }, { title: '', done_when: [] }]);
		assert.deepStrictEqual({ problems, tasks: intake.tasks.map(t => [t.id, t.title, t.why, t.serves, t.doneWhen]) }, {
			problems: [], tasks: [['T1', 'task 1', 'It is needed for: The weather is shown', ['R1'], ['task 1']], ['T2', 'only this', 'because', ['R1'], ['only this']]]
		});
	});

	test('the words of a requirement must be in the request, or in what the model was shown', () => {
		const quotes = ['SHOW the "weather"', 'Write ... the home page', 'on the moon', 'a rule of the project', '...'];
		const { intake, notes } = checkIntake(plan([{ for: quotes.map((_, i) => `R${i + 1}`) }], { requirements: quotes.map((quote, i) => ({ id: `R${i + 1}`, title: `r${i + 1}`, quote })) }), REQUEST, 'This is a rule of the project.');
		assert.deepStrictEqual({ quotes: intake.requirements.map(r => r.quote), doneWhen: intake.requirements[0].doneWhen, notes }, {
			quotes: ['SHOW the "weather"', 'Write ... the home page', undefined, 'a rule of the project', undefined], doneWhen: ['r1'],
			notes: ['These words of R3 are not in the request and are left out: "on the moon"', 'These words of R5 are not in the request and are left out: "..."']
		});
		assert.deepStrictEqual([quotedIn('\u4f60\u597d\u3002', '\u4ed6\u8bf4\uff1a\u4f60\u597d'), quotedIn('home weather', REQUEST), quotedIn('', REQUEST)], [true, false, false]);
	});

	test('results: known by their name, added where they are missing; what is said twice is one', () => {
		const { intake, notes } = checked([
			{ gives: ['The Table'] },
			{ needs: [{ task: 'T1', what: 'the table' }, { task: 'T1', what: 'the TABLE' }, { task: 'T1', what: 'the list' }, { task: 't1', if: 'it is new' }, { task: 'T1', if: 'it is large' }, { task: 'T1', if: 'it is new' }, 'T1', 'T1'] },
			// the same id again: the first one is meant
			{ id: 'T1', needs: [{ task: 'T2', what: 'x' }] }
		]);
		assert.deepStrictEqual({ gives: intake.tasks.map(t => t.gives), needs: intake.tasks.map(needs), notes }, {
			gives: [['The Table', 'the list'], ['x'], []],
			needs: [[], ['T1 data The Table', 'T1 data the list', 'T1 condition it is new and it is large', 'T1 completion'], ['T2 data x']],
			notes: ['T1 also gives "the list", because T2 uses it', 'T2 also gives "x", because T3 uses it']
		});
	});

	test('AI-46: the plan of a real run: "unknown" beside named files keeps nobody waiting', () => {
		// (T2 needs what T1 finds out; T3 and T4 name other files. T4 had waited for T3 all the time)
		const of = (more: readonly string[]) => new Play([
			{ output: 'answer', gives: ['the cause'] }, { changes: ['browser/readerDocumentView.ts', 'browser/media/pdfjsLoader.ts', ...more], needs: [{ task: 'T1', what: 'the cause' }], size: 'large' },
			{ changes: ['browser/readerChatHost.ts', 'browser/media/reader.css', ...more], size: 'large' }, { changes: ['browser/readerTts.ts', ...more], size: 'large' }
		], 5).start();
		assert.deepStrictEqual([of(['unknown']), of([]), of(['Unknown'])], [['T1', 'T3', 'T4'], ['T1', 'T3', 'T4'], ['T1', 'T3', 'T4']]);
	});

	test('AI-46: two tasks that write into the same ticket wait for each other, whatever words stand beside it', () => {
		assert.deepStrictEqual(checked([{ changes: ['src/a.ts', 'DEMO-0133 worklog'] }, { changes: ['src/b.ts', 'Ticket DEMO-0133'] }]).notes, ['T2 waits for T1, because both change DEMO-0133']);
	});

	test('two tasks that change the same file come one after the other', () => {
		const { intake, notes } = checked([{ changes: ['src/a.ts'] }, { changes: ['src/b.ts', './src/a.ts'] }, { changes: ['src/'] }, { changes: ['src/a.ts'], needs: ['T3'] }, { changes: ['unknown'] }, { changes: ['the old files'] }, { changes: ['docs/a.ts'], needs: ['T8'] }, { changes: ['docs'] }]);
		assert.deepStrictEqual({ needs: intake.tasks.map(needs), notes }, {
			// (T3 waits for T2 and so for T1; what is not known yet is no reason to wait: the scheduler looks at it)
			needs: [[], ['T1 logical'], ['T2 logical'], ['T3 completion'], [], [], ['T8 completion'], []],
			notes: ['T2 waits for T1, because both change ./src/a.ts', 'T3 waits for T2, because both change src/']
		});
	});

	test('tickets and files of the request that the plan forgot', () => {
		const names = (request: string, tasks: readonly object[]) => checked(tasks, {}, request).problems;
		const request = 'Do SHOP-0007 and SHOP-0008, look at docs/plan.md and src/a/index.ts and src/b/index.ts. We use Node.js, see https://a.org/x.md, UTF-8.\n```\nother.ts\n```';
		assert.deepStrictEqual([
			namesIn(request),
			names(request, [{ title: 'Do shop-0007', why: 'as plan.md says', changes: ['/p/src/a/index.ts'] }]),
			names(request, [{ title: 'SHOP-0007, SHOP-0008 and SHOP-0070', changes: ['docs', 'src'] }]),
			names('Do SHOP-0007', [{ title: 'Do SHOP-0070 and XSHOP-0007' }])
		], [
			['SHOP-0007', 'SHOP-0008', 'docs/plan.md', 'src/a/index.ts', 'src/b/index.ts'],
			['The request names SHOP-0008, but nothing in the plan mentions it.', 'The request names src/b/index.ts, but nothing in the plan mentions it.'],
			[],
			['The request names SHOP-0007, but nothing in the plan mentions it.']
		]);
	});

	test('many tasks are kept, and it is noted', () => {
		const many = checked(Array.from({ length: 13 }, () => ({})));
		assert.deepStrictEqual([many.intake.tasks.length, many.problems, many.notes, checked(Array.from({ length: 12 }, () => ({}))).notes], [13, [], ['13 tasks were planned'], []]);
	});

	test('no plan at all: the request is one task', () => {
		const small = fallbackIntake('\n Fix the typo in a.ts\nplease');
		assert.deepStrictEqual(small, {
			goal: 'Fix the typo in a.ts', constraints: [], questions: [], commits: false,
			requirements: [{ id: 'R1', title: 'Fix the typo in a.ts', quote: 'Fix the typo in a.ts', doneWhen: ['Everything the request asks for is done'] }],
			tasks: [{ id: 'T1', title: 'Fix the typo in a.ts', why: 'It is what the user asked for', serves: ['R1'], output: 'change', doneWhen: ['Everything the request asks for is done'], gives: [], needs: [], changes: ['unknown'], size: 'small' }]
		});
		assert.deepStrictEqual([
			fallbackIntake('Fix a.ts and b.ts').tasks[0].size, fallbackIntake('x'.repeat(401)).tasks[0].size, fallbackIntake('x'.repeat(400)).tasks[0].size,
			fallbackIntake('x'.repeat(130)).goal.length, fallbackIntake('').goal
		], ['large', 'large', 'small', 120, 'The request']);
	});
});

suite('AI-07 jobGraph: files', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the same file, or a folder with it in it', () => {
		const same: readonly (readonly [string, string])[] = [
			['src/a.ts', './src/a.ts'], ['src/a.ts', 'SRC/A.ts'], ['src', 'src/x/a.ts'], ['src/', 'src'], ['src/**/*.ts', 'src/x/a.ts'], ['src\\a.ts', 'src/a.ts'], ['src/x/../a.ts', 'src/a.ts'],
			['src/a.ts (new)', '`src/a.ts`'], ['src/a.ts:12', 'src/a.ts'], ['src/a.ts', '/Users/me/p/src/a.ts'], ['/Users/me/p/src', 'src/a.ts'], ['.', 'src/a.ts'], ['~/p/a.ts', '/Users/me/p/a.ts'], ['/', 'src/a.ts'], ['.', '/Users/me/p/a.ts']
		];
		const other: readonly (readonly [string, string])[] = [
			['src/a.ts', 'src/b.ts'], ['src', 'src2/a.ts'], ['a.ts', 'src/a.ts'], ['src/a.ts', '/Users/me/p/lib/a.ts'], ['/Users/me/p/a.ts', '/Users/me/q/a.ts'], ['docs', 'src/a.ts']
		];
		assert.deepStrictEqual([same.filter(([a, b]) => !samePlace(a, b) || !samePlace(b, a)), other.filter(([a, b]) => samePlace(a, b) || samePlace(b, a))], [[], []]);
	});

	test('which tasks may be worked on at the same time', () => {
		const { job } = new Play([
			{ changes: ['src/a.ts'] }, { changes: ['src/'] }, { changes: ['docs/x.md'] }, { changes: ['unknown'] }, { output: 'answer', changes: [] }, { changes: [] }
		]);
		const beside = () => job.tasks.map(a => job.tasks.filter(b => b !== a && mayRunTogether(a, b)).map(b => b.id).join(' '));
		assert.deepStrictEqual(beside(), ['T3 T5 T6', 'T3 T5 T6', 'T1 T2 T5 T6', 'T5 T6', 'T1 T2 T3 T4 T6', 'T1 T2 T3 T4 T5']);
		// the plan of a task says it better than the first guess
		for (const ev of [{ e: 'plan', task: 'T4', v: 1, by: 'planner' }, { e: 'step', id: 'T4/S1', title: 's', expected: [], files: ['docs/x.md'] }] satisfies JobEventInput[]) {
			applyJobEvent(job, { ...ev, at: AT });
		}
		assert.deepStrictEqual(beside(), ['T3 T4 T5 T6', 'T3 T4 T5 T6', 'T1 T2 T5 T6', 'T1 T2 T5 T6', 'T1 T2 T3 T4 T6', 'T1 T2 T3 T4 T5']);
	});

	test('AI-46: what is named decides which tasks wait; words with a ticket in them are that ticket', () => {
		const beside = (one: readonly string[][], two: readonly string[], changes: readonly string[] = ['src/a.ts', 'DEMO-0133']) => {
			const { job } = new Play([{ changes: [...changes] }, { changes: [...two] }]);
			for (const ev of [{ e: 'plan', task: 'T1', v: 1, by: 'planner' }, ...one.map((files, i) => ({ e: 'step' as const, id: `T1/S${i + 1}`, title: 's', expected: [], files }))] satisfies JobEventInput[]) {
				applyJobEvent(job, { ...ev, at: AT });
			}
			return mayRunTogether(job.tasks[0], job.tasks[1]) && mayRunTogether(job.tasks[1], job.tasks[0]);
		};
		const real = [['src/a.ts'], [], ['/tmp/check/ (pictures)'], ['DEMO-0133 worklog']];
		assert.deepStrictEqual({
			asInTheRealRun: beside(real, ['src/b.ts', 'DEMO-0136']), sameFile: beside(real, ['src/a.ts']), sameTicket: beside(real, ['DEMO-0133']), wordsOnBothSides: beside(real, ['The description of DEMO-0133']),
			// allow-any-unicode-next-line
			inChinese: beside([['src/a.ts'], ['票 DEMO-0133 的工作记录']], ['src/b.ts']), twoTickets: beside([['src/a.ts'], ['DEMO-0133 and DEMO-0134']], ['DEMO-0134']),
			unknownBeside: beside([['src/a.ts'], ['Unknown.'], ['unknown files in src/']], ['src/b.ts']),
			// there are more files, and nobody knows which
			wordsBeside: beside([['src/a.ts'], ['all files that import it']], ['src/b.ts']), filesOfATicket: beside([['src/a.ts'], ['the files of DEMO-0133']], ['src/b.ts']),
			aStandard: beside([[], []], ['src/b.ts'], ['the ISO-8601 dates']), noFileAnywhere: beside([[], []], ['src/b.ts'], ['the old log files']), unknown: beside([[], []], ['src/b.ts'], ['unknown']), aFileOfThatName: beside([['src/unknown.ts'], ['unknown.ts']], ['unknown.ts'])
		}, {
			asInTheRealRun: true, sameFile: false, sameTicket: false, wordsOnBothSides: false, inChinese: true, twoTickets: false, unknownBeside: true, wordsBeside: false, filesOfATicket: false, aFileOfThatName: false, aStandard: false, noFileAnywhere: false, unknown: false
		});
	});
});

suite('AI-07 jobGraph: who can begin, and why not', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a result is enough as soon as it is there, an end only when it is reached; also when the rest failed later', () => {
		const p = new Play([{ gives: ['the table', 'the list'] }, { needs: [{ task: 'T1', what: 'the table' }] }, { needs: ['T1'] }, { needs: [{ task: 'T1', what: 'the list' }] }]);
		const before = p.states();
		p.start();
		p.give('T1', 'The table', 'a | b');
		const given = p.states();
		// T2 has not begun when T1 fails: what it needs is there and was checked, so it can
		p.end('T1', 'failed', 'the list is empty');
		assert.deepStrictEqual({ before, given, failed: p.states(), text: givenResult(p.job, 'T1', 'the TABLE')?.text }, {
			before: ['T1 ready', 'T2 blocked: Waits for "the table" from T1', 'T3 blocked: Waits for T1', 'T4 blocked: Waits for "the list" from T1'],
			given: ['T1 running', 'T2 ready', 'T3 blocked: Waits for T1', 'T4 blocked: Waits for "the list" from T1'],
			failed: ['T1 failed: the list is empty', 'T2 ready', 'T3 blocked: Needs T1, which was not finished', 'T4 blocked: Needs "the list" from T1, which was not finished'],
			text: 'a | b'
		});
	});

	test('only the order matters: a task that ended badly or cannot go on now is no reason to wait', () => {
		const same = { changes: ['a.ts'] };
		const p = new Play([same, { ...same, needs: [{ task: 'T1' }] }, { ...same }, { ...same }]);
		p.add({ e: 'need', task: 'T3', on: 'T1', kind: 'logical', state: 'open' }, { e: 'need', task: 'T4', on: 'T3', kind: 'logical', state: 'open' });
		p.refresh();
		const seen = [p.states('T2', 'T3', 'T4')];
		p.start();
		p.leave('T1', aside('T1'));
		seen.push(p.states());
		p.start();
		p.end('T3', 'failed', 'it is wrong');
		seen.push(p.states('T3', 'T4'));
		// T1 is taken up again: it stands before T4 no more, but T2 can wait for it again
		p.start();
		p.add({ e: 'unblocked', task: 'T1' });
		p.refresh();
		seen.push(p.states());
		assert.deepStrictEqual(seen, [
			['T2 blocked: Waits for T1', 'T3 blocked: Waits for T1 (it also changes a.ts)', 'T4 blocked: Waits for T3 (it also changes a.ts)'],
			['T1 blocked: nothing helped', 'T2 blocked: Waits for T1', 'T3 ready', 'T4 blocked: Waits for T3 (it also changes a.ts)'],
			['T3 failed: it is wrong', 'T4 ready'],
			['T1 queued: Waits for T4, which also changes a.ts', 'T2 blocked: Waits for T1', 'T3 failed: it is wrong', 'T4 running']
		]);
		// T2 can never begin, so T3 does not wait for it either
		const q = new Play([{}, { ...same, needs: ['T1'] }, same]);
		q.add({ e: 'need', task: 'T3', on: 'T2', kind: 'logical', state: 'open' });
		q.start();
		assert.deepStrictEqual(q.end('T1', 'failed').states(), ['T1 failed', 'T2 blocked: Needs T1, which was not finished', 'T3 ready']);
	});

	test('a task that began although the order was another one', () => {
		const p = new Play([{ changes: ['a.ts'] }, { changes: ['a.ts'], size: 'large' }, {}]);
		p.add({ e: 'need', task: 'T2', on: 'T1', kind: 'logical', state: 'open' });
		p.refresh();
		p.start();
		p.leave('T1', aside('T1'));
		p.start();
		p.add({ e: 'unblocked', task: 'T1' });
		// T2 keeps what it began with, in parts too
		const seen = [p.refresh().states('T1', 'T2')];
		const q = new Play([]);
		Object.assign(q.job, JSON.parse(JSON.stringify(p.job)));
		seen.push(q.leave('T2', { e: 'need', task: 'T2', on: 'T3', kind: 'completion', state: 'open' }).states('T1', 'T2'));
		const { parts } = checkSplit(p.job, p.task('T2'), { parts: [{ title: 'p1', changes: ['a.ts'] }, { title: 'p2', changes: [] }] });
		p.leave('T2', ...splitEvents(p.task('T2'), parts, ''), aside('T2.1'), aside('T2.2'));
		seen.push(p.states('T1', 'T2'));
		p.add({ e: 'unblocked', task: 'T2.1' });
		seen.push(p.refresh().states('T1', 'T2'));
		assert.deepStrictEqual(seen, [
			['T1 queued: Waits for T2, which also changes a.ts', 'T2 analyzing'],
			['T1 ready', 'T2 blocked: Waits for T1 (it also changes a.ts) and T3'],
			['T1 ready', 'T2 blocked: Its part T2.1: nothing helped'],
			['T1 ready', 'T2 running']
		]);
	});

	test('a task needs one that comes after it in the same file: only what is in its way gives way', () => {
		const same = { changes: ['a.ts'] };
		const p = new Play([same, same, same, {}, same, { needs: ['T2'] }]);
		const after = (task: string, on: string): JobEventInput => ({ e: 'need', task, on, kind: 'logical', state: 'open' });
		p.add(after('T2', 'T1'), after('T3', 'T2'), { e: 'need', task: 'T4', on: 'T5', kind: 'completion', state: 'open' }, after('T5', 'T4'));
		p.refresh();
		p.start();
		assert.ok(mayWaitFor(p.job, 'T1', 'T6'));
		p.leave('T1', { e: 'need', task: 'T1', on: 'T3', kind: 'completion', state: 'open' });
		assert.deepStrictEqual(p.states(), [
			'T1 blocked: Waits for T3', 'T2 ready', 'T3 blocked: Waits for T2 (it also changes a.ts)', 'T4 blocked: Waits for T5', 'T5 queued: Waits for T2, which also changes a.ts', 'T6 blocked: Waits for T2'
		]);
	});

	test('a condition is asked once, when the task it looks at is done; what is not needed is out of the way of the others', () => {
		const p = new Play([
			{ gives: ['the list'] }, { gives: ['the driver'], needs: [{ task: 'T1', what: 'the list', if: 'the driver is missing' }] }, { needs: [{ task: 'T2', what: 'the driver' }] },
			{ needs: [{ task: 'T2', if: 'the driver is old' }] }, { needs: [{ task: 'T1', if: 'the list is long' }] }
		]);
		const due = [p.due()];
		p.start();
		p.give('T1', 'the list');
		due.push(p.due());
		p.end('T1');
		due.push(p.due());
		p.holds('T2', 'T1', false, 'the driver is in the list');
		p.holds('T5', 'T1', true);
		due.push(p.due());
		assert.deepStrictEqual({ due, states: p.states(), needs: p.job.tasks.slice(1).map(t => t.needs.map(n => [n.state, n.why])) }, {
			due: [[], [], ['T2: the driver is missing (T1)', 'T5: the list is long (T1)'], []],
			states: ['T1 completed', 'T2 cancelled: Not needed: the driver is in the list', 'T3 ready', 'T4 cancelled: Not needed: T2 was not needed', 'T5 ready'],
			needs: [[['not_met', 'the driver is in the list']], [['met', 'T2 was not needed']], [['not_met', 'T2 was not needed']], [['met', undefined]]]
		});
	});

	test('the condition of a task that failed is asked when it is done after all', () => {
		const p = new Play([{}, { needs: [{ task: 'T1', if: 'it is red' }] }]);
		p.start();
		p.end('T1', 'cancelled', 'Stopped');
		const seen = [[...p.states(), ...p.due()]];
		p.add({ e: 'task_state', task: 'T1', state: 'draft' });
		p.refresh();
		p.start();
		seen.push([...p.states(), ...p.due()]);
		p.end('T1');
		seen.push([...p.states(), ...p.due()]);
		const q = new Play([{}, { needs: [{ task: 'T1', if: 'it is red' }] }]);
		q.start();
		assert.deepStrictEqual(q.end('T1', 'failed').end('T1').due(), ['T2: it is red (T1)']);
		assert.deepStrictEqual(seen, [
			['T1 cancelled: Stopped', 'T2 blocked: Needs T1 (it shows whether this is needed), which was not finished'],
			['T1 running', 'T2 blocked: Waits for T1 (it shows whether this is needed)'],
			['T1 completed', 'T2 blocked: Waits for T1 (it shows whether this is needed)', 'T2: it is red (T1)']
		]);
	});

	test('several needs in one sentence', () => {
		const p = new Play([{ gives: ['x'] }, {}, {}, { needs: [{ task: 'T1', what: 'x' }, 'T2', 'T3'] }]);
		const open = p.states('T4');
		p.start();
		p.end('T1', 'failed');
		p.end('T2', 'cancelled');
		assert.deepStrictEqual([open, p.states('T4')], [['T4 blocked: Waits for "x" from T1, T2 and T3'], ['T4 blocked: Needs "x" from T1 and T2, which were not finished']]);
	});

	test('1, 2 or 4 workers: who begins, in which order, and what the others wait for', () => {
		// T5 has the longest row of tasks behind it, T2 one; the others none
		const tasks = [{}, {}, { needs: ['T2'] }, {}, {}, { needs: ['T5'] }, { needs: ['T6'] }];
		assert.deepStrictEqual([1, 2, 4, 0].map(workers => {
			const p = new Play(tasks, workers);
			return [p.start(), p.states().filter(s => !s.includes(' blocked')), nextTasks(p.job, p.running, workers).length];
		}), [
			[['T5'], ['T1 queued: Waits for its turn: the tasks are done one after the other', 'T2 queued: Waits for its turn: the tasks are done one after the other', 'T4 queued: Waits for its turn: the tasks are done one after the other', 'T5 running'], 0],
			[['T5', 'T2'], ['T1 queued: Waits for its turn: 2 tasks are worked on at the same time', 'T2 running', 'T4 queued: Waits for its turn: 2 tasks are worked on at the same time', 'T5 running'], 0],
			[['T5', 'T2', 'T1', 'T4'], ['T1 running', 'T2 running', 'T4 running', 'T5 running'], 0],
			[['T5'], ['T1 queued: Waits for its turn: the tasks are done one after the other', 'T2 queued: Waits for its turn: the tasks are done one after the other', 'T4 queued: Waits for its turn: the tasks are done one after the other', 'T5 running'], 0]
		]);
	});

	test('the order of the plan counts for the tenth task too; the parts of a task others wait for, or that is put together, come first', () => {
		const began = [new Play(Array.from({ length: 10 }, () => ({})), 2).start()];
		for (const [tasks, join] of [[[{}, { size: 'large' }, { needs: ['T2'] }], ''], [[{}, { size: 'large' }], 'Put them together']] as const) {
			const p = new Play(tasks, 1);
			p.add(aside('T1'));
			p.refresh();
			began.push(p.start());
			p.leave('T2', ...splitEvents(p.task('T2'), checkSplit(p.job, p.task('T2'), { parts: ['p1', 'p2'] }).parts, join), { e: 'unblocked', task: 'T1' });
			began.push(p.start());
		}
		assert.deepStrictEqual(began, [['T1', 'T2'], ['T2'], ['T2.1'], ['T2'], ['T2.1']]);
	});

	test('the same file is never changed by two at once; an answer runs beside anything', () => {
		const p = new Play([{ changes: ['src'], size: 'large' }, { changes: ['src/a.ts'] }, { changes: ['unknown'] }, { output: 'answer' }, { changes: ['b.md'] }]);
		const began = [p.start()];
		const states = p.states();
		p.end('T1');
		began.push(p.start());
		p.end('T2');
		p.end('T5');
		began.push(p.start());
		assert.deepStrictEqual({ states, began, last: p.states() }, {
			states: ['T1 analyzing', 'T2 queued: Waits for T1, which also changes src/a.ts', 'T3 queued: Waits for T1: it is not known yet which files this task changes', 'T4 running', 'T5 running'],
			began: [['T1', 'T4', 'T5'], ['T2'], ['T3']],
			last: ['T1 completed', 'T2 completed', 'T3 running', 'T4 running', 'T5 completed']
		});
	});

	test('AI-25: whether the user can have a task begin now, and why not in one sentence', () => {
		const p = new Play([{ changes: ['src/a.ts'] }, { changes: ['src/a.ts', 'b.ts'] }, { needs: ['T1', 'T5'] }, {}, {}, { changes: ['unknown'] }, { needs: ['T8'] }, {}, { size: 'large' }, {}, {}, { needs: ['T1'] }], 1);
		p.running.add('T1');
		p.refresh().end('T4').end('T8', 'failed');
		p.add(...splitEvents(p.task('T9'), checkSplit(p.job, p.task('T9'), { parts: ['p1', 'p2'] }).parts, ''), aside('T10'),
			{ e: 'question', id: 'Q1', question: 'Which one?', task: 'T11' }, { e: 'blocker', task: 'T11', kind: 'user', what: 'Which one?', question: 'Q1' });
		p.refresh();
		const unknown = { why: 'T1 is being worked on, and it is not known yet whether both change the same files.' };
		const now = () => Object.fromEntries([...p.job.tasks.map(t => t.id), 'T99'].map(id => [id, canStartNow(p.job, id)]));
		assert.deepStrictEqual(now(), {
			T1: { why: 'It is being worked on now.' }, T2: { why: 'T1 is changing the same file: src/a.ts.' }, T3: { why: 'T1 and T5 have to be done first.' }, T4: { why: 'It is done already.' }, T5: {},
			T6: unknown, T7: { why: 'It needs T8, which was not finished.' }, T8: { why: 'It has ended.' },
			T9: { why: 'It was split into parts. Start one of them.' }, T10: { again: true }, T11: { why: 'It waits for your answer.' }, T12: { why: 'T1 has to be done first.' }, 'T9.1': unknown, 'T9.2': unknown, T99: { why: 'There is no task T99.' }
		});
		p.add({ e: 'end', state: 'stopped' });
		assert.deepStrictEqual([...new Set(Object.values(now()).map(x => x.why))], ['The run has ended.', 'There is no task T99.']);
	});

	test('AI-25: what the user starts begins beside the others when every place is taken, once; then as many as before', () => {
		const p = new Play([{}, {}, {}, {}, {}, {}], 2);
		const run = { job: p.job, add: (ev: JobEventInput) => { const event = { ...ev, at: AT } as JobEvent; applyJobEvent(p.job, event); return event; } };
		const next = (extra: number) => nextTasks(p.job, p.running, 2, extra).map(t => t.id);
		p.start();
		const clicks = [startNow(run, 'T5'), startNow(run, 'T5'), startNow(run, 'T1')];
		const began = [next(0)];
		p.running.add('T5');
		p.refresh();
		// (the click is over: it is a running task like the others)
		began.push([String(p.task('T5').startNow)], next(1));
		p.end('T1');
		began.push(next(1));
		p.running.add('T3');
		p.refresh().end('T5');
		began.push(next(0));
		p.end('T2');
		began.push(next(0));
		assert.deepStrictEqual({ clicks, began }, {
			clicks: [{}, { why: 'It is starting now.' }, { why: 'It is being worked on now.' }],
			began: [['T5'], ['undefined'], [], ['T3'], [], ['T4']]
		});
	});

	test('AI-25: only the order was in the way: what the user starts comes first, and the other one waits for it', () => {
		const p = new Play([{ changes: ['z.ts'] }, { changes: ['a.ts'] }, { changes: ['a.ts'] }], 1);
		p.add({ e: 'need', task: 'T3', on: 'T2', kind: 'logical', state: 'open' });
		p.running.add('T1');
		p.refresh();
		const before = p.states('T3');
		assert.deepStrictEqual(startNow({ job: p.job, add: ev => { const event = { ...ev, at: AT } as JobEvent; applyJobEvent(p.job, event); return event; } }, 'T3'), {});
		p.refresh();
		assert.deepStrictEqual([before, nextTasks(p.job, p.running, 1).map(t => t.id)], [['T3 blocked: Waits for T2 (it also changes a.ts)'], ['T3']]);
		p.running.add('T3');
		p.refresh().end('T1');
		assert.deepStrictEqual([p.start(), p.states('T2', 'T3'), canStartNow(p.job, 'T2')], [[], ['T2 queued: Waits for T3, which also changes a.ts', 'T3 running'], { why: 'T3 is changing the same file: a.ts.' }]);
	});

	test('a task that is worked on keeps its state and what it got', () => {
		const p = new Play([{ gives: ['x'] }, { needs: [{ task: 'T1', what: 'x' }], size: 'large' }]);
		p.start();
		p.end('T1');
		p.start();
		const looking = p.states('T2');
		p.add({ e: 'task_state', task: 'T2', state: 'running', why: 'the plan is there' });
		// T1 is opened again meanwhile
		p.add({ e: 'task_state', task: 'T1', state: 'draft' });
		assert.deepStrictEqual([looking, p.refresh().states()], [['T2 analyzing'], ['T1 ready', 'T2 running: the plan is there']]);
	});

	test('a task needs another one after it began: it waits, comes back, and is never in a ring', () => {
		const p = new Play([{ changes: ['a.ts'] }, { changes: ['b.ts'] }, { changes: ['a.ts'], needs: ['T2'] }, { needs: ['T1'] }]);
		p.add({ e: 'need', task: 'T3', on: 'T1', kind: 'logical', state: 'open' });
		p.refresh();
		p.start();
		// T4 waits for T1; T3 only comes after it, because both change a.ts: this order gives way
		const may = ['T1', 'T2', 'T3', 'T4', 'T9'].map(on => mayWaitFor(p.job, 'T1', on));
		p.leave('T1', { e: 'need', task: 'T1', on: 'T3', kind: 'completion', state: 'open', why: 'it writes the names' });
		const seen = [p.states()];
		p.end('T2');
		seen.push(p.states());
		p.start();
		p.end('T3');
		seen.push(p.states());
		assert.deepStrictEqual({ may, seen, others: [mayWaitFor(p.job, 'T4', 'T2'), mayWaitFor(p.job, 'T1', 'T4')] }, {
			may: [false, true, true, false, false],
			seen: [
				['T1 blocked: Waits for T3', 'T2 running', 'T3 blocked: Waits for T2', 'T4 blocked: Waits for T1'],
				['T1 blocked: Waits for T3', 'T2 completed', 'T3 ready', 'T4 blocked: Waits for T1'],
				['T1 ready', 'T2 completed', 'T3 completed', 'T4 blocked: Waits for T1']
			],
			others: [true, false]
		});
	});

	test('the result of a finished task was not good enough: its repair comes first', () => {
		const p = new Play([{ gives: ['x'], changes: ['a.ts'] }, { needs: [{ task: 'T1', what: 'x' }] }]);
		p.start();
		p.end('T1');
		p.start();
		const id = nextTaskId(p.job);
		p.leave('T2',
			{ e: 'task', id, title: 'Correct T1', serves: ['R1'], output: 'change', doneWhen: ['x has names'], changes: ['a.ts'], size: 'small', by: 'repair', repairs: 'T1' },
			{ e: 'need', task: 'T2', on: id, kind: 'completion', state: 'open' });
		const seen = [p.states(), p.start()];
		const failed = new Play([]);
		Object.assign(failed.job, JSON.parse(JSON.stringify(p.job)));
		failed.end(id, 'failed', 'no names anywhere');
		p.end(id);
		assert.deepStrictEqual([...seen, p.states(), failed.states(), [p.job, failed.job].map(j => j.requirements[0].state)], [
			['T1 completed', 'T2 blocked: Waits for T3', 'T3 ready'], ['T3'],
			['T1 completed', 'T2 ready', 'T3 completed'],
			['T1 completed', 'T2 blocked: Needs T3, which was not finished', 'T3 failed: no names anywhere'],
			['open', 'open']
		]);
	});

	test('a task that has not begun waits for the repair of a result it needs; one that is at work goes on, and a repair that failed is in nobody\'s way', () => {
		const needs = [{ task: 'T1', what: 'x' }];
		const p = new Play([{ gives: ['x'], changes: ['a.ts'] }, { needs }, { needs, changes: ['b.ts'] }, { needs, changes: ['c.ts'] }], 2);
		p.start();
		p.end('T1');
		const begun = p.start();
		const id = nextTaskId(p.job);
		p.leave('T2',
			{ e: 'task', id, title: 'Correct T1', serves: ['R1'], output: 'change', doneWhen: ['x has names'], changes: ['a.ts'], size: 'small', by: 'repair', repairs: 'T1' },
			{ e: 'need', task: 'T2', on: id, kind: 'completion', state: 'open' });
		const seen = [p.states()];
		p.start();
		p.end(id, 'failed', 'no names anywhere');
		assert.deepStrictEqual([begun, ...seen, p.states().slice(1, 4)], [
			['T2', 'T3'],
			['T1 completed', 'T2 blocked: Waits for T5', 'T3 running', 'T4 blocked: Waits for "x" from T1 (T5 corrects it first)', 'T5 ready'],
			['T2 blocked: Needs T5, which was not finished', 'T3 running', 'T4 ready']
		]);
	});

	test('a requirement whose tasks have ended, and not all well, is not or partly met; work for it opens it again', () => {
		const p = new Play([{ for: ['R1', 'R2'] }, { for: ['R2'] }, { for: ['R3', 'R4'] }, { for: ['R4'] }], 4, ['r1', 'r2', 'r3', 'r4'].map((title, i) => ({ id: `R${i + 1}`, title })));
		const states = () => p.job.requirements.map(r => [r.state, ...(r.why ? [r.why] : [])].join(': '));
		p.start();
		p.end('T1', 'failed');
		const seen = [states()];
		p.end('T2');
		p.end('T3');
		p.add({ e: 'req_state', id: 'R4', state: 'dropped' });
		p.end('T4', 'failed');
		seen.push(p.refresh() && states());
		p.add({ e: 'task_state', task: 'T1', state: 'draft' }, aside('T1'));
		seen.push(p.refresh() && states());
		p.add({ e: 'unblocked', task: 'T1' });
		seen.push(p.refresh() && states());
		assert.deepStrictEqual(seen, [
			['not_met: T1 was not finished', 'open', 'open', 'open'],
			['not_met: T1 was not finished', 'partly: T1 was not finished', 'open', 'dropped'],
			['not_met: T1 was not finished', 'partly: T1 was not finished', 'open', 'dropped'],
			['open', 'open', 'open', 'dropped']
		]);
	});
});

suite('AI-07 jobGraph: a task in parts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const split = (p: Play, id: string, parts: readonly object[], join = '') => {
		const checked = checkSplit(p.job, p.task(id), { parts: parts.map((t, i) => ({ title: `p${i + 1}`, done_when: ['d'], changes: [], ...t })), join });
		assert.deepStrictEqual(checked.problems, []);
		p.leave(id, ...splitEvents(p.task(id), checked.parts, checked.join));
	};

	test('the parts are checked like a plan', () => {
		const p = new Play([{ output: 'answer', size: 'large' }]);
		const check = (args: Record<string, unknown>, id = 'T1') => checkSplit(p.job, p.task(id), args);
		const good = check({ parts: [{ title: 'one', gives: ['x'] }, { title: 'two', needs: [1, { part: 'part 1', what: 'x' }] }, { title: 'three', done_when: ['d'], needs: ['#1', 'T1.1'], changes: ['a.ts'], size: 'large' }], join: ' Put them  together ' });
		assert.deepStrictEqual(good, {
			parts: [
				{ id: 'T1.1', title: 'one', why: '', serves: ['R1'], output: 'answer', doneWhen: ['one'], gives: ['x'], needs: [], changes: [], size: 'small' },
				{ id: 'T1.2', title: 'two', why: '', serves: ['R1'], output: 'answer', doneWhen: ['two'], gives: [], needs: [{ on: 'T1.1', kind: 'completion' }, { on: 'T1.1', kind: 'data', what: 'x' }], changes: [], size: 'small' },
				{ id: 'T1.3', title: 'three', why: '', serves: ['R1'], output: 'change', doneWhen: ['d'], gives: [], needs: [{ on: 'T1.1', kind: 'completion' }], changes: ['a.ts'], size: 'large' }
			], join: 'Put them together', problems: []
		} satisfies ReturnType<typeof checkSplit>);
		const problems = [
			check({ parts: [{ title: 'one' }] }), check({}), check({ parts: ['one', { title: 'two', needs: [1] }] }), check({ parts: [{ title: 'one', changes: ['a.ts'] }, { title: 'two', changes: ['a.ts'] }] }),
			check({ parts: ['one', { title: 'two', needs: [2, 7] }, 'three'], join: 'none' })
		].map(c => [c.join, ...c.problems.map(x => x.split(':')[0])]);
		split(p, 'T1', [{}, {}]);
		problems.push(check({ parts: ['a', 'b'] }).problems.map(x => x.split(':')[0]));
		p.start();
		split(p, 'T1.1', [{}, {}]);
		problems.push(check({ parts: ['a', 'b'] }, 'T1.1.2').problems.map(x => x.split(':')[0]));
		const inARow = 'Each part has to wait for another one (it needs its result, or both change the same file), so nothing can be done at the same time';
		assert.deepStrictEqual(problems, [
			['', 'That is one piece of work'], ['', 'That is one piece of work'], ['', inARow], ['', inARow],
			['', 'part 2 needs "part 7", which is no part', 'part 2 needs itself.'],
			['This task was split already.'], ['This task is a part of a part and is not split any further']
		]);
	});

	test('it runs while its parts do and is done with them: their results, files and what it promised', () => {
		const p = new Play([{ gives: ['the names', 'the end'], size: 'large' }, { needs: [{ task: 'T1', what: 'the names' }] }, { needs: ['T1'] }], 2);
		p.start();
		split(p, 'T1', [{ gives: ['the names'] }, { gives: ['The End'], needs: [1] }, {}]);
		const seen = [p.states()];
		seen.push(p.start());
		p.give('T1.1', 'the names', 'Ann, Bob');
		seen.push(p.states('T2', 'T3'));
		p.leave('T1.1', { e: 'result', task: 'T1.1', text: 'first', files: [{ path: 'a.ts', change: 'created' }, { path: 'b.ts', change: 'changed' }] }, { e: 'task_state', task: 'T1.1', state: 'completed' });
		seen.push(p.start());
		p.end('T1.3');
		p.give('T1.2', 'The End');
		p.leave('T1.2', { e: 'result', task: 'T1.2', text: '', files: [{ path: 'a.ts', change: 'changed' }, { path: 'b.ts', change: 'deleted' }] }, { e: 'task_state', task: 'T1.2', state: 'completed' });
		seen.push(p.states());
		const { result, files, artifacts } = p.task('T1');
		assert.deepStrictEqual({ seen, result, files, artifacts }, {
			seen: [
				['T1 running', 'T2 blocked: Waits for "the names" from T1', 'T3 blocked: Waits for T1', 'T1.1 ready', 'T1.2 blocked: Waits for T1.1', 'T1.3 ready'],
				['T1.1', 'T1.3'],
				['T2 queued: Waits for its turn: 2 tasks are worked on at the same time', 'T3 blocked: Waits for T1'],
				['T1.2'],
				['T1 completed', 'T2 ready', 'T3 ready', 'T1.1 completed', 'T1.2 completed', 'T1.3 completed']
			],
			result: 'p1:\nfirst\n\np2:\n\np3:\nresult of T1.3',
			files: [{ path: 'a.ts', change: 'created' }, { path: 'b.ts', change: 'deleted' }],
			artifacts: [{ name: 'the names', from: 'T1.1/S1', text: 'Ann, Bob' }, { name: 'the end', from: 'T1.2/S1', text: undefined }]
		});
	});

	test('with something to put together it begins again when all parts are done', () => {
		const p = new Play([{ size: 'large', changes: ['a.ts'] }, { changes: ['a.ts'] }]);
		p.start();
		split(p, 'T1', [{ changes: ['a.ts'] }, {}], 'Put the pages together');
		p.start();
		p.end('T1.1');
		p.end('T1.2');
		// T2 was free to change a.ts when T1.1 had ended
		const seen = [p.states('T1', 'T2'), p.start(), p.states('T1', 'T2')];
		p.end('T1');
		assert.deepStrictEqual([...seen, p.states('T1', 'T2')], [
			['T1 ready: Its parts are done, now they are put together', 'T2 queued: Waits for T1, which also changes a.ts'], ['T1'],
			['T1 running', 'T2 queued: Waits for T1, which also changes a.ts'], ['T1 completed', 'T2 ready']
		]);
	});

	test('parts that fail, cannot go on, were stopped or are not needed', () => {
		const play = (then: (p: Play) => void) => {
			const p = new Play([{ size: 'large' }, { needs: ['T1'], for: [] }]);
			p.start();
			split(p, 'T1', [{}, {}, { needs: [2] }], 'Put them together');
			p.start();
			then(p);
			return [...p.states('T1', 'T2', 'T1.3'), ...p.job.requirements.flatMap(r => r.why ?? [])];
		};
		assert.deepStrictEqual([
			play(p => p.leave('T1.1', aside('T1.1'))),
			play(p => p.leave('T1.1', aside('T1.1')).leave('T1.2', aside('T1.2', 'no key'))),
			play(p => p.end('T1.1', 'failed', 'it is not possible').end('T1.2')),
			play(p => p.end('T1.1', 'failed', 'it is not possible').end('T1.2').end('T1.3')),
			play(p => p.end('T1.1').end('T1.2').end('T1.3', 'cancelled')),
			play(p => p.end('T1.1').end('T1.2', 'failed').end('T1.3', 'failed').end('T1.2', 'draft'))
		], [
			['T1 running', 'T2 blocked: Waits for T1', 'T1.3 blocked: Waits for T1.2'],
			['T1 blocked: Its part T1.1: nothing helped', 'T2 blocked: Waits for T1', 'T1.3 blocked: Waits for T1.2'],
			['T1 running', 'T2 blocked: Waits for T1', 'T1.3 ready'],
			['T1 failed: Its part T1.1 was not finished: it is not possible', 'T2 blocked: Needs T1, which was not finished', 'T1.3 completed', 'T1 was not finished'],
			['T1 cancelled: Its part T1.3 was cancelled', 'T2 blocked: Needs T1, which was not finished', 'T1.3 cancelled', 'T1 was not finished'],
			['T1 running', 'T2 blocked: Waits for T1', 'T1.3 failed']
		]);
	});

	test('a split task whose parts are all not needed is not needed', () => {
		const p = new Play([{ size: 'large' }, { size: 'large' }, { needs: ['T2'] }]);
		p.start();
		split(p, 'T2', [{}, {}]);
		p.add({ e: 'need', task: 'T2.1', on: 'T1', kind: 'condition', when: 'c', state: 'open' }, { e: 'need', task: 'T2.2', on: 'T1', kind: 'condition', when: 'c', state: 'open' });
		p.end('T1');
		p.holds('T2.1', 'T1', false);
		const half = p.states('T2');
		p.holds('T2.2', 'T1', false);
		assert.deepStrictEqual([half, p.states()], [
			['T2 running'],
			['T1 completed', 'T2 cancelled: Not needed: none of its parts was needed', 'T3 ready', 'T2.1 cancelled: Not needed: this is not so: c', 'T2.2 cancelled: Not needed: this is not so: c']
		]);
	});

	test('nobody waits for a task that holds him; new ids count on', () => {
		const p = new Play([{ size: 'large' }, { needs: ['T1'] }]);
		p.start();
		split(p, 'T1', [{}, {}, { needs: [2] }]);
		const one = new Play([{ size: 'large' }]);
		one.start();
		split(one, 'T1', [{}, {}]);
		p.add({ e: 'plan', task: 'T2', v: 1, by: 'planner' }, { e: 'step', id: 'T2/S9', title: 's', expected: [] }, { e: 'step', id: 'T2/S10', title: 's', expected: [] },
			{ e: 'case', id: 'T2/S9/C2', covers: 'x', what: 'x', how: 'look', kind: 'new', by: 'verifier' });
		assert.deepStrictEqual({
			waits: ['T1', 'T2', 'T1.1', 'T1.2', 'T1.3'].map(on => mayWaitFor(p.job, 'T1.2', on)),
			ids: [nextTaskId(one.job), nextTaskId(p.job), nextTaskId(p.job, 'T1'), nextTaskId(p.job, 'T1.2'), nextStepId(p.task('T2')), nextStepId(p.task('T1')), nextCaseId(stepOf(p.job, 'T2/S9')!), nextCaseId(stepOf(p.job, 'T2/S10')!)]
		}, {
			waits: [false, false, true, false, false],
			ids: ['T2', 'T3', 'T1.4', 'T1.2.1', 'T2/S11', 'T1/S1', 'T2/S9/C3', 'T2/S10/C1']
		});
	});
});

/*
 * Random jobs with random ends of their tasks, played as the engine plays them: tasks give results early, are split, find
 * out that they need another task or that a finished result must be corrected, fail, are set aside, ask the user; the work
 * is stopped and continued. What must always be true is looked at without the code that is tested. The same number is
 * always the same job. (40,000 jobs were played when this was written; the small number here is for every day.)
 */
suite('AI-07 jobGraph: jobs by chance', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const JOBS = 100;
	const FILES = ['src/a.ts', 'src/b.ts', 'src', 'docs/x.md', 'docs', 'unknown'];

	const over = (a: string, b: string) => a === b || a === 'unknown' || b === 'unknown' || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
	/** ("unknown" beside a name says nothing) */
	const named = (t: IJobTask) => t.changes.some(c => c !== 'unknown') ? t.changes.filter(c => c !== 'unknown') : t.changes;
	const sameFile = (a: IJobTask, b: IJobTask) => named(a).some(x => named(b).some(y => over(x, y)));
	const notNeeded = (t: IJobTask) => t.state === 'cancelled' && !!t.stateWhy?.startsWith('Not needed');

	/** `id` waits for `other`, through any number of tasks. */
	function waits(job: IJob, id: string, other: string, seen = new Set<string>()): boolean {
		const t = taskOf(job, id)!;
		if (id === other || isEnded(t) || seen.has(id)) {
			return id === other;
		}
		seen.add(id);
		return [...t.needs.filter(n => n.state !== 'met').map(n => n.on), ...childrenOf(job, id).map(p => p.id)].some(x => waits(job, x, other, seen));
	}

	/** Something outside of the plan is the reason that it does not go on: it does not only wait in a ring. */
	function hasCause(job: IJob, t: IJobTask, seen = new Set<string>()): boolean {
		if (t.blocker || seen.has(t.id)) {
			return !!t.blocker;
		}
		seen.add(t.id);
		const on = t.needs.filter(n => n.state !== 'met').map(n => taskOf(job, n.on)!);
		return on.some(o => (o.state === 'failed' || o.state === 'cancelled') || (!isEnded(o) && hasCause(job, o, seen)))
			|| childrenOf(job, t.id).some(p => !isEnded(p) && hasCause(job, p, seen));
	}

	/** Plays a job to its end; gives what was wrong. `count` sees what happened. */
	function play(seed: number, count: (what: string) => void): string | undefined {
		let state = seed * 7919 + 1;
		const chance = (n: number) => (state = state * 48271 % 2147483647) % n;
		const some = <T>(list: readonly T[], percent: number) => list.filter(() => chance(100) < percent);
		const numbers = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
		for (let i = 0; i < 5; i++) {
			chance(2);
		}
		const work = () => ({ done_when: ['d'], gives: some(['x', 'y'], 50), changes: some(FILES, 18), size: chance(3) ? 'small' : 'large', output: chance(4) ? 'change' : 'answer' });
		const n = 1 + chance(8);
		const requirements = numbers(1 + chance(3)).map(i => ({ id: `R${i}`, title: `r${i}`, done_when: ['d'] }));
		const { intake } = checkIntake(readIntake({
			requirements, tasks: numbers(n).map(i => ({
				...work(), id: `T${i}`, title: `t${i}`, for: some(requirements, 60).map(r => r.id),
				needs: some(numbers(n), 22).map(j => ({ task: `T${j}`, ...(chance(3) ? { what: ['x', 'y', 'z'][chance(3)] } : {}), ...(chance(4) ? {} : { if: 'c' }) }))
			}))
		}), 'r');
		const p = new Play([], 1 + chance(4), [], `job ${seed}`);
		const { job, running, workers } = p;
		p.add(...intakeEvents(intake));

		let wrong: string | undefined;
		const must = (ok: boolean, what: string) => wrong ??= ok ? undefined : `job ${seed}: ${what}`;
		/** Needs, conditions and states until nothing follows any more. */
		const settle = () => {
			for (let i = 0; i < 50; i++) {
				p.refresh();
				const due = conditionsDue(job);
				if (!due.length || wrong) {
					return;
				}
				for (const { task, need } of due) {
					must(taskOf(job, need.on)!.state === 'completed' && !running.has(task.id), `${task.id}: a condition is asked too early or too late`);
					const holds = chance(2) === 0;
					count(holds ? 'condition holds' : 'condition does not hold');
					p.add({ e: 'need', task: task.id, on: need.on, kind: 'condition', what: need.what, state: holds ? 'met' : 'not_met' });
				}
			}
			must(false, 'the conditions are asked again and again');
		};
		const start = () => {
			const before = new Set(running);
			p.start();
			must(running.size <= workers, 'more at once than allowed');
			for (const t of [...running].filter(id => !before.has(id)).map(id => p.task(id))) {
				must(!t.blocker && childrenOf(job, t.id).every(isEnded), `${t.id} begins before it can`);
				for (const need of t.needs) {
					// (a split task that is put together began long before: the order was decided then)
					const on = p.task(need.on);
					const there = need.kind === 'data' && !!need.what && !!givenResult(job, need.on, need.what);
					must(on.state === 'completed' || there || (notNeeded(on) && need.kind !== 'condition') || (need.kind === 'logical' && (isEnded(on) || on.state === 'blocked' || waits(job, on.id, t.id) || childrenOf(job, t.id).length > 0)),
						`${t.id} begins without ${need.kind} of ${on.id} (${on.state})`);
				}
				[...running].filter(id => id !== t.id).forEach(id => must(!sameFile(t, p.task(id)), `${t.id} and ${id} change the same file at the same time`));
			}
			for (const t of job.tasks) {
				must(t.state !== 'draft' && t.state !== 'ready' && (isEnded(t) || running.has(t.id) || t.state === 'running' || !!t.stateWhy), `${t.id} is ${t.state} and nobody says why`);
				must(running.has(t.id) === (t.state === 'running' || t.state === 'analyzing') || childrenOf(job, t.id).some(x => !isEnded(x)), `${t.id} is ${t.state}, but ${running.has(t.id) ? 'a' : 'no'} worker is at it`);
				must(t.state !== 'queued' || running.size === workers || [...running].some(id => sameFile(t, p.task(id))), `${t.id} waits although it could begin`);
				must(!childrenOf(job, t.id).some(x => x.state === 'running' || x.state === 'queued') || t.state === 'running', `${t.id} is ${t.state}, but its parts go on`);
			}
		};
		/** The worker of one task leaves, or gives a result and goes on. `well`: everything works now. */
		const goOn = (well: boolean, last: boolean) => {
			const t = p.task([...running][chance(running.size)]);
			const dice = well ? 60 : chance(100);
			const open = t.gives.filter(g => !t.artifacts.some(a => a.name === g));
			const leave = (what: string, ...events: readonly JobEventInput[]) => {
				count(what);
				p.add(...events);
				running.delete(t.id);
			};
			if (dice < 20) {
				if (open.length) {
					count('result before the end');
					p.add({ e: 'artifact', task: t.id, name: open[0], from: `${t.id}/S1` });
				}
			} else if (dice < 32) {
				const parts = numbers(2 + chance(3)).map(i => ({ ...work(), title: `p${i}`, needs: some([1, 2, 3], 15) }));
				const split = checkSplit(job, t, { parts, join: chance(2) ? 'put it together' : '' });
				if (t.size === 'large' && !split.problems.length) {
					leave('split', ...splitEvents(t, split.parts, split.join));
				}
			} else if (dice < 40) {
				const on = job.tasks[chance(job.tasks.length)];
				if (on.state === 'completed' && !on.repairs) {
					const id = nextTaskId(job);
					leave('repair', { e: 'task', id, title: 'repair', serves: on.serves, output: on.output, doneWhen: ['d'], changes: on.changes, size: 'small', by: 'repair', repairs: on.id }, { e: 'need', task: t.id, on: id, kind: 'completion', state: 'open' });
				} else if (!isEnded(on) && mayWaitFor(job, t.id, on.id)) {
					leave('needs another one', { e: 'need', task: t.id, on: on.id, kind: 'completion', state: 'open' });
				}
			} else if (dice < 78) {
				leave('completed', ...open.map((name): JobEventInput => ({ e: 'artifact', task: t.id, name, from: `${t.id}/S1` })), { e: 'result', task: t.id, text: t.id, files: [] }, { e: 'task_state', task: t.id, state: 'completed' });
			} else if (dice < 88 || last) {
				leave('failed', { e: 'task_state', task: t.id, state: 'failed', why: 'it cannot be done' });
			} else {
				leave('set aside', { e: 'blocker', task: t.id, kind: chance(4) ? 'aside' : 'user', what: 'everything was tried' });
			}
		};
		/** Until nothing goes on any more; true: it was stopped before. */
		const round = (well: boolean): boolean => {
			let second = false;
			for (let turn = 0; turn < 500 && !wrong; turn++) {
				settle();
				start();
				if (running.size) {
					if (!well && !chance(60)) {
						return true;
					}
					goOn(well, second);
					continue;
				}
				const again = job.tasks.filter(t => !isEnded(t) && t.blocker?.kind === 'aside');
				if (second || !again.length) {
					job.tasks.filter(t => !isEnded(t)).forEach(t => must(t.state === 'blocked' && hasCause(job, t), `${t.id} waits for ever: ${t.state}, ${t.stateWhy}`));
					return false;
				}
				second = true;
				count('second round');
				p.add(...again.map((t): JobEventInput => ({ e: 'unblocked', task: t.id })));
			}
			must(false, 'it never ends');
			return false;
		};

		// two rounds in which anything can happen, then one in which every task works: then nothing may be left
		for (const well of [false, false, true]) {
			if (round(well)) {
				count('stopped');
				running.clear();
			}
			for (const r of job.requirements) {
				const own = job.tasks.filter(t => t.parent === undefined && t.serves.includes(r.id));
				const lost = own.filter(t => (t.state === 'failed' || t.state === 'cancelled') && !notNeeded(t));
				must(!own.every(isEnded) || (r.state === 'open') === !lost.length, `${r.id} is ${r.state}, its tasks: ${own.map(t => t.state)}`);
			}
			if (wrong || well) {
				break;
			}
			p.add(...job.tasks.filter(t => t.blocker).map((t): JobEventInput => ({ e: 'unblocked', task: t.id })),
				...job.tasks.filter(t => t.state !== 'completed' && !notNeeded(t)).map((t): JobEventInput => ({ e: 'task_state', task: t.id, state: 'draft' })));
		}
		must(job.tasks.every(t => t.state === 'completed' || notNeeded(t)), `not done although everything worked: ${p.states().join(', ')}`);
		return wrong;
	}

	test('they all come to an end, nobody begins too early, waits for ever or changes a file another one is changing', () => {
		const seen: Record<string, number> = {};
		const wrong = Array.from({ length: JOBS }, (_, i) => play(i + 1, what => seen[what] = (seen[what] ?? 0) + 1)).filter(w => w);
		assert.deepStrictEqual({ wrong, never: ['completed', 'failed', 'set aside', 'second round', 'split', 'repair', 'needs another one', 'result before the end', 'condition holds', 'condition does not hold', 'stopped'].filter(what => !seen[what]) }, { wrong: [], never: [] });
	});
});
