/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentLoopTool, IAgentToolCall } from '../../../common/agentLoop.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { AIMS, aimingTools, aimRules, findingsText, newFindings, NOTE_TOOL, noteTools, QUESTION_FIELD, quietMessage, withAim } from '../../../common/orchestration/aims.js';
import { act, EngineBench, planOf, proof, read, say, tool, WorkTurn, write } from './engineBench.js';

/*
 * AI-53: whoever works knows what a command is for. Nothing of it is ever asked for again, and what is switched off is not
 * there for the model at all.
 */
suite('AI-53 what a command is for', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const ON = { ...AIMS };
	teardown(() => { Object.assign(AIMS, ON); });

	const command: IAgentLoopTool = { name: RUN_COMMAND_TOOL, description: 'Runs it', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } };
	const run = (args: Record<string, unknown>) => act({ name: RUN_COMMAND_TOOL, args });

	async function job(work: WorkTurn[]) {
		const b = disposables.add(new EngineBench({ 'a.txt': 'white' }, { planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'] }]), cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: work } }));
		await b.run();
		return b;
	}

	test('the question is the reason of the call, for the log and for a permission; the command tool does not see it', async () => {
		const b = await job([run({ [QUESTION_FIELD]: ' Which colour\nis it now? ', command: 'has a.txt white' }), run({ command: 'has a.txt white' }), act(write('a.txt', 'red')), say('It is red.')]);
		const calls = b.events.flatMap(({ event }) => event.kind === 'tool_call' ? [event.call] : []);
		assert.deepStrictEqual(calls.slice(0, 2).map(c => [c.args, c.why]), [[{ command: 'has a.txt white' }, 'Which colour is it now?'], [{ command: 'has a.txt white' }, undefined]]);
		assert.deepStrictEqual(b.store.job.tasks[0].steps[0].attempts[0].actions.map(a => [a.on, a.why, a.state]).slice(0, 2), [['has a.txt white', 'Which colour is it now?', 'ok'], ['has a.txt white', undefined, 'ok']]);
	});

	test('it stands in front of the other arguments and is not required; other tools stay as they are', () => {
		const [first, other] = aimingTools([command, tool('read_file')]);
		const schema = first.inputSchema as { properties: object; required: string[] };
		assert.deepStrictEqual([Object.keys(schema.properties), schema.required, first.description, other], [[QUESTION_FIELD, 'command'], ['command'], 'Runs it', tool('read_file')]);
		assert.ok(aimRules().includes(QUESTION_FIELD));
	});

	test('what is no text is left out, and a call of another tool is not touched', () => {
		const call = (name: string, asked: unknown): IAgentToolCall => ({ id: '1', name, args: { [QUESTION_FIELD]: asked, command: 'ls' } });
		assert.deepStrictEqual([withAim(call(RUN_COMMAND_TOOL, { a: 1 })), withAim(call(RUN_COMMAND_TOOL, ' '))], Array(2).fill({ id: '1', name: RUN_COMMAND_TOOL, args: { command: 'ls' } }));
		assert.deepStrictEqual(withAim(call('other', 'x')), call('other', 'x'));
	});

	const note = (found_out: unknown, ruled_out: unknown = [], open: unknown = []) => ({ name: NOTE_TOOL, args: { found_out, ruled_out, open } });

	test('the list: a new conversation of the task and a task that waits for it begin with the newest one', async () => {
		const b = disposables.add(new EngineBench({ 'a.txt': 'white', 'b.txt': 'white' }, {
			planner: () => planOf([{ title: 'Make a red', done_when: ['a.txt says red'] }, { title: 'Make b red', done_when: ['b.txt says red'], needs: [{ task: 'T1', what: 'how it is done' }] }]),
			cases: user => ({ cases: [user.includes('Make b red') && !user.includes('Make a red') ? proof('b.txt says red', 'has b.txt red') : proof('a.txt says red', 'has a.txt red')] }),
			judge: (_user, n) => ({ decision: n ? 'replan' : 'retry', why: 'It is not red', evidence: ['C1'], progress: 'same', causes: ['planning: green never becomes red'], next: 'Write the word itself', keep: true }),
			work: {
				T1: [
					act(note(['green is no red'], [], ['who paints?']), write('a.txt', 'green')), say('Done.'), act(write('a.txt', 'blue')), say('Done.'),
					act(note(['only the word counts'], ['paint'])), act(note(['only the word counts'], ['paint'])), act(write('a.txt', 'red')), say('It is red.')
				],
				T2: [act(write('b.txt', 'red')), say('It is red.')]
			}
		}));
		await b.run();
		const reads = b.asked.filter(a => a.by === 'T1').map(a => a.text), known = b.store.events.flatMap(e => e.e === 'known' ? [[e.on, e.found, e.ruledOut, e.open]] : []);
		assert.deepStrictEqual(known, [['T1/S1', ['green is no red'], [], ['who paints?']], ['T1/S2', ['only the word counts'], ['paint'], []]], `the same list again is no news\n${b.story().join('\n')}`);
		const again = reads.find(t => t.includes('given up'))!;
		assert.ok(again.includes('WHAT YOU KNOW BY NOW') && again.includes('Found out:\n- green is no red\nStill open:\n- who paints?'), again);
		assert.ok(!reads[0].includes('KNOW BY NOW'), reads[0]);
		assert.ok(b.readBy('T2', 0).includes('Known there at the end:\nFound out:\n- only the word counts\nRuled out:\n- paint'), b.readBy('T2', 0));
	});

	test('the list is short, and what is no list does no harm', () => {
		const many = newFindings({ found_out: Array.from({ length: 30 }, (_, i) => `fact ${i} ${'x'.repeat(500)}`) }, undefined)!;
		assert.deepStrictEqual([many.found.length, many.found.at(-1)!.length, many.found[0].slice(0, 8), many.open], [10, 300, 'fact 20 ', []]);
		assert.deepStrictEqual([newFindings({}, undefined), newFindings({ found_out: 'one line' }, undefined)?.found, findingsText(newFindings({}, many))], [undefined, ['one line'], '']);
	});

	test('many turns and nothing new: said once, until a file or the list changes', async () => {
		Object.assign(AIMS, { quietTurns: 5 });
		const SAYS = /^Your last (\d+) replies changed no file/;
		// (each of them brings something new: a call that repeats itself is another rule)
		let n = 0;
		const looks = (count: number): WorkTurn[] => Array.from({ length: count }, () => act(read(`n${n++}.txt`)));
		const told = async (work: WorkTurn[]) => {
			n = 0;
			const b = await job([...work, act(write('a.txt', 'red')), say('It is red.')]);
			return b.asked.filter(a => a.by === 'T1').flatMap((a, i) => SAYS.test(a.text) ? [i] : []);
		};
		assert.deepStrictEqual([await told(looks(4)), await told(looks(14)), await told([...looks(4), act(write('b.txt', 'x')), ...looks(4), act(note(['x'])), ...looks(4)])], [[], [5], []]);
		assert.deepStrictEqual(await told([...looks(6), act(write('b.txt', 'x')), ...looks(6)]), [5, 12], 'and again after something moved');
		Object.assign(AIMS, { quietTurns: 0 });
		assert.deepStrictEqual(await told(looks(14)), []);
	});

	test('the words of it name the list only when there is one', () => {
		assert.ok(quietMessage(7).startsWith('Your last 7 replies changed no file and nothing in your list.') && quietMessage(7).includes(NOTE_TOOL));
		Object.assign(AIMS, { findings: false });
		assert.ok(quietMessage(7).startsWith('Your last 7 replies changed no file. ') && !quietMessage(7).includes('list'), quietMessage(7));
	});

	test('switched off: no word, no field and no tool of it', async () => {
		Object.assign(AIMS, { question: false, findings: false });
		assert.deepStrictEqual([aimRules(), aimingTools([command]), noteTools()], ['', [command], []]);
		Object.assign(AIMS, { question: false, findings: true });
		assert.deepStrictEqual([aimRules().includes(QUESTION_FIELD), aimRules().includes(NOTE_TOOL), noteTools().length], [false, true, 1]);
	});
});
