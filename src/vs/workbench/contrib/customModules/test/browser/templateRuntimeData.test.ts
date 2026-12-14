/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { compactBlobsForAi } from '../../../aiAgent/common/toolResultFit.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import {
	BULKY_RUNTIME_CACHE_KEYS, hasTemplateRuntimeData, runtimeKeysOf, TEMPLATE_HASH_ALIASES_KEY, TEMPLATE_RUNTIME_ONLY_KEYS, withoutTemplateRuntimeData
} from '../../common/templateRuntimeData.js';
import {
	createTemplateSnapshot, hasUnsavedChanges, isTemplateContentHash, legacyTemplateContentHash, normalizeTemplateFields, resolveVersionHashAlias,
	savedVersionHashOf, templateContentHash, withoutRuntimeDataForWrite
} from '../../common/templateSnapshot.js';
import {
	globalNewerState, listTemplateHistory, listTemplateHistoryDir, pickerHint, restoreTemplateVersion, skipGlobalVersion, templateBytesForWrite,
	templateFromChoices, writeWorkspaceTemplateCopy
} from '../../common/templateVersions.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';
import { findWorkspaceTemplateCopies } from '../../common/templateWorkspaceCopies.js';

const AUDIO = `data:audio/wav;base64,${'UklGRiQAAABXQVZFZm10IBAAAAABAAEA'.repeat(400)}`;
const ROWS = Array.from({ length: 50 }, (_, i) => ({ id: i, title: `Job ${i}`, notes: 'x'.repeat(100) }));

/** A template with a TTS card that generated audio, a table card that ran a query and an HTTP card that sent a request. */
function fields(): ICustomField[] {
	return [
		{ id: 'title', label: 'Title', type: 'text' },
		{ id: 'speech', label: 'Speech', type: 'tts', defaultContent: 'Bonjour', ttsFormat: 'wav', ttsVoice: 'Kore', ttsAudioDataUrl: AUDIO },
		{ id: 'jobs', label: 'Jobs', type: 'table', tableSqlQuery: 'SELECT * FROM jobs', tableDbTableName: 'jobs', lastQueryRows: ROWS, debugSqlOutput: 'Status: OK' } as ICustomField,
		{ id: 'api', label: 'API', type: 'http_request', httpMethod: 'GET', httpUrl: 'https://example.test', httpResponseStatus: 200, httpResponseBody: '{"a":1}', httpResponseData: { a: 1 }, httpLastDurationMs: 12 }
	];
}

function tpl(extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'ci149-case', name: 'CI149 Case', color: '#06b6d4', icon: 'beaker', description: 'CI-149 case', prompt: '', fields: fields(), ...extra };
}

/** A template file as the app wrote it before CI-149: run results inside, `versionHash` the old-style hash. */
function legacyFile(extra: Partial<ICustomModule> = {}): ICustomModule {
	const t = tpl(extra);
	t.versionHash = legacyTemplateContentHash(t);
	return t;
}

const SETTINGS_KEYS = ['defaultContent', 'ttsFormat', 'ttsVoice', 'tableSqlQuery', 'tableDbTableName', 'httpMethod', 'httpUrl'];

function assertNoRuntime(mod: unknown, what: string): void {
	const fs = (mod as ICustomModule).fields ?? [];
	assert.deepStrictEqual(fs.flatMap(f => runtimeKeysOf(f)), [], `${what}: no run results`);
	for (const k of SETTINGS_KEYS) {
		assert.ok(fs.some(f => Reflect.get(f, k) !== undefined), `${what}: setting ${k} kept`);
	}
}

