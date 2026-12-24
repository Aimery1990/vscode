/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { FileAccess } from '../../../../base/common/network.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../environment/common/environment.js';
import { NullLogService } from '../../../log/common/log.js';
import { ISyntaxCheckResult, SYNTAX_CHECK_MAX_CHARS } from '../../common/syntaxCheck.js';
import { SyntaxCheckNodeService } from '../../node/syntaxCheckNodeService.js';

/** CI-258: the real parsers in the real worker thread. */
suite('CI-258 syntax check', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const store = new DisposableStore();
	let service: SyntaxCheckNodeService;

	suiteSetup(function () {
		if ((process as { type?: string }).type === 'renderer') {
			this.skip(); // no worker threads there: run it with npm run test-node
		}
		service = store.add(new SyntaxCheckNodeService({ isBuilt: false, builtinExtensionsPath: FileAccess.asFileUri('vs/../../extensions').fsPath } as unknown as INativeEnvironmentService, new NullLogService()));
	});
	suiteTeardown(() => store.clear());

	const said = (r: ISyntaxCheckResult | undefined) => r?.errors.map(e => `${e.line}${e.also ? `+${e.also.join('+')}` : ''}: ${e.message}`);
	const check = async (path: string, after: string, before?: string) => said(await service.check({ path, after, before }));

	test('TypeScript and JavaScript', async function () {
		this.timeout(20000);
		const good = 'export class A {\n\tconstructor(private readonly x: number) { }\n\tget(): number { return this.x; }\n}\nexport function f<T>(a: T): T {\n\treturn a;\n}\n';
		assert.deepStrictEqual(await check('/p/a.ts', good), []);
		assert.deepStrictEqual(await check('/p/a.ts', good.replace('return a;\n}', 'return a;\n'), good), [`8: '}' expected.`]);
		assert.deepStrictEqual(await check('/p/a.tsx', 'export const B = () => <div>{1}</div>;\n'), []);
		assert.deepStrictEqual(await check('/p/a.js', 'export const B = () => <div>{1}</div>;\nawait import("x");\n'), []);
		assert.deepStrictEqual(await check('/p/a.cjs', '#!/usr/bin/env node\nconst a = require("a");\nreturn;\n'), []);
		assert.deepStrictEqual(await check('/p/a.js', 'const a: number = 1;\n'), ['1: Type annotations can only be used in TypeScript files.']);
		assert.deepStrictEqual(await check('/p/a.js', '// @flow\nconst a: number = 1;\n'), []);
	});

	test('a block left twice: functions, methods, constants; overloads, accessors and static ones are fine', async function () {
		this.timeout(20000);
		assert.deepStrictEqual(await check('/p/a.ts', 'function a() { }\nfunction b() { }\nfunction a() { }\n'), [`3+1: The function 'a' is written twice in the same place`]);
		assert.deepStrictEqual(await check('/p/a.ts', 'const a = 1;\nconst a = 2;\n'), [`2+1: Cannot redeclare block-scoped variable 'a'.`]);
		assert.deepStrictEqual(await check('/p/a.ts', 'class C {\n\tm() { }\n\tn() { }\n\tm() { }\n}\n'), [`4+2: The method 'm' is written twice in the same place`]);
		assert.deepStrictEqual(await check('/p/a.ts', 'function a(x: string): void;\nfunction a(x: number): void;\nfunction a(x: unknown) { }\nclass C {\n\tget v() { return 1; }\n\tset v(x) { }\n\tstatic m() { }\n\tm() { }\n\t[a.b]() { }\n\t[a.b]() { }\n}\ninterface I { a: 1 }\ninterface I { b: 1 }\nnamespace N { export const q = 1; }\nnamespace N { export const r = 1; }\n'), []);
	});

	test('old JavaScript may use one name for two parameters', async function () {
		this.timeout(20000);
		assert.deepStrictEqual(await check('/p/a.cjs', 'var a = { set: function (p, p) { return p; } };\n'), []);
	});

	test('JSON, Python, Go, Java; other files are not checked', async function () {
		this.timeout(20000);
		assert.deepStrictEqual(await check('/p/a.json', '{\n\t"a": 1,\n\t"b": [1, 2]\n}\n'), []);
		assert.deepStrictEqual(await check('/p/a.json', '{\n\t"a": 1\n\t"b": 2\n}\n'), ['3: Comma expected']);
		assert.deepStrictEqual(await check('/p/package.json', '{\n\t"a": 1,\n}\n'), ['3: Only some programs accept a comment or a comma before a closing bracket in JSON']);
		assert.deepStrictEqual(await check('/p/tsconfig.json', '{\n\t// c\n\t"a": 1,\n}\n'), []);
		assert.deepStrictEqual(await check('/p/other.json', '{\n\t// c\n\t"a": 1,\n\t"b": 1,\n}\n', '{\n\t// c\n\t"a": 1\n}\n'), [], 'the file already had comments');
		assert.deepStrictEqual(await check('/p/a.py', 'def f(a):\n    return [a, 1]\n'), []);
		assert.strictEqual((await check('/p/a.py', 'def f(a):\n    return [a, 1\n\ndef g():\n    pass\n'))?.length, 1);
		assert.deepStrictEqual(await check('/p/a.go', 'package main\n\nfunc main() {\n\tprintln("x")\n}\n'), []);
		assert.ok((await check('/p/a.go', 'package main\n\nfunc main() {\n\tprintln("x"\n}\n'))!.length > 0);
		assert.deepStrictEqual(await check('/p/A.java', 'class A { void m() { int a = 1; } }\n'), []);
		assert.ok((await check('/p/A.java', 'class A { void m() { int a = ; } }\n'))!.length > 0);
		assert.strictEqual(await check('/p/a.md', '# {'), undefined);
		assert.strictEqual(await check('/p/a.css', 'a {'), undefined);
		assert.strictEqual(await check('/p/a.ts', 'x'.repeat(SYNTAX_CHECK_MAX_CHARS + 1)), undefined);
	});

	test('an error the file had before is not reported again', async function () {
		this.timeout(20000);
		const broken = 'const a = ;\nfunction b() {\n\treturn 1;\n}\nconst c = 1;\n';
		assert.deepStrictEqual(await check('/p/a.ts', `// new line\n${broken}`, broken), []);
		assert.deepStrictEqual(await check('/p/a.ts', broken.replace('return 1', 'return 2'), broken), []);
		const both = await service.check({ path: '/p/a.ts', before: broken, after: broken.replace('return 1;', 'return (1;') });
		assert.deepStrictEqual([said(both), both?.older], [[`3: ')' expected.`], 1]);
		assert.deepStrictEqual(await check('/p/a.ts', broken.replace('= ;', '= 1;'), broken), []);
		const twice = 'function a() { }\nfunction a() { }\n';
		assert.deepStrictEqual(await check('/p/a.ts', `${twice}const z = 1;\n`, twice), []);
	});
});
