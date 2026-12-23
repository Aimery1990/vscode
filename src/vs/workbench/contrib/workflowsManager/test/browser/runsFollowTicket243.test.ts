/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { findTicketFolderById, TicketRunActivityService } from '../../browser/ticketRunActivityService.js';
import { parseRunTicketList, parseTicketRunFile } from '../../common/ticketRunHistory.js';

/**
 * CI-243 (ANYAG-1003): the runs of a ticket follow the ticket. The run history is in the ticket folder and records no
 * longer store the ticket's path; the account's list of tickets with runs follows a move the app makes and finds a
 * ticket moved outside the app by its ID; a run in progress ends in the ticket's new place.
 */
suite('CI-243 runs follow their ticket', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let service: TicketRunActivityService;
	const home = URI.from({ scheme: Schemas.inMemory, path: '/home' });
	const account = URI.joinPath(home, '.anyagent', 'accounts', 'someone@example.com');
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const parentA = URI.joinPath(ws, 'WS-0001');
	const parentB = URI.joinPath(ws, 'WS-0002');
	const ticket = URI.joinPath(parentA, 'WS-0003');
	const moved = URI.joinPath(parentB, 'WS-0003');

	const ticketMd = (id: string) => VSBuffer.fromString(`# ${id}\n\n- **Ticket ID**: ${id}\n- **Status**: Todo\n`);
	const read = async (uri: URI) => { try { return (await fileService.readFile(uri)).value.toString(); } catch { return undefined; } };
	const list = async () => parseRunTicketList(await read(URI.joinPath(account, 'tickets_with_runs.json'))).tickets;

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		const pathService = { userHome: () => home } as unknown as IPathService;
		service = disposables.add(new TicketRunActivityService(fileService, pathService, disposables.add(new InMemoryStorageService()), new NullLogService()));
		service.setHistoryFolder(account);
		for (const [folder, id] of [[parentA, 'WS-0001'], [parentB, 'WS-0002'], [ticket, 'WS-0003']] as const) {
			await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), ticketMd(id));
		}
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a record is written without the ticket path and read as the folder its file is in; an old stored path is ignored', async () => {
		const id = service.beginRun({ ticketUri: ticket, workspace: ws, ticketId: 'WS-0003', title: 'One' });
		service.endRun(id, { outcome: 'succeeded' });
		await service.whenIdle();
		const text = (await read(URI.joinPath(ticket, '.agents', 'run_history.json')))!;
		assert.ok(!text.includes('"ticketPath"'), 'no stored path');
		assert.strictEqual(parseTicketRunFile(text, 'file:///somewhere/else').runs[0].ticketPath, 'file:///somewhere/else');
		assert.strictEqual((await list())[ticket.toString()].ticketId, 'WS-0003', 'the list keeps the ticket ID');
		// an old file (before CI-243) stored a path that is no longer the ticket's
		const old = JSON.stringify({ version: 1, lastRunNumber: 1, runs: [{ id: 'old1', kind: 'ticket', ticketPath: 'inmemory:/ws/GONE/WS-0003', ticketId: 'WS-0003', startedAt: '2026-12-01T00:00:00.000Z', endedAt: '2026-12-01T00:00:01.000Z', outcome: 'failed' }] });
		const runs = parseTicketRunFile(old, ticket.toString()).runs;
		assert.strictEqual(runs[0].ticketPath, ticket.toString(), 'migrated on read');
		assert.strictEqual(parseTicketRunFile(old).runs[0].ticketPath, 'inmemory:/ws/GONE/WS-0003', 'without a folder: the stored path (the old account index)');
	});

	test('moved by the app: the Records list follows it, and a run in progress ends in the new place', async () => {
		const done = service.beginRun({ ticketUri: ticket, workspace: ws, ticketId: 'WS-0003', title: 'One' });
		service.endRun(done, { outcome: 'failed', failedStep: 'Shell' });
		const running = service.beginRun({ ticketUri: ticket, workspace: ws, ticketId: 'WS-0003', title: 'One' });
		await service.whenIdle();
		await fileService.move(ticket, moved);
		await service.whenIdle();
		assert.deepStrictEqual(Object.keys(await list()), [moved.toString()], 'the list names the new folder');
		assert.strictEqual(service.getLiveRun(moved)?.runId, running, 'the live run follows the ticket');
		assert.strictEqual(service.getLiveRun(ticket), undefined);
		service.endRun(running, { outcome: 'succeeded', ticketOutcome: 'succeeded' });
		await service.whenIdle();
		const history = await service.getHistory();
		assert.deepStrictEqual(history.map(r => [r.ticketPath, r.outcome]), [[moved.toString(), 'failed'], [moved.toString(), 'succeeded']]);
		assert.strictEqual(history[1].ticketOutcome, 'succeeded');
		assert.strictEqual(await fileService.exists(ticket), false, 'nothing is written into the old place');
		assert.strictEqual((await service.getTicketHistory(moved)).length, 2);
	});

	test('moving a parent moves the runs of its child tickets', async () => {
		const id = service.beginRun({ ticketUri: ticket, workspace: ws, ticketId: 'WS-0003' });
		service.endRun(id, { outcome: 'succeeded' });
		await service.whenIdle();
		const renamed = URI.joinPath(ws, 'WS-0001-renamed');
		await fileService.move(parentA, renamed);
		await service.whenIdle();
		assert.deepStrictEqual(Object.keys(await list()), [URI.joinPath(renamed, 'WS-0003').toString()]);
		assert.strictEqual((await service.getHistory())[0].ticketPath, URI.joinPath(renamed, 'WS-0003').toString());
	});

	test('moved outside the app (no move event): found again by its ID in its workspace; a deleted ticket leaves the list', async () => {
		const id = service.beginRun({ ticketUri: ticket, workspace: ws, ticketId: 'WS-0003' });
		service.endRun(id, { outcome: 'succeeded' });
		const other = URI.joinPath(ws, 'WS-0009');
		await fileService.writeFile(URI.joinPath(other, '.agents', 'ticket.md'), ticketMd('WS-0009'));
		const id2 = service.beginRun({ ticketUri: other, workspace: ws, ticketId: 'WS-0009' });
		service.endRun(id2, { outcome: 'succeeded' });
		await service.whenIdle();
		// copy + delete: the same as a move in Finder (the file service sees no move)
		await fileService.copy(ticket, moved);
		await fileService.del(ticket, { recursive: true });
		await fileService.del(other, { recursive: true });
		const history = await service.getHistory();
		assert.deepStrictEqual(history.map(r => r.ticketPath), [moved.toString()]);
		assert.deepStrictEqual(Object.keys(await list()), [moved.toString()], 'the list is rewritten: moved one re-keyed, deleted one gone');
	});

	test('a run in progress whose ticket moved outside the app ends in the new place', async () => {
		const running = service.beginRun({ ticketUri: ticket, workspace: ws, ticketId: 'WS-0003' });
		await service.whenIdle();
		await fileService.copy(ticket, moved);
		await fileService.del(ticket, { recursive: true });
		service.endRun(running, { outcome: 'failed', failedStep: 'Check', ticketOutcome: 'failed', ticketFailedStep: 'Check' });
		await service.whenIdle();
		const runs = parseTicketRunFile(await read(URI.joinPath(moved, '.agents', 'run_history.json')), moved.toString()).runs;
		assert.deepStrictEqual(runs.map(r => [r.outcome, r.ticketFailedStep]), [['failed', 'Check']]);
		assert.strictEqual(await fileService.exists(ticket), false);
	});

	test('findTicketFolderById: by the Ticket ID in ticket.md, only a folder with runs, hidden folders skipped', async () => {
		assert.strictEqual(await findTicketFolderById(fileService, ws, 'WS-0003'), undefined, 'no runs yet');
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'run_history.json'), VSBuffer.fromString('{}'));
		await fileService.writeFile(URI.joinPath(ws, '.hidden', 'X', '.agents', 'ticket.md'), ticketMd('WS-0003'));
		assert.strictEqual(await findTicketFolderById(fileService, ws, 'ws-0003'), ticket.toString());
	});
});
