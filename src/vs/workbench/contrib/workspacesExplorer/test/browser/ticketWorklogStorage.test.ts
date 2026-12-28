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
import { recordTicketFieldChanges } from '../../browser/ticketChangeRecorder.js';
import { formatWorklogHeadingForDisplay } from '../../common/worklogTime.js';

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

	test('CI-294: reading the work log of a deleted ticket does not bring its folder back; old entries still migrate', async () => {
		const storage = new TicketWorklogStorage(fileService);
		await storage.saveWorklog(ticket, { raw_content: '## e\n\nbody', update_by: 'User' });
		assert.strictEqual((await storage.listWorklogMetas(ticket)).length, 1);
		await fileService.del(ticket, { recursive: true });
		assert.deepStrictEqual(await storage.listWorklogMetas(ticket), []);
		assert.strictEqual((await storage.getWorklogPage(ticket)).totalCount, 0);
		assert.strictEqual(await fileService.exists(ticket), false);
		// a ticket with only an old worklog.md (no Worklogs folder)
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'worklog.md'), VSBuffer.fromString('# Work Log\n\n## 2026-12-18 17:55 Note\n\n- **Summary**: a\n'));
		assert.strictEqual((await storage.listWorklogMetas(ticket)).length, 1);
	});

	test('UI-176: new entries are written as `YYYY-MM-DD HH:mm:ss · title`; old headings are shown converted, the file is not changed', async () => {
		const md = URI.joinPath(ticket, '.agents', 'worklog.md');
		const old = '# Work Log - WS-0001\n\n## Overview\n\n- **Ticket ID**: WS-0001\n\n---\n\n## 20261218 1755 - Workflow Execution\n\n- **Summary**: a\n\n## 2026-12-18 17:56:16 -05:00 · Field changes\n\n- **Summary**: b\n\n## 2026-12-18 17:57 Note\n\n- **Summary**: c\n';
		await fileService.writeFile(md, VSBuffer.fromString(old));
		const storage = new TicketWorklogStorage(fileService);
		const run = await storage.saveWorklog(ticket, { execution_status: 'Completed', output_summary: 'ok', update_by: 'Workflow Execution' }, { customDate: new Date(2026, 11, 18, 18, 1, 2) });
		assert.strictEqual(run.meta.displayHeader, '2026-12-18 18:01:02 · Workflow Execution');
		const ai = await storage.saveWorklog(ticket, { update_summary: 'did it', update_by: 'AI Agent' }, { customDate: new Date(2026, 11, 18, 18, 1, 3) });
		assert.strictEqual(ai.meta.displayHeader, '2026-12-18 18:01:03 · Update by AI Agent');
		assert.ok(ai.bodyText.includes('- **Update Datetime**: 2026-12-18 18:01:03\n'), ai.bodyText);
		await recordTicketFieldChanges(fileService, URI.joinPath(ticket, '.agents'), [{ field: 'status', label: 'Status', source: 'ticket.md', oldValue: 'Todo', newValue: 'Done' }], { kind: 'User' }, new Date(2026, 11, 18, 18, 1, 4));
		const text = (await fileService.readFile(md)).value.toString();
		assert.ok(text.startsWith(old.trimEnd()), 'old lines are byte-identical');
		const headings = text.split('\n').filter(l => l.startsWith('## ') && l !== '## Overview').map(l => l.slice(3));
		assert.deepStrictEqual(headings.slice(3), ['2026-12-18 18:01:02 · Workflow Execution', '2026-12-18 18:01:03 · Update by AI Agent', '2026-12-18 18:01:04 · Field changes']);
		for (const h of headings) {
			assert.match(formatWorklogHeadingForDisplay(h), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})? · /, h);
		}
		// the change entry's summary block links its log file (ticketChangeLog finds the entry by it)
		const changeFile = (await entryFiles()).pop()!;
		assert.ok(text.includes(`## 2026-12-18 18:01:04 · Field changes\n\n- **Log File**: [${changeFile}]`), text);
		const metas = await storage.listWorklogMetas(ticket);
		assert.deepStrictEqual(metas.map(m => m.displayHeader), ['2026-12-18 18:01:04 · Field changes', '2026-12-18 18:01:03 · Update by AI Agent', '2026-12-18 18:01:02 · Workflow Execution']);
	});
});
