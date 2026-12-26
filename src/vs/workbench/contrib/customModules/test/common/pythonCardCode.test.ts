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

	test('an AI is told when it writes the card, with what to write instead; what the user has is not judged', () => {
		const config = { pythonCode: 'x = 1\nreturn x' };
		assert.deepStrictEqual([validateComponentConfig('python', config, { aiWrite: true, label: 'Judge' }), validateComponentConfig('python', config), validateComponentConfig('python', { pythonCode: 'OUTPUT = 1' }, { aiWrite: true })], [[{
			code: 'invalidValue', prop: 'pythonCode',
			message: '\'Judge.pythonCode\': line 2 has "return" outside a function, and Python does not start such a script. The script is no function body: it gives its result with OUTPUT. Write "OUTPUT = <value>" instead of "return <value>".'
		}], [], []]);
	});
});
