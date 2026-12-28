/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBlockedAction, IWriteLimit, isInOrAt, mayWrite } from '../../../../../platform/git/common/writeLimit.js';
import { createSubWorkflowCallChain, extendSubWorkflowCallChain, withAiRunLimit, withSubWorkflowCallParentRun } from '../../../workflowsManager/common/subWorkflowCallGraph.js';
import { definitionsOf } from '../../../workflowsManager/common/pythonKernelHealth.js';
import { AiRunLimit, IAiRunLimitHost } from '../../browser/aiRunLimit.js';
import { foldersAfterAlways, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { ILimitedResult, LimitsByKey, limitedStart, outsideNeeds, runNoting, tooWide, writeRulesOf } from '../../common/aiRunLimit.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { grantFor, IPermissionAnswer, IPermissionRequest } from '../../common/permissionRequest.js';
import { plainRequest } from '../../common/plainRequest.js';

const write = (path: string): IBlockedAction => ({ kind: 'write', path, program: 'node' });
const ok: ILimitedResult = { exitCode: 0, stdout: '', stderr: '' };

/** A program that writes `files`: stopped at the first one its limit does not allow. */
function program(files: readonly string[]) {
	const runs: (IWriteLimit | undefined)[] = [];
	return {
		runs,
		start: async (limit: IWriteLimit | undefined): Promise<ILimitedResult> => {
			runs.push(limit);
			const stopped = limit && files.find(f => !mayWrite(limit.rules, f) && !limit.places?.some(p => isInOrAt(f, p)) && !limit.own?.includes(f));
			return stopped ? { exitCode: 1, stdout: '', stderr: `cannot write ${stopped}`, blocked: [write(stopped)] } : ok;
		}
	};
}

suite('CI-276: the limit of an AI run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function limitOf(answers: (IPermissionAnswer['answer'])[], o: { allowed?: string[]; readOnly?: string[]; outer?: IAiRunLimitHost['outer']; noAsk?: boolean; enforced?: boolean; protectedAt?: string; pin?: boolean } = {}) {
		const asked: IPermissionRequest[] = [];
		const stored: IPermissionRequest[] = [];
		const folders = { allowed: o.allowed ?? ['/u/me/app'], readOnly: o.readOnly };
		const limit = new AiRunLimit({
			asker: 'card', key: 'k', who: 'AI Agent "Builder"', folders: () => folders, memory: { always: [], denied: [] },
			...(o.outer ? { outer: o.outer } : {}),
			...(o.noAsk ? {} : { ask: async (r: IPermissionRequest) => { asked.push(r); return { answer: answers.shift() ?? 'deny' } as IPermissionAnswer; } }),
			persist: async r => { stored.push(r); }
		}, {
			home: '/u/me', ignoreCase: true, enforced: o.enforced ?? true, never: ['/u/me/.anyagent'],
			realpath: async p => p, suggestFolder: async f => /^\/u\/me\/[^/]+/.exec(f)?.[0] ?? f,
			protectedHit: async p => o.protectedAt && isInOrAt(p, o.protectedAt) ? { entry: o.protectedAt, path: p, access: 'change' as const } : undefined,
			confirm: async () => o.pin ?? true
		});
		return { limit, asked, stored, folders };
	}
	const run = { action: 'Run the command: build', text: 'build', cwd: '/u/me/app' };

	test('inside its folders nothing is asked', async () => {
		const { limit, asked } = limitOf([]);
		const p = program(['/u/me/app/a']);
		const end = await limit.run(run, p.start);
		assert.deepStrictEqual([end.result.exitCode, end.note, asked.length, p.runs.length], [0, undefined, 0, 1]);
	});

	test('outside: asks with the file and its project, runs again; the grant is for this program only', async () => {
		const { limit, asked, stored } = limitOf(['once', 'once']);
		const p = program(['/u/me/other/out/x.txt']);
		const end = await limit.run(run, p.start);
		assert.strictEqual(end.result.exitCode, 0);
		assert.strictEqual(p.runs.length, 2);
		assert.deepStrictEqual(asked.map(r => [r.kind, r.missing]), [['folder', '/u/me/other']]);
		assert.match(asked[0].sentence, /changes \/u\/me\/other\/out\/x\.txt/);
		assert.match(asked[0].sentence, /runs only this program again\. Work that is already done stays/);
		assert.match(end.note!, /this one command ran again/);
		assert.strictEqual(stored.length, 0);
		await limit.run(run, program(['/u/me/other/out/x.txt']).start);
		assert.strictEqual(asked.length, 2);
	});

	test('always: stored, and the next program is not asked about', async () => {
		const { limit, asked, stored, folders } = limitOf(['always']);
		await limit.run(run, program(['/u/me/other/x']).start);
		folders.allowed.push('/u/me/other'); // (what persistGrant does)
		const end = await limit.run(run, program(['/u/me/other/y']).start);
		assert.deepStrictEqual([end.result.exitCode, asked.length, stored.length], [0, 1, 1]);
	});

	test('no: a clear result, not asked again in this run', async () => {
		const { limit, asked } = limitOf(['deny']);
		const p = program(['/u/me/other/x']);
		const end = await limit.run(run, p.start);
		assert.strictEqual(end.denied, true);
		assert.match(end.note!, /change \/u\/me\/other\/x.*The user did not allow it.*Go on with the rest/);
		const again = await limit.run(run, program(['/u/me/other/z']).start);
		assert.strictEqual(asked.length, 1);
		assert.match(again.note!, /did not allow this before/);
	});

	test('nobody to ask: stopped and told', async () => {
		const { limit } = limitOf([], { noAsk: true });
		const end = await limit.run(run, program(['/u/me/other/x']).start);
		assert.match(end.note!, /Nobody could be asked/);
	});

	test('read only folder: asked for that folder', async () => {
		const { limit, asked } = limitOf(['once'], { allowed: ['/u/me/app', '/u/me/lib'], readOnly: ['/u/me/lib'] });
		assert.strictEqual(await limit.mayChange('/u/me/LIB/a'), false);
		assert.strictEqual(await limit.mayChange('/u/me/APP/a'), true);
		const end = await limit.run(run, program(['/u/me/lib/.git/index.lock']).start);
		assert.deepStrictEqual([end.result.exitCode, asked[0].missing], [0, '/u/me/lib']);
	});

	test('git hooks and settings: exactly those, once', async () => {
		const { limit, asked } = limitOf(['always']);
		let n = 0;
		const seen: (IWriteLimit | undefined)[] = [];
		const end = await limit.run(run, async l => { seen.push(l); return n++ ? ok : { exitCode: 1, stdout: '', stderr: '', blocked: [write('/u/me/app/.git/config.lock')] }; });
		assert.strictEqual(end.result.exitCode, 0);
		assert.deepStrictEqual([asked[0].kind, seen[1]?.places], ['once', ['/u/me/app/.git/config', '/u/me/app/.git/config.lock']]);
	});

	test('AnyAgent\'s own data is never asked for', async () => {
		const { limit, asked } = limitOf(['once']);
		const end = await limit.run(run, async () => ({ exitCode: 1, stdout: '', stderr: '', blocked: [write('/u/me/.anyagent/settings.json')] }));
		assert.strictEqual(asked.length, 0);
		assert.match(end.note!, /AnyAgent's own data/);
	});

	test('fails closed: asks to run without the limit; no: not run', async () => {
		const failed: ILimitedResult = { exitCode: -1, stdout: '', stderr: '', limitFailed: 'sandbox_apply: broken' };
		const a = limitOf(['once']);
		const end = await a.limit.run(run, async l => l ? failed : ok);
		assert.deepStrictEqual([end.result.exitCode, a.asked[0].heading], [0, 'The folder limit does not work']);
		assert.match(a.asked[0].sentence, /did not run[\s\S]*Original error: sandbox_apply: broken/);
		const b = limitOf(['deny']);
		const no = await b.limit.run(run, async () => failed);
		assert.match(no.note!, /^Not run: [\s\S]*Original error: sandbox_apply: broken/);
	});

	test('another app: asks to run without the limit', async () => {
		const { limit, asked } = limitOf(['once']);
		const end = await limit.run(run, async l => l ? { exitCode: 1, stdout: '', stderr: '', blocked: [{ kind: 'app', program: 'open' }] } : ok);
		assert.strictEqual(end.result.exitCode, 0);
		assert.match(asked[0].sentence, /open or control another app \(open\).*can change any of your files/);
	});

	test('a protected location: the identity check; not passed: no', async () => {
		const { limit, asked } = limitOf(['once'], { protectedAt: '/u/me/secret', pin: false });
		const end = await limit.run(run, program(['/u/me/secret/x']).start);
		assert.deepStrictEqual([asked[0].kind, end.denied], ['protected', true]);
	});

	test('an AI inside another never gets more than its caller, unless the user says so', async () => {
		const outer = limitOf([], { allowed: ['/u/me/app', '/u/me/lib'], readOnly: ['/u/me/lib'] });
		const { limit, asked } = limitOf(['always'], { allowed: ['/u/me/lib', '/u/me/app/sub', '/u/me/x'], outer: outer.limit });
		assert.deepStrictEqual(await Promise.all(['/u/me/lib/a', '/u/me/app/a', '/u/me/x/a', '/u/me/app/sub/a'].map(p => limit.mayChange(p))), [false, false, false, true]);
		await limit.run(run, program(['/u/me/x/a']).start);
		assert.strictEqual(asked.length, 1);
		assert.strictEqual(await limit.mayChange('/u/me/x/a'), true);
		assert.strictEqual(await outer.limit.mayChange('/u/me/x/a'), false);
	});

	test('named up front: asked once, before it runs', async () => {
		const { limit, asked } = limitOf(['once']);
		const first = await limit.askFirst(run, ['/u/me/other/x']);
		assert.deepStrictEqual(first, { approved: ['/u/me/other'] });
		const p = program(['/u/me/other/x']);
		await limit.run({ ...run, approved: ['/u/me/other'] }, p.start);
		assert.deepStrictEqual([asked.length, p.runs.length], [1, 1]);
		assert.ok(!/stopped this/.test(asked[0].sentence));
		const no = limitOf(['deny']);
		const refused = await no.limit.askFirst(run, ['/u/me/other/x']) as { text: string; isError?: boolean };
		assert.match(refused.text, /Not run: it wants to change \/u\/me\/other\/x/);
	});

	test('requests of programs that run at once come one after another; a stopped step is not asked', async () => {
		const { limit, asked } = limitOf(['deny']);
		await Promise.all([limit.run(run, program(['/u/me/a1/x']).start), limit.run(run, program(['/u/me/a1/y']).start)]);
		assert.strictEqual(asked.length, 1, 'the second was about the same folder');
		await limit.run({ ...run, stopped: () => true }, program(['/u/me/a2/x']).start);
		assert.strictEqual(asked.length, 1);
	});

	test('not macOS: programs run as before, "Read only" still holds the file tools', async () => {
		const { limit, asked } = limitOf([], { enforced: false, readOnly: ['/u/me/app'] });
		const p = program(['/u/me/other/x']);
		assert.strictEqual((await limit.run(run, p.start)).result.exitCode, 0);
		assert.deepStrictEqual([p.runs, asked.length, await limit.mayChange('/u/me/app/a')], [[undefined], 0, false]);
	});

	test('what is worth a request', () => {
		const limit: IWriteLimit = { rules: [{ path: '/u/me/app', write: true }] };
		const needs = (exitCode: number, ...paths: string[]) => outsideNeeds({ ...ok, exitCode, blocked: paths.map(write) }, limit, '/u/me').files;
		assert.deepStrictEqual(needs(0, '/u/me/.cache2/x', '/u/me/lib/__pycache__/a.pyc', '/u/me/Library/Caches/x', '/private/var/folders/8/x/C/com.a/b', '/private/var/folders/8/x/T/.com.anyagent.desktop.AbC', '/private/var/folders/8/x/T/kept/.a', '/u/me/lib/out'), ['/private/var/folders/8/x/T/kept/.a', '/u/me/lib/out']);
		assert.deepStrictEqual(needs(1, '/u/me/.cache2/x', '/u/me/Library/Caches/x'), ['/u/me/.cache2/x']);
		assert.deepStrictEqual(['/', '/u/me', '/u', '/usr/local/lib', '/private/etc', '/Applications/X.app', '/u/me/app'].map(f => tooWide(f, '/u/me')), [true, true, true, true, true, true, false]);
	});

	test('the folder choice: saved lists stay "Can change"; Always opens a "Read only" folder', () => {
		assert.deepStrictEqual(writeRulesOf(['/a/', '/b', '/a'], undefined), [{ path: '/a', write: true }, { path: '/b', write: true }]);
		assert.deepStrictEqual(writeRulesOf(['/a', '/b'], ['/b/']), [{ path: '/a', write: true }, { path: '/b', write: false }]);
		assert.strictEqual(pickAiAgentConfig({ agentFolders: ['/a'] } as never).agentReadOnlyFolders, undefined);
		assert.deepStrictEqual(pickAiAgentConfig({ agentReadOnlyFolders: ['/a'] } as never).agentReadOnlyFolders, ['/a']);
		assert.deepStrictEqual(foldersAfterAlways({ agentFolders: ['/a', '/b'], agentReadOnlyFolders: ['/b'] }, ['/b', '/c']), { agentFolders: ['/a', '/b', '/c'], agentReadOnlyFolders: [] });
		assert.deepStrictEqual(foldersAfterAlways({ agentFolders: ['/a'] }, ['/c']), { agentFolders: ['/a', '/c'] });
	});

	test('a folder allowed once: a read opens it for reading, a change for changing', () => {
		const ctx = { permissions: [], allowedFolders: ['/a'] };
		const read = grantFor(ctx, { kind: 'folder', missing: '/b', outside: true, tool: 't' }, {}) as { readOnlyFolders?: string[]; changeOnce?: string[] };
		const change = grantFor(ctx, { kind: 'folder', missing: '/b', tool: 't' }, {}) as { readOnlyFolders?: string[]; changeOnce?: string[] };
		assert.deepStrictEqual([read.readOnlyFolders, read.changeOnce, change.readOnlyFolders, change.changeOnce], [['/b'], undefined, undefined, ['/b']]);
	});

	test('every chain made from one keeps the limit; a run the user starts has none', () => {
		const { limit } = limitOf([]);
		const chain = withAiRunLimit(createSubWorkflowCallChain(), limit);
		assert.strictEqual(withSubWorkflowCallParentRun(extendSubWorkflowCallChain(chain, { kind: 'ticket', key: 'T', label: 'T' }), 'r').aiLimit, limit);
		assert.strictEqual(limitedStart(createSubWorkflowCallChain().aiLimit, 'x'), undefined);
	});

	test('a ticket that goes well without what was stopped: the AI reads it in the result; an allowed one says nothing', async () => {
		const ticket = (answer: 'deny' | 'once') => runNoting(limitOf([answer]).limit, async limit => {
			await limit!.run(run, program(['/u/me/other/x.txt']).start);
			return { content: [{ kind: 'text', value: '{"success":true}' }], more: 1 };
		});
		const denied = JSON.parse((await ticket('deny')).content[0].value);
		assert.strictEqual(denied.success, true);
		assert.match(denied.folder_limit, /change \/u\/me\/other\/x\.txt.*The user did not allow it/);
		assert.deepStrictEqual(await ticket('once'), { content: [{ kind: 'text', value: '{"success":true}' }], more: 1 });
	});

	test('a yes to a command or a file change in a project is not asked once more because the folder is "Read only"', () => {
		const ctx: ICodingToolContext = { permissions: [], allowedFolders: ['/w/notes'], protectedFolders: [], who: 'Agent Central', whereToAdd: '' };
		assert.deepStrictEqual(grantFor(ctx, { kind: 'project', missing: 'commands.run', command: 'git commit', project: '/w/notes', tool: 'anyagent_run_command' }, {}).changeOnce, ['/w/notes']);
		assert.deepStrictEqual(grantFor(ctx, { kind: 'project', missing: 'files.write', project: '/w/notes', tool: 'anyagent_write_file' }, {}).changeOnce, ['/w/notes']);
	});

	test('a Python step whose report was lost: the file its error names is asked for', async () => {
		const { limit, asked } = limitOf(['once']);
		const settle = (stderr: string) => limit.settle(run, { exitCode: 1, stdout: '', stderr, blocked: [], readWords: true }, { folders: [], places: [], unlimited: false });
		assert.deepStrictEqual((await settle(`PermissionError: [Errno 1] Operation not permitted: '/u/me/other/x.txt'`)).again?.folders, ['/u/me/other']);
		await settle(`PermissionError: [Errno 1] Operation not permitted: 'inside.txt'`);
		assert.strictEqual(asked.length, 1);
	});

	test('limits by key', async () => {
		const { limit } = limitOf([]);
		const k = new LimitsByKey(2);
		k.set('a', limit); k.set('b', limit); k.set('c', limit);
		assert.deepStrictEqual([k.get('a'), !!k.get('c')], [undefined, true]);
		assert.strictEqual(await k.during('d', limit, async () => k.get('d')), limit);
		assert.strictEqual(k.get('d'), undefined);
	});

	test('the request in plain words names the file', async () => {
		const { limit, asked } = limitOf(['deny']);
		await limit.run(run, program(['/u/me/other/x.txt']).start);
		assert.match(JSON.stringify(plainRequest(asked[0])), /x\.txt/);
	});

	test('what a Python step defines', () => {
		assert.strictEqual(definitionsOf('import os\nfrom a import (\n b,\n c)\nx = 1\n@deco\ndef f(\n  a\n):\n  return a\n\ny = f(1)\nclass A:\n  z = 2'), 'import os\nfrom a import (\n b,\n c)\n@deco\ndef f(\n  a\n):\n  return a\n\nclass A:\n  z = 2');
	});
});
