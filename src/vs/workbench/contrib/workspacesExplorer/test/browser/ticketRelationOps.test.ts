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
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { readTicketStatus, setTicketStatusLine } from '../../common/workspaceLifecycle.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { flushTicketChangeRecorder, writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { TicketChangeActorInput } from '../../common/ticketChangeLog.js';
import { readInvalidRelationIds, readRelationEntries, readRelationIds, readTicketPath } from '../../common/ticketRelations.js';
import { TicketRelationOps } from '../../browser/ticketRelationOps.js';

function ticketMd(id: string, rel: { linkTo?: string; linkedBy?: string; dependsOn?: string; status?: string; path?: string } = {}): string {
	return [
		`# ${id}`, '', '## Overview', '',
		'- **Workspace ID**: REL-0000',
		`- **Ticket ID**: ${id}`,
		...(rel.path !== undefined ? [`- **Ticket Path**: ${rel.path}`] : []),
		'- **Ticket Type**: task', '',
		'### Profile Data', '- **Created By**: User', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
		'- **Current AI Agent**: None',
		`- **Status**: ${rel.status ?? 'Todo'}`,
		'- **Priority**: Medium', '',
		'### Link',
		`- **Link To**: ${rel.linkTo ?? 'None'}`,
		`- **Linked By**: ${rel.linkedBy ?? 'None'}`,
		...(rel.dependsOn !== undefined ? [`- **Depends On**: ${rel.dependsOn}`] : []),
		''
	].join('\n');
}

