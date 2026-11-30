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
import { TicketWorklogStorage } from '../../browser/ticketWorklogStorage.js';

suite('TicketWorklogStorage.saveWorklog (CI-98)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0001' });
	const worklogs = URI.joinPath(ticket, '.agents', 'Worklogs');

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'ticket.md'), VSBuffer.fromString('# T\n\n- **Ticket ID**: WS-0001\n'));
		await fileService.createFolder(worklogs);
	});

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	async function entryFiles(): Promise<string[]> {
		return ((await fileService.resolve(worklogs)).children ?? []).map(c => c.name).filter(n => n.endsWith('.log')).sort();
	}

	test('many entries in the same second, saved at once from several writers, each keep their own file', async () => {
		const at = new Date('2026-11-30T06:01:24.000Z');
		const count = 15;
		// two storage instances: the dependency updater and a run each create their own
		const writers = [new TicketWorklogStorage(fileService), new TicketWorklogStorage(fileService)];
		await Promise.all(Array.from({ length: count }, (_, i) => writers[i % 2].saveWorklog(ticket, {
			raw_content: `## entry ${i}\n\nbody ${i}`,
			update_by: 'Workflow'
		}, { customDate: new Date(at) })));
		const files = await entryFiles();
		assert.strictEqual(files.length, count, files.join('\n'));
		const bodies = await Promise.all(files.map(async f => (await fileService.readFile(URI.joinPath(worklogs, f))).value.toString()));
		for (let i = 0; i < count; i++) {
			assert.ok(bodies.some(b => b.includes(`body ${i}\n`) || b.endsWith(`body ${i}`)), `entry ${i} was lost`);
		}
	});

	test('more than 10 taken seconds: the next entry still gets a free name (no overwrite)', async () => {
		const at = new Date('2026-11-30T06:01:24.000Z');
		const storage = new TicketWorklogStorage(fileService);
		for (let i = 0; i < 12; i++) {
			await storage.saveWorklog(ticket, { raw_content: `## e${i}\n\nbody ${i}`, update_by: 'User' }, { customDate: new Date(at) });
		}
		assert.strictEqual((await entryFiles()).length, 12);
	});
});
