/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	basicJsonSchemaProblems, buildPromptCheckScript, checkPromptJson, continuePromptConversation, IPromptChatMessage, IPromptTurn, promptCheckOf,
	promptConversationDict, promptFixAttemptsOf, promptFixAttemptsProblem, promptFixMessage, promptFollowUpsOf, promptHistoryMessages, promptTurnsFromSaved,
	pythonCheckVerdict, promptRunTimeText, replacePromptCheckTokens, runPromptCheck
} from '../../common/promptChat.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';

/** The values the check script gives Python: each `json.loads("...")` literal read back (a Python literal of ASCII JSON text). */
function injectedValues(script: string): { answer: unknown; conversation: unknown } {
	const firstLine = script.split('\n')[0];
	const literals = [...firstLine.matchAll(/loads\(("(?:[^"\\]|\\.)*")\)/g)].map(m => m[1]);
	assert.strictEqual(literals.length, 2, firstLine);
	for (const lit of literals) {
		assert.ok(/^[\x20-\x7e]*$/.test(lit), 'the literal is plain ASCII (no raw newline, quote or non-ASCII text)');
	}
	return { answer: JSON.parse(JSON.parse(literals[0])), conversation: JSON.parse(JSON.parse(literals[1])) };
}

suite('CI-221 AI Prompt chat and answer check', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the conversation dict keeps the order and numbers repeated prompts', () => {
		const turns: IPromptTurn[] = [
			{ user: 'Summarize', answer: 'A' },
			{ user: 'Shorter', answer: 'B' },
			{ user: 'Shorter', answer: 'C' },
			{ user: 'Shorter', answer: 'D' },
			{ user: 'Shorter (2)', answer: 'E' }
		];
		const dict = promptConversationDict(turns);
		assert.deepStrictEqual(Object.keys(dict), ['Summarize', 'Shorter', 'Shorter (2)', 'Shorter (3)', 'Shorter (2) (2)']);
		assert.deepStrictEqual(Object.values(dict), ['A', 'B', 'C', 'D', 'E']);
		assert.deepStrictEqual(promptConversationDict([{ user: 'Q', answer: 'only' }]), { Q: 'only' });
	});

	test('each turn sends the first sent prompt and every earlier turn, nothing else', () => {
		const turns: IPromptTurn[] = [
			{ user: 'List 3 fruits', sent: 'You are terse.\n\n--- [USER PROMPT / INSTRUCTIONS] ---\nList 3 fruits', answer: 'apple, pear, fig' },
			{ user: 'Sort them', answer: 'apple, fig, pear', by: 'follow-up' }
		];
		const history: IPromptChatMessage[] = promptHistoryMessages(turns);
		assert.deepStrictEqual(history, [
			{ role: 'user', content: 'You are terse.\n\n--- [USER PROMPT / INSTRUCTIONS] ---\nList 3 fruits' },
			{ role: 'assistant', content: 'apple, pear, fig' },
			{ role: 'user', content: 'Sort them' },
			{ role: 'assistant', content: 'apple, fig, pear' }
		]);
		assert.deepStrictEqual(promptHistoryMessages([]), []);
	});

	test('follow-ups go out in order with the whole conversation; the check runs on the last answer', async () => {
		const sent: { history: readonly IPromptChatMessage[]; message: string }[] = [];
		const res = await continuePromptConversation([{ user: 'Q1', answer: 'A1' }], ['Q2', 'Q3'], undefined, 1, {
			send: async (history, message) => { sent.push({ history, message }); return `A${sent.length + 1}`; },
			runPython: async () => ({ exitCode: 0, output: '' })
		});
		assert.deepStrictEqual(sent.map(s => s.message), ['Q2', 'Q3']);
		assert.strictEqual(sent[1].history.length, 4);
		assert.deepStrictEqual(res.turns.map(t => [t.user, t.answer, t.by]), [['Q1', 'A1', undefined], ['Q2', 'A2', 'follow-up'], ['Q3', 'A3', 'follow-up']]);
		assert.strictEqual(res.check, undefined);
	});

	test('a failed JSON check asks the AI to fix it (fix attempts), then passes', async () => {
		const answers = ['{"ok": true}'];
		const res = await continuePromptConversation([{ user: 'Give JSON', answer: 'not json' }], [], promptCheckOf({ promptCheckJson: true }), 1, {
			send: async () => answers.shift() ?? 'still not json',
			runPython: async () => ({ exitCode: 0, output: '' })
		});
		assert.strictEqual(res.turns.length, 2);
		assert.strictEqual(res.turns[1].by, 'fix');
		assert.ok(res.turns[1].user.includes('not valid JSON'), res.turns[1].user);
		assert.strictEqual(res.check?.passed, true);
		const none = await continuePromptConversation([{ user: 'Give JSON', answer: 'x' }], [], promptCheckOf({ promptCheckJson: true }), 0, {
			send: async () => { throw new Error('must not be called'); },
			runPython: async () => ({ exitCode: 0, output: '' })
		});
		assert.strictEqual(none.check?.passed, false);
		assert.strictEqual(none.turns.length, 1);
	});

	test('a message that cannot be sent keeps the turns before it', async () => {
		const res = await continuePromptConversation([{ user: 'Q1', answer: 'A1' }], ['Q2', 'Q3'], undefined, 1, {
			send: async (_h, m) => { if (m === 'Q3') { throw new Error('HTTP 500 boom'); } return 'A2'; },
			runPython: async () => ({ exitCode: 0, output: '' })
		});
		assert.strictEqual(res.turns.length, 2);
		assert.strictEqual(res.error, 'HTTP 500 boom');
	});

	test('JSON check: valid, invalid, one fenced block, schema', () => {
		assert.strictEqual(checkPromptJson('{"a": 1}').passed, true);
		assert.strictEqual(checkPromptJson('  [1, 2]  ').passed, true);
		const bad = checkPromptJson('Here you go: {"a": 1}');
		assert.strictEqual(bad.passed, false);
		assert.ok(bad.reason.startsWith('The answer is not valid JSON'), bad.reason);
		const fenced = checkPromptJson('```json\n{"name": "Ann"}\n```');
		assert.strictEqual(fenced.passed, true);
		assert.ok(fenced.note?.includes('```json block'), fenced.note);
		assert.strictEqual(checkPromptJson('```\n{"x": 2}\n```').passed, true);
		// two blocks are not unwrapped
		assert.strictEqual(checkPromptJson('```json\n{"a":1}\n```\n```json\n{"b":2}\n```').passed, false);
		const schema = JSON.stringify({ type: 'object', required: ['name', 'age'], properties: { name: { type: 'string' }, age: { type: 'integer', minimum: 0 }, tags: { type: 'array', items: { type: 'string' } } }, additionalProperties: false });
		assert.strictEqual(checkPromptJson('{"name": "Ann", "age": 3, "tags": ["a"]}', schema).passed, true);
		const missing = checkPromptJson('{"name": "Ann"}', schema);
		assert.strictEqual(missing.passed, false);
		assert.ok(missing.reason.includes('$.age is required'), missing.reason);
		const wrong = checkPromptJson('{"name": 5, "age": -1, "tags": [1], "x": 0}', schema);
		assert.ok(wrong.reason.includes('$.name should be string'), wrong.reason);
		assert.ok(wrong.reason.includes('$.age should be at least 0'), wrong.reason);
		assert.ok(wrong.reason.includes('(and 1 more)'), wrong.reason);
		assert.ok(checkPromptJson('{}', '{bad').reason.startsWith('The JSON Schema of the check is not valid JSON'));
		assert.deepStrictEqual(basicJsonSchemaProblems('b', { enum: ['a', 'c'] }), ['$ should be one of "a", "c"']);
		assert.deepStrictEqual(basicJsonSchemaProblems(1.5, { type: 'integer' }), ['$ should be integer, not number']);
		assert.deepStrictEqual(basicJsonSchemaProblems(2, { type: 'number' }), []);
	});

	test('Python check: {answer} / {conversation} are injected as values (quotes, newlines, non-ASCII)', () => {
		const tricky = 'He said "hi" and \'bye\'\nline 2 \\ back\\slash\t{answer} """ 中文 😀   end';
		const turns: IPromptTurn[] = [
			{ user: 'Q "one"\nnext', answer: 'first' },
			{ user: '再来', answer: tricky }
		];
		const script = buildPromptCheckScript('assert {answer} == answer\nprint(len({conversation}))', turns);
		const values = injectedValues(script);
		assert.strictEqual(values.answer, tricky);
		assert.deepStrictEqual(values.conversation, { 'Q "one"\nnext': 'first', '再来': tricky });
		assert.strictEqual(script.split('\n').slice(1).join('\n'), 'assert answer == answer\nprint(len(conversation))');
		// the answer is only inside the escaped json.loads literal, never as code
		assert.ok(!script.includes('"hi"'));
	});

	test('Python check: references are replaced outside strings and as whole literals; f-strings and other text stay', () => {
		assert.strictEqual(replacePromptCheckTokens('x = {answer}'), 'x = answer');
		assert.strictEqual(replacePromptCheckTokens('x = "{answer}"'), 'x = answer');
		assert.strictEqual(replacePromptCheckTokens('x = \'{ conversation }\''), 'x = conversation');
		assert.strictEqual(replacePromptCheckTokens('x = """{answer}"""'), 'x = answer');
		assert.strictEqual(replacePromptCheckTokens('print(f"got {answer}")'), 'print(f"got {answer}")');
		assert.strictEqual(replacePromptCheckTokens('print("got {answer}")'), 'print("got {answer}")');
		assert.strictEqual(replacePromptCheckTokens('# uses {answer}\ny = {answer}'), '# uses {answer}\ny = answer');
		assert.strictEqual(replacePromptCheckTokens('d = {"k": 1}\nz = {other}'), 'd = {"k": 1}\nz = {other}');
		assert.strictEqual(replacePromptCheckTokens('s = "a\\"{answer}"'), 's = "a\\"{answer}"');
	});

	test('pass / fail: exit code 0 passes; the reason is the last line printed', () => {
		assert.deepStrictEqual(pythonCheckVerdict(0, 'all good\n'), { passed: true, reason: '' });
		assert.deepStrictEqual(pythonCheckVerdict(1, 'Traceback (most recent call last):\n  File "x.py", line 3, in <module>\n    assert len(conversation) == 3, "need 3 turns"\nAssertionError: need 3 turns\n'), { passed: false, reason: 'AssertionError: need 3 turns' });
		assert.deepStrictEqual(pythonCheckVerdict(1, 'Traceback (most recent call last):\n  File "x.py", line 2, in <module>\n    assert answer == "x"\nAssertionError\n'), { passed: false, reason: 'AssertionError at: assert answer == "x"' });
		assert.deepStrictEqual(pythonCheckVerdict(2, 'checking...\nscore too low\n'), { passed: false, reason: 'score too low' });
		assert.deepStrictEqual(pythonCheckVerdict(3, ''), { passed: false, reason: 'The Python check exited with code 3.' });
		assert.strictEqual(pythonCheckVerdict(124, '', 'Timed out after 120 s').reason, 'Timed out after 120 s');
	});

	test('runPromptCheck: JSON first, then Python with the script; the result says why', async () => {
		let ranScript = '';
		const pass = await runPromptCheck({ json: true, jsonSchema: '', python: 'assert True' }, [{ user: 'q', answer: '```json\n{"a":1}\n```' }], async script => { ranScript = script; return { exitCode: 0, output: 'ok\n', success: true }; });
		assert.strictEqual(pass.passed, true);
		assert.ok(pass.note?.includes('json block'));
		assert.ok(pass.raw.includes('JSON check: passed') && pass.raw.includes('Python check: passed'), pass.raw);
		assert.ok(ranScript.endsWith('\nassert True'));
		let ran = false;
		const jsonFail = await runPromptCheck({ json: true, jsonSchema: '', python: 'assert True' }, [{ user: 'q', answer: 'nope' }], async () => { ran = true; return { exitCode: 0, output: '' }; });
		assert.strictEqual(jsonFail.passed, false);
		assert.strictEqual(ran, false);
		const pyFail = await runPromptCheck({ json: false, jsonSchema: '', python: 'raise SystemExit("too short")' }, [{ user: 'q', answer: 'x' }], async () => ({ exitCode: 1, output: 'too short\n', success: false }));
		assert.deepStrictEqual([pyFail.passed, pyFail.reason], [false, 'too short']);
	});

	test('settings: follow-ups, check, fix attempts (0-3, default 1) and saved turns', () => {
		assert.deepStrictEqual(promptFollowUpsOf({ promptFollowUps: ['a', ' ', 'b'] }), ['a', 'b']);
		assert.deepStrictEqual(promptFollowUpsOf({}), []);
		assert.strictEqual(promptCheckOf({}), undefined);
		assert.strictEqual(promptCheckOf({ promptCheckPython: '   ' }), undefined);
		assert.deepStrictEqual(promptCheckOf({ promptCheckJson: true, promptCheckJsonSchema: '{}' }), { json: true, jsonSchema: '{}', python: '' });
		assert.strictEqual(promptFixAttemptsOf({}), 1);
		assert.strictEqual(promptFixAttemptsOf({ promptFixAttempts: 0 }), 0);
		assert.strictEqual(promptFixAttemptsOf({ promptFixAttempts: '9' }), 3);
		assert.strictEqual(promptFixAttemptsProblem(2), undefined);
		assert.ok(promptFixAttemptsProblem(4));
		assert.ok(validateComponentConfig('prompt', { promptFixAttempts: 5 }, { checkRequired: false }).some(e => e.prop === 'promptFixAttempts'));
		assert.deepStrictEqual(validateComponentConfig('prompt', { promptFollowUps: ['x'], promptCheckJson: true, promptCheckPython: 'assert 1', promptFixAttempts: 2 }, { checkRequired: false, writableRoles: ['config'], aiWrite: true }), []);
		const saved = JSON.stringify({ output: 'B', turns: [{ user: 'q', answer: 'A' }, { user: 'r', answer: 'B', by: 'fix' }] });
		assert.deepStrictEqual(promptTurnsFromSaved(saved).map(t => [t.user, t.answer, t.by]), [['q', 'A', undefined], ['r', 'B', 'fix']]);
		assert.deepStrictEqual(promptTurnsFromSaved('plain text'), []);
		assert.ok(promptFixMessage('bad').includes('Reason: bad'));
	});

	test('a saved ISO run time is shown as local date and time; other text stays', () => {
		const iso = '2026-12-22T02:18:33.092Z';
		const d = new Date(iso);
		assert.strictEqual(promptRunTimeText(iso), `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`);
		assert.ok(!/\d{4}-\d\d-\d\dT\d\d:/.test(promptRunTimeText(iso)));
		assert.strictEqual(promptRunTimeText('12/21/2026 9:17:26 PM'), '12/21/2026 9:17:26 PM');
	});
});
