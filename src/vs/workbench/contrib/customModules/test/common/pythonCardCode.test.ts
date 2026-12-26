/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { validateComponentConfig } from '../../common/componentConfigSchema.js';
import { pythonCodeProblem } from '../../common/pythonCardCode.js';

suite('AI-16 a Python card that cannot start', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const said = (code: string) => pythonCodeProblem(code)?.replace(/, and Python does not.*/, '');

	test('return outside a function, brackets that do not fit', () => {
		assert.deepStrictEqual([
			'report = TICKET_CONTEXT["Draft"] or ""\nreturn "PASS" in report.upper()',
			'for f in files:\n    if f:\n        return f',
			'def a():\n    return 1\n\nif a(): return 2',
			'def a():\n    pass\n# done\nreturn a()',
			'OUTPUT = f\'{name} is done\'}',
			'OUTPUT = {"a": [1, 2}',
			'rows = [\n    {"id": 1},\n    {"id": 2}\n\nOUTPUT = rows'
		].map(said), [
			'line 2 has "return" outside a function', 'line 3 has "return" outside a function', 'line 4 has "return" outside a function', 'line 4 has "return" outside a function',
			'line 1 has a "}" that nothing opens', 'line 1 has a "}" where the "[" of line 1 is still open', 'the "[" of line 1 is never closed'
		]);
	});

	test('nothing is said of a script that can start, and in doubt', () => {
		for (const code of [
			'', 'OUTPUT = 1', 'def a(x):\n    if x:\n        return 1\n# a note\n    return 2\n\nOUTPUT = a(1)', 'async def a():\n\treturn 1', 'class A:\n    def b(self): return (1,\n2)', 'def a():\n    t = """\nreturn x\n"""\n    return t',
			'def a():\n    return """x\n""".join(b)\n', 'def a(b,\n      c):\n    x = 1 + \\\n1\n    return x', 'OUTPUT = "return 1" # return (', 'text = \'it\\\'s ( here\'', 'OUTPUT = {rows}\nreturned = 1', 'x = """a " b"""\nOUTPUT = x', 'x = "a\nreturn 1'
		]) {
			assert.strictEqual(pythonCodeProblem(code), undefined, code);
		}
	});

	test('variables of AnyAgent: their value stands there before Python sees the script, so they are no mistake', () => {
		for (const code of [
			// without quotes; a name can hold any character
			'rows = {rows}\nOUTPUT = len(rows)', 'x = {Step #1 Output}\nOUTPUT = x', 'x = {Customer\'s Name}\ny = \'a\'', 'OUTPUT = {Clean Rows (CSV)}', 'x = {API_1.data[0].name} + {step1[\'id\']}', 'key = {{credential:My #1 site/key}}',
			'x = [{Step #1}, {Step #2 (new}]', 'def a():\n    return {Step #1 Output}\nOUTPUT = a()', 'if {Is #1 ready}:\n    OUTPUT = 1',
			// alone in a line: any lines of code, also the head of a function or the end of a list
			'{setup}\nOUTPUT = 1', '{Step #1 Code}\nOUTPUT = 1', '{head of a function}\n    return 1', 'def a():\n    {body}\n    return 1', 'rows = [\n    {rows}\n]\nOUTPUT = rows', 'rows = [\n{the rest}\nOUTPUT = rows',
			'def a(b,\nc):\n    {body}\n    return b\nOUTPUT = a(1, 2)',
			// in strings
			'OUTPUT = f"{name} has {Step #1 Output}"', 'OUTPUT = f\'{Customer\'s Name}\' + \'{Customer\'s Name}\'', 'x = "{Step #1 (CSV}"', 't = """\n{text}\nreturn {x\n"""\nOUTPUT = t', 'OUTPUT = f"{TICKET_CONTEXT["Draft"]}"', 'OUTPUT = f"{{not a variable}} {x}"'
		]) {
			assert.strictEqual(pythonCodeProblem(code), undefined, code);
		}
		assert.deepStrictEqual([
			'x = {Step #1 Output}\nreturn x', 'x = {rows}\nreturn {rows}', '{setup}\nreturn 1', 'if {Is #1 ready}:\n    return 1', 'OUTPUT = f\'{name} is done\'}', 'OUTPUT = len({rows}'
		].map(said), [
			'line 2 has "return" outside a function', 'line 2 has "return" outside a function', 'line 2 has "return" outside a function', 'line 2 has "return" outside a function', 'line 1 has a "}" that nothing opens', 'the "(" of line 1 is never closed'
		]);
	});

	test('an AI is told when it writes the card, with what to write instead; what the user has is not judged', () => {
		const config = { pythonCode: 'x = 1\nreturn x' };
		assert.deepStrictEqual([validateComponentConfig('python', config, { aiWrite: true, label: 'Judge' }), validateComponentConfig('python', config), validateComponentConfig('python', { pythonCode: 'OUTPUT = 1' }, { aiWrite: true })], [[{
			code: 'invalidValue', prop: 'pythonCode',
			message: '\'Judge.pythonCode\': line 2 has "return" outside a function, and Python does not start such a script. The script is no function body: it gives its result with OUTPUT. Write "OUTPUT = <value>" instead of "return <value>".'
		}], [], []]);
	});
});