suite('template runtime data: the one list and the strip (CI-149)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the list covers every result key of the cards; the AI list (CI-148) is part of it', () => {
		for (const k of ['ttsAudioDataUrl', 'lastQueryRows', 'debugSqlOutput', 'httpResponseBody', 'httpResponseData', 'httpResponseHeaders', 'httpResponseStatus', 'sshLastOutput', 'gitLastResult', 'shellLastResult', 'checkLastResult', 'pythonOutput', 'pythonResult', 'debugPromptOutput', 'lastResolvedUrl']) {
			assert.ok(TEMPLATE_RUNTIME_ONLY_KEYS.has(k), k);
		}
		for (const k of BULKY_RUNTIME_CACHE_KEYS.keys()) {
			assert.ok(TEMPLATE_RUNTIME_ONLY_KEYS.has(k), k);
		}
		// settings are never on the list
		for (const k of [...SETTINGS_KEYS, 'id', 'label', 'type', 'tableRows', 'tableColumns', 'pythonCode', 'sshCommands', 'outputVariableName']) {
			assert.ok(!TEMPLATE_RUNTIME_ONLY_KEYS.has(k), k);
		}
		// CI-148 still leaves the bulky ones out of what an AI reads
		const report = { omitted: [] as string[] };
		const compact = compactBlobsForAi({ fields: fields() }, report);
		assert.ok(!JSON.stringify(compact).includes('UklGR'));
		assert.ok(report.omitted.some(o => o.includes('lastQueryRows')));
	});

	test('strip: a copy without run results, settings kept, the input untouched; a clean template comes back as it is', () => {
		const t = tpl();
		const before = JSON.stringify(t);
		const clean = withoutTemplateRuntimeData(t);
		assertNoRuntime(clean, 'stripped');
		assert.strictEqual(JSON.stringify(t), before, 'input unchanged');
		assert.ok(hasTemplateRuntimeData(t));
		assert.ok(!hasTemplateRuntimeData(clean));
		assert.strictEqual(withoutTemplateRuntimeData(clean), clean);
		assert.ok(JSON.stringify(clean).length < 3000, `small: ${JSON.stringify(clean).length}`);
	});

	test('a new ticket\'s snapshot never carries another run\'s audio, rows or response', () => {
		const snap = createTemplateSnapshot(tpl(), 'created');
		assertNoRuntime({ fields: snap.fields }, 'snapshot');
		assert.ok(JSON.stringify(snap).length < 3000);
		assert.deepStrictEqual(normalizeTemplateFields(tpl()).flatMap(f => runtimeKeysOf(f)), []);
	});

	test('ticket data is never stripped: only the components of a template lose run results', () => {
		const ticketValue = { httpResponseBody: '{"a":1}', httpResponseStatus: 200, lastQueryRows: ROWS };
		assert.strictEqual(withoutTemplateRuntimeData(ticketValue), ticketValue);
		assert.deepStrictEqual(Object.keys(withoutTemplateRuntimeData({ ...ticketValue, fields: [] })).sort(), ['fields', 'httpResponseBody', 'httpResponseStatus', 'lastQueryRows']);
	});

	test('hashes: run results are not content; hashes stored before CI-149 still stand for the same content', () => {
		const t = tpl();
		const clean = withoutTemplateRuntimeData(t);
		assert.strictEqual(templateContentHash(t), templateContentHash(clean));
		const legacy = legacyTemplateContentHash(t)!;
		assert.ok(legacy && legacy !== templateContentHash(t));
		assert.strictEqual(legacyTemplateContentHash(clean), undefined);
		// an old file (versionHash = old hash of its content) has no unsaved changes
		const old = legacyFile();
		assert.strictEqual(savedVersionHashOf(old), templateContentHash(old));
		assert.strictEqual(hasUnsavedChanges(old), false);
		// written without run results, the old hash is kept as an alias
		const written = withoutRuntimeDataForWrite(old);
		assert.deepStrictEqual(Reflect.get(written, TEMPLATE_HASH_ALIASES_KEY), [legacy]);
		assert.ok(isTemplateContentHash(written, legacy));
		assert.strictEqual(hasUnsavedChanges(written), false);
		// loaded again, the alias becomes the concrete hash; an edit is still an edit
		const loaded = parseTemplateYaml(stringifyYaml(written)) as ICustomModule;
		resolveVersionHashAlias(loaded);
		assert.strictEqual(loaded.versionHash, templateContentHash(written));
		const edited = { ...loaded, fields: [...loaded.fields!, { id: 'x', label: 'X', type: 'text' }] };
		assert.strictEqual(hasUnsavedChanges(edited), true);
		assert.strictEqual(Reflect.get(withoutRuntimeDataForWrite(edited, written), TEMPLATE_HASH_ALIASES_KEY), undefined, 'other content: no alias');
	});

	test('workspace copies based on the old hash: no false "newer global version" before or after the cleanup', () => {
		const global = legacyFile({ version: 3 });
		const copy = { ...tpl({ version: 3, basedOnGlobalVersion: 3, storageScope: 'workspace' }), basedOnGlobalHash: legacyTemplateContentHash(global) };
		assert.strictEqual(globalNewerState(global, copy)?.newer, false, 'before');
		const cleanedGlobal = withoutRuntimeDataForWrite(global);
		const cleanedCopy = withoutRuntimeDataForWrite(copy);
		assert.strictEqual(globalNewerState(cleanedGlobal, cleanedCopy)?.newer, false, 'after');
		assert.strictEqual(globalNewerState(cleanedGlobal, copy)?.newer, false, 'global cleaned only');
		// a real change of the global template is still offered
		const added: ICustomField = { id: 'n', label: 'N', type: 'text' };
		const changed: ICustomModule = withoutRuntimeDataForWrite({ ...cleanedGlobal, version: 4, fields: [...cleanedGlobal.fields!, added] }, cleanedGlobal);
		assert.strictEqual(Reflect.get(changed, TEMPLATE_HASH_ALIASES_KEY), undefined, 'new content: the old aliases are dropped');
		assert.strictEqual(globalNewerState(changed, cleanedCopy)?.newer, true);
		// "Don't Remind Me" chosen for the old hash still holds
		assert.strictEqual(pickerHint(cleanedGlobal, { ...cleanedCopy, basedOnGlobalHash: 'other', skippedGlobalVersion: 3, skippedGlobalHash: legacyTemplateContentHash(global) }), undefined);
		assert.ok(pickerHint(cleanedGlobal, { ...cleanedCopy, basedOnGlobalHash: 'other', skippedGlobalVersion: 3, skippedGlobalHash: 'other' }));
		// a copy taken from the global template starts without aliases or run results
		const fresh = templateFromChoices(cleanedGlobal, normalizeTemplateFields(cleanedGlobal), new Map());
		assertNoRuntime(fresh, 'new copy');
		assert.strictEqual(Reflect.get(fresh, TEMPLATE_HASH_ALIASES_KEY), undefined);
	});
});

