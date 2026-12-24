/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISyntaxCheckRequest, ISyntaxCheckResult, ISyntaxCheckService, ISyntaxError, newSyntaxErrors, syntaxLanguageOf } from '../../../../../platform/syntaxCheck/common/syntaxCheck.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { changeFeedback, linesAround, namesGone } from '../../common/changeFeedback.js';
import { ICodingToolContext } from '../../common/codingTools.js';

/*
 * CI-258 (ANYAG-1039): the result of a file change says what went wrong with it. The parsers themselves:
 * platform/syntaxCheck/test/node/syntaxCheck258.test.ts.
 */
suite('CI-258 feedback on file changes', () => {
	const s = ensureNoDisposablesAreLeakedInTestSuite();
	const err = (line: number, message: string, o: Partial<ISyntaxError> = {}): ISyntaxError => ({ line, message, ...o });

	test('only errors the file did not have before', () => {
		const text = 'a\nb\nc\nd\ne\n';
		const at = (after: string, b: ISyntaxError[], a: ISyntaxError[]) => newSyntaxErrors('/p/a.ts', { text, errors: b }, { text: after, errors: a }).map(e => e.line);
		assert.deepStrictEqual(at('a\nX\nY\nc\nd\ne\n', [err(4, 'x')], [err(5, 'x')]), [], 'an old error further down moved with its line');
		assert.deepStrictEqual(at('a\nX\nY\nc\nd\ne\n', [err(4, 'x')], [err(2, 'x'), err(5, 'x')]), [2]);
		assert.deepStrictEqual(at('a\nX\nc\nd\ne\n', [err(2, 'x')], [err(2, 'x')]), [], 'the changed line had it before');
		assert.deepStrictEqual(at('a\nX\nc\nd\ne\n', [err(1, 'x')], [err(1, 'x'), err(1, 'y')]), [1]);
		assert.deepStrictEqual(newSyntaxErrors('/p/a.ts', undefined, { text, errors: [err(2, 'x')] }).length, 1);
		assert.deepStrictEqual(newSyntaxErrors('/p/tsconfig.json', undefined, { text, errors: [err(2, 'x', { lenient: true })] }), []);
		assert.deepStrictEqual(['/p/a.TS', '/p/a.d.ts', '/p/x.jsonc', '/p/a.md', '/p/constructor', '/p/a.constructor'].map(syntaxLanguageOf), ['typescript', 'typescript', 'json', undefined, undefined, undefined]);
	});

	test('the lines around the change', () => {
		const lines = Array.from({ length: 100 }, (_, i) => `l${i + 1}`);
		assert.strictEqual(linesAround(lines, [{ line: 5, count: 1 }]), '2: l2\n3: l3\n4: l4\n5: l5\n6: l6\n7: l7\n8: l8');
		assert.strictEqual(linesAround(lines, [{ line: 5, count: 0 }]), '2: l2\n3: l3\n4: l4\n5: l5\n6: l6\n7: l7', 'lines were only taken out');
		assert.strictEqual(linesAround(lines, [{ line: 1, count: 1 }, { line: 6, count: 1 }]), '1: l1\n2: l2\n3: l3\n4: l4\n5: l5\n6: l6\n7: l7\n8: l8\n9: l9', 'no line twice');
		const long = linesAround(lines, [{ line: 20, count: 50 }]);
		assert.ok(long.startsWith('17: l17\n') && long.includes('25: l25\n... (38 more changed lines)\n64: l64') && long.endsWith('72: l72'), long);
		assert.match(linesAround(lines, [10, 30, 50, 70, 90].map(line => ({ line, count: 1 }))), /\(2 more changed places, the next at line 70\)$/);
		assert.ok(linesAround(['x'.repeat(5000)], [{ line: 1, count: 1 }]).length < 200);
	});

	test('functions that are gone; the hint after a rewrite that changed little', () => {
		const fn = (n: string) => `export function ${n}(a: number): number {\n\tconst b = a + 1;\n\treturn b;\n}\n`;
		const before = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].map(fn).join('\n');
		const after = before.replace(`${fn('four')}\n`, '').replace('a + 1', 'a + 2');
		assert.deepStrictEqual(namesGone('/p/a.ts', before, after), ['function four (was line 16)']);
		assert.deepStrictEqual(namesGone('/p/a.py', 'class A:\n    def m(self):\n        pass\n\n    def n(self):\n        pass\n', 'class A:\n    def m(self):\n        pass\n'), ['method A.n (was line 5)']);
		const r = changeFeedback({ path: '/p/a.ts', before, after, rewrite: true, canRead: true });
		assert.deepStrictEqual(Object.keys(r), ['no_longer_in_file', 'hint', 'lines_now']);
		assert.match(String(r.hint), /^34 of 40 lines stayed the same\. .*anyagent_edit_file/);
		assert.strictEqual(changeFeedback({ path: '/p/a.ts', before, after, rewrite: false, canRead: true }).hint, undefined);
		// a real rewrite: no hint, no lines
		const other = Array.from({ length: 60 }, (_, i) => `const v${i} = ${i};`).join('\n');
		assert.deepStrictEqual(Object.keys(changeFeedback({ path: '/p/a.ts', before, after: other, rewrite: true, canRead: true })), ['no_longer_in_file']);
		assert.deepStrictEqual(changeFeedback({ path: '/p/a.ts', before: undefined, after, rewrite: false, canRead: true }), {}, 'a new file');
		// without "Read files" nothing of the file's text comes back
		const syntax: ISyntaxCheckResult = { errors: [err(2, `Cannot redeclare 'secretName'.`, { also: [1] })], older: 1, ms: 1 };
		assert.deepStrictEqual(changeFeedback({ path: '/p/a.ts', before, after, rewrite: false, canRead: false, syntax }), { new_syntax_errors: ['line 2 (also line 1): syntax error'], older_syntax_errors: 1 });
	});

	async function setup(check: (r: ISyntaxCheckRequest) => Promise<ISyntaxCheckResult | undefined>) {
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		await files.writeFile(URI.file('/p/a.ts'), VSBuffer.fromString('const a = 1;\nconst token = "sk-verysecretvalue258abcdef";\nfunction b() { }\n'));
		await files.writeFile(URI.file('/p/.env'), VSBuffer.fromString('A=1\nB=2\n'));
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, s.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: s.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(IAgentPermissionsService, s.add(inst.createInstance(AgentPermissionsService)));
		const asked: ISyntaxCheckRequest[] = [];
		inst.stub(ISyntaxCheckService, { check: async (r: ISyntaxCheckRequest) => { asked.push(r); return check(r); } } as unknown as ISyntaxCheckService);
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'files.change', 'files.create'], who: 'this AI Agent', whereToAdd: 'x', protectedWaitMs: 0 };
		const run = async (tool: string, args: Record<string, unknown>, c = ctx) => { const r = await coding.run(tool, args, c, CancellationToken.None); return { ...r, data: JSON.parse(r.text) }; };
		return { run, files, asked, ctx };
	}

	test('the tools: the change is written, the error comes with the same call, secrets stay masked', async () => {
		const t = await setup(async () => ({ errors: [err(3, `'}' expected.`)], older: 0, ms: 1 }));
		const r = await t.run('anyagent_edit_file', { path: 'a.ts', old_text: 'function b() { }', new_text: 'function b() {' });
		assert.strictEqual(r.isError, false);
		assert.deepStrictEqual(r.data.new_syntax_errors, [`line 3: '}' expected. | function b() {`]);
		assert.match(r.data.lines_now, /^1: const a = 1;\n2: const token = "••••";\n3: function b\(\) \{/);
		assert.strictEqual((await t.files.readFile(URI.file('/p/a.ts'))).value.toString().split('\n')[2], 'function b() {');
		assert.deepStrictEqual(t.asked.map(a => [a.path, a.before?.split('\n')[2], a.after.split('\n')[2]]), [['/p/a.ts', 'function b() { }', 'function b() {']]);
		const w = await t.run('anyagent_write_file', { path: 'new.ts', content: 'function (' });
		assert.deepStrictEqual([w.data.action, w.data.new_syntax_errors.length, w.data.lines_now, t.asked[1].before], ['created', 1, undefined, undefined]);
		await t.run('anyagent_write_file', { path: 'notes.md', content: '# {' });
		assert.strictEqual(t.asked.length, 2, 'only languages that are checked');
	});

	test('a file with secrets the user opened: nothing of it comes back; without "Read files" only the lines of errors', async () => {
		const t = await setup(async () => ({ errors: [err(1, 'x')], older: 0, ms: 1 }));
		const open = { ...t.ctx, protectedCheck: async () => undefined };
		assert.deepStrictEqual((await t.run('anyagent_edit_file', { path: '.env', old_text: 'A=1', new_text: 'A=2' }, open)).data, { success: true, path: '/p/.env', replaced: 1 });
		const r = await t.run('anyagent_edit_file', { path: 'a.ts', old_text: 'const a = 1;', new_text: 'const a = ;' }, { ...t.ctx, permissions: ['files.change'] });
		assert.deepStrictEqual(r.data, { success: true, path: '/p/a.ts', replaced: 1, new_syntax_errors: ['line 1: syntax error'] });
	});

	test('a check that fails or does not answer is left out', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const failing = await setup(async () => { throw new Error('no worker'); });
		assert.strictEqual((await failing.run('anyagent_edit_file', { path: 'a.ts', old_text: 'const a = 1;', new_text: 'const a = 2;' })).data.new_syntax_errors, undefined);
		const never = new DeferredPromise<undefined>();
		const slow = await setup(() => never.p);
		const r = await slow.run('anyagent_edit_file', { path: 'a.ts', old_text: 'const a = 1;', new_text: 'const a = 2;' });
		assert.ok(r.data.success && r.data.lines_now && !r.data.new_syntax_errors);
		await never.complete(undefined);
	}));
});
