/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ProjectTurns } from '../../browser/projectTurns.js';
import { aiOnlyCallChain, createSubWorkflowCallChain, extendSubWorkflowCallChain, ISubWorkflowCallChain, withAiCall } from '../../common/subWorkflowCallGraph.js';

suite('ProjectTurns (CI-359)', () => {
	const disposables = new DisposableStore();
	let turns: ProjectTurns, files: FileService, events: string[], stopped: Set<string>, left: (() => void)[], root: string, no = 0;

	const agentOf = (key: string, chain = createSubWorkflowCallChain()) => extendSubWorkflowCallChain(chain, { kind: 'ai_agent', key, label: key });
	/** Undefined: it has not begun yet. */
	const begun: Map<string, () => void> = new Map();
	function enter(key: string, folders: string[], chain?: ISubWorkflowCallChain, where = turns): Promise<void> {
		return where.enter({ key, title: `Card ${key}`, chain: agentOf(key, chain), folders: folders.map(f => root + f), isCancelled: () => stopped.has(key), onWait: text => events.push(`${key}: ${text ?? 'goes on'}`) })
			.then(leave => { begun.set(key, leave); left.push(leave); });
	}
	const at = () => [...begun.keys()].join();
	async function until(what: () => unknown): Promise<void> {
		for (let i = 0; i < 400 && !what(); i++) {
			await timeout(5);
		}
		assert.ok(what(), `${what}: ${events.join('; ')}; began: ${at()}`);
	}

	setup(async () => {
		files = disposables.add(new FileService(new NullLogService()));
		disposables.add(files.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		root = `/turns359/${++no}`;
		for (const f of ['/one/.git/HEAD', '/one/src/a.ts', '/two/.git/HEAD', '/plain/a.txt', '/plain/node_modules/x/.git/HEAD']) {
			await files.writeFile(URI.file(root + f), VSBuffer.fromString('x'));
		}
		turns = new ProjectTurns(files, 10); events = []; stopped = new Set(); left = []; begun.clear();
	});
	teardown(() => { left.forEach(l => l()); disposables.clear(); });
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the second card of a project waits for the end of the first, says for whom, and the third for the second', async () => {
		await enter('A', ['/one/src']);
		const b = enter('B', ['/one']);
		await until(() => events.length);
		const c = enter('C', ['/one'], undefined, new ProjectTurns(files, 10));
		await timeout(40);
		assert.strictEqual(at(), 'A');
		begun.get('A')!();
		await b;
		await until(() => events.some(e => e.includes('Card B')));
		assert.strictEqual(at(), 'A,B');
		begun.get('B')!();
		await c;
		const wait = (who: string) => `Waits for Card ${who} to finish. Both change the same project.`;
		assert.deepStrictEqual(events, [`B: ${wait('A')}`, `C: ${wait('A')}`, 'B: goes on', `C: ${wait('B')}`, 'C: goes on']);
	});

	test('other projects, folders that are no project, cards that change nothing: nobody waits', async () => {
		await Promise.all([enter('A', ['/one']), enter('B', ['/two']), enter('C', ['/plain']), enter('D', ['/plain']), enter('E', [])]);
		assert.deepStrictEqual(events, []);
	});

	test('a folder around the projects takes them all', async () => {
		await enter('A', ['']);
		const b = enter('B', ['/two']);
		await until(() => events.length);
		begun.get('A')!();
		await b;
	});

	test('two projects, each card with both, in another order: both get their turn', async () => {
		const both = [enter('A', ['/one', '/two']), enter('B', ['/two', '/one'])];
		await until(() => begun.size);
		begun.get(at())!();
		await Promise.all(both);
		assert.strictEqual(begun.size, 2);
	});

	test('Stop while it waits: it does not begin, and is in nobody\'s way', async () => {
		await enter('A', ['/one']);
		const b = enter('B', ['/one']), c = enter('C', ['/one']);
		await until(() => events.length === 2);
		stopped.add('B');
		await b;
		assert.strictEqual(events.at(-1), 'B: goes on');
		begun.get('A')!();
		await c;
	});

	test('the nodes of a workflow are at work together; another card waits for the last of them', async () => {
		const flow = createSubWorkflowCallChain({ kind: 'workflow', key: 'w', label: 'w' }, 'run');
		await enter('A', ['/one'], flow);
		await enter('B', ['/one'], extendSubWorkflowCallChain(flow, { kind: 'ticket', key: 'T-1', label: 'T-1' }));
		const c = enter('C', ['/one']);
		await until(() => events.length);
		begun.get('A')!();
		await timeout(40);
		assert.strictEqual(at(), 'A,B');
		begun.get('B')!();
		await c;
	});

	test('what a working card starts never waits: its own project, one that somebody else has, and where the way down is not known', async () => {
		await enter('A', ['/one']);
		await enter('X', ['/two']);
		const own = withAiCall(agentOf('A'), 'call');
		await enter('B', ['/two'], aiOnlyCallChain(own));
		await enter('C', ['/two'], own);
		assert.deepStrictEqual(events, []);
	});

	test('a card that Agent Central started waits like any other', async () => {
		await enter('A', ['/one']);
		const b = enter('B', ['/one'], withAiCall(createSubWorkflowCallChain(), 'central'));
		const c = enter('C', ['/one'], aiOnlyCallChain(withAiCall(createSubWorkflowCallChain(), 'central 2')));
		await until(() => events.length === 2);
		begun.get('A')!();
		await until(() => begun.size === 2);
		begun.get([...begun.keys()][1])!();
		await Promise.all([b, c]);
	});
});
