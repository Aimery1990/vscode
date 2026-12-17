/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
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
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { GET_TABLE_MAX_ROWS, pageTableRows } from '../../../workspacesExplorer/browser/tools/ticketTools.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { ListCustomModulesTool } from '../../browser/tools/customModuleTools.js';
import { stringifyYaml } from '../../common/templateYaml.js';
import { buildPrimitivesCatalog } from '../../common/componentRegistry.js';
import { GetPrimitivesCatalogTool } from '../../../workflowsManager/browser/tools/workflowTools.js';
import { ITicketWorkflowRuntimeService } from '../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

/*
 * CI-148 (ANYAG-0643): anyagent_list_custom_modules returned 7.4 million characters for 24 templates: every card with
 * all its saved settings, including an inline audio data URL (ttsAudioDataUrl, 3.5 MB) and cached query rows
 * (lastQueryRows, 2.7 MB) saved in template files, plus 59k characters of base primitive descriptions. The summary is
 * small; module_id / field_id / primitive_type / class_id give one item in full (never the binary or cached data).
 */
suite('CI-148 list_custom_modules is a compact summary with details on request', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let svc: CustomModulesService;
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const wsA = URI.file('/w/alpha');
	const workspaces = [{ uri: wsA, name: 'Alpha', code: 'ALP', id: wsA.toString(), isCurrent: true }];
	const explorer = { getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService;
	const run = (parameters: object): Promise<IToolResult> => new ListCustomModulesTool(svc, explorer).invoke({ callId: 'c', toolId: 't', parameters, context: undefined } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	const text = (res: IToolResult) => String((res.content[0] as { value: string }).value);

	const AUDIO = `data:audio/wav;base64,${'UklGRrLSJwBXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YY7SJwD2'.repeat(60000)}`;
	const ROWS = Array.from({ length: 4000 }, (_, i) => ({ job_id: `J${i}`, what_to_do: `Lead delivery of item ${i}. `.repeat(20) }));
	const PY = 'import sys, os, json\nprint("hello")\n'.repeat(40);

	setup(async () => {
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			explorer, {} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		const write = (id: string, mod: object) => fileService.writeFile(URI.joinPath(globalDir, `${id}.yaml`), VSBuffer.fromString(stringifyYaml(mod) + '\n'));
		await write('listening', { id: 'listening', name: 'Listening Material', color: '#10b981', icon: 'tag', description: 'French listening drills. '.repeat(40), prompt: 'Speak slowly.', fields: [{ id: 'text', label: 'Text', type: 'textarea' }, { id: 'speak', label: 'Speak', type: 'tts', ttsDisplayText: 'Je suis calme.', ttsAudioDataUrl: AUDIO }] });
		await write('jobs', { id: 'jobs', name: 'Jobs To Apply', color: '#3b82f6', icon: 'tag', fields: [{ id: 'list', label: 'Jobs', type: 'table', tableSqlQuery: 'SELECT * FROM jobs', lastQueryRows: ROWS }, { id: 'py', label: 'Score', type: 'python', pythonCode: PY, outputVariableName: 'score' }] });
		for (let i = 0; i < 20; i++) {
			await write(`plain${i}`, { id: `plain${i}`, name: `Plain ${i}`, color: '#888888', icon: 'tag', fields: [{ id: 'a', label: 'A', type: 'text' }, { id: 'b', label: 'B', type: 'number' }] });
		}
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the summary is small: no audio, no cached rows, no cards (CI-165: one short line per template)', async () => {
		const res = await run({});
		assert.strictEqual(res.toolResultError, undefined);
		const t = text(res);
		assert.ok(t.length < 30000, `summary of ${t.length} characters`);
		assert.ok(!t.includes('base64') && !t.includes('lastQueryRows') && !t.includes('Lead delivery') && !t.includes('import sys'));
		const json = JSON.parse(t);
		const listening = json.custom_modules.find((m: { id: string }) => m.id === 'listening');
		// CI-165: one short line per template, no cards (module_id gives them)
		assert.deepStrictEqual(Object.keys(listening).sort(), ['built_in', 'field_count', 'id', 'name', 'storageScope', 'type_definition']);
		assert.strictEqual(listening.field_count, 2);
		assert.match(listening.type_definition, /^.{120}… \(\d+ more characters: read the template with module_id\)$/);
		const jobs = json.custom_modules.find((m: { id: string }) => m.id === 'jobs');
		assert.strictEqual(jobs.fields, undefined);
		assert.ok(!t.includes('"Score"') && !t.includes('Speak slowly'));
		assert.ok(json.base_primitives.length > 30 && json.base_primitives.every((p: { type: string; label: string; summary: string }) => p.type && p.label && p.summary.length <= 245 && Object.keys(p).length === 3));
		assert.match(json.detail_hint, /module_id for one template in full/);
		assert.match(String(res.toolResultMessage), /^Found \d+ custom module\(s\), \d+ base primitive types/);
	});

	test('module_id: one template in full (settings kept, audio and cached rows left out and named); field_id: one card', async () => {
		const jobs = JSON.parse(text(await run({ module_id: 'JOBS' }))).custom_module;
		assert.strictEqual(jobs.id, 'jobs');
		assert.strictEqual(jobs.fields[0].tableSqlQuery, 'SELECT * FROM jobs');
		assert.strictEqual(jobs.fields[0].lastQueryRows, undefined);
		assert.strictEqual(jobs.fields[1].pythonCode, PY);
		assert.match(jobs.omitted_for_ai, /fields\[0\]\.lastQueryRows: cached rows of the last table query .*\(4000 rows\)/);

		const speakRes = await run({ module_id: 'listening', field_id: 'speak' });
		const speak = JSON.parse(text(speakRes)).custom_module;
		assert.ok(text(speakRes).length < 2000);
		assert.deepStrictEqual(speak.fields.map((f: { id: string }) => f.id), ['speak']);
		assert.strictEqual(speak.fields[0].ttsDisplayText, 'Je suis calme.');
		assert.strictEqual(speak.fields[0].ttsAudioDataUrl, undefined);
		assert.match(speak.omitted_for_ai, /inline audio of a Text to Speech card/);

		assert.match(String((await run({ module_id: 'nope' })).toolResultError), /^Custom module 'nope' was not found\. Known templates: .*jobs/);
		assert.match(String((await run({ module_id: 'jobs', field_id: 'zz' })).toolResultError), /has no card with id 'zz'\. Its cards: list \(Jobs\), py \(Score\)/);
	});

	test('primitive_type: one base primitive in full; an unknown type lists the known ones', async () => {
		const p = JSON.parse(text(await run({ primitive_type: 'python' }))).base_primitive;
		assert.strictEqual(p.type, 'python');
		assert.ok(p.description.length > 100 && p.example);
		assert.match(String((await run({ primitive_type: 'nope' })).toolResultError), /^Unknown primitive_type 'nope'\. Known types: .*python/);
	});

	test('get_table returns at most GET_TABLE_MAX_ROWS rows with paging; row_count stays the total', () => {
		const res = { success: true, columns: [{ name: 'id' }], rows: Array.from({ length: 1000 }, (_, i) => ({ id: i })), row_count: 1000 };
		const first = pageTableRows(res, undefined, undefined) as typeof res & { rows_returned: number; more_rows: string };
		assert.strictEqual(first.rows.length, GET_TABLE_MAX_ROWS);
		assert.strictEqual(first.row_count, 1000);
		assert.match(first.more_rows, /800 more row\(s\) after these: call get_table again with offset 200/);
		const page = pageTableRows(res, 950, 100) as typeof res & { rows_offset: number; more_rows?: string };
		assert.deepStrictEqual([page.rows_offset, page.rows.length, page.rows[0].id, page.more_rows], [950, 50, 950, undefined]);
		const small = { rows: [{ id: 1 }], row_count: 1 };
		assert.strictEqual(pageTableRows(small, undefined, undefined), small);
	});
	test('GET_PRIMITIVES_CATALOG: a summary by default (the full catalog is ~80k characters); type gives one entry in full', async () => {
		const tool = new GetPrimitivesCatalogTool({ getPrimitivesCatalog: async () => buildPrimitivesCatalog() } as unknown as ITicketWorkflowRuntimeService);
		const call = (parameters: object) => tool.invoke({ callId: 'c', toolId: 't', parameters, context: undefined } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const full = JSON.stringify(buildPrimitivesCatalog(), undefined, 2).length;
		const sum = text(await call({}));
		assert.ok(full > 60000 && sum.length < 20000, `${full} -> ${sum.length}`);
		const parsed = JSON.parse(sum);
		assert.strictEqual(parsed.total, parsed.primitives.length);
		assert.ok(parsed.primitives.some((p: { type: string; summary: string }) => p.type === 'python' && p.summary));
		const one = JSON.parse(text(await call({ type: 'Python' })));
		assert.deepStrictEqual([one.total, one.primitives[0].type, typeof one.primitives[0].executionBehavior], [1, 'python', 'string']);
		assert.match(String((await call({ type: 'nope' })).toolResultError), /^Unknown type 'nope'\. Known types: /);
	});
});