suite('template runtime data: every write path (CI-149)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const home = URI.file('/home/u');
	const globalDir = URI.file('/home/u/.anyagent/entity_type');
	const globalFile = URI.joinPath(globalDir, 'ci149-case.yaml');
	const ws = URI.file('/ws');
	const copy = URI.joinPath(ws, '.agents', 'entity_type', 'ci149-case.yaml');
	const write = (uri: URI, mod: object) => fileService.writeFile(uri, VSBuffer.fromString(stringifyYaml(mod) + '\n'));
	const read = async (uri: URI) => parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule;
	const size = async (uri: URI) => (await fileService.readFile(uri)).value.byteLength;
	const notification = { info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService;

	function service(): CustomModulesService {
		return new CustomModulesService(
			fileService,
			{ get: () => undefined } as unknown as IStorageService,
			{ userHome: home } as unknown as INativeEnvironmentService,
			notification,
			{ getWorkspaces: async () => [{ uri: ws, isCurrent: true }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService,
			{} as IEditorService,
			{} as IQuickInputService
		);
	}

	setup(() => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('designer save: run results generated in the designer never reach the file and never make a version', async () => {
		await write(globalFile, withoutTemplateRuntimeData(tpl({ version: 1 })));
		const svc = disposables.add(service());
		const mods = await svc.getCustomModules(undefined, { preferGlobal: true });
		const m = mods.find(x => x.id === 'ci149-case')!;
		// the designer generated audio, ran the query, sent the request (in memory)
		m.fields = fields();
		await svc.saveCustomModules(mods, undefined, { autoSave: true });
		await svc.saveCustomModules(mods);
		const saved = await read(globalFile);
		assertNoRuntime(saved, 'saved');
		assert.strictEqual(saved.version, 1);
		assert.ok(await size(globalFile) < 3000, `small: ${await size(globalFile)}`);
	});

	test('designer save of an old file with a real change: file, history and version clean; copies based on it stay current', async () => {
		const old = legacyFile({ version: 1 });
		await write(globalFile, old);
		const copyData = { ...tpl({ version: 1, basedOnGlobalVersion: 1, storageScope: 'workspace' }), basedOnGlobalHash: old.versionHash };
		await write(copy, copyData);
		const svc = disposables.add(service());
		// loading an old file shows no unsaved changes
		let mods = await svc.getCustomModules(undefined, { preferGlobal: true });
		assert.strictEqual(hasUnsavedChanges(mods.find(x => x.id === 'ci149-case')!), false);

		// a save without a content change makes no version and does not rewrite the old file (the cleanup script does)
		const oldText = (await fileService.readFile(globalFile)).value.toString();
		await svc.saveCustomModules(mods);
		await svc.saveCustomModules(await svc.getCustomModules(ws), ws);
		assert.strictEqual((await read(globalFile)).version, 1);
		assert.strictEqual((await fileService.readFile(globalFile)).value.toString(), oldText);
		// a copy without versionHash is written once to record it (as before CI-149): now without run results, still
		// based on the global content (its old hash is an alias)
		const copySaved = await read(copy);
		assertNoRuntime(copySaved, 'copy saved');
		assert.strictEqual(globalNewerState(await read(globalFile), copySaved)?.newer, false);
		await write(copy, copyData);

		// a real change
		mods = await svc.getCustomModules(undefined, { preferGlobal: true });
		mods.find(x => x.id === 'ci149-case')!.fields!.push({ id: 'owner', label: 'Owner', type: 'text' });
		await svc.saveCustomModules(mods);
		const saved = await read(globalFile);
		assertNoRuntime(saved, 'saved');
		assert.strictEqual(saved.version, 2);
		const history = await listTemplateHistoryDir(fileService, URI.joinPath(globalDir, '..', 'entity_type_history', 'ci149-case'), 'ci149-case');
		assert.strictEqual(history.length, 1);
		const v1 = await read(history[0].uri);
		assertNoRuntime(v1, 'history v1');
		assert.ok(await size(history[0].uri) < 3000);
		assert.ok(isTemplateContentHash(v1, old.versionHash), 'the kept v1 still answers to its old hash');
		// the copy is based on v1, so v2 is newer; and the copy file is untouched (ticket and workspace data are not this save's business)
		assert.strictEqual(globalNewerState(saved, await read(copy))?.newer, true);
		assert.ok(runtimeKeysOf((await read(copy)).fields![1]).length > 0, 'a global save leaves the copy file alone');
	});

	test('workspace copies, history, restore and "Don\'t Remind Me" write no run results', async () => {
		const old = legacyFile({ version: 2 });
		// a new workspace copy
		await writeWorkspaceTemplateCopy(fileService, ws, copy, tpl({ version: 2 }));
		assertNoRuntime(await read(copy), 'copy');
		// the previous copy goes to history without run results
		await write(copy, old);
		await writeWorkspaceTemplateCopy(fileService, ws, copy, tpl({ version: 3 }));
		const history = await listTemplateHistory(fileService, ws, 'ci149-case');
		assert.strictEqual(history.length, 1);
		assertNoRuntime(await read(history[0].uri), 'history');
		// restoring an old history file (written before CI-149) brings no run results back
		const oldHistory = URI.joinPath(ws, '.agents', 'entity_type_history', 'ci149-case', 'v1_20261101-101010.yaml');
		await write(oldHistory, legacyFile({ version: 1 }));
		await restoreTemplateVersion(fileService, ws, 'ci149-case', { uri: oldHistory }, copy);
		const restored = await read(copy);
		assertNoRuntime(restored, 'restored');
		assert.strictEqual(restored.version, 1);
		// Don't Remind Me rewrites the copy: without run results
		await write(copy, { ...legacyFile({ version: 2 }), storageScope: 'workspace' });
		await skipGlobalVersion(fileService, copy, 3, 'abc');
		const skipped = await read(copy);
		assertNoRuntime(skipped, 'skipped');
		assert.strictEqual(skipped.skippedGlobalVersion, 3);
		// the raw-bytes helper (ticket creation's type definition copy): clean bytes stay the very same buffer
		const clean = VSBuffer.fromString(stringifyYaml(withoutTemplateRuntimeData(tpl())) + '\n');
		assert.strictEqual(templateBytesForWrite(clean), clean);
		assertNoRuntime(parseTemplateYaml(templateBytesForWrite(VSBuffer.fromString(stringifyYaml(tpl()))).toString()), 'bytes');
	});

	test('the copies list: a copy equal to the global content, hashed before CI-149, is not listed as behind', async () => {
		const old = legacyFile({ version: 2 });
		await write(copy, { ...tpl({ version: 2, basedOnGlobalVersion: 2, storageScope: 'workspace' }), basedOnGlobalHash: old.versionHash });
		const cleanedGlobal = withoutRuntimeDataForWrite(old);
		const found = await findWorkspaceTemplateCopies(fileService, globalDir, [{ uri: ws, name: 'WS' }], 'ci149-case', cleanedGlobal);
		assert.deepStrictEqual(found, []);
	});
});
