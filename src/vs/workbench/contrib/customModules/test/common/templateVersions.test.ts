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
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import {
	computeTemplateChangeState, createTemplateSnapshot, findLiveTemplate, findTemplateLocations, knownTemplateVersion, snapshotAfterUpdate,
	normalizeTemplateFields, templateChangedMessage, TemplateStepDecision, templateUpdateSteps, templateVersionOf
} from '../../common/templateSnapshot.js';
import {
	applyNewTicketsChoice, backupWorkspaceTemplate, defaultNewTicketsChoice, describeHistoryEntry, globalNewerMessage, globalNewerState,
	groupByTemplateVersion, listTemplateHistory, nextTemplateVersion, restoreTemplateVersion, stillNeedsReviewMessage, templateContentHash,
	templateFromChoices, templateHistoryDir, ticketVersionHint, isSealedTicketStatus, ticketStatusOf, pickerHint, pickerHintTooltip, skipGlobalVersion, mergeAllDecisions, templateForNewTicket
} from '../../common/templateVersions.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';

const F1: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'amount', label: 'Amount', type: 'number' }
];
const F2: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Remarks', type: 'textarea' },
	{ id: 'owner', label: 'Owner', type: 'text' }
];

function tpl(fields: ICustomField[], extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'ci84-case', name: 'CI84 Case', color: '#06b6d4', fields, ...extra };
}

