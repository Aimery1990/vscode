/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { decodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { openPicture } from '../../browser/modelImage.js';
import { ICodingToolContext } from '../../common/codingTools.js';

/*
 * AI-35: an agent looks at a picture itself. Whether it may is decided like for reading a file; a command that only opens
 * it on the user's screen says so instead of asking the user.
 */
suite('AI-35 look at an image', () => {
	const s = ensureNoDisposablesAreLeakedInTestSuite();

	/** A picture: `color`, with a square of `mark` at the lower right. */
	function png(width: number, height: number, color = '#c00', mark = '#00c'): string {
		const canvas = mainWindow.document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, width, height);
		ctx.fillStyle = mark;
		ctx.fillRect(width / 2, height / 2, width / 2, height / 2);
		return canvas.toDataURL('image/png').split(',')[1];
	}
	/** Its size and the color in the middle of its first quarter. */
	async function seen(base64: string, type = 'image/png') {
		const img = mainWindow.document.createElement('img');
		await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('no picture')); img.src = `data:${type};base64,${base64}`; });
		const canvas = mainWindow.document.createElement('canvas');
		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext('2d')!;
		ctx.drawImage(img, 0, 0);
		return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(Math.floor(img.naturalWidth / 4), Math.floor(img.naturalHeight / 4), 1, 1).data].slice(0, 5);
	}

	async function setup() {
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const save = (path: string, content: VSBuffer | string) => files.writeFile(URI.file(path), typeof content === 'string' ? VSBuffer.fromString(content) : content);
		await save('/p/out/shot.png', decodeBase64(png(400, 200)));
		await save('/p/big.jpg', decodeBase64(png(4000, 1000)));
		await save('/p/icon.png', decodeBase64(png(8, 8)));
		await save('/p/Private/secret.png', decodeBase64(png(40, 40)));
		await save('/other/shot.png', decodeBase64(png(40, 40)));
		await save('/p/broken.png', VSBuffer.wrap(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])));
		await save('/p/logo.svg', '<svg></svg>');
		await save('/p/a.bin', VSBuffer.wrap(new Uint8Array([1, 0, 2, 0])));
		const ran: string[] = [];
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, s.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: s.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req.script); return { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const perms = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, perms);
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'x', protectedWaitMs: 0 };
		const run = async (tool: string, args: Record<string, unknown>, c = ctx) => { const r = await coding.run(tool, args, c, CancellationToken.None); return { ...r, data: JSON.parse(r.text) }; };
		return { run, look: (args: Record<string, unknown>, c = ctx) => run('anyagent_look_at_image', args, c), ctx, perms, ran };
	}

	test('the picture goes to the model beside a short text; a large one smaller, a tiny one and a part of one larger', async () => {
		const t = await setup();
		const r = await t.look({ path: 'out/shot.png' });
		assert.deepStrictEqual([r.isError, r.data.success, r.data.path, r.data.size, r.images?.map(i => [i.name, i.mimeType])], [false, true, 'out/shot.png', '400 x 200', [['out/shot.png', 'image/png']]]);
		assert.ok(!r.text.includes(r.images![0].base64), 'the text has no picture data');
		assert.ok(!isNaN(Date.parse(r.data.changed)), 'a new screenshot under the same name is a new result');
		assert.deepStrictEqual(await seen(r.images![0].base64), [400, 200, 204, 0, 0]);

		const big = await t.look({ path: 'big.jpg' });
		assert.deepStrictEqual(await seen(big.images![0].base64), [1568, 392, 204, 0, 0], 'its kind comes from its bytes');
		assert.match(big.data.note, /shown at 39 % of its size.*"area"/);
		assert.deepStrictEqual((await seen((await t.look({ path: 'icon.png' })).images![0].base64)).slice(0, 2), [32, 32]);

		const part = await t.look({ path: 'out/shot.png', area: { x: 200, y: 100, width: 100, height: 50 } });
		assert.deepStrictEqual([await seen(part.images![0].base64), part.images![0].name], [[400, 200, 0, 0, 204], 'out/shot.png (the part 100 x 50 at 200,100)']);
	});

	test('what is no picture that can be shown says what to do', async () => {
		const t = await setup();
		const said = async (args: Record<string, unknown>) => { const r = await t.look(args); assert.deepStrictEqual([r.isError, r.images], [true, undefined], String(args.path)); return r.data.error; };
		assert.match(await said({ path: 'none.png' }), /does not exist/);
		assert.match(await said({ path: 'out' }), /is a folder/);
		assert.match(await said({ path: 'broken.png' }), /is damaged/);
		assert.match(await said({ path: 'logo.svg' }), /It is text: read it with anyagent_read_file/);
		assert.match(await said({ path: 'a.bin' }), /Make a PNG of it/);
		assert.match(await said({ path: 'out/shot.png', area: { x: 900, y: 0, width: 5, height: 5 } }), /outside of the picture, which is 400 x 200/);
		assert.match((await t.run('anyagent_read_file', { path: 'out/shot.png' })).data.error, /It is a picture, not text\. To see it, call anyagent_look_at_image/);
		assert.match((await t.run('anyagent_read_file', { path: 'a.bin' })).data.error, /binary file/);
	});

	test('AI-36: what a test wrote in a file is shown instead of what is in it now, where the file itself could be read, and nowhere else', async () => {
		const t = await setup();
		assert.strictEqual(await t.perms.addEntry('/p/Private'), '');
		const facts = VSBuffer.fromString('{\n"run": 3\n}'), shot = decodeBase64(png(60, 40, '#0c0'));
		const text = (path: string, given?: VSBuffer, args = {}) => t.run('anyagent_read_file', { path, ...args }, { ...t.ctx, ...(given ? { given } : {}) });
		const look = (path: string, given?: VSBuffer) => t.look({ path }, { ...t.ctx, ...(given ? { given } : {}) });

		// a file that is not there any more, and one that is another one now
		assert.deepStrictEqual([(await text('out/facts.json', facts)).data.content, (await text('logo.svg', facts, { start_line: 2, end_line: 2 })).data.lines], ['1: {\n2: "run": 3\n3: }', '2-2 of 3']);
		assert.deepStrictEqual(await seen((await look('out/shot.png', shot)).images![0].base64), [60, 40, 0, 204, 0]);
		// nothing is left of it: the next call reads the file as it is
		assert.deepStrictEqual([(await text('out/facts.json')).isError, (await text('logo.svg')).data.content, await seen((await look('out/shot.png')).images![0].base64)], [true, '1: <svg></svg>', [400, 200, 204, 0, 0]]);
		// a protected location, another folder, no right to read: the same words as without it
		for (const [path, c] of [['Private/secret.png', t.ctx], ['Private/new.json', t.ctx], ['/other/shot.png', t.ctx], ['out/shot.png', { ...t.ctx, permissions: [] }]] as const) {
			for (const tool of ['anyagent_read_file', 'anyagent_look_at_image']) {
				const [without, with_] = [await t.run(tool, { path }, c), await t.run(tool, { path }, { ...c, given: tool === 'anyagent_read_file' ? facts : shot })];
				assert.deepStrictEqual([with_.isError, with_.images, with_.text, with_.ask], [true, undefined, without.text, without.ask], path);
			}
		}
	});

	test('it may see exactly what it may read', async () => {
		const t = await setup();
		assert.strictEqual(await t.perms.addEntry('/p/Private'), '');
		for (const [path, c] of [['/other/shot.png', t.ctx], ['../other/shot.png', t.ctx], ['Private/secret.png', t.ctx], ['out/shot.png', { ...t.ctx, permissions: [] }]] as const) {
			const look = await t.look({ path }, c);
			const read = await t.run('anyagent_read_file', { path }, c);
			assert.deepStrictEqual([look.isError, look.images, look.ask, look.data.error], [true, undefined, read.ask, String(read.data.error).replace('anyagent_read_file', 'anyagent_look_at_image')], path);
		}
		const allowed = await t.look({ path: '/other/shot.png' }, { ...t.ctx, allowedFolders: ['/p', '/other'] });
		assert.deepStrictEqual([allowed.isError, allowed.images?.length], [false, 1]);
	});

	test('a command that opens a picture: said at once, nobody is asked; the same command once more goes the way of every command', async function () {
		if (isWindows) {
			this.skip();
		}
		const t = await setup();
		const c: ICodingToolContext = { ...t.ctx, permissions: ['files.read', 'commands.run'], commandRunId: 'run1' };
		const first = await t.run('anyagent_run_command', { command: 'open out/shot.png' }, c);
		assert.deepStrictEqual([first.isError, first.ask, first.notRun, t.ran], [true, undefined, { by: 'rule' }, []]);
		assert.match(first.data.error, /shows out\/shot\.png on the user's screen, not to you\. .*anyagent_look_at_image/);
		const second = await t.run('anyagent_run_command', { command: 'open out/shot.png' }, c);
		assert.deepStrictEqual([second.isError, t.ran], [false, ['open out/shot.png']], 'from here on the rules of every command: this agent may run commands');
		const other = await t.run('anyagent_run_command', { command: 'open -a Preview out/shot.png' }, c);
		assert.deepStrictEqual([other.ask, other.notRun], [undefined, { by: 'rule' }]);
		// a command that shows nothing is not touched by this
		await t.run('anyagent_run_command', { command: 'ls out' }, c);
		assert.strictEqual(t.ran.length, 2);
		// an agent that has to ask for commands: the user is asked the second time, not the first
		const asks: ICodingToolContext = { ...c, permissions: ['files.read'], commandRunId: 'run2' };
		const asked = [await t.run('anyagent_run_command', { command: 'open out/shot.png' }, asks), await t.run('anyagent_run_command', { command: 'open out/shot.png' }, asks)];
		assert.deepStrictEqual([asked.map(r => r.ask?.kind), t.ran.length], [[undefined, 'change'], 2]);
	});

	test('a picture of the user is sent as before: only a large one or another kind is drawn anew', async () => {
		const small = png(20, 10);
		const same = (await openPicture('a.png', 'image/png', small)).forModel({ maxSide: 1568, maxBase64: 5_000_000 });
		assert.deepStrictEqual([same?.image.base64 === small, same?.width, same?.height], [true, 20, 10]);
		const none = await openPicture('a.png', 'image/png', 'AAAA');
		assert.deepStrictEqual([none.width, none.forModel({ maxSide: 1568, maxBase64: 10 })?.image.base64, none.forModel({ maxSide: 1568, maxBase64: 1 })], [0, 'AAAA', undefined]);
	});
});
