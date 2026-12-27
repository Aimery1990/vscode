/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentLoopTool, IAgentToolCall } from '../../../common/agentLoop.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { AIMS, aimingTools, aimRules, QUESTION_FIELD, withAim } from '../../../common/orchestration/aims.js';
import { act, EngineBench, planOf, proof, say, tool, WorkTurn, write } from './engineBench.js';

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

	test('switched off: no word and no field of it', () => {
		Object.assign(AIMS, { question: false });
		assert.deepStrictEqual([aimRules(), aimingTools([command])], ['', [command]]);
	});
});
