/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { EntityPersistenceService } from '../../../entityPersistence/browser/entityPersistenceService.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../../workspacesExplorer/browser/ticketFieldFiles.js';
import { locateTicketFieldSpans, ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { parseTicketMdValues } from '../../../workspacesExplorer/common/ticketCustomValues.js';
import { parseTicketFieldReference } from '../../../workspacesExplorer/common/ticketFieldStore.js';
import { readTicketStatus } from '../../../workspacesExplorer/common/workspaceLifecycle.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-158 (ANYAG-0697): Create Tickets (workflow card, Python CREATE_TICKETS) with a ~10k character Markdown value for
 * a template textarea whose id is `description` (label "Specification Content"), through the real ticket writer.
 * Before: the field file held only the text up to the first `---`, the rest was written into ticket.md twice as
 * `## ...` sections, and an extra `description` value (plus `spec_type`) appeared next to the cards.
 * Rule for a value named `description`: it fills the template field whose id or label matches it; only a template
 * without such a field gets it as the built-in Description. Never both.
 */

function srs(sections = 14): string {
	const parts = ['# \u{1F4C4} SRS of My Web Application', '', '| Version | V1.0 |', '| :--- | :--- |', '| Status | ✅ reviewed |', '', '---'];
	for (let i = 1; i <= sections; i++) {
		parts.push('', `## ${i}. Section ${i}`, `${'Requirement text with **bold** words. '.repeat(16)}`, '', '| Role | Name |', '| :--- | :--- |', '| PM | |', '',
			'- **Status**: Blocked', '', '```python', 'print("---")', '# not a heading', '```', '', '---');
	}
	parts.push('', '## \u{1F4DD} Sign-off', '> \u{1F4CC} end', '');
	return parts.join('\n');
}

suite('CI-158 Create Tickets with a long Markdown value', () => {
	const disposables = new DisposableStore();
	const WS = URI.file('/ws158');
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let module: ICustomModule;
	let seq: number;

	setup(async () => {
		ticketChangeCoalescer.clear();
		seq = 0;
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(WS, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n## Overview\n\n- **Workspace ID**: CT-0000\n- **Ticket ID**: CT-0000\n- **Ticket Type**: workspace\n\n- **Status**: Todo\n'));
		module = {
			id: 'vmodel-spec', name: 'V-Model Spec Document', color: '#3b82f6',
			statuses: [{ id: 'todo', label: 'Todo', category: 'Todo' }],
			fields: [
				{ id: 'title', label: 'Title', type: 'text' },
				{ id: 'spec_type', label: 'Spec Type', type: 'select', options: ['Requirements Analysis'], defaultContent: 'Requirements Analysis' },
				{ id: 'description', label: 'Specification Content', type: 'textarea' },
				{ id: 'output_1', label: 'Output', type: 'output' }
			] as ICustomField[]
		} as ICustomModule;
		await fileService.writeFile(URI.joinPath(WS, '.agents', 'entity_type', 'vmodel-spec.yaml'), VSBuffer.fromString('id: vmodel-spec\nname: V-Model Spec Document\n'));
		const storage = { remove: () => { }, get: () => undefined, getBoolean: () => undefined, store: () => { }, onDidChangeValue: () => ({ dispose() { } }) } as unknown as IStorageService;
		const auth = { onDidChangeSessions: Event.None, onDidRegisterAuthenticationProvider: Event.None, onDidChangeDeclaredProviders: Event.None, declaredProviders: [], getSessions: async () => [] } as unknown as IAuthenticationService;
		const env = { userHome: URI.file('/home158') } as unknown as INativeEnvironmentService;
		const entity = disposables.add(new EntityPersistenceService(storage, fileService, auth, env));
		const customModules = { getCustomModules: async () => [module], getGlobalEntityTypeDir: () => URI.file('/home158/.anyagent/entity_type') } as unknown as ICustomModulesService;
		const explorer = {
			findWorkspaceRootUri: async () => WS,
			generateNextSequentialName: async () => { seq++; return { name: `CT-${String(seq).padStart(4, '0')}`, code: 'CT' }; },
			updateWorkspaceSequence: async () => { },
			getWorkspaces: async () => [],
		} as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, {} as IInstantiationService, new NullLogService(), explorer, {} as ITerminalService);
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const raw = async (uri: URI) => (await fileService.readFile(uri)).value.toString();

	async function created(res: { success: boolean; error?: string; targetFolder: string }): Promise<{ folder: URI; md: string; readme: string }> {
		await flushTicketChangeRecorder();
		assert.strictEqual(res.success, true, res.error);
		const folder = URI.file(res.targetFolder);
		return { folder, md: await raw(URI.joinPath(folder, '.agents', 'ticket.md')), readme: await raw(URI.joinPath(folder, '.agents', 'README.md')) };
	}

	test('the Create Tickets params of DEMOW-0012: the whole Markdown in the Specification Content field file; no spilled sections, no extra keys', async () => {
		const text = srs();
		assert.ok(text.length > 9000);
		const { folder, md, readme } = await created(await runtime.createTicket({
			workspaceUri: WS, targetPath: '.', ticketType: 'vmodel-spec', title: 'SRS',
			parameters: { description: text, spec_type: 'Requirements Analysis' }
		}));
		const custom = locateTicketFieldSpans('ticket.md', md).filter(s => s.id.startsWith('custom:')).map(s => s.label);
		assert.deepStrictEqual(custom.sort(), ['Output', 'Spec Type', 'Specification Content'], md);
		const line = md.split('\n').find(l => l.startsWith('  - **Specification Content**:'))!;
		const ref = parseTicketFieldReference(line.slice('  - **Specification Content**:'.length));
		assert.ok(ref, line);
		assert.strictEqual(ref!.path, '.agents/fields/specification_content.txt');
		assert.strictEqual(await raw(URI.joinPath(folder, ref!.path)), text, 'the field file is the whole text, byte for byte');
		assert.strictEqual(ref!.chars, text.length);
		assert.ok(!/^## /m.test(md.replace('## Overview', '')), `no spilled sections:\n${md}`);
		assert.ok(!/\*\*description\*\*|\*\*spec_type\*\*/.test(md), 'no extra description / spec_type values');
		assert.strictEqual(readTicketStatus(md), 'Todo');
		// the field took `description`: the built-in Description stays the default (one rule, never both)
		assert.match(readme, /^- \*\*Description\*\*: V-Model Spec Document: SRS$/m);
		// what the ticket page / data tools read
		const values = parseTicketMdValues(await readTicketFileResolved(fileService, URI.joinPath(folder, '.agents', 'ticket.md'), { form: 'exact' })).custom;
		assert.strictEqual(values['Specification Content'], text);
		assert.strictEqual(values['Spec Type'], 'Requirements Analysis');
		// and the run sees it (getTicket of the runtime)
		const t = await runtime.getTicket(WS, folder.fsPath);
		assert.strictEqual(t.customMetadata?.['Specification Content'], text);
	});

	test('params by label, or by id in another spelling, fill the field once', async () => {
		const text = srs(2);
		const a = await created(await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'vmodel-spec', title: 'By label', parameters: { 'Specification Content': text, 'Spec-Type': 'Requirements Analysis' } }));
		const b = await created(await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'vmodel-spec', title: 'By id spelling', fieldValues: { 'Description': text } }));
		for (const [c, expected] of [[a, ['Output', 'Spec Type', 'Specification Content']], [b, ['Output', 'Specification Content']]] as const) {
			const labels = locateTicketFieldSpans('ticket.md', c.md).filter(s => s.id.startsWith('custom:')).map(s => s.label).sort();
			assert.deepStrictEqual(labels, expected, c.md);
			const values = parseTicketMdValues(await readTicketFileResolved(fileService, URI.joinPath(c.folder, '.agents', 'ticket.md'), { form: 'exact' })).custom;
			assert.strictEqual(values['Specification Content'], text);
		}
	});

	test('a template WITHOUT a description field: `description` becomes the built-in Description only (no extra value)', async () => {
		module = { ...module, fields: (module.fields ?? []).filter(f => f.id !== 'description') };
		const { md, readme } = await created(await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'vmodel-spec', title: 'No field', parameters: { description: 'Line one\nLine two', extra_note: 'kept' } }));
		assert.ok(!/\*\*description\*\*/i.test(md.split('### Self Defined Data')[1] ?? ''), md);
		assert.match(md, /^ {2}- \*\*extra_note\*\*: kept$/m, 'other values without a field are still kept');
		assert.match(readme, /^- \*\*Description\*\*: Line one<br>Line two$/m);
	});

	test('Python CREATE_TICKETS (createTicketForPython) stores the long value the same way', async () => {
		const text = srs(3);
		const res = await runtime.createTicketForPython({ workspaceUri: WS, ticketType: 'vmodel-spec', title: 'From Python', parameters: { description: text } });
		const { folder, md } = await created(res);
		const values = parseTicketMdValues(await readTicketFileResolved(fileService, URI.joinPath(folder, '.agents', 'ticket.md'), { form: 'exact' })).custom;
		assert.strictEqual(values['Specification Content'], text);
		assert.ok(!/^---/m.test(md));
	});
});
