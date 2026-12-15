/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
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
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { GenerateCustomModuleTool } from '../../browser/tools/customModuleTools.js';
import { addDefaultTemplateCards, defaultOutputCard, mainResultCard, missingDefaultCards, missingDefaultCardsSentence } from '../../common/templateDefaultCards.js';

/*
 * CI-166 (ANYAG-0735): a template is like a function: a NEW template an AI creates gets an Inputs card (its parameters)
 * and an Output card (its result: the main card's value + success) unless the AI gives the reason to leave one out.
 * Editing an existing template never forces them in; the result says which is missing.
 */
suite('CI-166 a new template has Inputs and Output by default', () => {
	const title: ICustomField = { id: 'title', label: 'Title', type: 'text', required: true };
	const desc: ICustomField = { id: 'description', label: 'Description', type: 'textarea' };

	suite('pure helpers', () => {
		ensureNoDisposablesAreLeakedInTestSuite();

		test('both cards added: Inputs after Title / Description, Output last with the main runnable card and success', () => {
			const py: ICustomField = { id: 'calc', label: 'Calc Total', type: 'python', pythonCode: 'OUTPUT = 1', outputVariableName: 'total' };
			const notes: ICustomField = { id: 'notes', label: 'Notes', type: 'textarea' };
			const r = addDefaultTemplateCards([title, desc, py, notes]);
			assert.deepStrictEqual(r.fields.map(f => f.id), ['title', 'description', 'inputs', 'calc', 'notes', 'output']);
			assert.deepStrictEqual(r.fields[2], { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [] });
			assert.deepStrictEqual(r.fields[5].outputSpecs, [
				{ fieldKey: 'calc', label: 'total', enabled: true, defaultFormat: 'text', isCustom: false },
				{ fieldKey: 'success', label: 'success', enabled: true, defaultFormat: 'text', isCustom: true, sourceExpression: 'True' }
			]);
			assert.deepStrictEqual(r.added.map(a => a.card), ['Inputs', 'Output']);
			assert.deepStrictEqual(r.added[1].items, ['total = the value of card "Calc Total"', 'success = True']);
			assert.match(r.message, /^The new template got an empty Inputs card .* no_inputs_reason\. The new template got an Output card .* with: total = the value of card "Calc Total"; success = True\./);
		});

		test('the main card: the last runnable card, else the last content card; none: {title}', () => {
			const a: ICustomField = { id: 'a', label: 'Ask', type: 'prompt' };
			const b: ICustomField = { id: 'b', label: 'Agent', type: 'ai_agent' };
			const note: ICustomField = { id: 'n', label: 'Note', type: 'textarea' };
			const off: ICustomField = { id: 'x', label: 'Off', type: 'python', disabled: true };
			assert.strictEqual(mainResultCard([title, a, b, note, off])?.id, 'b');
			assert.strictEqual(mainResultCard([title, desc, note])?.id, 'n');
			assert.strictEqual(mainResultCard([title, desc]), undefined);
			assert.deepStrictEqual(defaultOutputCard([title]).outputSpecs!.map(s => `${s.label}=${s.sourceExpression ?? s.fieldKey}`), ['title={title}', 'success=True']);
			assert.strictEqual(defaultOutputCard([title, { id: 'output', label: 'Old', type: 'text' }]).id, 'output_2');
		});

		test('existing cards are kept; a reason leaves a card out; a reason for a card that exists is reported unused', () => {
			const inputs: ICustomField = { id: 'p', label: 'Inputs', type: 'parameters', parameters: [{ id: 'q', name: 'city' }] };
			const out: ICustomField = { id: 'o', label: 'Result', type: 'output', outputSpecs: [{ fieldKey: 'x', label: 'x', enabled: true }] };
			const kept = addDefaultTemplateCards([title, inputs, out], { noInputsReason: 'not needed' });
			assert.deepStrictEqual(kept.fields, [title, inputs, out]);
			assert.deepStrictEqual(kept.added, []);
			assert.deepStrictEqual(kept.reasonsNotUsed, ['no_inputs_reason: the template has an Inputs card, so the reason is not used.']);
			assert.strictEqual(kept.message, '');
			const left = addDefaultTemplateCards([title, desc], { noInputsReason: '  A plain note: nothing is filled in.  ', noOutputReason: 'A person reads it; nothing uses its result.' });
			assert.deepStrictEqual(left.fields, [title, desc]);
			assert.deepStrictEqual(left.leftOut, [{ card: 'Inputs', reason: 'A plain note: nothing is filled in.' }, { card: 'Output', reason: 'A person reads it; nothing uses its result.' }]);
			assert.strictEqual(left.message, 'No Inputs card, because: A plain note: nothing is filled in. No Output card, because: A person reads it; nothing uses its result.');
			assert.strictEqual(addDefaultTemplateCards([title], { noInputsReason: '   ' }).added[0].card, 'Inputs', 'a blank reason is no reason');
		});

		test('missing cards of an existing template are named, not added', () => {
			assert.deepStrictEqual(missingDefaultCards([title, desc]), ['Inputs', 'Output']);
			assert.deepStrictEqual(missingDefaultCards([title, { id: 'r', label: 'R', type: 'result' } as unknown as ICustomField]), ['Inputs']);
			assert.strictEqual(missingDefaultCardsSentence([]), undefined);
			assert.match(missingDefaultCardsSentence(['Output'])!, /^This template has no Output card\. Changing a template does not add it;/);
		});
	});

	suite('anyagent_generate_custom_module', () => {
		const disposables = new DisposableStore();
		let fileService: FileService;
		let svc: CustomModulesService;
		const wsA = URI.file('/w/alpha');
		const workspaces = [{ uri: wsA, name: 'Alpha', code: 'ALP', id: wsA.toString(), isCurrent: true }];
		const explorer = { getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService;
		const run = (parameters: object): Promise<IToolResult> => new GenerateCustomModuleTool(svc, explorer).invoke({ callId: 'c', toolId: 't', parameters, context: undefined } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const json = (res: IToolResult) => JSON.parse(String((res.content[0] as { value: string }).value));

		setup(async () => {
			fileService = disposables.add(new FileService(new NullLogService()));
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
			svc = disposables.add(new CustomModulesService(
				fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
				{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
				explorer, {} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
			));
		});
		teardown(() => disposables.clear());
		ensureNoDisposablesAreLeakedInTestSuite();

		test('a new template without Inputs / Output gets both, and the result says so (default_cards, tell_the_user)', async () => {
			const res = await run({ module_id: 'report', module_name: 'Report', auto_open: false, fields: [{ id: 'write', label: 'Write Report', type: 'prompt', config: { defaultContent: 'Write a short report.', outputVariableName: 'report_text' } }] });
			assert.strictEqual(res.toolResultError, undefined, JSON.stringify(res.content));
			const data = json(res);
			assert.deepStrictEqual(data.module.fields.map((f: ICustomField) => `${f.id}:${f.type}`), ['title:text', 'inputs:parameters', 'write:prompt', 'output:output']);
			assert.deepStrictEqual(data.default_cards.added.map((a: { card: string }) => a.card), ['Inputs', 'Output']);
			assert.deepStrictEqual([data.default_cards.has_inputs, data.default_cards.has_output], [true, true]);
			assert.deepStrictEqual(data.module.fields[3].outputSpecs.map((s: { label: string; fieldKey: string; sourceExpression?: string }) => [s.label, s.sourceExpression ?? s.fieldKey]), [['report_text', 'write'], ['success', 'True']]);
			assert.match(data.tell_the_user, /The new template got an empty Inputs card.*The new template got an Output card.*report_text = the value of card "Write Report"; success = True/);
			assert.match(String(res.toolResultMessage), /The new template got an Output card/);
			const saved = (await svc.getCustomModules(wsA)).find(m => m.id === 'report')!;
			assert.deepStrictEqual(saved.fields!.map(f => f.type), ['text', 'parameters', 'prompt', 'output']);
		});

		test('real Inputs and an Output sent by the AI are kept as they are (nothing added)', async () => {
			const res = await run({
				module_id: 'greet', module_name: 'Greet', auto_open: false, fields: [
					{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ name: 'person', defaultValue: 'Ana' }] },
					{ id: 'say', label: 'Say', type: 'python', config: { pythonCode: 'OUTPUT = "Hi " + person', outputVariableName: 'greeting' } },
					{ id: 'out', label: 'Output', type: 'output', outputSpecs: [{ label: 'greeting', sourceExpression: '{greeting}' }] }
				]
			});
			const data = json(res);
			assert.deepStrictEqual(data.default_cards.added, []);
			assert.deepStrictEqual(data.module.fields.map((f: ICustomField) => f.id), ['title', 'inputs', 'say', 'out']);
			assert.strictEqual(data.tell_the_user, undefined);
		});

		test('reasons leave the cards out and are shown; on an update the cards are not forced, the missing ones are listed', async () => {
			const res = await run({ module_id: 'memo', module_name: 'Memo', auto_open: false, fields: [{ id: 'body', label: 'Body', type: 'textarea' }], no_inputs_reason: 'A plain note.', no_output_reason: 'Nothing reads its result.' });
			const data = json(res);
			assert.deepStrictEqual(data.module.fields.map((f: ICustomField) => f.id), ['title', 'body']);
			assert.deepStrictEqual(data.default_cards.left_out, [{ card: 'Inputs', reason: 'A plain note.' }, { card: 'Output', reason: 'Nothing reads its result.' }]);
			assert.strictEqual(data.tell_the_user, 'No Inputs card, because: A plain note. No Output card, because: Nothing reads its result.');
			const upd = json(await run({ module_id: 'memo', type_definition: 'A note.', no_output_reason: 'still none' }));
			assert.strictEqual(upd.action, 'updated');
			assert.deepStrictEqual(upd.module.fields.map((f: ICustomField) => f.id), ['title', 'body'], 'an update adds no card');
			assert.deepStrictEqual(upd.missing_default_cards, ['Inputs', 'Output']);
			assert.match(upd.tell_the_user, /^This template has no Inputs card and no Output card\. Changing a template does not add them;/);
			assert.ok(upd.changes.ignored.some((t: string) => t.startsWith('no_output_reason: used only when a template is created')));
			assert.strictEqual(upd.default_cards, undefined);
		});
	});
});
