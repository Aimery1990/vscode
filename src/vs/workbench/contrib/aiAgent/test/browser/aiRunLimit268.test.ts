/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AiRunLimit } from '../../browser/aiRunLimit.js';
import { closedToPrograms } from '../../common/agentProtection.js';
import { ILimitedResult } from '../../common/aiRunLimit.js';
import { IPermissionRequest } from '../../common/permissionRequest.js';

suite('CI-268: what the programs of an AI run may read', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function limitOf(o: { readable?: string[]; outer?: AiRunLimit; closed?: string[] } = {}) {
		const asked: IPermissionRequest[] = [];
		const limit = new AiRunLimit({
			asker: 'card', key: 'k', who: 'AI Agent "Builder"', folders: () => ({ allowed: ['/Users/me/app'] }), memory: { always: [], denied: [] },
			...(o.outer ? { outer: o.outer } : {}), ask: async r => { asked.push(r); return { answer: 'once' }; }
		}, {
			home: '/Users/me', ignoreCase: true, enforced: true, never: [], readable: () => o.readable ?? [], closedReads: () => o.closed ?? ['/Users/me/.ssh'],
			realpath: async p => p, suggestFolder: async f => f, protectedHit: async () => undefined, confirm: async () => true
		});
		return { limit, asked };
	}
	const run = { action: 'Run the command: x', text: 'x', cwd: '/Users/me/app' };
	const stopped = (path: string, more: Partial<ILimitedResult> = {}): ILimitedResult => ({ exitCode: 1, stdout: '', stderr: `cp: ${path}: Operation not permitted`, blocked: [{ kind: 'read', path, program: 'cp' }], ...more });

	test('a stopped look at the home folder asks nobody, runs once, and says the rule and what to do', async () => {
		const { limit, asked } = limitOf();
		let runs = 0;
		const end = await limit.run(run, async () => { runs++; return stopped('/Users/me'); });
		assert.deepStrictEqual([asked.length, runs, end.denied], [0, 1, undefined]);
		assert.strictEqual(end.note, 'AnyAgent stopped it from listing or copying the whole folder /Users/me: the home folder and what lies above it stay closed as a whole. Name the folder or file you need in it, by its full path.');
	});

	test('a protected place is named; a program that only looked around says nothing', async () => {
		const { limit } = limitOf();
		assert.strictEqual((await limit.run(run, async () => stopped('/Users/me/.ssh/id_x'))).note, 'AnyAgent stopped it from reading /Users/me/.ssh/id_x: this place is protected. Go on without it.');
		assert.strictEqual((await limit.run(run, async () => stopped('/Users/me', { exitCode: 0, stderr: '' }))).note, undefined);
		// the line as a whole went well, its copy did not
		assert.match((await limit.run(run, async () => stopped('/Users/me', { exitCode: 0 }))).note ?? '', /^AnyAgent stopped it from listing/);
	});

	test('a step of Python that only its words tell of is not asked as a change', async () => {
		const { limit, asked } = limitOf();
		const end = await limit.run(run, async () => ({ exitCode: 1, stdout: '', stderr: `PermissionError: [Errno 1] Operation not permitted: '/Users/me'`, readWords: true }));
		assert.deepStrictEqual([asked.length, /whole folder \/Users\/me:/.test(end.note ?? '')], [0, true]);
	});

	test('what the user opened goes to the system; the run that started it keeps its places closed', async () => {
		const { limit } = limitOf({ readable: ['/Users/me'] });
		assert.deepStrictEqual((await limit.limitFor({ ...run, mayRead: ['/Users/me/x'] }, { folders: [], places: [], unlimited: false }))?.readable, ['/Users/me/x', '/Users/me']);
		assert.deepStrictEqual((await limit.limitFor({ ...run, mayRead: ['/Users/me/.ssh'] }, { folders: [], places: [], unlimited: false }))?.closedReads, []);
		assert.deepStrictEqual((await limit.limitFor(run, { folders: [], places: [], unlimited: false }))?.closedReads, ['/Users/me/.ssh'], 'the home folder does not open what is protected in it');
		assert.deepStrictEqual(limitOf({ outer: limit, closed: [] }).limit.writeLimit().closedReads, ['/Users/me/.ssh']);
	});

	test('only fixed places below the home folder', () => {
		assert.deepStrictEqual(closedToPrograms(['builtin:ssh', 'builtin:env', 'builtin:credentials', 'builtin:anyagent', 'builtin:cloud'], '/Users/me'), ['/Users/me/.ssh']);
		const browsers = closedToPrograms(['builtin:browser'], '/Users/me');
		assert.ok(browsers.includes('/Users/me/Library/Application Support/Google/Chrome') && browsers.every(p => p.startsWith('/Users/me/')));
	});
});
