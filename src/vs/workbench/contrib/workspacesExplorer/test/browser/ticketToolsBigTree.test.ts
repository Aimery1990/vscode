/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-148 (ANYAG-0740): anyagent_query_workspace_tree on a big workspace. Every folder is listed once, ticket files are
// found from the listing (no `exists` calls), only the top of a big ticket.md is read, sibling folders run at the same
// time with a limit; the answer (tree_view, total_matching, matching_tickets, labels) is the same as before.

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { TICKET_SCAN_CONCURRENCY, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';

const ws = URI.file('/big');

function ticketMd(id: string, o: { type?: string; status?: string; labels?: string; filler?: string; typeAfterFiller?: boolean } = {}): string {
	const typeLine = `- **Ticket Type**: ${o.type ?? 'task'}`;
	return [
		`# ${id}`, '', '## Overview', '',
		'- **Workspace ID**: BIG-0000',
		`- **Ticket ID**: ${id}`,
		...(o.typeAfterFiller ? [] : [typeLine]), '',
		'### Self Defined Data (If any)',
		'- **Self Defined Data Value**:',
		...(o.filler ? [`  - **Notes**: ${o.filler}`] : []), '',
		...(o.typeAfterFiller ? [typeLine] : []),
		'- **Current AI Agent**: None',
		`- **Status**: ${o.status ?? 'Todo'}`,
		'- **Priority**: Medium',
		`- **Labels**: ${o.labels ?? 'None'}`, ''
	].join('\n');
}

suite('UI-148: query_workspace_tree on a big workspace', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	const calls = { exists: 0, resolve: 0, readFile: 0, readFileHead: 0, inFlight: 0, maxInFlight: 0 };

	const write = (rel: string, text: string) => fileService.writeFile(URI.joinPath(ws, rel), VSBuffer.fromString(text));
	const ticket = (rel: string, title: string | undefined, o: Parameters<typeof ticketMd>[1] = {}, where: '.agents' | 'root' = '.agents', file = 'ticket.md') => {
		const id = rel.split('/').pop()!;
		const dir = where === '.agents' ? `${rel}/.agents` : rel;
		return Promise.all([
			write(`${dir}/${file}`, ticketMd(id, o)),
			title !== undefined ? write(`${dir}/README.md`, `# ${id}\n\n- **Ticket ID**: ${id}\n- **Title**: ${title}\n`) : Promise.resolve()
		]);
	};

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write('.agents/ticket.md', '# BIG\n\n- **Workspace ID**: BIG-0000\n- **Ticket ID**: BIG-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		// level 1: three tickets; BIG-0002 keeps its ticket.md in the folder itself (no .agents); BIG-0003 uses job.md
		await ticket('BIG-0001', 'Resume pipeline', { status: 'In Progress', labels: 'bug, ui' });
		await ticket('BIG-0002', 'Root ticket file', { type: 'job' }, 'root');
		await ticket('BIG-0003', 'Job file ticket', { type: 'job', status: 'Done' }, '.agents', 'job.md');
		// level 2 and 3 under BIG-0001 (one child has a big ticket.md, one has its type below a big value)
		await ticket('BIG-0001/BIG-0004', 'Resume parser', { labels: 'bug' });
		await ticket('BIG-0001/BIG-0005', undefined, { filler: 'x'.repeat(200 * 1024), status: 'Done', labels: 'big' });
		await ticket('BIG-0001/BIG-0006', 'Type after a big value', { filler: 'y'.repeat(100 * 1024), typeAfterFiller: true, type: 'note' });
		await ticket('BIG-0001/BIG-0004/BIG-0007', 'Deep resume', { status: 'Blocked' });
		await ticket('BIG-0001/BIG-0004/BIG-0007/BIG-0008', 'Deepest');
		// non-ticket folders: data files, and a ticket inside a data folder (found by the scan, not part of the tree)
		await write('data/raw/file1.txt', 'data');
		await write('data/raw/file2.txt', 'data');
		await write('BIG-0002/output/run.log', 'log');
		await ticket('data/BIG-0009', 'Hidden in data');
		await write('.git/config', 'x');
		await ticket('node_modules/BIG-0010', 'Never scanned');
		await ticket('~tmp/BIG-0011', 'Never scanned');

		const wsService = {
			getWorkspaces: async () => [{ name: 'Big-Space', code: 'BIG', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'BIG',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => []
		} as unknown as IWorkspacesExplorerService;
		// counts every file system call the engine makes, and how many run at the same time
		const counted = new Proxy(fileService, {
			get(target, prop, receiver) {
				const value = Reflect.get(target, prop, receiver);
				if (prop === 'exists' || prop === 'resolve' || prop === 'readFile') {
					return async (...args: unknown[]) => {
						calls[prop]++;
						if (prop === 'readFile' && (args[1] as { length?: number } | undefined)?.length !== undefined) { calls.readFileHead++; }
						calls.inFlight++;
						calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight);
						try {
							await new Promise(r => setTimeout(r, 0));
							return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
						} finally {
							calls.inFlight--;
						}
					};
				}
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
		engine = new TicketDataEngine(
			counted, wsService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
		for (const k of Object.keys(calls) as Array<keyof typeof calls>) { calls[k] = 0; }
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const EXPECTED_TREE_3 = [
		'  ├── [task] BIG-0001 [task] Resume pipeline (Status: In Progress)',
		'  │   ├── [task] BIG-0004 [task] Resume parser (Status: Todo)',
		'  │   │   └── [task] BIG-0007 [task] Deep resume (Status: Blocked, 1 sub-items)',
		'  │   ├── [task] BIG-0005 [task] BIG-0005 (Status: Done)',
		'  │   └── [note] BIG-0006 [note] Type after a big value (Status: Todo)',
		'  ├── [job] BIG-0002 [job] Root ticket file (Status: Todo)',
		'  └── [job] BIG-0003 [job] Job file ticket (Status: Done)'
	].join('\n');
	const ALL_PATHS = ['/BIG-0001', '/BIG-0001/BIG-0004', '/BIG-0001/BIG-0004/BIG-0007', '/BIG-0001/BIG-0004/BIG-0007/BIG-0008', '/BIG-0001/BIG-0005', '/BIG-0001/BIG-0006', '/BIG-0002', '/BIG-0003', '/data/BIG-0009'];

	test('tree_view, total_matching and matching_tickets (order, fields) are what they were', async () => {
		const res = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', max_depth: 3 });
		assert.strictEqual(res.tree_view, EXPECTED_TREE_3);
		assert.strictEqual(res.total_matching, 9);
		assert.deepStrictEqual(res.matching_tickets.map(t => t.ticket_path), ALL_PATHS, 'parent before its children, folders in order; data/BIG-0009 is found, node_modules and ~tmp are not');
		assert.deepStrictEqual(res.matching_tickets.find(t => t.ticket_id === 'BIG-0006'), { ticket_id: 'BIG-0006', ticket_type: 'note', title: 'Type after a big value', ticket_path: '/BIG-0001/BIG-0006', folder_path: URI.joinPath(ws, 'BIG-0001/BIG-0006').fsPath });
		assert.deepStrictEqual(res.matching_tickets.find(t => t.ticket_id === 'BIG-0002')?.ticket_type, 'job', 'a ticket.md in the folder itself (no .agents)');
		assert.deepStrictEqual(res.matching_tickets.find(t => t.ticket_id === 'BIG-0005')?.title, 'BIG-0005', 'no README: the folder name');
		assert.deepStrictEqual(Object.keys(res), ['workspace_id', 'base_ticket_or_folder', 'base_ticket_path', 'max_depth', 'total_matching', 'matching_tickets', 'tree_view']);
	});

	test('max_depth 1 and 2: deeper tickets are counted as sub-items', async () => {
		assert.strictEqual((await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', max_depth: 1 })).tree_view, [
			'  ├── [task] BIG-0001 [task] Resume pipeline (Status: In Progress, 3 sub-items)',
			'  ├── [job] BIG-0002 [job] Root ticket file (Status: Todo)',
			'  └── [job] BIG-0003 [job] Job file ticket (Status: Done)'
		].join('\n'));
		const two = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', max_depth: 2 });
		assert.ok(two.tree_view.includes('BIG-0004 [task] Resume parser (Status: Todo, 1 sub-items)'), two.tree_view);
	});

	test('query, label and both together give the same matches as before', async () => {
		const q = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', query: 'resume' });
		assert.deepStrictEqual(q.matching_tickets.map(t => t.ticket_id), ['BIG-0001', 'BIG-0004', 'BIG-0007']);
		assert.strictEqual(q.total_matching, 3);
		assert.strictEqual(q.tree_view, EXPECTED_TREE_3, 'the tree is the whole tree also with a query');
		assert.deepStrictEqual((await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', query: 'job' })).matching_tickets.map(t => t.ticket_id), ['BIG-0002', 'BIG-0003'], 'the query matches the ticket type');
		assert.deepStrictEqual((await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', query: '7' })).matching_tickets.map(t => t.ticket_id), ['BIG-0007'], 'a bare number is the sequence number');
		const l = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', label: 'bug' });
		assert.deepStrictEqual(l.matching_tickets.map(t => [t.ticket_id, t.labels]), [['BIG-0001', ['bug', 'ui']], ['BIG-0004', ['bug']]]);
		assert.strictEqual(l.label_filter, 'bug');
		const bigLabel = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', label: 'big' });
		assert.deepStrictEqual(bigLabel.matching_tickets.map(t => [t.ticket_id, t.labels]), [['BIG-0005', ['big']]], 'Labels and Status below a 200 KB value are found');
		const both = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', query: 'parser', label: 'BUG' });
		assert.deepStrictEqual(both.matching_tickets.map(t => t.ticket_id), ['BIG-0004']);
		assert.strictEqual(both.total_matching, 1);
	});

	test('below a parent ticket: only that branch', async () => {
		const res = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', parent_ticket_id: 'BIG-0001/BIG-0004', max_depth: 1 });
		assert.strictEqual(res.tree_view, '  └── [task] BIG-0007 [task] Deep resume (Status: Blocked, 1 sub-items)');
		assert.deepStrictEqual(res.matching_tickets.map(t => t.ticket_path), ['/BIG-0001/BIG-0004/BIG-0007', '/BIG-0001/BIG-0004/BIG-0007/BIG-0008']);
	});

	test('no exists calls, one listing per folder, only the top of a big ticket.md, a limited number of calls at once', async () => {
		await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', max_depth: 3 });
		assert.strictEqual(calls.exists, 0, 'ticket files are found from the folder listing');
		// 15 scanned folders + 10 .agents folders; a README read lists nothing new
		assert.ok(calls.resolve <= 40, `resolve calls: ${calls.resolve}`);
		assert.ok(calls.readFileHead >= 9, `ticket.md files are read from the top: ${calls.readFileHead}`);
		assert.ok(calls.maxInFlight > 1 && calls.maxInFlight <= TICKET_SCAN_CONCURRENCY, `at most ${TICKET_SCAN_CONCURRENCY} at once: ${calls.maxInFlight}`);
	});

	test('a folder whose ticket file cannot be read is skipped; its siblings are still found', async () => {
		// a folder named ticket.md in .agents: listed, but reading it fails
		await fileService.createFolder(URI.joinPath(ws, 'BIG-0001/BIG-0004b/.agents/ticket.md'));
		const res = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', max_depth: 3 });
		assert.deepStrictEqual(res.matching_tickets.map(t => t.ticket_path), ALL_PATHS);
		assert.strictEqual(res.tree_view, EXPECTED_TREE_3);
	});

	test('a ticket file name that differs only in case is asked of the file system (as before)', async () => {
		await write('BIG-0012/.agents/Ticket.md', ticketMd('BIG-0012'));
		const res = await engine.queryWorkspaceTree({ workspace_id: 'BIG-0000', query: 'BIG-0012' });
		assert.ok(calls.exists >= 1, 'exists is asked for the case-different name');
		assert.strictEqual(res.total_matching, 0, 'this (case-sensitive) disk has no ticket.md there');
	});

	test('resolving a ticket by ID or by fuzzy title still works (the other users of the scan)', async () => {
		assert.strictEqual((await engine.resolveTicketPaths(ws, 'BIG-0008'))?.ticketId, 'BIG-0008');
		assert.strictEqual((await engine.resolveTicketPaths(ws, 'BIG-0001/BIG-0006'))?.ticketType, 'note');
		assert.strictEqual((await engine.resolveTicketPaths(ws, 'Hidden in data'))?.ticketId, 'BIG-0009');
		assert.strictEqual(await engine.resolveTicketPaths(ws, 'BIG-0010'), undefined, 'node_modules is never scanned');
	});
});