suite('Ticket relations on disk (CI-118)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	const ws = URI.file('/ws');
	const at = (...segs: string[]) => URI.joinPath(ws, ...segs);
	const md = (folder: URI) => URI.joinPath(folder, '.agents', 'ticket.md');
	const read = async (folder: URI) => (await fileService.readFile(md(folder))).value.toString();
	const write = (folder: URI, text: string) => fileService.writeFile(md(folder), VSBuffer.fromString(text));
	const worklog = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };
	const history = async (id: string) => (await engine.getTicketHistory({ workspace_id: 'REL-0000', ticket_id: id })).changes;

	// A (Link To B, Depends On C) with child A/A1 (Link To C); B Linked By A; C Linked By A1; D Link To A1, Depends On A
	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(ws, '# WS\n\n## Overview\n\n- **Workspace ID**: REL-0000\n- **Ticket ID**: REL-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(at('REL-0001'), ticketMd('REL-0001', { linkTo: 'REL-0002', dependsOn: 'REL-0003' }));
		await write(at('REL-0001', 'REL-0011'), ticketMd('REL-0011', { linkTo: 'REL-0003, REL-0099' }));
		await write(at('REL-0002'), ticketMd('REL-0002', { linkedBy: 'REL-0001' }));
		await write(at('REL-0003'), ticketMd('REL-0003', { linkedBy: 'REL-0011, REL-0004' }));
		await write(at('REL-0004'), ticketMd('REL-0004', { linkTo: 'REL-0011, REL-0003', dependsOn: 'REL-0001' }));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Rel', code: 'REL', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'REL',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			removeSnapshot: async () => { },
			refreshCaches: () => { },
			setEntityStatus: async (folder: URI, status: string, actor: TicketChangeActorInput) => {
				const text = await read(folder);
				await writeTicketFile(fileService, md(folder), setTicketStatusLine(text, status) ?? text, actor);
			}
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(
			fileService, wsService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('scan: every ticket with its path from the folder', async () => {
		const all = await engine.relationOps.scanWorkspaceTickets(ws);
		assert.deepStrictEqual(all.map(t => [t.id, t.ticketPath]).sort(), [
			['REL-0000', '/'], ['REL-0001', 'REL-0001'], ['REL-0002', 'REL-0002'], ['REL-0003', 'REL-0003'], ['REL-0004', 'REL-0004'], ['REL-0011', 'REL-0001/REL-0011']
		]);
	});

	test('delete (Removed, CI-130): entries naming the ticket and its child are marked Invalid on both sides, not removed; records on both, not on the parent', async () => {
		const rootBefore = await read(ws);
		const res = await engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: '/REL-0001', worklog_record: worklog });
		assert.strictEqual(res.success, true, JSON.stringify(res));
		assert.strictEqual(res.ticket_id, 'REL-0001', 'a path is normalized to the ID');
		assert.deepStrictEqual(res.cascaded_child_tickets, ['REL-0011']);
		assert.deepStrictEqual(res.unresolved_references, ['REL-0099']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0002')), 'Linked By'), []);
		assert.deepStrictEqual(readInvalidRelationIds(await read(at('REL-0002')), 'Linked By'), ['REL-0001']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0004']);
		assert.ok((await read(at('REL-0003'))).includes('- **Linked By**: REL-0011 (Invalid), REL-0004'), 'ID and order kept');
		const d = await read(at('REL-0004'));
		assert.deepStrictEqual([readRelationIds(d, 'Link To'), readRelationIds(d, 'Depends On')], [['REL-0003'], []]);
		assert.ok(d.includes('- **Link To**: REL-0011 (Invalid), REL-0003') && d.includes('- **Depends On**: REL-0001 (Invalid)'), d);
		// the deleted tickets' own entries naming surviving tickets are marked too (their files stay); REL-0099 is no ticket
		const own = await read(at('REL-0001'));
		assert.ok(own.includes('- **Link To**: REL-0002 (Invalid)') && own.includes('- **Depends On**: REL-0003 (Invalid)'), own);
		assert.ok((await read(at('REL-0001', 'REL-0011'))).includes('- **Link To**: REL-0003 (Invalid), REL-0099'));
		assert.deepStrictEqual(res.references_invalidated.map(c => `${c.ticket_id}|${c.field}|${c.id}`).sort(), [
			'REL-0001|Depends On|REL-0003', 'REL-0001|Link To|REL-0002', 'REL-0002|Linked By|REL-0001', 'REL-0003|Linked By|REL-0011',
			'REL-0004|Depends On|REL-0001', 'REL-0004|Link To|REL-0011', 'REL-0011|Link To|REL-0003'
		]);
		assert.deepStrictEqual(res.references_failed, []);
		assert.strictEqual(readTicketStatus(await read(at('REL-0001'))), 'Removed');
		assert.strictEqual(readTicketStatus(await read(at('REL-0001', 'REL-0011'))), 'Removed');
		assert.strictEqual(await read(ws), rootBefore, 'the workspace root (parent) is not changed');
		await flushTicketChangeRecorder();
		for (const id of ['REL-0001', 'REL-0011']) {
			const changes = await history(id);
			assert.ok(changes.some(c => c.field === 'ticket_deleted' && /Removed from the workspace/.test(c.new || '')), `${id}: deletion recorded`);
		}
		assert.ok((await history('REL-0004')).some(c => c.field === 'depends_on'), 'the marked ticket records its Depends On change');
		// the check reports none of the invalid entries
		const check = await engine.checkTicketRelations({ workspace_id: 'REL-0000' });
		assert.deepStrictEqual(check.issues.filter(i => i.field !== 'Ticket Path' && i.value !== 'REL-0099').map(i => `${i.ticket_id}|${i.field}|${i.value}`), []);
		const fix = await engine.relationOps.fixRelationIssues(ws, 'User');
		assert.strictEqual(fix.success, true);
		assert.deepStrictEqual(readInvalidRelationIds(await read(at('REL-0004')), 'Depends On'), ['REL-0001'], 'a fix never removes invalid entries');
		// getTicketData: valid IDs only, invalid entries apart
		const data = await engine.getTicketDataForTool('REL-0000', 'REL-0004') as { links: Record<string, unknown> };
		assert.deepStrictEqual([data.links.link_to, data.links.depends_on, data.links.invalid_relations], ['REL-0003', 'None', { 'Link To': ['REL-0011'], 'Depends On': ['REL-0001'] }]);
		// deleting again marks nothing new (already invalid entries stay as they are)
		const again = await engine.relationOps.invalidateReferences(await engine.relationOps.scanWorkspaceTickets(ws), ['REL-0001', 'REL-0011'], [], 'User');
		assert.deepStrictEqual([again.invalidated, again.failed], [[], []]);
	});

	test('delete (CI-130): a ticket that cannot be written is reported per entry; the others are marked; success false, partial true', async () => {
		const real = fileService.writeFile.bind(fileService);
		const failing = md(at('REL-0003')).path;
		fileService.writeFile = ((uri: URI, ...rest: unknown[]) => uri.path === failing ? Promise.reject(new Error('disk full')) : (real as (...a: unknown[]) => ReturnType<typeof real>)(uri, ...rest)) as typeof fileService.writeFile;
		try {
			const before = await read(at('REL-0003'));
			const res = await engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0001', worklog_record: worklog });
			assert.deepStrictEqual([res.success, res.partial], [false, true]);
			assert.deepStrictEqual(res.references_failed.map(f => `${f.ticket_id}|${f.ticket_path}|${f.field}|${f.id}|${f.error}`), ['REL-0003|REL-0003|Linked By|REL-0011|disk full']);
			assert.ok(res.references_invalidated.some(c => c.ticket_id === 'REL-0002' && c.field === 'Linked By' && c.id === 'REL-0001'));
			assert.ok(res.references_invalidated.some(c => c.ticket_id === 'REL-0004' && c.field === 'Depends On' && c.id === 'REL-0001'));
			assert.ok(!res.references_invalidated.some(c => c.ticket_id === 'REL-0003'));
			assert.strictEqual(await read(at('REL-0003')), before, 'the failed ticket is unchanged');
		} finally {
			fileService.writeFile = real;
		}
	});

	test('links (CI-130): an invalid entry is no link; add revalidates only a live target, remove drops it, set keeps unnamed ones', async () => {
		await write(at('REL-0006'), ticketMd('REL-0006', { linkTo: 'REL-0003 (Invalid), REL-0009 (Invalid)', dependsOn: 'REL-0002 (Invalid)' }));
		await write(at('REL-0009'), ticketMd('REL-0009', { status: 'Removed' }));
		await assert.rejects(links({ src: ['REL-0006'], tgt: ['REL-0009'], action: 'add_links' }), /REL-0009: target ticket is Removed/);
		const add = await links({ src: ['REL-0006'], tgt: ['REL-0003'], action: 'add_links' });
		assert.strictEqual(add.success, true);
		assert.deepStrictEqual(readRelationEntries(await read(at('REL-0006')), 'Link To'), [{ id: 'REL-0003', invalid: false }, { id: 'REL-0009', invalid: true }], 'made valid in its place');
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0011', 'REL-0004', 'REL-0006']);
		const c = add.changes.find(x => x.ticket_id === 'REL-0006')!;
		assert.deepStrictEqual([c.before, c.after, c.invalid_before, c.invalid_after], [[], ['REL-0003'], ['REL-0003', 'REL-0009'], ['REL-0009']]);
		assert.deepStrictEqual(add.invalid_links.filter(l => l.ticket_id === 'REL-0006'), [{ ticket_id: 'REL-0006', ticket_path: 'REL-0006', field: 'Link To', ids: ['REL-0009'] }]);
		const set = await links({ src: ['REL-0006'], tgt: ['REL-0002'], action: 'set_links' });
		assert.deepStrictEqual(readRelationEntries(await read(at('REL-0006')), 'Link To'), [{ id: 'REL-0002', invalid: false }, { id: 'REL-0009', invalid: true }]);
		assert.ok(set.invalid_links.some(l => l.ticket_id === 'REL-0006' && l.ids.includes('REL-0009')));
		const rem = await links({ src: ['REL-0006'], tgt: ['REL-0009'], action: 'remove_links' });
		assert.strictEqual(rem.success, true);
		assert.deepStrictEqual(readRelationEntries(await read(at('REL-0006')), 'Link To'), [{ id: 'REL-0002', invalid: false }]);
		const dep = await links({ src: ['REL-0006'], tgt: ['REL-0002'], action: 'add_links', type: 'depends_on' });
		assert.deepStrictEqual(dep.changes.map(x => [x.field, x.before, x.after]), [['Depends On', [], ['REL-0002']]]);
		assert.ok((await read(at('REL-0006'))).includes('- **Depends On**: REL-0002\n'));
	});

	test('delete (Trash) marks and records first; a trash failure is an error, not a success', async () => {
		// the in-memory file system has no trash: the move fails after the cleanup
		const res = await engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0001', move_to_trash: true, worklog_record: worklog });
		assert.strictEqual(res.success, false);
		assert.strictEqual(res.partial, true);
		assert.strictEqual(res.moved_to_os_trash, false);
		assert.ok(res.errors.some(e => /Could not move REL-0001 to the Trash/.test(e)), res.errors.join('|'));
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0002')), 'Linked By'), [], 'references were marked before the trash attempt');
		assert.deepStrictEqual(readInvalidRelationIds(await read(at('REL-0002')), 'Linked By'), ['REL-0001']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0001')), 'Link To'), ['REL-0002'], 'trash: only the surviving side is marked');
		assert.deepStrictEqual(res.records_written, ['REL-0001', 'REL-0011']);
	});

	test('UI-136: a batch delete scans each workspace once, deletes every ticket even when one fails, refreshes once', async () => {
		let scans = 0;
		const refreshed: string[] = [];
		const service = {
			getWorkspaces: async () => [{ name: 'Rel', code: 'REL', uri: ws }],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			removeSnapshot: async () => { },
			refreshCaches: (root: URI) => { refreshed.push(root.path); }
		} as unknown as IWorkspacesExplorerService;
		const ops = new TicketRelationOps(fileService, service);
		const scan0 = ops.scanWorkspaceTickets.bind(ops);
		ops.scanWorkspaceTickets = async (root: URI) => { scans++; return scan0(root); };
		// the in-memory file system has no trash: a "trash" here deletes, except REL-0003, which fails like a locked folder
		const del0 = fileService.del.bind(fileService);
		fileService.del = async (resource, options) => {
			if (resource.path.endsWith('/REL-0003')) {
				throw new Error('EPERM: operation not permitted, rename \'/ws/REL-0003\'');
			}
			return del0(resource, { ...options, useTrash: false });
		};
		const progress: string[] = [];
		const out = await ops.deleteTicketTrees([at('REL-0002'), at('REL-0003'), at('REL-0004'), at('REL-0777')], { mode: 'trash', actor: 'User', source: 'test' },
			(i, total, uri) => progress.push(`${i + 1}/${total} ${uri.path}`));
		assert.deepStrictEqual(progress, ['1/4 /ws/REL-0002', '2/4 /ws/REL-0003', '3/4 /ws/REL-0004', '4/4 /ws/REL-0777']);
		assert.strictEqual(scans, 1, 'the workspace is scanned once for the whole batch');
		assert.deepStrictEqual(refreshed, ['/ws'], 'the caches are refreshed once, at the end');
		assert.deepStrictEqual(out.map(o => o.result?.moved_to_os_trash ?? 'error'), [true, false, true, 'error']);
		assert.ok(out[1].result!.errors.some(e => /Could not move REL-0003 to the Trash: EPERM/.test(e)), out[1].result!.errors.join('|'));
		assert.match(out[3].error ?? '', /No ticket\.md in .*REL-0777/);
		assert.deepStrictEqual([await fileService.exists(at('REL-0002')), await fileService.exists(at('REL-0003')), await fileService.exists(at('REL-0004'))], [false, true, false]);
		// references to every deleted ticket were marked Invalid (REL-0001 -> REL-0002; REL-0011 and REL-0003 -> REL-0004 ...)
		assert.deepStrictEqual(readInvalidRelationIds(await read(at('REL-0001')), 'Link To'), ['REL-0002']);
		assert.deepStrictEqual(readInvalidRelationIds(await read(at('REL-0001', 'REL-0011')), 'Link To'), ['REL-0003']);
	});

	test('UI-136: the relation scan reads a big ticket.md as head + trailing section, not whole', async () => {
		const big = ticketMd('REL-0002', { linkedBy: 'REL-0001' }).replace('- **Current AI Agent**: None', `### Self Defined Data (If any)\n- **Self Defined Data Value**:\n${'  - **Job**: ' + 'x'.repeat(200) + '\n'}`.repeat(1) + `${'  - **Job**: y\n'.repeat(60000)}\n- **Current AI Agent**: None`);
		assert.ok(big.length > 500_000);
		await write(at('REL-0002'), big);
		let wholeReads = 0;
		const readFile0 = fileService.readFile.bind(fileService);
		fileService.readFile = (resource, options, token) => { if (resource.path.endsWith('REL-0002/.agents/ticket.md')) { wholeReads++; } return readFile0(resource, options, token); };
		const ops = new TicketRelationOps(fileService, { getWorkspaces: async () => [], getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO } as unknown as IWorkspacesExplorerService);
		const t = (await ops.scanWorkspaceTickets(ws)).find(x => x.id === 'REL-0002')!;
		assert.strictEqual(wholeReads, 0, 'not read whole');
		assert.ok(t.content.length < 30_000, `${t.content.length} chars`);
		assert.deepStrictEqual([readRelationIds(t.content, 'Linked By'), readTicketStatus(t.content), readTicketPath(t.content), t.title], [['REL-0001'], 'Todo', undefined, 'REL-0002']);
	});

	test('delete refuses the workspace root and a missing ticket', async () => {
		await assert.rejects(engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: '/', worklog_record: worklog }), /workspace root/);
		await assert.rejects(engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0777', worklog_record: worklog }), /not found/);
	});

	test('delete of a locked workflow (CI-100 / CI-142): refused in both modes, the work log warns "delete the ticket"; nothing changes', async () => {
		const canvas = URI.joinPath(at('REL-0002'), '.agents', 'workflow_flowchart.json');
		const canvasText = JSON.stringify({ nodes: [{ id: 'a', label: 'Start' }], links: [], locked: true, lockedAt: '2026-12-12T00:00:00.000Z', lockedBy: 'u' });
		await fileService.writeFile(canvas, VSBuffer.fromString(canvasText));
		const before = await read(at('REL-0002'));
		const logs = async () => {
			const dir = URI.joinPath(at('REL-0002'), '.agents', 'Worklogs');
			const files = (await fileService.exists(dir)) ? ((await fileService.resolve(dir)).children ?? []).filter(c => c.name.endsWith('.log')) : [];
			return Promise.all(files.map(async f => (await fileService.readFile(f.resource)).value.toString()));
		};
		for (const [moveToTrash, how] of [[true, 'move it to the Trash'], [false, 'mark it Removed']] as const) {
			await assert.rejects(engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0002', move_to_trash: moveToTrash, worklog_record: worklog }), /Workflow REL-0002 is locked; unlock it first\./);
			assert.ok((await logs()).some(t => t.includes('Warning: blocked a change to locked workflow REL-0002') && t.includes('Who / what: AI tool anyagent_delete_ticket')
				&& t.includes(`Tried to change: delete the ticket (${how})`) && /When: 20\d\d-/.test(t)), `work-log warning (${how})`);
		}
		assert.strictEqual(await read(at('REL-0002')), before, 'the ticket is not Removed');
		assert.strictEqual((await fileService.readFile(canvas)).value.toString(), canvasText, 'the canvas is unchanged');
	});

	test('Ticket Path is not touched by a delete', async () => {
		await write(at('REL-0002'), ticketMd('REL-0002', { linkedBy: 'REL-0001', path: 'REL-0002' }));
		await engine.deleteTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0001', worklog_record: worklog });
		assert.strictEqual(readTicketPath(await read(at('REL-0002'))), 'REL-0002');
	});

	const links = (opts: { src: string[]; tgt: string[]; action: 'add_links' | 'remove_links' | 'set_links'; type?: 'link' | 'depends_on' }) =>
		engine.manageLinks({ workspace_id: 'REL-0000', source_ticket_ids: opts.src, target_ticket_ids: opts.tgt, action: opts.action, link_type: opts.type, worklog_record: worklog });

	test('links: a missing or Removed target is an error listing the bad IDs; nothing is written', async () => {
		await write(at('REL-0005'), ticketMd('REL-0005', { status: 'Removed' }));
		const before = await read(at('REL-0002'));
		await assert.rejects(links({ src: ['REL-0002'], tgt: ['REL-0003', 'REL-0777', 'REL-0005'], action: 'add_links' }), (err: Error) =>
			/Nothing was changed/.test(err.message) && /REL-0777: target ticket not found/.test(err.message) && /REL-0005: target ticket is Removed/.test(err.message));
		assert.strictEqual(await read(at('REL-0002')), before);
		assert.strictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By').includes('REL-0002'), false);
		await assert.rejects(links({ src: ['REL-0777'], tgt: ['REL-0003'], action: 'add_links' }), /source ticket not found/);
		await assert.rejects(links({ src: ['REL-0002'], tgt: ['REL-0777'], action: 'add_links', type: 'depends_on' }), /REL-0777: target ticket not found/);
		await assert.rejects(links({ src: ['REL-0002'], tgt: ['REL-0002'], action: 'add_links' }), /cannot link to itself/);
	});

	test('links: add writes both sides (missing lines created), set_links drops the source from the dropped target\'s Linked By', async () => {
		await write(at('REL-0006'), '# REL-0006\n\n## Overview\n\n- **Workspace ID**: REL-0000\n- **Ticket ID**: REL-0006\n- **Ticket Type**: task\n- **Status**: Todo\n');
		const add = await links({ src: ['REL-0006'], tgt: ['REL-0002', 'REL-0001/REL-0011'], action: 'add_links' });
		assert.strictEqual(add.success, true);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0006')), 'Link To'), ['REL-0002', 'REL-0011']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0002')), 'Linked By'), ['REL-0001', 'REL-0006']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0001', 'REL-0011')), 'Linked By'), ['REL-0006'], 'a missing Linked By line is created');
		const set = await links({ src: ['REL-0006'], tgt: ['REL-0003'], action: 'set_links' });
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0006')), 'Link To'), ['REL-0003']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0002')), 'Linked By'), ['REL-0001']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0001', 'REL-0011')), 'Linked By'), []);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0011', 'REL-0004', 'REL-0006']);
		assert.ok(set.changes.some(c => c.ticket_id === 'REL-0002' && c.field === 'Linked By'));
		await flushTicketChangeRecorder();
		assert.ok((await history('REL-0002')).some(c => c.field === 'linked_by'), 'Linked By changes are in the history');
		assert.ok((await history('REL-0006')).some(c => c.field === 'link_to'));
	});

	test('links: remove_links cleans a dangling target; depends_on is one side', async () => {
		const rem = await links({ src: ['REL-0001/REL-0011'], tgt: ['REL-0099', 'REL-0003'], action: 'remove_links' });
		assert.strictEqual(rem.success, true);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0001', 'REL-0011')), 'Link To'), []);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0004']);
		const dep = await links({ src: ['REL-0002'], tgt: ['REL-0003'], action: 'add_links', type: 'depends_on' });
		assert.deepStrictEqual(dep.changes.map(c => [c.ticket_id, c.field, c.after]), [['REL-0002', 'Depends On', ['REL-0003']]]);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0004'], 'the target is not changed');
		const again = await links({ src: ['REL-0002'], tgt: ['REL-0003'], action: 'add_links', type: 'depends_on' });
		assert.deepStrictEqual([again.success, again.changes.length, again.unchanged], [true, 0, ['REL-0002']]);
	});

	test('move: ID kept, Ticket Path of the ticket and its descendants rewritten, move record on the ticket', async () => {
		await write(at('REL-0001'), ticketMd('REL-0001', { path: 'REL-0001' }) + '- **Ego MDs Paths**:\n  - [README.md](REL-0001/.agents/README.md)\n');
		await fileService.writeFile(URI.joinPath(at('REL-0001'), '.agents', 'README.md'), VSBuffer.fromString('# REL-0001\n\n- **Ticket ID**: REL-0001\n- **Ticket Path**: REL-0001\n- **Title**: One\n'));
		const res = await engine.moveTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0001', target_parent_id: 'REL-0002', worklog_record: worklog });
		assert.strictEqual(res.success, true, JSON.stringify(res));
		assert.deepStrictEqual([res.ticket_id, res.from, res.to], ['REL-0001', 'REL-0001', 'REL-0002/REL-0001']);
		assert.ok(!(await fileService.exists(at('REL-0001'))));
		const moved = await read(at('REL-0002', 'REL-0001'));
		assert.strictEqual(readTicketPath(moved), 'REL-0002/REL-0001');
		assert.ok(moved.includes('[README.md](REL-0002/REL-0001/.agents/README.md)'), 'Ego MDs links follow the move');
		assert.ok((await fileService.readFile(URI.joinPath(at('REL-0002', 'REL-0001'), '.agents', 'README.md'))).value.toString().includes('- **Ticket Path**: REL-0002/REL-0001'));
		assert.strictEqual(readTicketPath(await read(at('REL-0002', 'REL-0001', 'REL-0011'))), 'REL-0002/REL-0001/REL-0011');
		await flushTicketChangeRecorder();
		const rec = (await history('REL-0001')).find(c => c.field === 'ticket_moved');
		assert.deepStrictEqual([rec?.old, rec?.new], ['REL-0001', 'REL-0002/REL-0001']);
		// and back to the root via '/'
		const back = await engine.moveTicket({ workspace_id: 'REL-0000', ticket_id: 'REL-0002/REL-0001', target_parent_id: '/' });
		assert.deepStrictEqual([back.from, back.to], ['REL-0002/REL-0001', 'REL-0001']);
		assert.strictEqual(readTicketPath(await read(at('REL-0001', 'REL-0011'))), 'REL-0001/REL-0011');
	});

	test('move refuses: into itself / a descendant, a missing target, a name collision, already there, the root', async () => {
		const move = (ticket: string, target: string) => engine.moveTicket({ workspace_id: 'REL-0000', ticket_id: ticket, target_parent_id: target });
		await assert.rejects(move('REL-0001', 'REL-0001/REL-0011'), /into itself or into one of its own child tickets/);
		await assert.rejects(move('REL-0001', 'REL-0001'), /into itself/);
		await assert.rejects(move('REL-0001', 'REL-0777'), /not a ticket of workspace/);
		await fileService.createFolder(URI.joinPath(at('REL-0002'), 'REL-0001'));
		await assert.rejects(move('REL-0001', 'REL-0002'), /already has a folder named 'REL-0001'/);
		await assert.rejects(move('REL-0001', '/'), /already directly under the workspace root/);
		await assert.rejects(engine.relationOps.moveTicket(at('REL-0001'), URI.file('/elsewhere/X-0001'), 'User', ws), /another workspace/);
		await assert.rejects(engine.relationOps.moveTicket(ws, at('REL-0002'), 'User', ws), /workspace root ticket cannot be moved/);
		assert.ok(await fileService.exists(at('REL-0001', 'REL-0011')), 'nothing moved');
	});

	test('batch move (UI-92): top-most tickets move with the single-move rules; links and deps intact; no relation issues', async () => {
		// REL-0021 is a child of REL-0002: the batch has a selected parent and its child
		await write(at('REL-0002', 'REL-0021'), ticketMd('REL-0021'));
		await write(at('REL-0006'), ticketMd('REL-0006', { path: 'REL-0006' }));
		const ops = engine.relationOps;
		const relIssues = async () => (await ops.checkRelations(ws)).issues.filter(i => i.field !== 'Ticket Path').map(i => `${i.ticket_id}|${i.field}|${i.value}|${i.problem}`).sort();
		const issuesBefore = await relIssues();
		const res = await ops.moveTickets([at('REL-0001'), at('REL-0002'), at('REL-0002', 'REL-0021'), at('REL-0004')], at('REL-0006'), 'User', ws);
		assert.strictEqual(res.success, true, JSON.stringify(res));
		assert.deepStrictEqual(res.moved.map(m => `${m.ticket_id}:${m.from}->${m.to}`), ['REL-0001:REL-0001->REL-0006/REL-0001', 'REL-0002:REL-0002->REL-0006/REL-0002', 'REL-0004:REL-0004->REL-0006/REL-0004']);
		assert.deepStrictEqual(res.carried, [{ ticket_id: 'REL-0021', with: 'REL-0002' }]);
		assert.strictEqual(readTicketPath(await read(at('REL-0006', 'REL-0001', 'REL-0011'))), 'REL-0006/REL-0001/REL-0011');
		assert.strictEqual(readTicketPath(await read(at('REL-0006', 'REL-0002', 'REL-0021'))), 'REL-0006/REL-0002/REL-0021');
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0006', 'REL-0004')), 'Depends On'), ['REL-0001']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0006', 'REL-0002')), 'Linked By'), ['REL-0001']);
		await flushTicketChangeRecorder();
		for (const id of ['REL-0001', 'REL-0002', 'REL-0004']) {
			assert.ok((await history(id)).some(c => c.field === 'ticket_moved' && c.old === id && c.new === `REL-0006/${id}`), `${id}: move record`);
		}
		// the fixture's own planted issues stay as they were; the move adds none and leaves no wrong Ticket Path
		assert.deepStrictEqual(await relIssues(), issuesBefore);
		assert.deepStrictEqual((await ops.checkRelations(ws)).issues.filter(i => i.problem === 'wrong_ticket_path'), []);
	});

	test('batch move (UI-92) refuses the whole batch on any problem and lists each ticket', async () => {
		const ops = engine.relationOps;
		await fileService.createFolder(URI.joinPath(at('REL-0003'), 'REL-0002'));
		await fileService.writeFile(URI.joinPath(ws, 'notes.txt'), VSBuffer.fromString('x'));
		await assert.rejects(ops.moveTickets([at('REL-0001'), at('REL-0002'), URI.joinPath(ws, 'notes.txt'), URI.file('/elsewhere/X-0001')], at('REL-0003'), 'User', ws), (err: Error) =>
			/^Nothing was moved\./.test(err.message)
			&& /REL-0002: REL-0003 already has a folder named 'REL-0002'/.test(err.message)
			&& /notes\.txt: not a ticket \(no ticket\.md\)/.test(err.message)
			&& /X-0001: in another workspace/.test(err.message));
		await assert.rejects(ops.moveTickets([at('REL-0001'), at('REL-0002')], at('REL-0001', 'REL-0011'), 'User', ws), /REL-0001: the target REL-0011 is inside this ticket/);
		await assert.rejects(ops.moveTickets([at('REL-0001')], at('REL-0777'), 'User', ws), /the target is not a ticket of this workspace/);
		await assert.rejects(ops.moveTickets([at('REL-0001')], URI.file('/elsewhere'), 'User', ws), /the target is in another workspace/);
		for (const id of ['REL-0001', 'REL-0002', 'REL-0004']) {
			assert.ok(await fileService.exists(at(id, '.agents', 'ticket.md')), `${id} not moved`);
		}
		assert.strictEqual(readTicketPath(await read(at('REL-0001'))), undefined, 'nothing written');
	});

	test('batch move (UI-92) stops at the first failed move and reports moved / not moved', async () => {
		const ops = engine.relationOps;
		const real = ops.moveTicket.bind(ops);
		let calls = 0;
		ops.moveTicket = async (...args: Parameters<typeof real>) => {
			if (++calls === 2) {
				throw new Error('disk full');
			}
			return real(...args);
		};
		try {
			const res = await ops.moveTickets([at('REL-0001'), at('REL-0002'), at('REL-0004')], at('REL-0003'), 'User', ws);
			assert.strictEqual(res.success, false);
			assert.deepStrictEqual(res.moved.map(m => m.ticket_id), ['REL-0001']);
			assert.deepStrictEqual(res.not_moved.map(m => m.ticket_id), ['REL-0002', 'REL-0004']);
			assert.strictEqual(res.error, 'REL-0002: disk full');
			assert.ok(await fileService.exists(at('REL-0003', 'REL-0001')) && await fileService.exists(at('REL-0004')));
		} finally {
			ops.moveTicket = real;
		}
	});

	test('check: planted dangling dependency, one-sided link and wrong Ticket Path are reported; fix repairs them', async () => {
		await write(at('REL-0002'), ticketMd('REL-0002', { linkedBy: 'REL-0001', dependsOn: 'REL-0404', path: 'WRONG/REL-0002' }));
		const report = await engine.checkTicketRelations({ workspace_id: 'REL-0000' });
		const has = (id: string, field: string, value: string, problem: string) => report.issues.some(i => i.ticket_id === id && i.field === field && i.value === value && i.problem === problem);
		assert.ok(has('REL-0002', 'Depends On', 'REL-0404', 'missing_target'));
		assert.ok(has('REL-0002', 'Ticket Path', 'WRONG/REL-0002', 'wrong_ticket_path'));
		assert.ok(has('REL-0001/REL-0011', 'Link To', 'REL-0003', 'one_sided') === false, 'REL-0003 lists REL-0011 in Linked By');
		assert.ok(has('REL-0001', 'Link To', 'REL-0099', 'missing_target') === false);
		assert.ok(has('REL-0011', 'Link To', 'REL-0099', 'missing_target'));
		assert.ok(has('REL-0004', 'Link To', 'REL-0011', 'one_sided'), 'REL-0011 has no Linked By REL-0004');
		assert.ok(has('REL-0001', 'Ticket Path', '(missing)', 'missing_ticket_path'));
		const untouched = await read(at('REL-0002'));
		assert.ok(untouched.includes('WRONG/REL-0002'), 'the check writes nothing');
		const fix = await engine.relationOps.fixRelationIssues(ws, 'User');
		assert.strictEqual(fix.success, true);
		const after = await engine.checkTicketRelations({ workspace_id: 'REL-0000' });
		assert.deepStrictEqual(after.issues, []);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0001', 'REL-0011')), 'Linked By'), ['REL-0004']);
		assert.strictEqual(readTicketPath(await read(at('REL-0002'))), 'REL-0002');
	});

	test('UI-98: a Link To edit of the ticket page writes both sides through manageLinks, recorded as the User', async () => {
		const res = await engine.relationOps.editTicketLinkTo(ws, at('REL-0001'), 'REL-0003', 'User');
		assert.deepStrictEqual([res.added, res.removed, res.failed], [['REL-0003'], ['REL-0002'], []]);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0001')), 'Link To'), ['REL-0003']);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0002')), 'Linked By'), [], 'the dropped target loses its back link');
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0011', 'REL-0004', 'REL-0001'], 'the added target gets it');
		await flushTicketChangeRecorder();
		const own = (await history('REL-0001')).find(c => c.field === 'link_to');
		assert.ok(own && /User/.test(JSON.stringify(own)), JSON.stringify(own));
		assert.ok((await history('REL-0003')).some(c => c.field === 'linked_by'));
	});

	test('UI-98: a Link To edit with a bad target writes nothing and names the problem', async () => {
		await write(at('REL-0005'), ticketMd('REL-0005', { status: 'Removed' }));
		const before = await Promise.all(['REL-0001', 'REL-0002', 'REL-0003'].map(id => read(at(id))));
		const cases: [string, RegExp][] = [
			['REL-0002, REL-0003, REL-0777', /REL-0777: target ticket not found/],
			['REL-0002, REL-0001', /: A ticket can't link to itself\.$/],
			['REL-0002, REL-0000', /workspace root/],
			['REL-0002, REL-0005', /REL-0005: target ticket is Removed/]
		];
		for (const [text, problem] of cases) {
			await assert.rejects(engine.relationOps.editTicketLinkTo(ws, at('REL-0001'), text, 'User'), problem);
		}
		assert.deepStrictEqual(await Promise.all(['REL-0001', 'REL-0002', 'REL-0003'].map(id => read(at(id)))), before);
	});

	// CI-135: REL-0004 -> REL-0001 -> REL-0003 (Depends On); REL-0001 runs after its child REL-0011 (Follow Children on by default)
	test('CI-135: a Depends On that closes a loop is refused with the path (2 and 3 tickets); nothing is written', async () => {
		const before = await Promise.all(['REL-0001', 'REL-0003', 'REL-0004'].map(id => read(at(id))));
		await assert.rejects(links({ src: ['REL-0003'], tgt: ['REL-0001'], action: 'add_links', type: 'depends_on' }), (err: Error) =>
			err.message === 'REL-0003 would depend on itself through REL-0003 → REL-0001 → REL-0003; nothing was changed.');
		await assert.rejects(links({ src: ['REL-0003'], tgt: ['REL-0002', 'REL-0004'], action: 'set_links', type: 'depends_on' }), (err: Error) =>
			err.message === 'REL-0003 would depend on itself through REL-0003 → REL-0004 → REL-0001 → REL-0003; nothing was changed.');
		assert.deepStrictEqual(await Promise.all(['REL-0001', 'REL-0003', 'REL-0004'].map(id => read(at(id)))), before);
		// a loop-free entry still works; an entry already there is not checked again
		const ok = await links({ src: ['REL-0003'], tgt: ['REL-0002'], action: 'add_links', type: 'depends_on' });
		assert.strictEqual(ok.success, true);
	});

	test('CI-135: a child depending on a parent that runs after its children is a loop; with the switch off, or an independent child, it is not', async () => {
		await assert.rejects(links({ src: ['REL-0001/REL-0011'], tgt: ['REL-0001'], action: 'add_links', type: 'depends_on' }), (err: Error) =>
			err.message === 'REL-0011 would depend on itself through REL-0011 → REL-0001 → REL-0011 (REL-0001 runs after its children finish, and REL-0011 is one of them); nothing was changed.');
		// a grandchild depending on its grandparent: the parent waits for it, the grandparent for the parent
		await write(at('REL-0001', 'REL-0011', 'REL-0012'), ticketMd('REL-0012'));
		await assert.rejects(links({ src: ['REL-0012'], tgt: ['REL-0001'], action: 'add_links', type: 'depends_on' }), /REL-0012 → REL-0001 → REL-0011 → REL-0012 \(REL-0001 runs after its children finish, and REL-0011 is one of them; REL-0011 runs after its children finish, and REL-0012 is one of them\)/);
		// the parent depending on its own child is no loop (it already waits for it)
		assert.strictEqual((await links({ src: ['REL-0001'], tgt: ['REL-0011'], action: 'add_links', type: 'depends_on' })).success, true);
		await links({ src: ['REL-0001'], tgt: ['REL-0011'], action: 'remove_links', type: 'depends_on' });
		await write(at('REL-0001'), (await read(at('REL-0001'))).replace('- **Depends On**: REL-0003', '- **Depends On**: REL-0003\n- **Run After Children**: Off'));
		assert.strictEqual((await links({ src: ['REL-0012'], tgt: ['REL-0001'], action: 'add_links', type: 'depends_on' })).success, true, 'REL-0001 does not wait for its children');
		await write(at('REL-0001'), (await read(at('REL-0001'))).replace('- **Run After Children**: Off', '- **Follow Children**: On'));
		await write(at('REL-0001', 'REL-0011'), (await read(at('REL-0001', 'REL-0011'))) + '- **Independent from Parent**: Yes\n');
		assert.strictEqual((await links({ src: ['REL-0001/REL-0011'], tgt: ['REL-0001'], action: 'add_links', type: 'depends_on' })).success, true, 'an independent child does not count');
	});

	test('CI-135: invalid entries are no edges; a Link To back to a ticket that links here is refused', async () => {
		await write(at('REL-0001'), ticketMd('REL-0001', { linkTo: 'REL-0002', dependsOn: 'REL-0003 (Invalid)' }));
		assert.strictEqual((await links({ src: ['REL-0003'], tgt: ['REL-0001'], action: 'add_links', type: 'depends_on' })).success, true);
		const before = await Promise.all(['REL-0001', 'REL-0002'].map(id => read(at(id))));
		await assert.rejects(links({ src: ['REL-0002'], tgt: ['REL-0001'], action: 'add_links' }), (err: Error) =>
			err.message === 'REL-0001 already links to REL-0002 (it is in REL-0002\'s Linked By); two tickets link only one way; nothing was changed.');
		await assert.rejects(links({ src: ['REL-0002'], tgt: ['REL-0003', 'REL-0001'], action: 'set_links' }), /REL-0001 already links to REL-0002/);
		assert.deepStrictEqual(await Promise.all(['REL-0001', 'REL-0002'].map(id => read(at(id)))), before);
		await assert.rejects(links({ src: ['REL-0002'], tgt: ['REL-0002'], action: 'add_links' }), /REL-0002: a ticket cannot link to itself/);
	});

	test('CI-135: the check reports each loop once with its path and two tickets linking to each other; neither is fixed automatically', async () => {
		await write(at('REL-0003'), ticketMd('REL-0003', { linkedBy: 'REL-0011, REL-0004', dependsOn: 'REL-0004' }));
		await write(at('REL-0002'), ticketMd('REL-0002', { linkedBy: 'REL-0001', linkTo: 'REL-0001' }));
		await write(at('REL-0001'), ticketMd('REL-0001', { linkTo: 'REL-0002', linkedBy: 'REL-0002', dependsOn: 'REL-0003' }));
		await write(at('REL-0001', 'REL-0011'), ticketMd('REL-0011', { linkTo: 'REL-0003', dependsOn: 'REL-0002 (Invalid)' }));
		const report = await engine.checkTicketRelations({ workspace_id: 'REL-0000' });
		const cycles = report.issues.filter(i => i.problem === 'dependency_cycle');
		assert.deepStrictEqual(cycles.map(i => [i.ticket_id, i.field, i.value, i.fixable]), [['REL-0001', 'Depends On', 'REL-0003', false]]);
		assert.strictEqual(cycles[0].message, 'These tickets wait for each other: REL-0001 → REL-0003 → REL-0004 → REL-0001. None of them can run after the others; remove one Depends On entry to break the loop');
		const mutual = report.issues.filter(i => i.problem === 'mutual_link');
		assert.deepStrictEqual(mutual.map(i => [i.ticket_id, i.value, i.fixable]), [['REL-0001', 'REL-0002', false]]);
		assert.match(mutual[0].message, /REL-0001 and REL-0002 link to each other/);
		const fix = await engine.relationOps.fixRelationIssues(ws, 'User');
		assert.ok(fix.not_fixed.some(i => i.problem === 'dependency_cycle') && fix.not_fixed.some(i => i.problem === 'mutual_link'));
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Depends On'), ['REL-0004'], 'nothing removed');
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0002')), 'Link To'), ['REL-0001']);
	});

	test('CI-135 (UI-107): the page editors say plainly when the own ID is typed; Depends On uses the tool rules and keeps the typed order', async () => {
		await assert.rejects(engine.relationOps.editTicketDependsOn(ws, at('REL-0002'), 'REL-0003, rel-0002', 'User'), (err: Error) => err.message === 'A ticket can\'t depend on itself.');
		await assert.rejects(engine.relationOps.editTicketLinkTo(ws, at('REL-0002'), 'REL-0002', 'User'), (err: Error) => err.message === 'A ticket can\'t link to itself.');
		const before = await read(at('REL-0003'));
		await assert.rejects(engine.relationOps.editTicketDependsOn(ws, at('REL-0003'), 'REL-0002, REL-0004', 'User'), (err: Error) =>
			err.message === 'REL-0003 would depend on itself through REL-0003 → REL-0004 → REL-0001 → REL-0003; nothing was changed.');
		await assert.rejects(engine.relationOps.editTicketDependsOn(ws, at('REL-0003'), 'REL-0777', 'User'), /Nothing was changed\. REL-0777: target ticket not found/);
		assert.strictEqual(await read(at('REL-0003')), before);
		await assert.rejects(engine.relationOps.editTicketLinkTo(ws, at('REL-0002'), 'REL-0001', 'User'), /REL-0001 already links to REL-0002/);
		await write(at('REL-0002'), ticketMd('REL-0002', { linkedBy: 'REL-0001', dependsOn: 'REL-0009 (Invalid)' }));
		const r = await engine.relationOps.editTicketDependsOn(ws, at('REL-0002'), 'REL-0004, REL-0009 (Invalid), REL-0003', 'User');
		assert.deepStrictEqual(r, { added: ['REL-0004', 'REL-0003'], removed: [] });
		assert.ok((await read(at('REL-0002'))).includes('- **Depends On**: REL-0004, REL-0009 (Invalid), REL-0003'));
	});

	test('CI-135: the pickers leave out the tickets that wait for this one (directly, through others, or as a parent) and those that link to it', async () => {
		const ids = async (p: Promise<{ id: string }[]>) => (await p).map(t => t.id).sort();
		assert.deepStrictEqual(await ids(engine.relationOps.ticketsWaitingFor(at('REL-0003'))), ['REL-0001', 'REL-0004']);
		assert.deepStrictEqual(await ids(engine.relationOps.ticketsWaitingFor(at('REL-0001', 'REL-0011'))), ['REL-0001', 'REL-0004']);
		assert.deepStrictEqual(await ids(engine.relationOps.ticketsWaitingFor(at('REL-0002'))), []);
		assert.deepStrictEqual(await ids(engine.relationOps.ticketsLinkingTo(at('REL-0002'))), ['REL-0001']);
		assert.deepStrictEqual(await ids(engine.relationOps.ticketsLinkingTo(at('REL-0003'))), ['REL-0004', 'REL-0011']);
	});

	test('UI-105b: link changes read only the named tickets through the ticket index; a stale or missing index entry falls back to a full scan', async () => {
		const other = URI.file('/other');
		await fileService.writeFile(URI.joinPath(other, '.agents', 'ticket.md'), VSBuffer.fromString('# Other Space\n\n- **Ticket ID**: OTH-0000\n- **Ticket Type**: workspace\n'));
		await fileService.writeFile(URI.joinPath(other, 'OTH-0001', '.agents', 'ticket.md'), VSBuffer.fromString(ticketMd('OTH-0001')));
		// the index: built from a full scan, as the Workspaces tree has it (nested by folder)
		const scanner = new TicketRelationOps(fileService, { getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO } as unknown as IWorkspacesExplorerService);
		const indexOf = async (root: URI, edit?: (id: string) => string | undefined) => {
			const nodes = new Map<string, { resource: URI; ticketId: string; title: string; type: string; removed: boolean; children: unknown[] }>();
			const top: unknown[] = [];
			for (const t of await scanner.scanWorkspaceTickets(root)) {
				if (t.isWorkspaceRoot || edit?.(t.id) === '') {
					continue;
				}
				const n = { resource: t.folderUri, ticketId: edit?.(t.id) ?? t.id, title: t.title, type: t.type, removed: t.removed, children: [] };
				nodes.set(t.folderUri.path, n);
				(nodes.get(t.folderUri.path.slice(0, t.folderUri.path.lastIndexOf('/')))?.children ?? top).push(n);
			}
			return { truncated: false, children: top };
		};
		let edit: ((id: string) => string | undefined) | undefined;
		const reads: string[] = [];
		const counting = new Proxy(fileService, {
			get: (target, prop) => prop === 'readFile'
				? (uri: URI, ...rest: unknown[]) => { reads.push(uri.path); return (target.readFile as (...a: unknown[]) => unknown).call(target, uri, ...rest); }
				: (target as unknown as Record<string | symbol, unknown>)[prop] instanceof Function ? ((target as unknown as Record<string | symbol, Function>)[prop]).bind(target) : (target as unknown as Record<string | symbol, unknown>)[prop]
		}) as FileService;
		let scans = 0;
		const service = {
			getWorkspaces: async () => [{ name: 'Rel', code: 'REL', uri: ws }, { name: 'Other', code: 'OTH', uri: other }],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getTicketSubtreeSummary: (root: URI) => indexOf(root, edit),
			refreshCaches: () => { }
		} as unknown as IWorkspacesExplorerService;
		const ops = new TicketRelationOps(counting, service);
		const scan0 = ops.scanWorkspaceTickets.bind(ops);
		ops.scanWorkspaceTickets = async (root: URI) => { scans += root.path === ws.path ? 1 : 0; return scan0(root); };

		// REL-0002 -> REL-0003 (same workspace) and REL-0002 -> OTH-0001 (other workspace): no full scan
		const r1 = await ops.manageLinks(ws, ['REL-0002'], ['REL-0003', 'OTH-0001'], 'add_links', 'link', 'User');
		assert.deepStrictEqual([r1.success, r1.changes.map(c => `${c.ticket_id}|${c.field}|${c.after.join(',')}`).sort()], [true, ['OTH-0001|Linked By|REL-0002', 'REL-0002|Link To|REL-0003,OTH-0001', 'REL-0003|Linked By|REL-0011,REL-0004,REL-0002']]);
		assert.strictEqual(scans, 0, 'no full scan');
		assert.ok(!reads.some(p => p.includes('REL-0004') || p.includes('REL-0011')), 'tickets not named are not read');
		// the page editor: remove one, keep one
		const r2 = await ops.editTicketLinkTo(ws, at('REL-0002'), 'OTH-0001', 'User');
		assert.deepStrictEqual([r2.removed, r2.failed, scans], [['REL-0003'], [], 0]);
		assert.deepStrictEqual(readRelationIds(await read(at('REL-0003')), 'Linked By'), ['REL-0011', 'REL-0004']);
		// errors are decided on a full scan, with the same messages
		await assert.rejects(ops.manageLinks(ws, ['REL-0002'], ['REL-0777'], 'add_links', 'link', 'User'), /REL-0777: target ticket not found in any workspace/);
		assert.strictEqual(scans, 1);
		// a stale index (REL-0004's folder indexed under another ID) or a ticket missing from it: full scan, same result
		edit = id => id === 'REL-0004' ? 'REL-0404' : undefined;
		const r3 = await ops.manageLinks(ws, ['REL-0002'], ['REL-0004'], 'add_links', 'depends_on', 'User');
		assert.deepStrictEqual([r3.success, readRelationIds(await read(at('REL-0002')), 'Depends On'), scans], [true, ['REL-0004'], 2]);
		edit = id => id === 'REL-0003' ? '' : undefined;
		const r4 = await ops.manageLinks(ws, ['REL-0002'], ['REL-0003'], 'add_links', 'link', 'User');
		assert.deepStrictEqual([r4.success, readRelationIds(await read(at('REL-0003')), 'Linked By'), scans], [true, ['REL-0011', 'REL-0004', 'REL-0002'], 3]);
	});

	test('CI-135: a loop across workspaces is refused, on the ticket index and on a full scan, and reported by the check', async () => {
		const other = URI.file('/other');
		await fileService.writeFile(URI.joinPath(other, '.agents', 'ticket.md'), VSBuffer.fromString('# Other Space\n\n- **Ticket ID**: OTH-0000\n- **Ticket Type**: workspace\n'));
		await fileService.writeFile(URI.joinPath(other, 'OTH-0001', '.agents', 'ticket.md'), VSBuffer.fromString(ticketMd('OTH-0001', { dependsOn: 'REL-0004' })));
		const scanner = new TicketRelationOps(fileService, { getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO } as unknown as IWorkspacesExplorerService);
		const indexOf = async (root: URI) => {
			const nodes = new Map<string, { resource: URI; ticketId: string; title: string; type: string; removed: boolean; children: unknown[] }>();
			const top: unknown[] = [];
			for (const t of await scanner.scanWorkspaceTickets(root)) {
				if (!t.isWorkspaceRoot) {
					const n = { resource: t.folderUri, ticketId: t.id, title: t.title, type: t.type, removed: t.removed, children: [] };
					nodes.set(t.folderUri.path, n);
					(nodes.get(t.folderUri.path.slice(0, t.folderUri.path.lastIndexOf('/')))?.children ?? top).push(n);
				}
			}
			return { truncated: false, children: top };
		};
		let scans = 0;
		for (const indexed of [true, false]) {
			const service = {
				getWorkspaces: async () => [{ name: 'Rel', code: 'REL', uri: ws }, { name: 'Other', code: 'OTH', uri: other }],
				getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
				getTicketSubtreeSummary: indexed ? indexOf : async () => { throw new Error('no index'); },
				refreshCaches: () => { }
			} as unknown as IWorkspacesExplorerService;
			const ops = new TicketRelationOps(fileService, service);
			const scan0 = ops.scanWorkspaceTickets.bind(ops);
			ops.scanWorkspaceTickets = async (root: URI) => { scans++; return scan0(root); };
			scans = 0;
			await assert.rejects(ops.manageLinks(ws, ['REL-0003'], ['OTH-0001'], 'add_links', 'depends_on', 'User'), (err: Error) =>
				err.message === 'REL-0003 would depend on itself through REL-0003 → OTH-0001 → REL-0004 → REL-0001 → REL-0003; nothing was changed.' || assert.fail(err.message));
			await assert.rejects(ops.manageLinks(ws, ['REL-0004'], ['OTH-0001'], 'add_links', 'depends_on', 'User'), /REL-0004 would depend on itself through REL-0004 → OTH-0001 → REL-0004;/);
			assert.strictEqual(scans > 0, !indexed, indexed ? 'the index answers: no full scan' : 'no index: full scans');
		}
		assert.deepStrictEqual([readRelationIds(await read(at('REL-0003')), 'Depends On'), readRelationIds(await read(at('REL-0004')), 'Depends On')], [[], ['REL-0001']], 'nothing written');
		// planted: the check finds the loop through the other workspace
		await write(at('REL-0004'), ticketMd('REL-0004', { linkTo: 'REL-0011, REL-0003', dependsOn: 'REL-0001, OTH-0001' }));
		const ops = new TicketRelationOps(fileService, { getWorkspaces: async () => [{ name: 'Rel', code: 'REL', uri: ws }, { name: 'Other', code: 'OTH', uri: other }], getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO } as unknown as IWorkspacesExplorerService);
		const report = await ops.checkRelations(ws);
		assert.deepStrictEqual(report.issues.filter(i => i.problem === 'dependency_cycle').map(i => [i.ticket_id, i.message.split(':')[1].split('.')[0].trim()]), [['REL-0004', 'REL-0004 → OTH-0001 → REL-0004']]);
	});

	test('UI-105: the picker workspaces come without their tickets (current first); loadTickets reads the cached ticket index, not every ticket.md', async () => {
		const other = URI.file('/other');
		await fileService.writeFile(URI.joinPath(other, '.agents', 'ticket.md'), VSBuffer.fromString('# Other Space\n\n- **Ticket ID**: OTH-0000\n- **Ticket Type**: workspace\n'));
		const node = (id: string, folder: URI, updatedAt?: string, extra: object = {}) => ({ resource: folder, ticketId: id, title: `T ${id}`, type: 'task', removed: false, children: [], ...(updatedAt ? { recency: { updatedAt } } : {}), ...extra });
		let summaryCalls = 0;
		const service = {
			getWorkspaces: async () => [{ name: 'Other', uri: other }, { name: 'Rel', code: 'REL', uri: ws }],
			getTicketSubtreeSummary: async (root: URI) => {
				summaryCalls++;
				// tickets that exist only in the index: the picker must take them from there
				return root.path === '/other'
					? { truncated: true, children: [node('OTH-0001', URI.joinPath(other, 'OTH-0001'), '2026-12-02 10:00')] }
					: {
						truncated: false,
						children: [node('REL-0101', at('REL-0101'), '2026-12-01 08:00', { children: [node('REL-0102', at('REL-0101', 'REL-0102'), '2026-12-03 08:00')] })],
						folders: [{ resource: at('job_search'), name: 'job_search', children: [node('REL-0103', at('job_search', 'REL-0103'), undefined, { removed: true })] }]
					};
			}
		} as unknown as IWorkspacesExplorerService;
		const ops = new TicketRelationOps(fileService, service);
		const list = await ops.listPickWorkspaces(ws);
		assert.deepStrictEqual(list.map(w => [w.name, w.code, w.isCurrent]), [['Rel', 'REL', true], ['Other', 'OTH', false]], 'the code of a workspace without one comes from its root ticket ID');
		assert.strictEqual(summaryCalls, 0, 'no tickets are read before loadTickets');
		const mine = await list[0].loadTickets();
		assert.deepStrictEqual(mine.tickets.map(t => [t.id, t.ticketPath, t.removed, typeof t.updated]), [
			['REL-0101', 'REL-0101', false, 'number'], ['REL-0102', 'REL-0101/REL-0102', false, 'number'], ['REL-0103', 'job_search/REL-0103', true, 'undefined']
		]);
		assert.ok(mine.tickets[1].updated! > mine.tickets[0].updated!);
		assert.strictEqual(mine.partial, false);
		assert.strictEqual(summaryCalls, 1, 'only the current workspace was read');
		const theirs = await list[1].loadTickets();
		assert.deepStrictEqual([theirs.tickets.map(t => t.id), theirs.partial], [['OTH-0001'], true]);
	});
});

