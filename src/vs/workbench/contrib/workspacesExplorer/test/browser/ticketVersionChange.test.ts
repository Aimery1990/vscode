/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import {
	computeTemplateChangeState, createTemplateSnapshot, hashTemplateFields, normalizeTemplateFields, parseTicketValues, readRemovedValues, readTemplateSnapshot,
	writeTemplateSnapshot
} from '../../../customModules/common/templateSnapshot.js';
import { isTemplateHintDismissed, ticketVersionHintState } from '../../../customModules/common/templateVersions.js';
import { ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';
import { ITicketVersionPanelInput, runTicketVersionChange, TicketVersionPanelResult } from '../../browser/ticketTemplateUpdateFlow.js';

const V1: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'amount', label: 'Amount', type: 'number' }
];
const V2: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Remarks', type: 'textarea' },
	{ id: 'owner', label: 'Owner', type: 'text' }
];
const tpl = (fields: ICustomField[], version: number): ICustomModule => ({ id: 'ui66', name: 'UI66 Case', color: '#06b6d4', icon: 'beaker', fields, version });
const TICKET_MD = '# WS-0001\n\n## Overview\n\n- **Ticket ID**: WS-0001\n- **Ticket Type**: ui66\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Notes**: my note\n  - **Amount**: 42\n\n- **Status**: Todo\n';

suite('ticket "Change Template Version" panel flow (UI-66)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0001' });
	const md = URI.joinPath(ticket, '.agents', 'ticket.md');
	const notes: string[] = [];
	const notification = { info: (m: string) => notes.push(m), warn: (m: string) => notes.push(m), error: (m: string) => notes.push(m) } as unknown as INotificationService;
	const deps = () => ({ fileService, dialogService: {} as IDialogService, notificationService: notification });
	const run = async (target: ICustomModule, answer: (input: ITicketVersionPanelInput) => TicketVersionPanelResult) => {
		const inputs: ITicketVersionPanelInput[] = [];
		const snapshot = (await readTemplateSnapshot(fileService, ticket))!;
		const result = await runTicketVersionChange(deps(), { folder: ticket, ticketId: 'WS-0001', snapshot }, target, undefined, async input => { inputs.push(input); return answer(input); });
		return { result, input: inputs[0] };
	};

	setup(async () => {
		notes.length = 0;
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(md, VSBuffer.fromString(TICKET_MD));
		await writeTemplateSnapshot(fileService, ticket, createTemplateSnapshot(tpl(V1, 1), 'created'));
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('no differences: "already matches" with OK only; the ticket is recorded on the version, nothing else written', async () => {
		// the ticket recorded v3 (renumbered template), a dismissed hint, and its components are the workspace's v1 in another order
		const snap = (await readTemplateSnapshot(fileService, ticket))!;
		await writeTemplateSnapshot(fileService, ticket, { ...snap, templateVersion: 3, dismissedTemplateVersion: 2, dismissedTemplateHash: 'x', fields: [snap.fields[0], snap.fields[2], snap.fields[1]] });
		const before = (await fileService.readFile(md)).value.toString();
		const { result, input } = await run(tpl(V1, 1), () => ({ kind: 'ok' }));
		assert.strictEqual(input.compare.matches, true);
		assert.strictEqual(input.compare.rows.filter(r => r.kind === 'component').length, 0);
		assert.deepStrictEqual([result.cancelled, result.matched, result.updated.length, result.decisions], [false, true, 1, undefined], 'no update, no "new tickets" question');
		const after = (await readTemplateSnapshot(fileService, ticket))!;
		assert.deepStrictEqual([after.templateVersion, after.hash, after.dismissedTemplateHash, after.fields.map(f => f.id)], [1, hashTemplateFields(normalizeTemplateFields(tpl(V1, 1))), undefined, ['title', 'notes', 'amount']]);
		assert.strictEqual((await fileService.readFile(md)).value.toString(), before, 'values untouched');
		assert.strictEqual(await fileService.exists(URI.joinPath(ticket, '.agents', 'Worklogs')), false, 'no "Component order updated." log');
		assert.deepStrictEqual(notes, []);
		const state = computeTemplateChangeState(after, tpl(V1, 1));
		assert.strictEqual(ticketVersionHintState(state.changed, state.liveVersion, state.ticketVersion, isTemplateHintDismissed(after, state.liveHash)), undefined);
	});

	test('upgrade with the panel\'s choices, then no hint; Cancel writes nothing', async () => {
		const cancelled = await run(tpl(V2, 2), () => ({ kind: 'cancel' }));
		assert.strictEqual(cancelled.result.cancelled, true);
		assert.strictEqual((await readTemplateSnapshot(fileService, ticket))!.templateVersion, 1);
		const { result, input } = await run(tpl(V2, 2), () => ({ kind: 'update', choices: new Map() }));
		assert.deepStrictEqual([input.direction, input.fromVersion, input.toVersion, input.compare.matches], ['upgrade', 1, 2, false]);
		assert.deepStrictEqual(input.compare.lines.filter(l => l.section === 'components').map(l => [l.left?.text ?? null, l.change, l.right?.text ?? null]), [
			['Title (text)', 'same', 'Title (text)'], ['Notes (textarea)', 'modified', 'Remarks (textarea)'], ['Amount (number)', 'removed', null], [null, 'added', 'Owner (text)']
		]);
		assert.strictEqual(result.cancelled, false);
		const values = parseTicketValues((await fileService.readFile(md)).value.toString());
		assert.deepStrictEqual([values.Remarks, values.Amount], ['my note', undefined]);
		assert.ok((await readRemovedValues(fileService, ticket)).some(e => e.label === 'Amount' && e.value === '42'), 'Hide (archived) by default');
		const snap = (await readTemplateSnapshot(fileService, ticket))!;
		assert.deepStrictEqual([snap.templateVersion, snap.hash], [2, hashTemplateFields(normalizeTemplateFields(tpl(V2, 2)))]);
		const state = computeTemplateChangeState(snap, tpl(V2, 2));
		assert.strictEqual(ticketVersionHintState(state.changed, state.liveVersion, state.ticketVersion), undefined, 'no hint after the update');
		assert.ok(notes.some(n => /Changed WS-0001 to template "UI66 Case" v2 \(Added: 1 · Replaced: 1 · Kept current: 0 · Hide \(archived\): 1/.test(n)), notes.join(' | '));
		// reopening on the same version: already matches
		const again = await run(tpl(V2, 2), () => ({ kind: 'ok' }));
		assert.strictEqual(again.input.compare.matches, true);
	});

	test('downgrade with Keep as Legacy and Keep current', async () => {
		await run(tpl(V2, 2), () => ({ kind: 'update', choices: new Map() }));
		const { input } = await run(tpl(V1, 1), () => ({ kind: 'update', choices: new Map([['component:deleted:owner', 'legacy'], ['component:modified:notes', 'skip']]) }));
		assert.deepStrictEqual([input.direction, input.fromVersion, input.toVersion], ['downgrade', 2, 1]);
		const values = parseTicketValues((await fileService.readFile(md)).value.toString());
		assert.strictEqual(values.Amount, '42', 'Amount comes back with its archived value');
		const snap = (await readTemplateSnapshot(fileService, ticket))!;
		assert.deepStrictEqual(snap.fields.map(f => [f.label, !!(f as { templateLegacy?: boolean }).templateLegacy]), [['Title', false], ['Remarks', false], ['Owner', true], ['Amount', false]]);
	});
});
