/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { explainAiAgentError } from '../../common/aiAgentConfig.js';
import { errorAsReason, isWrittenCallsError, writtenCallIn, writtenCallInThoughts, writtenCallMessage, writtenCallsError } from '../../common/writtenCalls.js';

suite('AI-76 a tool call that came as text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** As it came in a real run: the first tag is missing, and a parameter has lost its beginning. */
	const REAL = '\n<function=new_part>\nBegin: read the ticket\n</parameter>\n<parameter=for_points>\n[]\n</parameter>\n</function>\n</tool_call><tool_call>\n<function=anyagent_get_ticket_data>\n<parameter=ticket_id>\nDEMO-0142\n</parameter>\n</function>\n</tool_call>';

	test('the markup of the known models is found, whatever stands around it', () => {
		const calls: [string, string][] = [
			['a real run', REAL],
			['Qwen', '<tool_call>\n<function=read_file>\n<parameter=path>\na.txt\n</parameter>\n</function>\n</tool_call>'],
			['in one line', 'I read it.<function=read_file><parameter=path>a.txt</parameter></function>'],
			['Hermes', '<tool_call>\n{"name": "read_file", "arguments": {"path": "a.txt"}}\n</tool_call>'],
			['its first tag is missing', '{"name": "read_file", "arguments": {"path": "a.txt"}}\n</tool_call>'],
			['cut off', 'Now I read the file.\n\n<tool_call>\n{"name": "read_f'],
			['only the tag came', 'Now I read the file.\n<tool_call>\n'],
			['GLM', '<tool_call>read_file\n<arg_key>path</arg_key>\n<arg_value>a.txt</arg_value>\n</tool_call>'],
			['MiniMax', '<minimax:tool_call>\n<invoke name="read_file">\n<parameter name="path">a.txt</parameter>\n</invoke>\n</minimax:tool_call>'],
			['Llama', '<function=read_file>{"path": "a.txt"}</function>'],
			['with invoke', '<function_calls>\n<invoke name="read_file">\n<parameter name="path">a.txt</parameter>\n</invoke>\n</function_calls>'],
			['Mistral', '[TOOL_CALLS][{"name": "read_file", "arguments": {"path": "a.txt"}}]'],
			['Mistral, new', 'I read it.[TOOL_CALLS]read_file[ARGS]{"path": "a.txt"}'],
			['Kimi', '<|tool_calls_section_begin|><|tool_call_begin|>functions.read_file:0<|tool_call_argument_begin|>{"path":"a.txt"}<|tool_call_end|><|tool_calls_section_end|>'],
			['DeepSeek', '<\uFF5Ctool\u2581calls\u2581begin\uFF5C><\uFF5Ctool\u2581call\u2581begin\uFF5C>function<\uFF5Ctool\u2581sep\uFF5C>read_file'],
			['gpt-oss', '<|channel|>commentary to=functions.read_file <|constrain|>json<|message|>{"path":"a.txt"}'],
			['gpt-oss, the other way round', '<|start|>assistant to=functions.read_file<|channel|>commentary <|constrain|>json<|message|>{"path":"a.txt"}'],
			['gpt-oss, without its marks', 'commentary to=functions.read_file json{"path":"a.txt"}'],
			['GLM, in one line without arguments', 'I look.<tool_call>list_files</tool_call>'],
			['GLM, its first tag is missing', 'read_file<arg_key>path</arg_key><arg_value>a.txt</arg_value></tool_call>'],
			['Qwen, its first tags are missing', '<parameter=path>\na.txt\n</parameter>\n</function>\n</tool_call>I wait for the result.'],
			['DeepSeek, new', 'I read it.\n\n<\uFF5CDSML\uFF5Ctool_calls>\n<\uFF5CDSML\uFF5Cinvoke name="read_file">\n<\uFF5CDSML\uFF5Cparameter name="path" string="true">a.txt</\uFF5CDSML\uFF5Cparameter>\n</\uFF5CDSML\uFF5Cinvoke>\n</\uFF5CDSML\uFF5Ctool_calls>'],
			['DeepSeek, new, its first tag is missing', '<\uFF5CDSML\uFF5Cinvoke name="list_files">\n</\uFF5CDSML\uFF5Cinvoke>'],
			['DeepSeek, its first tags are missing', 'read_file<\uFF5Ctool\u2581sep\uFF5C>{"path":"a.txt"}<\uFF5Ctool\u2581call\u2581end\uFF5C><\uFF5Ctool\u2581calls\u2581end\uFF5C>'],
			['Kimi, its first tags are missing', 'functions.read_file:0<|tool_call_argument_begin|>{"path":"a.txt"}<|tool_call_end|><|tool_calls_section_end|>'],
			['Llama 3', '<|python_tag|>{"name": "read_file", "parameters": {"path": "a.txt"}}'],
			['Llama 4', '<|python_start|>[read_file(path="a.txt")]<|python_end|>'],
			['Gemma', '<|tool_call>call:read_file{path:<|"|>a.txt<|"|>}<tool_call|>'],
			['Phi', '<|tool_call|>[{"name": "read_file", "arguments": {"path": "a.txt"}}]<|/tool_call|>'],
			['a list in tags', '<tool_calls>[{"name": "read_file", "arguments": {"path": "a.txt"}}]</tool_calls>'],
			['Command R', '<|START_ACTION|>[{"tool_name": "read_file", "parameters": {"path": "a.txt"}}]<|END_ACTION|>'],
			['Mistral, with an id', '[TOOL_CALLS]read_file[CALL_ID]abc123def[ARGS]{"path": "a.txt"}'],
			['Mistral, its first mark is missing', 'read_file[ARGS]{"path": "a.txt"}'],
			['GLM, its last tag in the next line', 'I look at the files first.\n<tool_call>list_files\n</tool_call>'],
			['GLM, cut off after the name', 'I look.\n<tool_call>list_files'],
			['right behind a block', 'I write this:\n```txt\nred\n```<tool_call>\n<function=write_file>\n</function>\n</tool_call>'],
			['after a block with a block in it', '```markdown\n# Title\n```sh\nnpm test\n```\nThe end\n```\n<tool_call>\n<function=write_file>\n</function>\n</tool_call>'],
			['tags only', '</parameter>\n</function>\n</tool_call>'],
			['its lines end like on Windows', 'I read it.\r\n<tool_call>\r\n<function=read_file>\r\n</function>\r\n</tool_call>\r\n'],
			['after its thoughts', '<think>\nI read the file.\n</think>\n<tool_call>\n{"name": "read_file"'],
			['in its thoughts, and nothing after them', '<think>\nI read the file.\n<tool_call>\n{"name": "read_file", "arguments": {}}\n</tool_call>\n</think>'],
			['after code in one line', '```npm test```\n\nNow I read the file.\n<tool_call>\n<function=read_file>\n</function>\n</tool_call>'],
			['after a block that ends in its last line', '```\nnpm test```\n\n<tool_call>\n<function=read_file>\n</function>\n</tool_call>'],
			['a file with code in it', '<tool_call>\n<function=write_file>\n<parameter=content>\n# Title\n```js\na();\n```\nThe end\n</parameter>\n</function>\n</tool_call>'],
			['after a long report', `# Report\n\n${'All of it is right. '.repeat(500)}\n\n\`\`\`sh\nnpm test\n\`\`\`\n\n<tool_call>\n<function=run_command>\n<parameter=command>\nnpm test\n</parameter>\n</function>\n</tool_call>`]
		];
		assert.deepStrictEqual(calls.filter(([, text]) => !writtenCallIn(text)).map(([name]) => name), []);
		assert.strictEqual(writtenCallIn(REAL), '<function=new_part>');
	});

	test('an answer that shows such markup in code, or speaks of it, is an answer', () => {
		const answers: [string, string][] = [
			['a block', `The reply was:\n\n\`\`\`xml\n${REAL}\n\`\`\`\n\nNothing ran.`],
			['a block without an end', `The reply was:\n\n\`\`\`\n${REAL}`],
			['a block in a list, with ~', `1. The reply:\n    ~~~\n    <tool_call>\n    {"name": "a"}\n    </tool_call>\n    ~~~\n2. Nothing ran.`],
			['two blocks', '```\n<tool_call>\n```\nand\n```\n</tool_call>\n```'],
			['words in code', 'It begins with `<tool_call>{"name": "a"}` and ends with `</tool_call>`.'],
			['a sentence', 'The first tag <tool_call> is missing. The text begins with <function=new_part> and ends with </tool_call>.'],
			['a line that begins with the tag', '<tool_call> is what the server looks for.\n<function=new_part> came without it.\n</tool_call> stands at the end.'],
			['a list and a table', '- <tool_call>\n- </tool_call>\n\n| <tool_call> | the start |\n| --- | --- |'],
			['Mistral in words', 'Mistral begins its calls with [TOOL_CALLS] and then a list.'],
			['JSON', '{"why": "it printed <function=a><parameter=b>", "seen": "<tool_call>\\n<function=a>"}'],
			['code', 'function call<T>(tool: Tool<T>): T { return tool.invoke(); }\n<div>\n<tool-call></tool-call>\n</div>'],
			['a block that begins in a line of a list', '- ```xml\n  <tool_call>\n  <function=read_file>\n  </tool_call>\n  ```\n- Nothing ran.\n1. ```\n<tool_call>\n```'],
			['a block in a block', '```markdown\n# Report\n```xml\n<tool_call>\n<function=read_file>\n</tool_call>\n```\nIt wrote:\n<tool_call>\n```'],
			['a quotation', 'It wrote:\n> <tool_call>{"name": "read_file", "arguments": {}}</tool_call>\n\n> ```xml\n> <tool_call>\n> ```'],
			['its thoughts had a tag', '<think>\nI could call\n<tool_call>\nbut I have it all.\n</think>\n\nThe file has 3 lines.'],
			['JSON after its thoughts', '<think>ok</think>{"ok": false, "why": "it printed <function=a><parameter=b>"}'],
			['a last tag too many behind good JSON', '{"wrong":[{"case":"1.1","what":"it says blue","seen":"{\\"arguments\\": 1}"}]}\n</tool_call>'],
			['a last tag too many behind an answer', 'All of it is right.\n</tool_call>'],
			// (both as they came in real runs)
			['three last tags too many behind good JSON', '{"right":[{"case":"1.1","seen":"it says red"}],\n"not_tried":[]}\n</parameter>\n</function>\n</tool_call>'],
			['three last tags too many behind an answer', 'All cases compared:\n\n- **1.6**: the same before and now.\n</parameter>\n</function>\n</tool_call>'],
			['marks in words', 'Llama begins with <|python_tag|> and Kimi with <|tool_calls_section_begin|> (see there).'],
			['nothing', ''], ['usual', 'All is there: a tool was called, and the function works.']
		];
		assert.deepStrictEqual(answers.filter(([, text]) => writtenCallIn(text)).map(([name, text]) => `${name}: ${writtenCallIn(text)}`), []);
	});

	test('a reply that is nothing but the JSON of a call is one when there is such a tool', () => {
		const [one, list] = ['{"name": "read_file", "arguments": {"path": "a.txt"}}', '[{"name": "read_file", "parameters": {"path": "a.txt"}}]'];
		assert.deepStrictEqual([one, list].map(t => [writtenCallIn(t, ['read_file']), writtenCallIn(t, ['write_file']), writtenCallIn(t)]), [one, list].map(() => ['{"name": "read_file", ...}', undefined, undefined]));
		assert.deepStrictEqual(['{"name": "read_file"}', '[]', '[null]', '{"name": 1, "arguments": {}}', '[1, "read_file"]', '"read_file"'].filter(t => writtenCallIn(t, ['read_file'])), []);
	});

	test('long texts take no time', () => {
		const texts = ['<tool_call> x '.repeat(20_000), '`'.repeat(200_000), '```\n<\n'.repeat(40_000), `<function=a${'b'.repeat(200_000)}`, `<tool_call>${' '.repeat(200_000)}x`, `}${' '.repeat(200_000)}x tool <`, `${'} '.repeat(100_000)}tool <`, `${'<tool_call>\n'.repeat(20_000)}x`, `[TOOL_CALLS]${'a'.repeat(200_000)}`, `${'<tool_call>'.repeat(20_000)}x`, `[TOOL_CALLS]${' '.repeat(200_000)}x`, `<|tool_call|>${'a'.repeat(200_000)}`, '- '.repeat(100_000), '~'.repeat(200_000), `</function>${' '.repeat(200_000)}x`, '</parameter>'.repeat(20_000), `assistant${' '.repeat(200_000)}x`, `${'a'.repeat(200_000)}[ARGS]`];
		for (const [i, text] of texts.entries()) {
			const at = Date.now();
			writtenCallIn(text);
			assert.ok(Date.now() - at < 500, `text ${i}: ${Date.now() - at} ms`);
		}
	});

	test('AI-97: a call in the thoughts, also when what they show before it has no end', () => {
		const call = '<tool_call>\n<function=read_file>\n<parameter=path>\na.md\n</parameter>\n</function>\n</tool_call>';
		assert.deepStrictEqual([`I read it.${call}`, `It begins with\n\`\`\`js\nlet a;\nand goes on.\n${call}\n`, 'I read it. What a <tool_call> is stands there.', '```\nlet a;', ''].map(writtenCallInThoughts), ['<tool_call> <function=', '</tool_call>', undefined, undefined, undefined]);
		assert.deepStrictEqual([true, false].map(hasTools => writtenCallMessage('<tool_call>', hasTools, true)), [
			'Your last reply was not used. It had the markup of a tool call in its thoughts (<tool_call>), so no call arrived, nothing was run, and you have no result. End your thoughts, then make the call again as a real tool call, or give your final answer.',
			'Your last reply was not used. It had the markup of a tool call in its thoughts (<tool_call>), so no call arrived, nothing was run, and you have no result. There are no tools now: give your answer in words, in the form that was asked for, with what you know.'
		]);
	});

	test('what the model and the user read', () => {
		assert.match(writtenCallMessage('<tool_call>', true), /\(<tool_call>\)[^]*nothing was run[^]*Make the call again as a real tool call, or give your final answer\./);
		assert.match(writtenCallMessage('<tool_call>', false), /There are no tools now: give your answer in words/);
		const sentence = 'The AI wrote its tool calls as text 3 times in a row instead of making them. None of them was run.';
		assert.deepStrictEqual(explainAiAgentError('error', writtenCallsError(REAL)), { sentence, original: `the last reply of the AI was\n${REAL.trim()}` }, 'the card shows it as plain text: no marks of a block');
		const withCode = `\`\`\`\nnpm test\n\`\`\`\n${REAL.trim()}\n\`\`\`\nx\n\`\`\``;
		assert.strictEqual(explainAiAgentError('error', writtenCallsError(withCode)).original, `the last reply of the AI was\n${withCode}`, 'its own blocks stay');
		assert.strictEqual(explainAiAgentError('error', 'HTTP 500\n```\nbody\n```').original, 'HTTP 500\n```\nbody\n```', 'another error stays as it came');
		// (so it is no call when a chat gives it to its model again, also with code in it)
		assert.deepStrictEqual([writtenCallsError(REAL), writtenCallsError(`\`\`\`\nnpm test\n\`\`\`\n${REAL}`)].map(t => writtenCallIn(t)), [undefined, undefined]);
		assert.deepStrictEqual([errorAsReason(writtenCallsError(REAL)), isWrittenCallsError(writtenCallsError('x')), errorAsReason('HTTP 500'), errorAsReason(undefined), isWrittenCallsError(undefined)], [sentence, true, 'HTTP 500', undefined, false]);
	});
});
