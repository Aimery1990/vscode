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
import { INotification, INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { canvasTicketFolderOf, guardCanvasWrite, readCanvasFileLock, setCanvasLockFile } from '../../browser/workflowCanvasLockGuard.js';
import { ICanvasSyncHost, WorkflowCanvasSyncController, isLockedCanvasKeyAllowed } from '../../browser/workflowCanvasSync.js';
import { isWorkflowLockedError } from '../../common/workflowCanvasLock.js';

class RecordingNotificationService extends TestNotificationService {
	readonly messages: string[] = [];
	override notify(notification: INotification) {
		this.messages.push(String(notification.message));
		return super.notify(notification);
	}
}

suite('workflowCanvasLockGuard (CI-100)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let notifications: RecordingNotificationService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0007' });
	const flowchart = URI.joinPath(ticket, '.agents', 'workflow_flowchart.json');
	const worklogs = URI.joinPath(ticket, '.agents', 'Worklogs');
	const canvas = { nodes: [{ id: 'a', label: 'Start' }, { id: 'b', label: 'Fetch', pipeline: [{ id: 's', component: { id: 'c', type: 'python', pythonCode: 'x = 1' } }] }], links: [{ id: 'l', from: 'a', to: 'b' }] };
	let sourceSeq = 0;
	const uniqueSource = (name: string) => `${name} #${++sourceSeq}`; // the notice throttle is per source

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		notifications = new RecordingNotificationService();
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'ticket.md'), VSBuffer.fromString('# T\n\n- **Ticket ID**: WS-0007\n'));
		await fileService.writeFile(flowchart, VSBuffer.fromString(JSON.stringify(canvas)));
	});

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	const read = async () => (await fileService.readFile(flowchart)).value.toString();
	const worklogTexts = async () => {
		if (!await fileService.exists(worklogs)) {
			return [];
		}
		const files = ((await fileService.resolve(worklogs)).children ?? []).filter(c => c.name.endsWith('.log'));
		return Promise.all(files.map(async f => (await fileService.readFile(f.resource)).value.toString()));
	};

	test('the ticket folder of a canvas file', () => {
		assert.strictEqual(canvasTicketFolderOf(flowchart)?.path, '/ws/WS-0007');
		assert.strictEqual(canvasTicketFolderOf(URI.file('/x/diagram.json')), undefined);
	});

	test('Lock / Unlock change only the lock keys and are logged in the work log', async () => {
		const lock = await setCanvasLockFile(fileService, flowchart, true, 'me@example.com');
		assert.strictEqual(lock?.locked, true);
		const locked = JSON.parse(await read());
		assert.strictEqual(locked.locked, true);
		assert.strictEqual(locked.lockedBy, 'me@example.com');
		assert.deepStrictEqual(locked.nodes, canvas.nodes);
		assert.strictEqual((await readCanvasFileLock(fileService, flowchart)).locked, true);
		await setCanvasLockFile(fileService, flowchart, false, 'me@example.com');
		assert.deepStrictEqual(JSON.parse(await read()), canvas);
		const logs = await worklogTexts();
		assert.ok(logs.some(t => t.includes('Locked workflow WS-0007')), logs.join('\n'));
		assert.ok(logs.some(t => t.includes('Unlocked workflow WS-0007')), logs.join('\n'));
	});

	test('every writer kind is refused on a locked canvas: error, work-log warning, one notification, file unchanged', async () => {
		await setCanvasLockFile(fileService, flowchart, true, 'me');
		const before = await read();
		const edited = { ...JSON.parse(before), nodes: [...canvas.nodes, { id: 'c', label: 'Injected' }] };
		const writers: { source: string; next: unknown; options?: { allowRunStateOnly?: boolean; allowLockChange?: boolean; change?: string } }[] = [
			{ source: uniqueSource('AI tool anyagent_delete_ticket'), next: undefined, options: { change: 'delete the ticket' } },
			{ source: uniqueSource('Extract to Sub-Workflow'), next: edited },
			{ source: uniqueSource('Sub-Workflow migration'), next: { ...edited, nodes: [canvas.nodes[0]] } },
			{ source: uniqueSource('Component update (renamed component labels)'), next: edited },
			{ source: uniqueSource('Python sync'), next: edited },
			{ source: uniqueSource('Run engine'), next: edited, options: { allowRunStateOnly: true } },
			{ source: uniqueSource('Script'), next: { ...edited, locked: undefined } }
		];
		for (const w of writers) {
			await assert.rejects(guardCanvasWrite(fileService, flowchart, w.next, { source: w.source, notificationService: notifications, ...w.options }), (err: unknown) => {
				assert.ok(isWorkflowLockedError(err), String(err));
				assert.strictEqual((err as Error).message, 'Workflow WS-0007 is locked; unlock it first.');
				return true;
			}, w.source);
		}
		assert.strictEqual(await read(), before, 'the file is unchanged');
		const logs = await worklogTexts();
		for (const w of writers) {
			assert.ok(logs.some(t => t.includes('Warning: blocked a change to locked workflow WS-0007') && t.includes(`Who / what: ${w.source}`)), `work log warning for ${w.source}`);
		}
		assert.ok(logs.some(t => t.includes('Tried to change: nodes added: "Injected"')), 'the warning says what was tried');
		assert.strictEqual(notifications.messages.filter(m => m.startsWith('Blocked a change to locked workflow WS-0007 from')).length, writers.length);
	});

	test('a writer in a loop gets one notification per window', async () => {
		await setCanvasLockFile(fileService, flowchart, true, 'me');
		const source = uniqueSource('AI loop');
		for (let i = 0; i < 5; i++) {
			await assert.rejects(guardCanvasWrite(fileService, flowchart, { nodes: [], links: [] }, { source, notificationService: notifications }));
		}
		assert.strictEqual(notifications.messages.filter(m => m.includes(source)).length, 1);
	});

	test('the run engine may still write run telemetry into a locked workflow (a run of a locked workflow works)', async () => {
		await setCanvasLockFile(fileService, flowchart, true, 'me');
		const ran = JSON.parse(await read());
		ran.nodes[1].pipeline[0].component.lastExecutionStatus = 'success';
		ran.nodes[1].pipeline[0].component.lastExecutionOutput = '1';
		await guardCanvasWrite(fileService, flowchart, ran, { source: uniqueSource('Run engine'), allowRunStateOnly: true, notificationService: notifications });
		assert.strictEqual(notifications.messages.length, 0);
	});

	test('an unlocked canvas takes every write', async () => {
		await guardCanvasWrite(fileService, flowchart, { nodes: [], links: [] }, { source: uniqueSource('AI'), notificationService: notifications });
		assert.strictEqual(notifications.messages.length, 0);
		assert.deepStrictEqual(await worklogTexts(), []);
	});
});

