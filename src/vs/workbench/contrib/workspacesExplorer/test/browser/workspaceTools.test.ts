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
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { AddExistingWorkspaceTool, CreateWorkspaceTool, defaultWorkspaceCode, IWorkspaceToolServices, ListWorkspacesTool, resolveToolFolderPath } from '../../browser/tools/workspaceTools.js';
import { ICreateResourceOptions, ICreateWorkspaceResult, IExistingWorkspaceAddResult, IWorkspaceItem } from '../../common/workspacesExplorer.js';
import { describeExistingWorkspaceAdd, ExistingWorkspaceAddDecision } from '../../common/workspaceAddExisting.js';

const WS_MD = (code: string, title: string) => `# ${title}\n\n- **Workspace ID**: ${code}-0000\n- **Ticket ID**: ${code}-0000\n- **Ticket Type**: workspace\n- **Ticket Code**: ${code}\n`;

suite('AI workspace tools (CI-113)', () => {
	const disposables = new DisposableStore();
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;
	let listed: IWorkspaceItem[];
	let listOptions: { includeMissing?: boolean } | undefined;
	let created: ICreateResourceOptions[];
	let addCalls: string[];
	let addDecision: ExistingWorkspaceAddDecision;
	let services: IWorkspaceToolServices;

	const invoke = (tool: { invoke(i: IToolInvocation, c: never, p: never, t: CancellationToken): Promise<IToolResult> }, parameters: Record<string, unknown>) =>
		tool.invoke({ parameters } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
	const json = (r: IToolResult) => JSON.parse(String((r.content[0] as { value: string }).value));

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.createFolder(URI.file('/docs'));
		await fileService.createFolder(URI.file('/home/me'));
		await fileService.writeFile(URI.file('/listed/Old/.agents/ticket.md'), VSBuffer.fromString(WS_MD('OLD', 'Old')));
		await fileService.writeFile(URI.file('/elsewhere/Stock-Research/.agents/ticket.md'), VSBuffer.fromString(WS_MD('STOCK', 'Stock Research')));
		await fileService.writeFile(URI.file('/docs/afile.txt'), VSBuffer.fromString('x'));
		listed = [{ id: 'file:///listed/Old', name: 'Old', code: 'OLD', uri: URI.file('/listed/Old'), isSaved: true }];
		created = [];
		addCalls = [];
		addDecision = { kind: 'add', readded: false };
		services = {
			fileService,
			pathService: { userHome: (() => URI.file('/home/me')) as unknown as IWorkspaceToolServices['pathService']['userHome'] },
			workspacesExplorerService: {
				getActiveUserEmail: () => 'me@x.com',
				getWorkspaces: async (o?: { includeMissing?: boolean }) => { listOptions = o; return listed; },
				readWorkspaceCodeFromFiles: async (folder: URI) => {
					try {
						return /Ticket Code\*\*: (\w+)/.exec((await fileService.readFile(URI.joinPath(folder, '.agents', 'ticket.md'))).value.toString())?.[1];
					} catch {
						return undefined;
					}
				},
				createWorkspace: async (options: ICreateResourceOptions): Promise<ICreateWorkspaceResult> => {
					created.push(options);
					const uri = URI.joinPath(options.targetParentUri!, options.name.replace(/[^a-zA-Z0-9_-]/g, '-'));
					await fileService.writeFile(URI.joinPath(uri, '.agents', 'ticket.md'), VSBuffer.fromString(WS_MD(options.code!, options.name)));
					listed.push({ id: uri.toString(), name: options.name, code: options.code, uri, isSaved: true });
					return { alreadyExists: false, uri };
				},
				addExistingWorkspace: async (uri: URI): Promise<IExistingWorkspaceAddResult> => {
					addCalls.push(uri.path);
					const workspaceUri = addDecision.kind === 'add' ? uri : addDecision.kind === 'notWorkspace' ? undefined : URI.file(addDecision.workspace.path);
					return {
						decision: addDecision, folderUri: uri, workspaceUri, code: 'STOCK', title: 'Stock Research',
						message: describeExistingWorkspaceAdd(addDecision, 'Stock-Research'),
						suggestion: addDecision.kind === 'notWorkspace' ? { uri: URI.file('/elsewhere/Stock-Research'), name: 'Stock-Research', relation: 'child' } : undefined
					};
				}
			}
		};
	});

	test('helpers: folder paths and the default code', () => {
		assert.strictEqual(resolveToolFolderPath('/a/b', '/home/me')?.path, '/a/b');
		assert.strictEqual(resolveToolFolderPath('~/Documents', '/home/me')?.path, '/home/me/Documents');
		assert.strictEqual(resolveToolFolderPath('file:///a/b', '/home/me')?.path, '/a/b');
		assert.strictEqual(resolveToolFolderPath('relative', '/home/me'), undefined);
		assert.strictEqual(resolveToolFolderPath(3, '/home/me'), undefined);
		assert.strictEqual(defaultWorkspaceCode('Stock Research'), 'STOCK');
		assert.strictEqual(defaultWorkspaceCode('ab'), undefined);
	});

	test('tool data: ids, names, required parameters', () => {
		const list = new ListWorkspacesTool(services).getToolData();
		const create = new CreateWorkspaceTool(services).getToolData();
		const add = new AddExistingWorkspaceTool(services).getToolData();
		assert.deepStrictEqual([list.id, create.id, add.id], ['anyagent_list_workspaces', 'anyagent_create_workspace', 'anyagent_add_existing_workspace']);
		assert.deepStrictEqual([list.toolReferenceName, create.toolReferenceName, add.toolReferenceName], ['listWorkspaces', 'createWorkspace', 'addExistingWorkspace']);
		assert.deepStrictEqual(create.inputSchema?.required, ['name', 'parent_folder']);
		assert.deepStrictEqual(add.inputSchema?.required, ['folder_path']);
		assert.ok(/workspace_id/.test(create.modelDescription) && /anyagent_create_ticket/.test(create.modelDescription));
	});

	test('listWorkspaces returns name, code, workspace_id and path', async () => {
		listed.push({ id: 'x', name: 'Gone', code: 'gone', uri: URI.file('/gone'), isMissing: true, missingReason: 'deleted' });
		const r = json(await invoke(new ListWorkspacesTool(services), {}));
		assert.strictEqual(r.count, 2);
		assert.deepStrictEqual(r.workspaces[0], { name: 'Old', code: 'OLD', workspace_id: 'OLD-0000', path: '/listed/Old' });
		assert.deepStrictEqual(r.workspaces[1], { name: 'Gone', code: 'GONE', workspace_id: 'GONE-0000', path: '/gone', missing: true, missing_reason: 'deleted' });
		// CI-136: the tool asks the service for the workspaces whose folder is gone too
		assert.deepStrictEqual(listOptions, { includeMissing: true });
	});

	test('createWorkspace: creates with the dialog defaults and returns code + path', async () => {
		const res = await invoke(new CreateWorkspaceTool(services), { name: 'Stock Research', parent_folder: '/docs', description: 'Low-price stocks' });
		assert.strictEqual(res.toolResultError, undefined);
		const r = json(res);
		assert.strictEqual(r.status, 'created');
		assert.deepStrictEqual(r.workspace, { name: 'Stock Research', code: 'STOCK', workspace_id: 'STOCK-0000', path: '/docs/Stock-Research' });
		assert.strictEqual(created.length, 1);
		const o = created[0];
		assert.deepStrictEqual([o.name, o.title, o.code, o.workspaceId, o.type, o.priority, o.description, o.targetParentUri?.path], ['Stock Research', 'Stock Research', 'STOCK', 'STOCK-0000', 'workspace', 'Medium', 'Low-price stocks', '/docs']);
		// it is now listed, so the AI can find it (and create tickets in it by its workspace_id)
		assert.ok(json(await invoke(new ListWorkspacesTool(services), {})).workspaces.some((w: { workspace_id: string }) => w.workspace_id === 'STOCK-0000'));
	});

	test('createWorkspace: an explicit code is cleaned; a code of a listed workspace is refused before anything is written', async () => {
		const ok = json(await invoke(new CreateWorkspaceTool(services), { name: 'Notes', parent_folder: '~/', code: 'nt-1' }));
		assert.strictEqual(ok.workspace.code, 'NT1');
		const clash = await invoke(new CreateWorkspaceTool(services), { name: 'Other', parent_folder: '/docs', code: 'old' });
		assert.match(String(clash.toolResultError || ''), /code OLD is already used by the workspace 'Old'/);
		assert.strictEqual(created.length, 1);
	});

	test('createWorkspace: missing / relative / file parent and bad name are refused', async () => {
		const tool = new CreateWorkspaceTool(services);
		assert.match(String((await invoke(tool, { name: 'X Y Z', parent_folder: '/nope' })).toolResultError || ''), /does not exist/);
		assert.match(String((await invoke(tool, { name: 'X Y Z', parent_folder: 'docs' })).toolResultError || ''), /absolute folder path/);
		assert.match(String((await invoke(tool, { name: 'X Y Z', parent_folder: '/docs/afile.txt' })).toolResultError || ''), /is a file/);
		assert.match(String((await invoke(tool, { name: '  ', parent_folder: '/docs' })).toolResultError || ''), /'name' is required/);
		assert.match(String((await invoke(tool, { name: 'Abc', parent_folder: '/docs', code: '--' })).toolResultError || ''), /'code' must contain/);
		assert.strictEqual(created.length, 0);
	});

	test('addExistingWorkspace: ok returns the workspace; refusals return the UI-85 message as an error', async () => {
		const tool = new AddExistingWorkspaceTool(services);
		const ok = await invoke(tool, { folder_path: '/elsewhere/Stock-Research' });
		assert.strictEqual(ok.toolResultError, undefined);
		const r = json(ok);
		assert.deepStrictEqual([r.status, r.outcome], ['ok', 'added']);
		assert.deepStrictEqual(r.workspace, { name: 'Stock Research', code: 'STOCK', workspace_id: 'STOCK-0000', path: '/elsewhere/Stock-Research' });
		assert.match(r.message, /was added to the list\. Its files were not changed\./);

		addDecision = { kind: 'codeClash', workspace: { path: '/listed/Old', name: 'Old', code: 'STOCK' }, code: 'STOCK' };
		const clash = await invoke(tool, { folder_path: '/elsewhere/Stock-Research' });
		assert.match(String(clash.toolResultError || ''), /its code STOCK is already used by the workspace 'Old'/);
		assert.deepStrictEqual([json(clash).status, json(clash).outcome, json(clash).conflicts_with], ['error', 'codeClash', '/listed/Old']);

		addDecision = { kind: 'notWorkspace' };
		const plain = json(await invoke(tool, { folder_path: '/docs' }));
		assert.deepStrictEqual([plain.status, plain.outcome, plain.suggestion_path], ['error', 'notWorkspace', '/elsewhere/Stock-Research']);

		assert.match(String((await invoke(tool, { folder_path: '/nope' })).toolResultError || ''), /does not exist/);
		assert.match(String((await invoke(tool, { folder_path: 'rel' })).toolResultError || ''), /absolute path/);
		assert.deepStrictEqual(addCalls, ['/elsewhere/Stock-Research', '/elsewhere/Stock-Research', '/docs']);
	});
});