/** UI-105b: an in-memory disk where every stat / listing / read takes `delayMs` (like a real disk behind IPC). */
class SlowFileSystemProvider extends InMemoryFileSystemProvider {
	calls = 0;
	delayMs = 0;
	private async _wait(): Promise<void> {
		this.calls++;
		if (this.delayMs > 0) {
			await new Promise(resolve => setTimeout(resolve, this.delayMs));
		}
	}
	override async stat(resource: URI) { await this._wait(); return super.stat(resource); }
	override async readdir(resource: URI) { await this._wait(); return super.readdir(resource); }
	override async readFile(resource: URI) { await this._wait(); return super.readFile(resource); }
}

suite('Ticket relation scan speed (UI-105b)', () => {
	const disposables = new DisposableStore();
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a 480-ticket workspace on a slow disk: scanned in parallel, same tickets in folder order; a Link To save stays fast', async function () {
		this.timeout(60000);
		const provider = disposables.add(new SlowFileSystemProvider());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, provider));
		const ws = URI.file('/big');
		const put = (folder: URI, text: string) => fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString(text));
		await put(ws, '# Big\n\n- **Ticket ID**: BIG-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		// 40 at the root, each with 4 children, each child with 1 grandchild; plus plain folders job_search/role_N with 40 tickets
		const expected: string[] = ['BIG-0000'];
		let n = 0;
		const next = () => `BIG-${String(++n).padStart(4, '0')}`;
		const tickets: { id: string; folder: URI }[] = [];
		for (let i = 0; i < 40; i++) {
			const id = next();
			const folder = URI.joinPath(ws, id);
			tickets.push({ id, folder });
			for (let j = 0; j < 4; j++) {
				const cid = next();
				const child = URI.joinPath(folder, cid);
				tickets.push({ id: cid, folder: child });
				const gid = next();
				tickets.push({ id: gid, folder: URI.joinPath(child, gid) });
			}
		}
		for (let r = 0; r < 3; r++) {
			for (let i = 0; i < 40; i++) {
				const id = next();
				tickets.push({ id, folder: URI.joinPath(ws, 'job_search', `role_${r}`, id) });
			}
		}
		for (const t of tickets) {
			await put(t.folder, ticketMd(t.id, { status: t.id === 'BIG-0007' ? 'Removed' : 'Todo' }));
		}
		// folder order: what a serial pre-order walk of the listings gives
		const walk = async (folder: URI): Promise<void> => {
			const stat = await fileService.resolve(folder);
			for (const c of stat.children || []) {
				if (c.isDirectory && !c.name.startsWith('.')) {
					if (tickets.some(t => t.folder.path === c.resource.path)) {
						expected.push(tickets.find(t => t.folder.path === c.resource.path)!.id);
					}
					await walk(c.resource);
				}
			}
		};
		await walk(ws);
		assert.strictEqual(expected.length, 1 + 480);

		const service = {
			getWorkspaces: async () => [{ name: 'Big', code: 'BIG', uri: ws }],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			refreshCaches: () => { }
		} as unknown as IWorkspacesExplorerService;
		const ops = new TicketRelationOps(fileService, service);
		provider.delayMs = 2;
		provider.calls = 0;
		const t0 = Date.now();
		const all = await ops.scanWorkspaceTickets(ws);
		const scanMs = Date.now() - t0;
		assert.deepStrictEqual(all.map(t => t.id), expected, 'same tickets, in folder order (pre-order)');
		assert.deepStrictEqual(all.filter(t => t.removed).map(t => t.id), ['BIG-0007']);
		assert.ok(all.every(t => t.workspaceId === 'BIG-0000'));
		// ~1900 disk calls at 2 ms: one after the other they take about 4 s
		assert.ok(scanMs < 800, `scan took ${scanMs} ms (${provider.calls} disk calls)`);

		const t1 = Date.now();
		const r = await ops.editTicketLinkTo(ws, URI.joinPath(ws, 'BIG-0001'), 'BIG-0300, BIG-0399', 'User');
		const saveMs = Date.now() - t1;
		assert.deepStrictEqual([r.added, r.failed], [['BIG-0300', 'BIG-0399'], []]);
		assert.ok(saveMs < 1000, `save took ${saveMs} ms`);
	});
});