suite('WorkflowCanvasSyncController: outside changes of an open canvas (CI-100)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const file = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0009/.agents/workflow_flowchart.json' });
	let host: ICanvasSyncHost & { mem: { nodes: { id: string; label: string }[]; links: unknown[]; locked?: boolean }; reloads: number; saves: boolean[]; pending: boolean; typedIn?: string };
	let ctl: WorkflowCanvasSyncController;
	let seq = 0;

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		const path = `/ws/WS-0009-${++seq}/.agents/workflow_flowchart.json`;
		const fileUri = file.with({ path });
		const initial = { nodes: [{ id: 'a', label: 'A' }], links: [] };
		await fileService.writeFile(fileUri, VSBuffer.fromString(JSON.stringify(initial)));
		const h = {
			fileService,
			notificationService: new TestNotificationService() as INotificationService,
			mem: JSON.parse(JSON.stringify(initial)),
			reloads: 0,
			saves: [] as boolean[],
			pending: false,
			fileUri: () => fileUri,
			isSubWorkflow: () => false,
			data: () => h.mem,
			hasPendingSave: () => h.pending,
			typedIn: undefined as string | undefined,
			hasActiveInlineEditor: () => !!h.typedIn,
			inlineEditedNodeIds: () => h.typedIn ? [h.typedIn] : [],
			reloadFromDisk: async () => {
				h.reloads++;
				h.mem = JSON.parse((await fileService.readFile(fileUri)).value.toString());
				ctl.recordLoaded(JSON.parse(JSON.stringify(h.mem)));
			},
			saveNow: async (force: boolean) => {
				h.saves.push(force);
				await fileService.writeFile(fileUri, VSBuffer.fromString(JSON.stringify(h.mem)));
				ctl.recordOwnWrite();
			},
			cancelPendingSave: () => { h.pending = false; },
			settleWrites: async () => { },
			onLockChanged: () => { },
			currentUser: () => 'me'
		};
		host = h;
		ctl = disposables.add(new WorkflowCanvasSyncController(host));
		ctl.recordLoaded(initial);
	});

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	const writeOutside = (content: unknown) => fileService.writeFile(host.fileUri()!, VSBuffer.fromString(JSON.stringify(content)));

	test('its own write is not taken as an outside change', async () => {
		host.mem.nodes.push({ id: 'b', label: 'B' });
		await host.saveNow(false);
		assert.strictEqual(await ctl.checkDisk(), true);
		assert.strictEqual(host.reloads, 0);
		assert.strictEqual(ctl.isConflictPending(), false);
	});

	test('an outside change with no local edits reloads silently', async () => {
		await writeOutside({ nodes: [{ id: 'a', label: 'A' }, { id: 'x', label: 'From AI' }], links: [] });
		assert.strictEqual(await ctl.checkDisk(), false);
		assert.strictEqual(host.reloads, 1);
		assert.deepStrictEqual(host.mem.nodes.map(n => n.label), ['A', 'From AI']);
		assert.strictEqual(await ctl.checkDisk(), true, 'after the reload the file is known');
	});

	test('an outside change with local edits asks and saves nothing until the user chooses', async () => {
		host.mem.nodes[0].label = 'A (my edit)';
		host.pending = true;
		await writeOutside({ nodes: [{ id: 'a', label: 'A' }, { id: 'x', label: 'From AI' }], links: [] });
		assert.strictEqual(await ctl.checkDisk(), false);
		assert.strictEqual(ctl.isConflictPending(), true);
		assert.strictEqual(host.reloads, 0);
		assert.strictEqual(host.pending, false, 'the scheduled save is cancelled');
		assert.deepStrictEqual(host.saves, []);
	});

	test('brought back from outside to what this canvas wrote before: shown like any other change (UI-265)', async () => {
		await host.saveNow(false);
		const before = JSON.parse(JSON.stringify(host.mem));
		await writeOutside({ nodes: [{ id: 'a', label: 'A' }, { id: 'x', label: 'From AI' }], links: [] });
		await ctl.checkDisk();
		await writeOutside(before);
		assert.strictEqual(await ctl.checkDisk(), false);
		assert.deepStrictEqual([host.reloads, host.mem.nodes.length], [2, 1]);
	});

	test('checked in the middle of an own write: no change from outside (UI-265)', async () => {
		host.mem.nodes[0].label = 'mine';
		let checked: Promise<boolean> | undefined;
		await ctl.writeOwn(async () => {
			await writeOutside(host.mem);
			checked = ctl.checkDisk();
			await new Promise(r => setTimeout(r, 20));
		});
		assert.deepStrictEqual([await checked, host.reloads], [true, 0]);
	});

	test('edited while it is written: the file holds what was written, no question comes up (UI-265)', async () => {
		host.mem.nodes[0].label = 'first';
		await ctl.writeOwn(async () => {
			await writeOutside(host.mem);
			host.mem.nodes[0].label = 'second';
			host.pending = true;
		});
		assert.deepStrictEqual([await ctl.checkDisk(), ctl.isConflictPending(), host.reloads], [true, false, 0]);
	});

	test('typing in a node: a change elsewhere is shown, a change of this node asks (UI-265)', async () => {
		host.typedIn = 'a';
		await writeOutside({ nodes: [{ id: 'a', label: 'A' }, { id: 'x', label: 'From AI' }], links: [] });
		await ctl.checkDisk();
		assert.deepStrictEqual([host.reloads, ctl.isConflictPending()], [1, false]);
		await writeOutside({ nodes: [{ id: 'a', label: 'AI' }, { id: 'x', label: 'From AI' }], links: [] });
		await ctl.checkDisk();
		assert.deepStrictEqual([host.reloads, ctl.isConflictPending()], [1, true]);
	});

	test('a locked canvas reloads outside changes (it has no edits of its own)', async () => {
		host.mem.locked = true;
		host.pending = true;
		await writeOutside({ nodes: [{ id: 'a', label: 'A2' }], links: [], locked: true });
		assert.strictEqual(await ctl.checkDisk(), false);
		assert.strictEqual(host.reloads, 1);
		assert.strictEqual(ctl.isConflictPending(), false);
	});

	test('Lock / Unlock from the canvas write the lock into the file and keep the canvas in sync', async () => {
		await ctl.setLocked(true);
		assert.strictEqual(ctl.isLocked(), true);
		assert.strictEqual(JSON.parse((await fileService.readFile(host.fileUri()!)).value.toString()).locked, true);
		assert.strictEqual(await ctl.checkDisk(), true, 'its own lock write is known');
		await ctl.setLocked(false);
		assert.strictEqual(ctl.isLocked(), false);
		assert.strictEqual(JSON.parse((await fileService.readFile(host.fileUri()!)).value.toString()).locked, undefined);
	});

	test('keys allowed on a locked canvas never change it', () => {
		const k = (key: string, meta = false) => isLockedCanvasKeyAllowed({ key, metaKey: meta, ctrlKey: false, altKey: false });
		assert.ok(k('c', true) && k('a', true) && k('Escape'));
		assert.ok(!k('Delete') && !k('Backspace') && !k('v', true) && !k('z', true) && !k('x', true) && !k('ArrowLeft'));
	});
});