suite('template versions (CI-84)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const globalDir = URI.from({ scheme: Schemas.inMemory, path: '/g/entity_type' });
	const wsA = URI.from({ scheme: Schemas.inMemory, path: '/wsA' });
	const wsB = URI.from({ scheme: Schemas.inMemory, path: '/wsB' });
	const wsC = URI.from({ scheme: Schemas.inMemory, path: '/wsC' });
	const write = (uri: URI, mod: object) => fileService.writeFile(uri, VSBuffer.fromString(stringifyYaml(mod) + '\n'));
	const read = async (uri: URI) => parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule;
	const copyOf = (ws: URI) => URI.joinPath(ws, '.agents', 'entity_type', 'ci84-case.yaml');
	const t0 = new Date(2026, 10, 29, 10, 0, 0);
	const t1 = new Date(2026, 10, 29, 11, 30, 5);

	setup(() => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('version: missing = 1; raised only by a real content change', () => {
		assert.strictEqual(templateVersionOf(tpl(F1)), 1);
		assert.strictEqual(templateVersionOf(tpl(F1, { version: 0 })), 1);
		const v3 = tpl(F1, { version: 3, updatedAt: 1 });
		// no-op save, other bookkeeping, designer defaults written out: same version
		assert.strictEqual(nextTemplateVersion(v3, tpl(F1, { version: 3, updatedAt: 99, storageScope: 'global' })), 3);
		assert.strictEqual(nextTemplateVersion(v3, tpl(F1.map(f => ({ ...f, required: false, options: [] })))), 3);
		assert.strictEqual(templateContentHash(tpl(F1, { isDeprecated: false, description: '' })), templateContentHash(tpl(F1)));
		// a real change: +1 (components, or other content such as the name)
		assert.strictEqual(nextTemplateVersion(v3, tpl(F2)), 4);
		assert.strictEqual(nextTemplateVersion(v3, tpl(F1, { name: 'Renamed' })), 4);
		// a new template keeps its own version (1 when unset)
		assert.strictEqual(nextTemplateVersion(undefined, tpl(F1)), 1);
	});

	test('snapshot records templateVersion; legacy snapshots derive it by hash or show v?', () => {
		const s = createTemplateSnapshot(tpl(F1, { version: 3 }), 'created');
		assert.strictEqual(s.templateVersion, 3);
		const legacy = { ...s, templateVersion: undefined };
		assert.strictEqual(computeTemplateChangeState(legacy, tpl(F1, { version: 3 })).ticketVersion, 3);
		assert.strictEqual(computeTemplateChangeState(legacy, tpl(F2, { version: 4 })).ticketVersion, undefined);
		assert.strictEqual(templateChangedMessage('Task', 3, 4), 'Template "Task" has been updated. v3 → v4 available.');
		assert.strictEqual(templateChangedMessage('Task', undefined, 4), 'Template "Task" has been updated. v? → v4 available.');
		assert.strictEqual(templateChangedMessage('Task', 4, 4), 'Template "Task" has been updated.');
		// a ticket already on a newer version than the workspace's template: no notice
		const newer = createTemplateSnapshot(tpl(F2, { version: 4 }), 'updated');
		assert.strictEqual(computeTemplateChangeState(newer, tpl(F1, { version: 3 })).showNotice, false);
		assert.strictEqual(computeTemplateChangeState(s, tpl(F2, { version: 4 })).showNotice, true);
		// after an update: the target version only when nothing was skipped
		assert.strictEqual(snapshotAfterUpdate(s, tpl(F2, { version: 4 }), F2).templateVersion, 4);
		assert.strictEqual(snapshotAfterUpdate(s, tpl(F2, { version: 4 }), F1).templateVersion, 3);
	});

	test('workspace copy wins over the global template', async () => {
		await write(URI.joinPath(globalDir, 'ci84-case.yaml'), tpl(F2, { name: 'Global', version: 4 }));
		const ticket = URI.joinPath(wsA, 'WSA-0001');
		assert.strictEqual((await findLiveTemplate(fileService, globalDir, ticket, 'ci84-case'))?.name, 'Global');
		await write(copyOf(wsA), tpl(F1, { name: 'Local', version: 3, basedOnGlobalVersion: 3 }));
		assert.strictEqual((await findLiveTemplate(fileService, globalDir, ticket, 'ci84-case'))?.name, 'Local');
		const loc = await findTemplateLocations(fileService, globalDir, ticket, 'ci84-case');
		assert.strictEqual(loc.global?.module.name, 'Global');
		assert.strictEqual(loc.workspaceCopy?.root.path, '/wsA');
		const state = globalNewerState(loc.global?.module, loc.workspaceCopy?.module);
		assert.deepStrictEqual([state?.globalVersion, state?.workspaceVersion, state?.newer], [4, 3, true]);
		assert.strictEqual(globalNewerMessage('Task', 4, 3), 'Global template "Task" has a new version (v4). This workspace uses v3.');
		assert.strictEqual(ticketVersionHint(4, 3), 'A newer template version is available (v4). This ticket uses v3.');
		// same content, or already based on v4: not newer
		assert.strictEqual(globalNewerState(tpl(F2, { version: 4 }), tpl(F2, { version: 1 }))?.newer, false);
		// CI-90: a copy recording the global content it was taken from: the hash decides, not the numbers
		assert.strictEqual(globalNewerState(tpl(F2, { version: 4 }), tpl(F1, { version: 4, basedOnGlobalVersion: 4, basedOnGlobalHash: templateContentHash(tpl(F2)) }))?.newer, false);
	});

	test('tickets grouped by version, newest old version first, unknown versions last', () => {
		const snap = (fields: ICustomField[], version?: number) => ({ ...createTemplateSnapshot(tpl(fields, { version: version ?? 1 }), 'created'), templateVersion: version });
		const items = [
			{ id: 'a', s: snap(F1, 2) }, { id: 'b', s: snap(F1, 3) }, { id: 'c', s: snap(F1, 2) },
			{ id: 'd', s: snap([F1[0]], undefined) }, { id: 'e', s: snap(F1, undefined) }
		];
		// e's hash matches the known v1 template: derived as v1
		const known = [knownTemplateVersion(tpl(F1, { version: 1 }))];
		const groups = groupByTemplateVersion(items, i => i.s, known);
		assert.deepStrictEqual(groups.map(g => [g.label.replace(/\(.*\)/, '(hash)'), g.items.map(i => i.id).join('')]), [['v3', 'b'], ['v2', 'ac'], ['v1', 'e'], ['v? (hash)', 'd']]);
		assert.strictEqual(stillNeedsReviewMessage(groups[1]), '2 tickets on v2 still need review.');
		assert.strictEqual(stillNeedsReviewMessage(groups[0]), '1 ticket on v3 still needs review.');
	});

	test('choices make the new workspace template; Not now is pre-selected when the copy is already at that version', () => {
		const decisions = new Map<string, TemplateStepDecision>([['modified:notes', 'apply'], ['added:owner', 'skip'], ['deleted:amount', 'skip']]);
		const result = templateFromChoices(tpl(F2, { version: 4, storageScope: 'global' }), F1, decisions);
		assert.deepStrictEqual(result.fields!.map(f => f.label), ['Title', 'Remarks', 'Amount']);
		assert.strictEqual(result.version, 4);
		assert.strictEqual(result.basedOnGlobalVersion, 4);
		assert.strictEqual(result.storageScope, undefined);
		// Legacy-kept components are not part of the template for new tickets
		const legacy = templateFromChoices(tpl(F2, { version: 4 }), F1, new Map([['deleted:amount', 'legacy']]));
		assert.ok(!legacy.fields!.some(f => f.id === 'amount'));
		assert.strictEqual(defaultNewTicketsChoice(4, undefined), 'thisWorkspace');
		assert.strictEqual(defaultNewTicketsChoice(4, 3), 'thisWorkspace');
		assert.strictEqual(defaultNewTicketsChoice(4, 4), 'notNow');
		assert.strictEqual(defaultNewTicketsChoice(4, 5), 'notNow');
	});

	test('"This workspace" / "All workspaces" / "Not now" writes (previous copy kept in the history)', async () => {
		const g = URI.joinPath(globalDir, 'ci84-case.yaml');
		await write(g, tpl(F2, { version: 4 }));
		await write(copyOf(wsA), tpl(F1, { version: 3, basedOnGlobalVersion: 3 }));
		await write(copyOf(wsB), tpl(F1, { version: 3, basedOnGlobalVersion: 3 }));
		const globalBefore = (await fileService.readFile(g)).value.toString();
		const result = templateFromChoices(tpl(F2, { version: 4 }), F1, new Map([['modified:notes', 'apply'], ['added:owner', 'apply'], ['deleted:amount', 'hide']]));

		const notNow = await applyNewTicketsChoice(fileService, 'notNow', result, globalDir, wsA, [wsA, wsB, wsC], t0);
		assert.deepStrictEqual(notNow.written, []);
		assert.strictEqual((await read(copyOf(wsA))).version, 3);

		const one = await applyNewTicketsChoice(fileService, 'thisWorkspace', result, globalDir, wsA, [wsA, wsB, wsC], t0);
		assert.deepStrictEqual(one.written.map(u => u.path), ['/wsA/.agents/entity_type/ci84-case.yaml']);
		const a = await read(copyOf(wsA));
		assert.deepStrictEqual([a.version, a.basedOnGlobalVersion, a.storageScope, a.fields!.map(f => f.label).join()], [4, 4, 'workspace', 'Title,Remarks,Owner']);
		assert.strictEqual((await read(copyOf(wsB))).version, 3, 'other workspaces untouched');
		assert.deepStrictEqual(one.kept.map(u => u.path), ['/wsA/.agents/entity_type_history/ci84-case/v3_20261129-100000.yaml']);

		const all = await applyNewTicketsChoice(fileService, 'allWorkspaces', result, globalDir, wsA, [wsA, wsB, wsC], t1);
		// wsC has no copy: left alone (it uses the global template)
		assert.deepStrictEqual(all.written.map(u => u.path).sort(), ['/wsA/.agents/entity_type/ci84-case.yaml', '/wsB/.agents/entity_type/ci84-case.yaml']);
		assert.strictEqual((await read(copyOf(wsB))).version, 4);
		assert.strictEqual(await fileService.exists(copyOf(wsC)), false);
		assert.strictEqual((await fileService.readFile(g)).value.toString(), globalBefore, 'the global template is never written');
		// this workspace gets a copy even when it had none
		const created = await applyNewTicketsChoice(fileService, 'thisWorkspace', result, globalDir, wsC, [], t1);
		assert.deepStrictEqual([created.written.map(u => u.path), created.kept.length], [['/wsC/.agents/entity_type/ci84-case.yaml'], 0]);
	});

	test('sealed tickets: Done / Removed category (template statuses) or a terminal name', () => {
		const statuses = [
			{ id: 'open', label: 'Open', color: '#fff', category: 'Todo' as const },
			{ id: 'shipped', label: 'Shipped', color: '#fff', category: 'Done' as const },
			{ id: 'dropped', label: 'Dropped', color: '#fff', category: 'Removed' as const }
		];
		assert.deepStrictEqual(['Open', 'Shipped', 'dropped', 'Done', ''].map(s => isSealedTicketStatus(s, statuses)), [false, true, true, true, false]);
		assert.deepStrictEqual(['Todo', 'In Progress', 'Blocked', 'Done', 'Removed', 'Archived', 'Closed'].map(s => isSealedTicketStatus(s, undefined)), [false, false, false, true, true, true, true]);
		assert.strictEqual(ticketStatusOf('# X\n\n- **Ticket ID**: X\n- **Status**: Done\n- **Priority**: Low\n'), 'Done');
	});

	test('type picker hint: only when global > workspace copy and that version is not skipped; Don\'t Remind Me until v5', async () => {
		const copy = copyOf(wsA);
		await write(copy, tpl(F1, { version: 3, basedOnGlobalVersion: 3 }));
		assert.strictEqual(pickerHint(tpl(F1, { version: 3 }), await read(copy)), undefined, 'same version: no hint');
		assert.strictEqual(pickerHint(tpl(F2, { version: 2 }), await read(copy))?.inconsistentNumbers, true, 'CI-90: other content with a lower number: offered anyway');
		assert.strictEqual(pickerHint(tpl(F2, { version: 4 }), undefined), undefined, 'no workspace copy (uses global): no hint');
		assert.deepStrictEqual(pickerHint(tpl(F2, { version: 4 }), await read(copy)), { globalVersion: 4, workspaceVersion: 3, globalHash: templateContentHash(tpl(F2, { version: 4 })), newer: true });
		assert.strictEqual(pickerHintTooltip(4), 'New template version available (v4)');
		const before = templateContentHash(await read(copy));
		await skipGlobalVersion(fileService, copy, 4);
		const skipped = await read(copy);
		assert.deepStrictEqual([skipped.skippedGlobalVersion, skipped.version, templateContentHash(skipped)], [4, 3, before], 'bookkeeping only');
		assert.strictEqual(pickerHint(tpl(F2, { version: 4 }), skipped), undefined, 'skipped v4: hidden');
		assert.strictEqual(pickerHint(tpl(F2, { version: 5 }), skipped)?.globalVersion, 5, 'v5: back');
	});

	test('CI-90: a copy claiming basedOn v3 while global is v2 with other content gets the hint (reset global)', async () => {
		const STATUSES_V1 = [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' as const }, { id: 'done', label: 'Done', color: '#34d399', category: 'Done' as const }];
		const STATUSES_V2 = [...STATUSES_V1, { id: 'archived', label: 'Archived', color: '#94a3b8', category: 'Removed' as const }];
		const globalV3 = tpl(F1, { version: 3, statuses: STATUSES_V1 });
		// the copy was taken from global v3 (recording its content hash)
		const copy = templateFromChoices(globalV3, F1, new Map());
		assert.deepStrictEqual([copy.version, copy.basedOnGlobalVersion, copy.basedOnGlobalHash], [3, 3, templateContentHash(globalV3)]);
		// global reset to v1, then "Archived" added and saved: v2 with other content
		const globalV2 = tpl(F1, { version: 2, statuses: STATUSES_V2 });
		const hint = pickerHint(globalV2, copy);
		assert.deepStrictEqual([hint?.newer, hint?.globalVersion, hint?.inconsistentNumbers], [true, 2, true], 'offered, whatever the numbers say');
		// the merge takes the new statuses
		const merged = templateFromChoices(globalV2, normalizeTemplateFields(copy), new Map());
		assert.deepStrictEqual(merged.statuses?.map(x => x.label), ['Todo', 'Done', 'Archived']);
		assert.strictEqual(pickerHint(globalV2, merged), undefined, 'after the merge: nothing new');
		// global reset to v1 with the very content the copy was taken from: nothing new despite the numbers
		assert.strictEqual(pickerHint(tpl(F1, { version: 1, statuses: STATUSES_V1 }), copy), undefined);
	});

	test('CI-90: legacy copies (no basedOnGlobalHash) compare content: equal means no hint, different means hint', () => {
		const legacyEqual = tpl(F1, { version: 3, basedOnGlobalVersion: 3 });
		assert.strictEqual(pickerHint(tpl(F1, { version: 2 }), legacyEqual), undefined);
		const legacyOther = tpl(F2, { version: 3, basedOnGlobalVersion: 3 });
		assert.strictEqual(pickerHint(tpl(F1, { version: 2 }), legacyOther)?.newer, true);
	});

	test('CI-90: "Don\'t Remind Me" is keyed by version AND content', async () => {
		const copy = copyOf(wsA);
		await write(copy, templateFromChoices(tpl(F1, { version: 3 }), F1, new Map()));
		const g4 = tpl(F2, { version: 4 });
		await skipGlobalVersion(fileService, copy, 4, templateContentHash(g4));
		const skipped = await read(copy);
		assert.strictEqual(skipped.skippedGlobalHash, templateContentHash(g4));
		assert.strictEqual(pickerHint(g4, skipped), undefined, 'that v4: hidden');
		const otherV4 = tpl([...F2, { id: 'due', label: 'Due', type: 'date' }], { version: 4 });
		assert.strictEqual(pickerHint(otherV4, skipped)?.globalVersion, 4, 'another v4 content (e.g. after a reset): shown');
		// a legacy skip (no hash) never hides a copy whose numbers disagree with the content
		assert.notStrictEqual(pickerHint(tpl(F2, { version: 3 }), { ...skipped, skippedGlobalVersion: 3, skippedGlobalHash: undefined }), undefined);
	});

	test('Merge All: new and modified components taken, each deleted one kept or removed as answered', () => {
		const F4: ICustomField[] = [F2[0], { ...F2[1], defaultContent: 'x' }, F2[2]];
		const steps = templateUpdateSteps(F1, F4);
		const decisions = mergeAllDecisions(steps, s => s.label === 'Amount' ? 'keep' : 'remove');
		assert.deepStrictEqual([...decisions], [['modified:notes', 'apply'], ['added:owner', 'apply'], ['deleted:amount', 'skip']]);
		const merged = templateFromChoices(tpl(F4, { version: 4 }), F1, decisions);
		assert.deepStrictEqual(merged.fields!.map(f => f.label), ['Title', 'Remarks', 'Amount', 'Owner']);
		const removed = templateFromChoices(tpl(F4, { version: 4 }), F1, mergeAllDecisions(steps, () => 'remove'));
		assert.deepStrictEqual(removed.fields!.map(f => f.label), ['Title', 'Remarks', 'Owner']);
	});

	test('automated creation never asks: a new ticket silently uses the workspace copy (else global)', async () => {
		await write(URI.joinPath(globalDir, 'ci84-case.yaml'), tpl(F2, { version: 4 }));
		await write(copyOf(wsA), tpl(F1, { version: 3, basedOnGlobalVersion: 3 }));
		// the function has no UI dependency at all: it can't prompt (it takes only the file service and paths)
		assert.strictEqual(templateForNewTicket.length, 4);
		assert.strictEqual(templateVersionOf(await templateForNewTicket(fileService, globalDir, URI.joinPath(wsA, 'NEW-1'), 'ci84-case')), 3);
		assert.strictEqual(templateVersionOf(await templateForNewTicket(fileService, globalDir, URI.joinPath(wsB, 'NEW-1'), 'ci84-case')), 4);
	});

	test('history: backup on overwrite, listing, restore round trip', async () => {
		const copy = copyOf(wsA);
		await write(copy, tpl(F1, { version: 3, basedOnGlobalVersion: 3 }));
		const v3Text = (await fileService.readFile(copy)).value.toString();
		assert.strictEqual(await backupWorkspaceTemplate(fileService, wsA, 'ci84-case', URI.joinPath(wsA, 'missing.yaml'), t0), undefined);
		// overwrite with v4 (keeps v3)
		await applyNewTicketsChoice(fileService, 'thisWorkspace', tpl(F2, { version: 4, basedOnGlobalVersion: 4 }), globalDir, wsA, [], t0);
		const v4Text = (await fileService.readFile(copy)).value.toString();
		let history = await listTemplateHistory(fileService, wsA, 'ci84-case');
		assert.deepStrictEqual(history.map(h => [h.fileName, h.version, h.basedOnGlobalVersion, h.savedAt]), [['v3_20261129-100000.yaml', 3, 3, '2026-11-29 10:00:00']]);
		assert.strictEqual(describeHistoryEntry(history[0]), 'v3 · saved 2026-11-29 10:00:00 · based on global v3');
		assert.strictEqual((await fileService.readFile(history[0].uri)).value.toString(), v3Text);
		// "Use This Version": v3 back; the v4 in use is kept first
		await restoreTemplateVersion(fileService, wsA, 'ci84-case', history[0], copy, t1);
		assert.strictEqual((await fileService.readFile(copy)).value.toString(), v3Text);
		history = await listTemplateHistory(fileService, wsA, 'ci84-case');
		assert.deepStrictEqual(history.map(h => h.fileName), ['v4_20261129-113005.yaml', 'v3_20261129-100000.yaml']);
		// and back to v4 again: nothing lost
		await restoreTemplateVersion(fileService, wsA, 'ci84-case', history[0], copy, t1);
		assert.strictEqual((await fileService.readFile(copy)).value.toString(), v4Text);
		history = await listTemplateHistory(fileService, wsA, 'ci84-case');
		assert.strictEqual(history.length, 3);
		assert.ok(history.some(h => h.fileName === 'v3_20261129-113005.yaml'));
		assert.strictEqual(templateHistoryDir(wsA, 'ci84-case').path, '/wsA/.agents/entity_type_history/ci84-case');
	});
});
