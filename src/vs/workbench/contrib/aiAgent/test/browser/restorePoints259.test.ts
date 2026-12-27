/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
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
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { effectiveAiAgentConfig, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { IAiAgentProgress, pickAiAgentProgress } from '../../common/aiAgentProgress.js';
import { IAiAgentRunInProgress } from '../../common/aiAgentRunInProgress.js';
import { buildPlanRequest, IntentTracker, parseIntentPlan } from '../../common/intentPlan.js';
import { pictureTypeOf } from '../../common/pictures.js';
import { contentsAt, dropPoint, holdsSecret, IRestoreIndex, newRestoreIndex, NOT_KEPT, parseRestoreIndex, RESTORE_LIMITS, RESTORE_POINTS_TOOL, RESTORE_POINTS_TOOL_DEF } from '../../common/restorePoints.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { renderIntentTimeline } from '../../browser/intentTimelineView.js';
import { cleanRestorePoints, IRestoreHost, RestorePointRun } from '../../browser/restorePointRun.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-259 (ANYAG-1040): an AI Agent run keeps restore points of the files it changes, and can go back. Somebody else's
 * change is never overwritten, going back can be undone, git is only read, and a failed write never stops the run.
 */
suite('CI-259 restore points of the files a run changed', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const ROOT = URI.file('/home/u/appdata/User/anyagent/restorePoints');

	teardown(() => resetCurrentAnyAgentAccountForTests());

	/** Fails writes below ROOT while on. */
	class Disk extends InMemoryFileSystemProvider {
		full = false;
		override async writeFile(...args: Parameters<InMemoryFileSystemProvider['writeFile']>): Promise<void> {
			if (this.full && args[0].path.startsWith(ROOT.path)) {
				throw new Error('ENOSPC: no space left on device');
			}
			return super.writeFile(...args);
		}
	}

	function disk() {
		const files = store.add(new FileService(new NullLogService()));
		const provider = store.add(new Disk());
		// (a program writes without the window: it knows nothing of it)
		const ofPrograms = store.add(new FileService(new NullLogService()));
		[files, ofPrograms].forEach(f => store.add(f.registerProvider(Schemas.file, provider)));
		const write = (path: string, text: string | VSBuffer, on = files) => on.writeFile(URI.file(path), typeof text === 'string' ? VSBuffer.fromString(text) : text);
		const read = async (path: string) => await files.exists(URI.file(path)) ? (await files.readFile(URI.file(path))).value.toString() : undefined;
		const kept = async (id: string) => ((await files.resolve(URI.joinPath(ROOT, id, 'contents')).catch(() => undefined))?.children ?? []).map(c => c.name);
		return { files, ofPrograms, provider, write, read, kept };
	}
	type D = ReturnType<typeof disk>;

	const host = (d: D, o: Partial<IRestoreHost> = {}): IRestoreHost => ({ files: d.files, root: ROOT, isProtected: async p => p.startsWith('/proj/vault'), shown: p => p.replace('/proj/', ''), notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true, ...o });
	/** One call of the run that writes files (undefined: deletes), the way a file tool does it, and a picture the way a command does. */
	async function change(d: D, run: RestorePointRun, texts: Record<string, string | VSBuffer | undefined>) {
		const call = run.begin();
		const list = [];
		for (const [path, text] of Object.entries(texts)) {
			const before = await d.files.exists(URI.file(path)) ? (await d.files.readFile(URI.file(path))).value : undefined;
			call.hold(path, before?.buffer);
			if (!(text instanceof VSBuffer) || !pictureTypeOf(text.buffer)) {
				await call.aboutToChange(path);
			}
			if (text === undefined) {
				await d.files.del(URI.file(path));
			} else {
				await d.write(path, text);
			}
			list.push({ path, before: before?.toString(), after: text?.toString() });
		}
		await call.after(list);
	}
	const use = async (run: RestorePointRun, args: Record<string, unknown>) => {
		const r = await run.begin().runTool(args, async path => ({ real: path.startsWith('/') ? path : `/proj/${path}` }));
		assert.ok(r.data);
		return r as { data: Record<string, unknown>; error?: string; wentBack?: string; files?: readonly { path: string }[] };
	};
	const indexOf = async (d: D, id: string): Promise<IRestoreIndex> => parseRestoreIndex((await d.read(`${ROOT.path}/${id}/index.json`))!)!;

	test('points: before the first change and after each finished item; list, compare, go back, and undo going back', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0\n');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		assert.strictEqual(await run.keep('item 1 (Read)'), undefined);
		assert.strictEqual((await use(run, { action: 'list' })).data.note, 'You changed no file yet.');
		assert.ok(!await d.files.exists(ROOT), 'nothing is stored for a run that changed nothing');

		await change(d, run, { '/proj/a.ts': 'a1\n', '/proj/new.ts': 'n1\n' });
		assert.deepStrictEqual(await run.keep('item 1 (Page)'), { line: '2, after item 1 (Page): a.ts, new.ts', note: 'Restore point 2 kept (after item 1 (Page)).' });
		assert.strictEqual(await run.keep('item 2 (Notes)'), undefined, 'no point without a change');
		await change(d, run, { '/proj/a.ts': 'broken\n' });
		assert.deepStrictEqual((await use(run, { action: 'list' })).data, {
			success: true, points: ['1: before your first change', '2: after item 1 (Page) (a.ts, new.ts)'], files_you_changed: ['a.ts', 'new.ts']
		});
		assert.deepStrictEqual((await use(run, { action: 'compare', point: 2 })).data, { success: true, since: 'point 2, after item 1 (Page)', changes: 'a.ts: changed since (+1 -1)' });
		assert.match(String((await use(run, { action: 'compare', point: 1, path: 'a.ts' })).data.changes), /-a0[\s\S]*\+broken/);

		const back = await use(run, { action: 'restore', point: 1 });
		assert.deepStrictEqual(back.data, { success: true, put_back: ['a.ts', 'new.ts (removed: it did not exist)'], undo: 'restore point 3' });
		assert.strictEqual(back.wentBack, '1, before your first change: a.ts, new.ts (undo: point 3)');
		assert.deepStrictEqual([await d.read('/proj/a.ts'), await d.read('/proj/new.ts')], ['a0\n', undefined]);
		// undone
		assert.deepStrictEqual((await use(run, { action: 'restore', point: 3 })).data.put_back, ['a.ts', 'new.ts']);
		assert.deepStrictEqual([await d.read('/proj/a.ts'), await d.read('/proj/new.ts')], ['broken\n', 'n1\n']);
		// one file only
		await use(run, { action: 'restore', point: 2, path: 'a.ts' });
		assert.deepStrictEqual([await d.read('/proj/a.ts'), await d.read('/proj/new.ts')], ['a1\n', 'n1\n']);
		assert.match(String((await use(run, { action: 'restore', point: 2 })).data.note), /already as at point 2/);
	});

	test('many points that tests kept for the user: the list has the newest ones, and still the points of the work', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		const job = run.forJob(() => { });
		await change(d, run, { '/proj/a.ts': 'a1' });
		await run.keep('item 1 (Page)');
		for (let i = 1; i <= RESTORE_LIMITS.listed + 5; i++) {
			await change(d, run, { '/proj/a.ts': `by the test ${i}` });
			await job.release((await job.keep('after the test', true))!, `after the test ${i}`, ['/proj/a.ts']);
		}
		await change(d, run, { '/proj/a.ts': 'a2' });
		await run.keep('item 2 (Notes)');
		const points = (await use(run, { action: 'list' })).data.points as string[];
		const last = RESTORE_LIMITS.listed + 5;
		assert.deepStrictEqual(points.map(p => p.replace(/^\d+: | \(a\.ts\)$/g, '')), ['before your first change', 'after item 1 (Page)', ...[4, 3, 2, 1, 0].map(n => `after the test ${last - n}`), 'after item 2 (Notes)']);
		assert.deepStrictEqual(points.map(p => parseInt(p)), points.map(p => parseInt(p)).sort((a, b) => a - b));
		// many points of the work: the newest ones, and no more than the limit
		for (let i = 3; i <= RESTORE_LIMITS.listed + 5; i++) {
			await change(d, run, { '/proj/a.ts': `a${i}` });
			await run.keep(`item ${i}`);
		}
		const many = (await use(run, { action: 'list' })).data.points as string[];
		assert.deepStrictEqual([many.length, many[0], many.filter(p => p.includes('the test')).length, many.at(-1)!.includes(`item ${RESTORE_LIMITS.listed + 5}`)], [RESTORE_LIMITS.listed, '1: before your first change', RESTORE_LIMITS.listedSaved, true]);
	});

	test('a file somebody else changed since is not overwritten; the others are put back; a later build on it is said', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0');
		await d.write('/proj/b.ts', 'b0');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		await change(d, run, { '/proj/a.ts': 'a1', '/proj/b.ts': 'b1' });
		await d.write('/proj/a.ts', 'by the user');
		const r = await use(run, { action: 'restore', point: 1 });
		assert.deepStrictEqual(r.data.put_back, ['b.ts']);
		assert.match(String(r.data.not_put_back), /a\.ts: somebody else changed it after your last change, so it was not overwritten/);
		assert.deepStrictEqual([await d.read('/proj/a.ts'), await d.read('/proj/b.ts')], ['by the user', 'b0']);
		const only = await use(run, { action: 'restore', point: 1, path: 'a.ts' });
		assert.ok(only.error?.startsWith('Nothing was put back. a.ts: somebody else changed it'));
		assert.strictEqual(await d.read('/proj/a.ts'), 'by the user');
		// deleted by somebody else: not brought back either
		await d.files.del(URI.file('/proj/b.ts'));
		assert.ok((await use(run, { action: 'restore', point: 2, path: 'b.ts' })).error);
		// the run edits on top of the user's text: going back takes both away, said, and kept
		await change(d, run, { '/proj/a.ts': 'by the user + run' });
		const both = await use(run, { action: 'restore', point: 1, path: 'a.ts' });
		assert.match(String(both.data.note), /Changes somebody else made to a\.ts after point 1 are gone from the file too; they are in point \d/);
		assert.strictEqual(await d.read('/proj/a.ts'), 'a0');
	});

	test('the timeline names a file outside the first folder by the end of its path; the agent gets the full one', async () => {
		const d = disk();
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		await change(d, run, { '/other/place/far/away/x.ts': 'x' });
		assert.strictEqual((await run.keep('item 1 (X)'))!.line, '2, after item 1 (X): .../away/x.ts');
		assert.deepStrictEqual((await use(run, { action: 'list' })).data.files_you_changed, ['/other/place/far/away/x.ts']);
	});

	test('files the run did not change, wrong points and wrong actions get a clear answer', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0');
		await d.write('/proj/other.ts', 'o');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		assert.ok((await use(run, { action: 'restore', point: 1 })).error?.includes('changed no file'));
		await change(d, run, { '/proj/a.ts': 'a1' });
		assert.ok((await use(run, { action: 'restore', point: 1, path: 'other.ts' })).error?.includes('not a file AnyAgent saw this run change'));
		assert.ok((await use(run, { action: 'restore', point: 9 })).error?.includes('There is no restore point 9'));
		assert.ok((await use(run, { action: 'restore' })).error?.includes('point is missing'));
		assert.ok((await use(run, { action: 'reset' })).error?.includes('list, compare or restore'));
		assert.strictEqual(await d.read('/proj/other.ts'), 'o');
	});

	test('protected files, secret files and texts with a key are never copied; binary and huge files are left out and named', async () => {
		const d = disk();
		const key = `AKIA${'ABCDEFGHIJKLMNOP'}`;
		const bin = VSBuffer.wrap(new Uint8Array([1, 0, 2, 0, 3]));
		await d.write('/proj/vault/x.ts', 'VAULT0');
		await d.write('/proj/.env', 'ENV0=1');
		await d.write('/proj/conf.ts', `const k = '${key}'`);
		await d.write('/proj/pic.dat', bin);
		await d.write('/proj/huge.txt', 'h'.repeat(RESTORE_LIMITS.fileBytes + 1));
		await d.write('/proj/ok.ts', 'ok0');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		await change(d, run, { '/proj/vault/x.ts': 'VAULT1', '/proj/.env': 'ENV1=1', '/proj/conf.ts': 'const k = 1', '/proj/pic.dat': VSBuffer.wrap(new Uint8Array([9, 0, 9, 0])), '/proj/huge.txt': 'small', '/proj/ok.ts': 'ok1' });
		await run.keep('item 1 (All)');
		const id = run.id;
		const all = await Promise.all((await d.kept(id)).map(h => d.read(`${ROOT.path}/${id}/contents/${h}`)));
		assert.deepStrictEqual(all.sort(), ['const k = 1', 'ok0', 'ok1', 'small']);
		assert.ok(!(await d.read(`${ROOT.path}/${id}/index.json`))!.includes(key));
		const named = (await use(run, { action: 'list' })).data.some_contents_not_kept as string[];
		assert.deepStrictEqual(named, ['vault/x.ts (protected, or may hold secrets)', '.env (protected, or may hold secrets)', 'conf.ts (may hold secrets)', 'pic.dat (binary)', 'huge.txt (larger than 2 MB)']);
		const r = await use(run, { action: 'restore', point: 1 });
		assert.deepStrictEqual(r.data.put_back, ['ok.ts']);
		assert.deepStrictEqual([await d.read('/proj/conf.ts'), await d.read('/proj/huge.txt'), await d.read('/proj/.env')], ['const k = 1', 'small', 'ENV1=1']);
		assert.ok(holdsSecret('-----BEGIN RSA PRIVATE KEY-----') && !holdsSecret('const task = "sk-button-primary-large-one"'));
	});

	test('limits: 100 points and 500 files; a dropped point gives its contents to the next; copies no point needs are deleted', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'v0');
		await d.write('/proj/once.ts', 'o0');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		await change(d, run, { '/proj/once.ts': 'o1' });
		for (let i = 1; i <= RESTORE_LIMITS.points + 10; i++) {
			await change(d, run, { '/proj/a.ts': `v${i}` });
			await run.keep(`item ${i} (I)`);
		}
		const index = await indexOf(d, run.id);
		assert.strictEqual(index.points.length, RESTORE_LIMITS.points);
		assert.deepStrictEqual([index.points[0].n, index.points[1].n, index.points.at(-1)!.n], [1, 13, RESTORE_LIMITS.points + 11]);
		assert.strictEqual((await d.kept(run.id)).length, Object.keys(index.sizes).length);
		assert.strictEqual(contentsAt(index, 13).get('/proj/once.ts'), contentsAt(index, RESTORE_LIMITS.points + 11).get('/proj/once.ts'), 'what only a dropped point said is still known');
		await use(run, { action: 'restore', point: 13 });
		assert.deepStrictEqual([await d.read('/proj/a.ts'), await d.read('/proj/once.ts')], ['v12', 'o1']);
		await use(run, { action: 'restore', point: 1 });
		assert.deepStrictEqual([await d.read('/proj/a.ts'), await d.read('/proj/once.ts')], ['v0', 'o0']);

		const many = await RestorePointRun.open(host(d), 'card2', undefined);
		await change(d, many, Object.fromEntries(Array.from({ length: RESTORE_LIMITS.files + 1 }, (_, i) => [`/proj/m/${i}.ts`, 'x'])));
		assert.strictEqual(many.paths.length, RESTORE_LIMITS.files);
		assert.match(String((await use(many, { action: 'list' })).data.too_many_files), /not: m\/500\.ts/);
	});

	test('limits: the copies of a run stay under 50 MB: older points go first, never point 1', async function () {
		this.timeout(20000);
		const d = disk();
		const big = (n: number) => `${n}\n`.padEnd(RESTORE_LIMITS.fileBytes - 10, 'z');
		await d.write('/proj/a.ts', 'start');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		for (let i = 1; i <= 28; i++) {
			await change(d, run, { '/proj/a.ts': big(i) });
			await run.keep(`item ${i} (I)`);
		}
		const index = await indexOf(d, run.id);
		assert.ok(Object.values(index.sizes).reduce((a, b) => a + b, 0) <= RESTORE_LIMITS.runBytes);
		assert.ok(index.points.length < 28 && index.points[0].n === 1 && index.points.at(-1)!.n === 29);
		assert.strictEqual((await d.kept(run.id)).length, Object.keys(index.sizes).length);
		await use(run, { action: 'restore', point: 1 });
		assert.strictEqual(await d.read('/proj/a.ts'), 'start');
	});

	/** The beginning of a real picture, then anything. */
	const picture = (rest: string, size = 0) => VSBuffer.concat([VSBuffer.wrap(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0])), VSBuffer.fromString(rest.padEnd(size, 'p'))]);

	test('AI-36: a picture is kept and goes back as it was; it is named, and never shown as text', async () => {
		const d = disk();
		const bytes = async (path: string) => (await d.files.readFile(URI.file(path))).value;
		await d.write('/proj/hero.png', picture('one'));
		await d.write('/proj/logo.jpg', VSBuffer.wrap(new Uint8Array([0xFF, 0xD8, 0xFF, 0, 7])));
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		await change(d, run, { '/proj/hero.png': picture('two'), '/proj/logo.jpg': undefined, '/proj/new.png': picture('three') });
		await run.keep('item 1 (All)');
		assert.strictEqual((await use(run, { action: 'list' })).data.some_contents_not_kept, undefined);
		const { changes } = (await use(run, { action: 'compare', point: 1 })).data;
		assert.deepStrictEqual(String(changes).split('\n').sort(), ['hero.png: changed since (a picture)', 'logo.jpg: deleted since (a picture)', 'new.png: created since (a picture)']);
		const r = await use(run, { action: 'restore', point: 1, path: '*' });
		// (AI-43: a new one of which nobody knows the author is only taken away by its name)
		assert.deepStrictEqual([[...r.data.put_back as string[]].sort(), r.data.not_put_back, await d.read('/proj/new.png') !== undefined], [['hero.png', 'logo.jpg'], ['new.png: changed while a command ran that does not name it. Perhaps somebody else wrote that, so it is left as it is. When you know that your command wrote it, restore it by its path'], true]);
		assert.deepStrictEqual((await use(run, { action: 'restore', point: 1, path: 'new.png' })).data.put_back, ['new.png (removed: it did not exist)']);
		assert.deepStrictEqual([(await bytes('/proj/hero.png')).equals(picture('one')), [...(await bytes('/proj/logo.jpg')).buffer], await d.read('/proj/new.png')], [true, [0xFF, 0xD8, 0xFF, 0, 7], undefined]);
		// (nothing of it is given to a model or a list of changes as text)
		assert.ok(!JSON.stringify(r).includes('PNG'), JSON.stringify(r).slice(0, 600));
	});

	test('AI-36: the pictures of a run stay under 60 MB by themselves: the oldest ones go, never one of the newest point, and no copy of a text', async function () {
		this.timeout(20000);
		const d = disk();
		await d.write('/proj/a.ts', 'v0');
		await d.write('/proj/shot.png', picture('0', 1.9 * 1024 * 1024));
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		for (let i = 1; i <= 40; i++) {
			await change(d, run, { '/proj/shot.png': picture(`${i}`, 1.9 * 1024 * 1024), '/proj/a.ts': `v${i}` });
			await run.keep(`item ${i} (I)`);
		}
		const index = await indexOf(d, run.id);
		const texts = index.points.map(p => contentsAt(index, p.n).get('/proj/a.ts'));
		assert.deepStrictEqual([index.points.length, texts.includes(NOT_KEPT), index.pictures!.length], [41, false, 31]);
		assert.ok(index.pictures!.reduce((n, h) => n + index.sizes[h], 0) <= RESTORE_LIMITS.pictureBytes);
		assert.strictEqual((await d.kept(run.id)).length, Object.keys(index.sizes).length);
		// the text goes back from every point, the picture only from the newer ones
		const early = await use(run, { action: 'restore', point: 3 });
		assert.deepStrictEqual([await d.read('/proj/a.ts'), early.data.put_back], ['v2', ['a.ts']]);
		await use(run, { action: 'restore', point: 40, path: '*' });
		assert.deepStrictEqual([await d.read('/proj/a.ts'), (await d.read('/proj/shot.png'))!.includes('39p')], ['v39', true]);
	});

	test('AI-36: new pictures only tests made go before a picture that was there, and pictures do not push out the text a note names', async function () {
		this.timeout(20000);
		const d = disk();
		const size = 1.9 * 1024 * 1024;
		await d.write('/proj/logo.png', picture('yesterday'));
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		const job = run.forJob(() => { });
		const keep = async (files: Record<string, string | VSBuffer>, title: string) => {
			await change(d, run, files);
			const point = (await job.keep(title, true))!;
			await job.release(point, title, Object.keys(files));
			return point;
		};
		for (let i = 1; i <= RESTORE_LIMITS.points - 6; i++) {
			await change(d, run, { '/proj/a.ts': `v${i}` });
			await run.keep(`item ${i} (I)`);
		}
		const mine = await keep({ '/proj/logo.png': picture('of the user'), '/proj/notes.txt': 'of the user' }, 'after the test C1');
		for (let i = 1; i <= 8; i++) {
			const shots = (of: number) => [1, 2, 3, 4, 5, 6].map(n => `/proj/results/${of}-${n}.png`);
			await keep(Object.fromEntries(shots(i).map(p => [p, picture(p, size)])), `after the test ${i}`);
			await change(d, run, Object.fromEntries(shots(i).map(p => [p, undefined])));
		}
		const index = await indexOf(d, run.id);
		assert.deepStrictEqual([(await job.contentOf(mine, '/proj/logo.png'))?.equals(picture('of the user')), (await job.contentOf(mine, '/proj/notes.txt'))?.toString()], [true, 'of the user']);
		const first = await job.contentOf(mine.replace(/\/.*$/, '/1'), '/proj/logo.png');
		assert.deepStrictEqual([first?.equals(picture('yesterday')), index.points.length, index.pictures!.length], [true, RESTORE_LIMITS.points, 2 + 31]);
	});

	test('AI-36: what a file was at a point, as it was on the disk; a file that is protected now stays out', async () => {
		const d = disk();
		await d.write('/proj/shot.png', picture('one'));
		await d.write('/proj/big.bin', VSBuffer.wrap(new Uint8Array([1, 0, 2, 0])));
		let isSecret = false;
		const run = await RestorePointRun.open(host(d, { isProtected: async p => isSecret && p.endsWith('.txt') }), 'card', undefined);
		await change(d, run, { '/proj/shot.png': picture('two'), '/proj/a.txt': 'text', '/proj/big.bin': 'now a text' });
		const job = run.forJob(() => { });
		const point = (await job.keep('item 1'))!;
		await change(d, run, { '/proj/shot.png': undefined, '/proj/a.txt': 'later' });
		const of = async (path: string, at = point) => (await job.contentOf(at, path))?.toString();
		const first = point.replace(/\/.*$/, '/1');
		assert.deepStrictEqual([await of('/proj/shot.png') === picture('two').toString(), await of('/proj/shot.png', first) === picture('one').toString(), await of('/proj/a.txt'), await of('/proj/a.txt', first), await of('/proj/big.bin', first), await of('/proj/none.txt'), await of('/proj/a.txt', 'gone/7')],
			[true, true, 'text', undefined, undefined, undefined, undefined]);
		isSecret = true;
		assert.strictEqual(await of('/proj/a.txt'), undefined);
	});

	test('AI-36: the pictures of all runs stay under 200 MB by themselves: those of the runs used longest ago go, their texts stay', async () => {
		const d = disk();
		const day = 24 * 60 * 60 * 1000, mb = 1024 * 1024;
		const now = Date.now();
		const add = async (id: string, days: number, pictures: number) => {
			const index = newRestoreIndex(id, 'k', new Date(now - days * day).toISOString());
			const file = (hash: string) => ({ last: hash });
			Object.assign(index, { sizes: { text: 40 * mb, shot: pictures * mb }, pictures: ['shot'], files: { '/proj/a.ts': file('text'), '/proj/shot.png': file('shot') } });
			index.points[0].files = { '/proj/a.ts': 'text', '/proj/shot.png': 'shot' };
			await d.write(`${ROOT.path}/${id}/index.json`, JSON.stringify(index));
			await d.write(`${ROOT.path}/${id}/contents/text`, 'x');
			await d.write(`${ROOT.path}/${id}/contents/shot`, 'x');
		};
		await add('six', 6, 60);
		await add('five', 5, 60);
		await add('four', 4, 60);
		await add('today', 0.5, 90);
		await cleanRestorePoints(d.files, ROOT, 'mine', now);
		assert.deepStrictEqual([await d.kept('six'), await d.kept('five'), (await d.kept('four')).sort(), (await d.kept('today')).sort()], [['text'], ['text'], ['shot', 'text'], ['shot', 'text']]);
		const index = await indexOf(d, 'six');
		assert.deepStrictEqual([Object.keys(index.sizes), index.pictures ?? [], index.points[0].files, Date.parse(index.usedAt) < now - 5 * day], [['text'], [], { '/proj/a.ts': 'text', '/proj/shot.png': NOT_KEPT }, true]);
	});

	test('old runs are cleaned: unused for 14 days, then the oldest while all are over 300 MB; never this run or one of today', async () => {
		const d = disk();
		const day = 24 * 60 * 60 * 1000;
		const now = Date.now();
		const add = async (id: string, days: number, mb: number) => {
			const index = { ...newRestoreIndex(id, 'k', new Date(now - days * day).toISOString()), sizes: { x: mb * 1024 * 1024 } };
			await d.write(`${ROOT.path}/${id}/index.json`, JSON.stringify(index));
		};
		await add('old', 15, 1);
		await add('mine', 20, 1);
		await add('five', 5, 200);
		await add('three', 3, 90);
		await add('today', 0.5, 290);
		await d.write(`${ROOT.path}/starting/contents/abc`, 'x');
		await cleanRestorePoints(d.files, ROOT, 'mine', now);
		assert.deepStrictEqual((await d.files.resolve(ROOT)).children!.map(c => c.name).sort(), ['mine', 'starting', 'today']);
	});

	test('Continue and a restart: the points are found by the id; a moved or copied ticket gets its own copy; gone or damaged: new ones', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0');
		const first = await RestorePointRun.open(host(d), 'card', undefined);
		await change(d, first, { '/proj/a.ts': 'a1' });
		await first.keep('item 1 (Page)');
		await change(d, first, { '/proj/a.ts': 'a2' });
		// (nothing is closed or said: the app may just be gone)
		const again = await RestorePointRun.open(host(d), 'card', first.id);
		assert.strictEqual(again.id, first.id);
		const copy = await RestorePointRun.open(host(d), 'other card', first.id);
		assert.notStrictEqual(copy.id, first.id);
		assert.deepStrictEqual((await use(again, { action: 'restore', point: 2 })).data.put_back, ['a.ts']);
		assert.strictEqual(await d.read('/proj/a.ts'), 'a1');
		assert.strictEqual((await indexOf(d, copy.id)).points.length, 2, 'the copy is its own');
		assert.deepStrictEqual((await d.kept(copy.id)).length, 2);
		assert.strictEqual((await RestorePointRun.open(host(d), 'card', 'aaaaaaaa-gone')).paths.length, 0);
		assert.strictEqual((await RestorePointRun.open(host(d), 'card', '../../etc')).paths.length, 0);
		await d.write(`${ROOT.path}/damaged1/index.json`, '{"v":1');
		assert.strictEqual((await RestorePointRun.open(host(d), 'card', 'damaged1')).paths.length, 0);
	});

	test('the app is gone in the middle of a file call: what the file was before is already on disk', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		const cut = run.begin();
		cut.hold('/proj/a.ts', VSBuffer.fromString('a0').buffer);
		await cut.aboutToChange('/proj/a.ts');
		assert.strictEqual(await d.read('/proj/a.ts'), 'a0');
		const index = await indexOf(d, run.id);
		assert.strictEqual(await d.read(`${ROOT.path}/${run.id}/contents/${index.points[0].files['/proj/a.ts']}`), 'a0');
	});

	test('a full disk never stops the run: said once, and going back changes nothing when the state now cannot be kept', async () => {
		const d = disk();
		await d.write('/proj/a.ts', 'a0');
		const run = await RestorePointRun.open(host(d), 'card', undefined);
		d.provider.full = true;
		await change(d, run, { '/proj/a.ts': 'a1' });
		assert.strictEqual(await d.read('/proj/a.ts'), 'a1');
		assert.match(run.takeProblem()!, /the run goes on without them\.\n\nOriginal error: .*ENOSPC/);
		await run.keep('item 1 (Page)');
		assert.strictEqual(run.takeProblem(), undefined);

		const d2 = disk();
		await d2.write('/proj/a.ts', 'a0');
		const second = await RestorePointRun.open(host(d2), 'card', undefined);
		await change(d2, second, { '/proj/a.ts': 'a1' });
		d2.provider.full = true;
		assert.match((await use(second, { action: 'restore', point: 1 })).error!, /Nothing was put back/);
		assert.strictEqual(await d2.read('/proj/a.ts'), 'a1');
	});

	test('a point taken out of the record: the next one knows what only it said; never the first or the newest', () => {
		const index = newRestoreIndex('i', 'k', 't');
		index.points.push({ n: 2, kind: 'item', title: 'a', at: 't', files: { a: '1', b: '1' } }, { n: 3, kind: 'item', title: 'b', at: 't', files: { a: '2' } });
		assert.deepStrictEqual([dropPoint(index, 1), dropPoint(index, 3), dropPoint(index, 2)], [false, false, true]);
		assert.deepStrictEqual(index.points[1].files, { a: '2', b: '1' });
	});

	// ----- with the real file and command tools -----

	const TREE = '/proj';
	/** git, for one repository at /proj: `run` is what a command with "change.js" does (`everyCommand`: any), `state` is what `git status` lists, `head` the texts of HEAD, `attributes` those of every file, `sizes` what the index says, `unlisted` what git ignores (a folder ends with "/"). */
	interface IFakeGit { everyCommand?: true; ignored?: readonly string[]; unlisted?: readonly string[]; attributes?: Record<string, string>; sizes?: Record<string, number>; /** So many files are ignored that nobody waits for the list. */ slow?: true; state: { rel: string; isNew?: boolean; line?: string }[]; head: Record<string, string>; run: (script: string) => Promise<void>; asked: (readonly string[])[]; scripts: string[] }

	async function setup(d: D) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const git: IFakeGit = { state: [], head: {}, run: async () => { }, asked: [], scripts: [] };
		const oid = 'a'.repeat(40);
		const inst = store.add(new TestInstantiationService());
		const identity = store.add(new Emitter<IAnyAgentIdentityChange>());
		inst.stub(IFileService, d.files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		const done = (stdout: string, exitCode = 0): IGitExecResult => ({ exitCode, stdout, stderr: '', durationMs: 1, timedOut: false });
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest) => { git.scripts.push(req.script); if (git.everyCommand || req.script.includes('change.js')) { await git.run(req.script); } return done('ok\n'); },
			exec: async (_id: string, args: readonly string[]) => {
				git.asked.push(args);
				const line = args.join(' ');
				if (line.includes('rev-parse')) {
					return done(args.includes('--git-path') ? '.git/index\n.git/info/exclude\n' : `${TREE}\n`);
				}
				if (line.includes('status')) {
					const z = '0'.repeat(40);
					return done([`# branch.oid ${oid}`, '# branch.head main', ...git.state.map(f => f.line ? `${f.line.replaceAll('OID', z)}` : f.isNew ? `? ${f.rel}` : `1 .M N... 100644 100644 100644 ${z} ${z} ${f.rel}`)].join('\0') + '\0');
				}
				if (args.includes('check-ignore')) {
					const names = args.filter(a => git.ignored?.some(f => a === `./${f}`));
					return done(names.map(f => `${f}\n`).join(''), names.length ? 0 : 1);
				}
				if (args[0] === 'check-attr') {
					const at = args.indexOf('--');
					return done([...args.slice(at + 1).flatMap(f => args.slice(2, at).flatMap(n => [f, n, git.attributes?.[n] ?? 'unspecified'])), ''].join('\0'));
				}
				if (args.includes('ls-tree')) {
					return done(args.slice(args.indexOf('--') + 1).filter(f => Object.hasOwn(git.head, f)).map(f => `${f.endsWith('.sh') ? 100755 : f === 'latest' ? 120000 : 100644} blob ${oid}\t${f}\0`).join(''));
				}
				if (args.includes('--ignored')) {
					// (`--directory`: a folder of which it ignores all is one entry; with a path: the files in it)
					const at = args.indexOf('--');
					const inside = at < 0 ? undefined : args.slice(at + 1);
					if (inside && git.slow) {
						return done('', 143);
					}
					const all = (await Promise.all((git.unlisted ?? []).map(async f => await d.files.exists(URI.file(`${TREE}/${f}`)) ? [f] : []))).flat();
					return done(all.filter(f => inside ? inside.some(p => f !== p && f.startsWith(p)) : !all.some(p => p !== f && p.endsWith('/') && f.startsWith(p))).map(f => `${f}\0`).join(''));
				}
				if (args.includes('ls-files')) {
					return done(Object.entries(git.sizes ?? {}).map(([f, size]) => `${f}\0  ctime: 1:2\n  size: ${size}\tflags: 0\n`).join(''));
				}
				if (args.includes('diff')) {
					return done('');
				}
				if (args.includes('config')) {
					return done('', 1);
				}
				const shown = args.find(a => a.startsWith(`${oid}:`))?.slice(oid.length + 1);
				return shown !== undefined && Object.hasOwn(git.head, shown) ? done(git.head[shown]) : done('', 1);
			},
			cancel: async () => { }
		} as unknown as ILocalGitService);
		inst.stub(IAgentPermissionsService, store.add(inst.createInstance(AgentPermissionsService)));
		await d.write('/proj/.git/HEAD', 'ref: refs/heads/main\n');
		await d.write('/proj/.git/index', 'INDEX');
		return { coding: inst.createInstance(CodingToolsService), git };
	}
	const context = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({
		allowedFolders: ['/proj'], permissions: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w', ...o
	});
	const snapshot = async (d: D, folder: string): Promise<Record<string, string>> => {
		const out: Record<string, string> = {};
		const walk = async (uri: URI): Promise<void> => {
			for (const c of (await d.files.resolve(uri)).children ?? []) {
				await (c.isDirectory ? walk(c.resource) : d.files.readFile(c.resource).then(f => { out[c.resource.path] = f.value.toString(); }));
			}
		};
		await walk(URI.file(folder));
		return out;
	};

	test('files changed by a command are covered: dirty before, clean before (from git), new and deleted ones; git is only read', async () => {
		const d = disk();
		const { coding, git } = await setup(d);
		await d.write('/proj/dirty.ts', 'dirty, not committed\n');
		await d.write('/proj/clean.ts', 'clean\n');
		git.state = [{ rel: 'dirty.ts' }];
		git.head = { 'dirty.ts': 'old\n', 'clean.ts': 'clean\n' };
		const gitBefore = await snapshot(d, '/proj/.git');
		const restore = await coding.restorePoints('card', undefined, () => context());
		const call = async (tool: string, args: Record<string, unknown>) => {
			const kept = restore.begin();
			const r = await coding.run(tool, args, context({ restore: kept, watchedFiles: [] }), CancellationToken.None);
			await kept.after([...(r.file ? [r.file] : []), ...(r.commandFiles ?? [])]);
			return r;
		};
		git.run = async () => {
			await d.write('/proj/dirty.ts', 'broken\n', d.ofPrograms);
			await d.write('/proj/clean.ts', 'broken too\n', d.ofPrograms);
			await d.write('/proj/made.ts', 'new\n', d.ofPrograms);
			git.state = [{ rel: 'dirty.ts' }, { rel: 'clean.ts' }, { rel: 'made.ts', isNew: true }];
		};
		const ran = await call('anyagent_run_command', { command: 'node change.js', cwd: '/proj' });
		assert.deepStrictEqual([...restore.paths].sort(), ['/proj/clean.ts', '/proj/dirty.ts', '/proj/made.ts'], ran.text);
		// (AI-43: the command names none of them: perhaps somebody else wrote that. The agent says that it knows)
		const first = await call(RESTORE_POINTS_TOOL, { action: 'restore', point: 1 });
		assert.ok(first.isError && first.text.includes('restore one by its path, or all that were there before with the path \\"*\\"'), first.text);
		assert.strictEqual(await d.read('/proj/clean.ts'), 'broken too\n');
		const r = await call(RESTORE_POINTS_TOOL, { action: 'restore', point: 1, path: '*' });
		// (a new file nobody has a copy of: only by its name)
		assert.ok(!r.isError && /"not_put_back": \[\s*"made\.ts: changed while/.test(r.text) && await d.read('/proj/made.ts') === 'new\n', r.text);
		assert.ok(!(await call(RESTORE_POINTS_TOOL, { action: 'restore', point: 1, path: 'made.ts' })).isError);
		assert.ok(/dirty\.ts, clean\.ts changed while a command ran that does not name them: perhaps somebody else wrote that\. What they were right before you went back is in point \d+\./.test(r.text), r.text);
		assert.deepStrictEqual([await d.read('/proj/dirty.ts'), await d.read('/proj/clean.ts'), await d.read('/proj/made.ts')], ['dirty, not committed\n', 'clean\n', undefined]);
		assert.deepStrictEqual(await snapshot(d, '/proj/.git'), gitBefore);
		assert.deepStrictEqual(await restore.notCommitted(), ['dirty.ts', 'clean.ts', 'made.ts']);
		const verbs = new Set(git.asked.map(a => a.filter((x, i) => !x.startsWith('-') && a[i - 1] !== '-c')[0]));
		assert.ok([...verbs].every(v => ['status', 'show', 'rev-parse', 'reflog', 'log', 'diff-tree', 'cat-file', 'check-attr', 'check-ignore', 'ls-tree', 'ls-files', 'config', 'diff'].includes(v)), [...verbs].join());
		assert.ok(git.asked.filter(a => a.includes('status')).every(a => a.includes('--no-optional-locks')));
	});

	/** One command of a run, what it (or the user meanwhile) does, and then the engine goes back to before it. */
	async function backAfter(texts: Record<string, string>, command: string, work: (d: D, git: IFakeGit) => Promise<unknown>, o: Partial<Pick<IFakeGit, 'state' | 'head' | 'attributes' | 'sizes' | 'ignored' | 'unlisted'>> & { readonly cwd?: string; readonly watched?: readonly string[] } = {}) {
		const d = disk();
		const { coding, git } = await setup(d);
		for (const [path, text] of Object.entries(texts)) {
			await d.write(path, text);
		}
		await timeout(2); // (the index is older than the command)
		Object.assign(git, { head: o.head ?? {}, state: o.state ?? [], attributes: o.attributes, sizes: o.sizes, ignored: o.ignored, unlisted: o.unlisted, run: async () => { await work(d, git); } });
		const cwd = o.cwd ?? '/proj';
		const restore = await coding.restorePoints('card', undefined, () => context({ allowedFolders: [cwd] }));
		const job = restore.forJob(() => { });
		const start = (await job.keep('before the attempt'))!;
		const kept = restore.begin();
		const r = await coding.run('anyagent_run_command', { command, cwd }, context({ allowedFolders: [cwd], restore: kept, watchedFiles: o.watched ?? [] }), CancellationToken.None);
		await kept.after(r.commandFiles ?? []);
		git.scripts.length = 0;
		const changed = (r.commandFiles ?? []).map(f => f.path);
		return { d, git, changed, restore, gone: r.gone, text: r.text, said: await job.putBack(start, changed) };
	}

	test('AI-43: "all files" leaves what only changed while a command ran, and says so; by its path it goes back, and the text of now is kept', async () => {
		const d = disk();
		const { coding, git } = await setup(d);
		for (const f of ['mine.ts', 'user.ts']) {
			await d.write(`/proj/${f}`, 'old\n');
		}
		git.head = { 'mine.ts': 'old\n', 'user.ts': 'old\n' };
		const restore = await coding.restorePoints('card', undefined, () => context());
		const call = async (tool: string, args: Record<string, unknown>) => {
			const kept = restore.begin();
			const r = await coding.run(tool, args, context({ restore: kept, watchedFiles: [] }), CancellationToken.None);
			await kept.after([...(r.file ? [r.file] : []), ...(r.commandFiles ?? [])]);
		};
		git.run = async () => {
			await d.write('/proj/mine.ts', 'new\n', d.ofPrograms);
			await d.write('/proj/user.ts', 'saved by the user\n', d.ofPrograms);
			git.state = [{ rel: 'mine.ts' }, { rel: 'user.ts' }];
		};
		await call('anyagent_run_command', { command: 'node change.js mine.ts', cwd: '/proj' });
		const listed = (await use(restore, { action: 'list' })).data;
		assert.deepStrictEqual(['files_you_changed', 'changed_while_a_command_ran'].map(k => listed[k]), [['mine.ts'], 'user.ts: the command does not name it, so perhaps somebody else wrote that']);
		const all = await use(restore, { action: 'restore', point: 1 });
		assert.deepStrictEqual([all.data.put_back, all.data.not_put_back, await d.read('/proj/mine.ts'), await d.read('/proj/user.ts')], [
			['mine.ts'], ['user.ts: changed while a command ran that does not name it. Perhaps somebody else wrote that, so it is left as it is. When you know that your command wrote it, restore it by its path'], 'old\n', 'saved by the user\n'
		]);
		const one = await use(restore, { action: 'restore', point: 1, path: 'user.ts' });
		const back = Number(/^user\.ts changed while a command ran that does not name it: perhaps somebody else wrote that\. What it was right before you went back is in point (\d+)\.$/.exec(String(one.data.note))?.[1]);
		assert.deepStrictEqual([one.data.put_back, await d.read('/proj/user.ts')], [['user.ts'], 'old\n'], JSON.stringify(one.data));
		await use(restore, { action: 'restore', point: back, path: 'user.ts' });
		assert.strictEqual(await d.read('/proj/user.ts'), 'saved by the user\n');
	});

	test('AI-43: what a formatter, git or a package manager changed has no known author and stays; a file a command deleted holds nobody\'s work; the line for the user counts files', async () => {
		const files = ['a.ts', 'b.ts', 'package.json'];
		const play = async (command: string, now: Record<string, string | undefined>) => {
			const d = disk();
			const { coding, git } = await setup(d);
			for (const f of files) {
				await d.write(`/proj/${f}`, 'old\n');
			}
			git.head = Object.fromEntries(files.map(f => [f, 'old\n']));
			git.everyCommand = true;
			const restore = await coding.restorePoints('card', undefined, () => context());
			git.run = async () => {
				for (const [f, text] of Object.entries(now)) {
					await (text === undefined ? d.ofPrograms.del(URI.file(`/proj/${f}`)) : d.write(`/proj/${f}`, text, d.ofPrograms));
				}
				git.state = Object.keys(now).map(rel => ({ rel }));
			};
			const kept = restore.begin();
			const r = await coding.run('anyagent_run_command', { command, cwd: '/proj' }, context({ restore: kept, watchedFiles: [] }), CancellationToken.None);
			await kept.after([...(r.file ? [r.file] : []), ...(r.commandFiles ?? [])]);
			const all = await use(restore, { action: 'restore', point: 1 });
			return [all.data.put_back, all.data.note, all.wentBack?.replace(/^.*?: /, '')];
		};
		assert.deepStrictEqual([
			await play('npx prettier --write .', { 'a.ts': 'tidy\n', 'b.ts': 'tidy\n' }), await play('git checkout other', { 'a.ts': 'theirs\n' }), await play('npm install x', { 'package.json': 'x\n' }),
			await play('node change.js', { 'a.ts': undefined }), await play('node change.js b.ts', { 'a.ts': 'x\n', 'b.ts': 'x\n', 'package.json': 'x\n' })
		], [
			[undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined],
			[['a.ts'], undefined, 'a.ts (undo: point 2)'], [['b.ts'], undefined, 'b.ts; 2 not put back (undo: point 2)']
		]);
	});

	test('AI-49: files that git ignores: one that is gone is told, and that nobody has a copy; one that a command changed is told once', async () => {
		const texts = { '/proj/src/a.ts': 'a', '/proj/src/local.db': 'rows', '/proj/notes/mine.txt': 'mine', '/proj/notes/deep/x.txt': 'x', '/proj/node_modules/p/i.js': 'i', '/proj/set.local': 'old' };
		const unlisted = ['src/local.db', 'notes/', 'notes/mine.txt', 'notes/deep/x.txt', 'node_modules/', 'node_modules/p/i.js', 'set.local'];
		const del = (d: D, ...paths: string[]) => Promise.all(paths.map(p => d.ofPrograms.del(URI.file(`/proj/${p}`), { recursive: true })));
		const after = async (command: string, work: (d: D, git: IFakeGit) => Promise<unknown>) => {
			const t = await backAfter(texts, command, work, { unlisted, head: { 'src/a.ts': 'a' } });
			return { changed: t.changed.map(p => p.replace('/proj/', '')).sort(), gone: t.gone?.map(p => p.replace('/proj/', '')), said: t.said?.replaceAll('/proj/', ''), told: (JSON.parse(t.text) as { ignored_by_git?: string }).ignored_by_git?.replaceAll('/proj/', '') };
		};
		// a folder with a file of the repository and one that git ignores
		const folder = await after('node change.js', async (d, git) => { await del(d, 'src'); git.state = [{ rel: 'src/a.ts', line: '1 .D N... 100644 100644 000000 OID OID src/a.ts' }]; });
		assert.deepStrictEqual(folder, { changed: ['src/a.ts'], gone: ['src/local.db'], said: undefined, told: 'Gone since this command began: src/local.db. Git ignores it, so nobody has a copy.' });
		// a folder of which it ignores all: the folder is told, not each file in it; and one file in it
		assert.deepStrictEqual((await after('node change.js', d => del(d, 'notes'))).gone, ['notes']);
		assert.deepStrictEqual((await after('node change.js', d => del(d, 'notes/mine.txt'))).gone, ['notes/mine.txt']);
		// what is made again: the agent hears that the folder is gone, nobody hears of a file in it
		const [again, inside] = [await after('node change.js', d => del(d, 'node_modules')), await after('node change.js', d => del(d, 'node_modules/p/i.js'))];
		assert.deepStrictEqual([again.gone, again.told, inside.gone, inside.told], [undefined, 'Gone since this command began: node_modules/. Git ignores it, so nobody has a copy.', undefined, undefined]);
		// changed: it stays, and that is said to the agent
		const wrote = await after('node change.js', d => d.write('/proj/set.local', 'new text', d.ofPrograms));
		assert.deepStrictEqual([wrote.changed, wrote.gone, wrote.said, wrote.told], [[], undefined, undefined, 'Changed while this ran: set.local, by this command or by somebody else (nobody can tell). Git ignores it, so there is no copy of how it was.']);
		// nothing happened to them, or git only lists them no more
		const calm = await after('node change.js', async (_d, git) => { git.unlisted = ['notes/']; });
		assert.deepStrictEqual([calm.changed, calm.gone, calm.said, calm.told], [[], undefined, undefined, undefined]);
	});

	test('AI-49: that a file changed is told once in each conversation, and a test does not use that up. A project with very many ignored files is compared all the same', async () => {
		const d = disk();
		const { coding, git } = await setup(d);
		for (const [path, text] of [['/proj/src/a.ts', 'a'], ['/proj/local.db', 'rows'], ['/proj/data/1.csv', '1']]) {
			await d.write(path, text);
		}
		await timeout(2);
		let n = 0;
		Object.assign(git, { head: { 'src/a.ts': 'a' }, unlisted: ['local.db', 'data/', 'data/1.csv'], slow: true, run: async () => { await d.write('/proj/local.db', `rows ${'x'.repeat(++n)}`, d.ofPrograms); await d.write('/proj/src/a.ts', `a${n}`, d.ofPrograms); git.state = [{ rel: 'src/a.ts' }]; } });
		const run = async (o: Partial<ICodingToolContext>) => {
			// (another moment, or the file looks as it did)
			await timeout(5);
			const r = await coding.run('anyagent_run_command', { command: 'node change.js', cwd: '/proj' }, context({ commandRunId: 'r1', watchedFiles: [], ...o }), CancellationToken.None);
			return [(JSON.parse(r.text) as { ignored_by_git?: string }).ignored_by_git?.includes('/proj/local.db'), r.commandFiles?.map(f => f.path)];
		};
		const got = [await run({ byProgram: true, reader: 'T1' }), await run({ reader: 'T1' }), await run({ reader: 'T1' }), await run({ reader: 'T2' }), await run({ commandRunId: 'r2', reader: 'T1' })];
		assert.deepStrictEqual(got, [undefined, true, undefined, true, true].map(told => [told, ['/proj/src/a.ts']]));
		assert.strictEqual(git.asked.filter(a => a.includes('--ignored') && a.includes('--')).length, 1, 'the long list is asked for once');
	});

	test('AI-07: outside a repository a new file is found when the command names it', async () => {
		const t = await backAfter({ '/plain/gen.js': 'x' }, 'node change.js made.txt out/', d => d.write('/plain/made.txt', 'made', d.ofPrograms), { cwd: '/plain' });
		assert.deepStrictEqual([t.changed, t.said, await t.d.read('/plain/made.txt')], [['/plain/made.txt'], undefined, undefined]);
	});

	test('AI-07: a folder in the command does not make the files in it the command\'s: what the user saves there meanwhile stays', async () => {
		const user = '/proj/src/deep/user.js';
		const saves = async (d: D, git: IFakeGit, ...more: string[]) => {
			for (const p of [user, ...more]) {
				await d.write(p, 'new', d.ofPrograms);
			}
			git.state = [{ rel: 'src/deep/user.js' }, ...more.map(p => ({ rel: p.slice('/proj/'.length), isNew: true }))];
		};
		for (const command of ['mkdir -p src && node change.js', 'chmod +x src && node change.js', 'cp conf.json src/ && node change.js', 'node --test src/deep/user.js && node change.js']) {
			const t = await backAfter({ [user]: 'old', '/proj/conf.json': '{}' }, command, saves, { head: { 'src/deep/user.js': 'old' } });
			assert.deepStrictEqual([t.changed, await t.d.read(user)], [[user], 'new'], command);
			assert.match(t.said!, /src\/deep\/user\.js: it changed while a command ran, and nobody can tell who wrote that, so it was left as it is\.$/, command);
		}
		// (AI-43: nor what is in a folder it makes: it stays, and that is said)
		const made = await backAfter({ '/proj/conf.json': '{}' }, 'mkdir -p gen && node change.js', async (d, git) => {
			await d.write('/proj/gen/conf.json', '{}', d.ofPrograms);
			git.state = [{ rel: 'gen/conf.json', isNew: true }];
		});
		assert.deepStrictEqual([made.said, await made.d.read('/proj/gen/conf.json')], ['Not put back: gen/conf.json: it changed while a command ran, and nobody can tell who wrote that, so it was left as it is.', '{}']);
	});

	test('AI-07: a file that got another name has the old one again; a deleted program can be run again; a link is not made a file', async () => {
		const moved = await backAfter({ '/proj/old.sh': 'run\n' }, 'git mv old.* new.sh && node change.js', async (d, git) => {
			await d.ofPrograms.del(URI.file('/proj/old.sh'));
			await d.write('/proj/new.sh', 'run\n', d.ofPrograms);
			git.state = [{ rel: 'new.sh', line: '2 R. N... 100755 100755 100755 OID OID R100 new.sh\0old.sh' }];
		}, { head: { 'old.sh': 'run\n' } });
		assert.deepStrictEqual([moved.changed.sort(), moved.said, await moved.d.read('/proj/old.sh'), await moved.d.read('/proj/new.sh')], [['/proj/new.sh', '/proj/old.sh'], undefined, 'run\n', undefined]);
		assert.deepStrictEqual(moved.git.scripts, [`chmod +x '/proj/old.sh'`]);

		const link = await backAfter({ '/proj/latest': 'target' }, 'node change.js', async (d, git) => {
			await d.ofPrograms.del(URI.file('/proj/latest'));
			git.state = [{ rel: 'latest', line: '1 .D N... 120000 120000 000000 OID OID latest' }];
		}, { head: { latest: 'v2/file.txt' } });
		assert.match(link.said ?? '', /^Not put back: latest: its content at point 1 was not kept/);
		assert.strictEqual(await link.d.read('/proj/latest'), undefined);
	});

	test('AI-36: a committed file that git calls new after the command was there before: it is put back, never deleted', async () => {
		// (a soft reset, a file taken out of the index, a merge where both sides added it)
		for (const line of ['1 A. N... 000000 100644 100644 OID OID a.json', '? a.json', 'u AA N... 000000 100644 100644 100644 OID OID OID a.json']) {
			const t = await backAfter({ '/proj/a.json': 'mine' }, 'node change.js a.json', async (d, git) => {
				await d.write('/proj/a.json', 'other', d.ofPrograms);
				git.state = [{ rel: 'a.json', line }];
			}, { head: { 'a.json': 'mine' } });
			assert.deepStrictEqual([t.changed, t.said, await t.d.read('/proj/a.json')], [['/proj/a.json'], undefined, 'mine'], line);
		}
	});

	test('AI-36: git lists a file only now that it may have ignored before: nobody knows whether it was there, so it is never deleted', async () => {
		const mine = '/proj/my.local', files = { [mine]: 'mine\n', '/proj/.gitignore': '# own\n*.local\n' }, head = { '.gitignore': '# own\n*.local\n' };
		// (as "sed -i" does it: the file is a new one with the same text)
		const anew = async (d: D) => { await d.ofPrograms.del(URI.file(mine)); await d.write(mine, 'mine\n', d.ofPrograms); };
		const cases: [string, string[] | undefined, (d: D) => Promise<unknown>, boolean][] = [
			['added by force', ['my.local'], async () => { }, true],
			['a line is out of .gitignore', undefined, d => d.write('/proj/.gitignore', '# own\n', d.ofPrograms), true],
			['the rules of this copy were changed', undefined, d => d.write('/proj/.git/info/exclude', '', d.ofPrograms), true],
			['only a line more in .gitignore: the command made the file', undefined, d => d.write('/proj/.gitignore', '*.local\ndist/\n', d.ofPrograms), false]
		];
		for (const [what, ignored, more, stays] of cases) {
			const t = await backAfter(files, 'node change.js', async (d, git) => {
				await anew(d);
				await more(d);
				git.state = [{ rel: 'my.local' }, { rel: '.gitignore' }];
			}, { head, ignored });
			const tool = await use(t.restore, { action: 'restore', point: 1, path: 'my.local' });
			assert.deepStrictEqual([await t.d.read(mine), JSON.stringify(tool).includes('my.local (removed')], stays ? ['mine\n', false] : [undefined, true], `${what}: ${JSON.stringify(tool)}`);
		}
	});

	test('AI-36: a repository of its own in the folder: only the date of its folder changed, so the command changed nothing', async () => {
		const state = [{ rel: 'lib/', isNew: true }];
		const t = await backAfter({ '/proj/lib/a.js': 'a' }, 'node change.js', async d => {
			await d.write('/proj/lib/tmp', 'x', d.ofPrograms);
			await d.ofPrograms.del(URI.file('/proj/lib/tmp'));
		}, { state });
		assert.deepStrictEqual([t.changed, t.said], [[], undefined]);
	});

	test('AI-36: a repository a command made, or a folder that is a link now: what cannot go back is said of it, and all the other files go back', async () => {
		const t = await backAfter({ '/proj/a.ts': 'a', '/proj/docs/b.ts': 'b' }, 'git init lib && node change.js a.ts docs/b.ts', async (d, git) => {
			await d.write('/proj/lib/.git/HEAD', 'ref', d.ofPrograms);
			await d.write('/proj/a.ts', 'new', d.ofPrograms);
			await d.write('/proj/docs/b.ts', 'new', d.ofPrograms);
			git.state = [{ rel: 'a.ts' }, { rel: 'docs/b.ts' }, { rel: 'lib/', isNew: true }];
		}, { head: { 'a.ts': 'a', 'docs/b.ts': 'b' } });
		assert.deepStrictEqual([t.changed, t.said, await t.d.read('/proj/a.ts')], [['/proj/a.ts', '/proj/docs/b.ts', '/proj/lib'], 'Not put back: lib: its content now cannot be kept first (a folder is there now).', 'a']);
		// (the tool looks each path up: "docs" leads to another folder now)
		const r = await t.restore.begin().runTool({ action: 'restore', point: 2 }, async path => ({ real: path.replace('/proj/docs/', '/proj/other/') }));
		assert.deepStrictEqual([r.data?.success, (r.data?.put_back as string[])[0], await t.d.read('/proj/a.ts')], [true, 'a.ts', 'new'], JSON.stringify(r));
	});

	test('AI-36: a folder a command took away is told, whatever git says of it; a new one, and one that is there again, is not', async () => {
		const play = async (command: string, work: (d: D, git: IFakeGit) => Promise<unknown>, o: Parameters<typeof backAfter>[3] = {}) => {
			const t = await backAfter({ '/proj/lib/u.txt': 'mine', '/proj/a.ts': 'a' }, command, work, o);
			return [t.changed, t.said];
		};
		const gone = async (d: D) => d.ofPrograms.del(URI.file('/proj/lib'), { recursive: true });
		const told = [['/proj/lib'], 'Not put back: lib: its content at point 1 was not kept (its content before the command is not known).'];
		const own = { state: [{ rel: 'lib/', isNew: true }] };
		// a repository of its own, a folder git ignores, one of a repository that is part of this one (git lists nothing of either)
		assert.deepStrictEqual(await play('rm -rf lib && node change.js', async (d, git) => { await gone(d); git.state = []; }, own), told);
		assert.deepStrictEqual(await play('rm -rf li* && node change.js', async (d, git) => { await gone(d); git.state = []; }, own), told);
		assert.deepStrictEqual(await play('rm -rf lib/ && node change.js', gone, { ignored: ['lib/u.txt'] }), told);
		assert.deepStrictEqual(await play('rm -rf lib && node change.js', async d => { await gone(d); await d.write('/proj/lib/new.txt', 'x', d.ofPrograms); }, { ignored: ['lib/u.txt'] }), [[], undefined]);
		assert.deepStrictEqual(await play('mkdir pk && node change.js', d => d.ofPrograms.createFolder(URI.file('/proj/pk'))), [[], undefined]);
		// (its files are told: they come back, and the folder with them)
		assert.deepStrictEqual(await play('rm -rf lib && node change.js', async (d, git) => { await gone(d); git.state = [{ rel: 'lib/u.txt' }]; }, { head: { 'lib/u.txt': 'mine' } }), [['/proj/lib/u.txt'], undefined]);
		// a file in its place
		const file = await play('rm -rf lib && node change.js && echo n > lib', async (d, git) => { await gone(d); await d.write('/proj/lib', 'n', d.ofPrograms); git.state = [{ rel: 'lib', isNew: true }]; }, own);
		assert.deepStrictEqual(file, told);
	});

	test('AI-36: a file of the folder that is watched, or a folder in it, does not stand for the folder: only what git lists does', async () => {
		const play = async (command: string, work: (d: D, git: IFakeGit) => Promise<unknown>, o: Parameters<typeof backAfter>[3] = {}) => {
			const t = await backAfter({ '/proj/lib/u.txt': 'mine', '/proj/lib/in/v.txt': 'mine too' }, command, work, o);
			return [t.changed.sort(), t.said, await t.d.read('/proj/lib/u.txt').catch(() => undefined)];
		};
		const gone = async (d: D) => d.ofPrograms.del(URI.file('/proj/lib'), { recursive: true });
		const lost = (what: string) => `${what}: its content at point 1 was not kept (its content before the command is not known)`;
		const own = { state: [{ rel: 'lib/', isNew: true }] };
		assert.deepStrictEqual(await play('rm -rf lib && node change.js', async (d, git) => { await gone(d); git.state = []; }, { ...own, watched: ['/proj/lib/u.txt'] }), [['/proj/lib', '/proj/lib/u.txt'], `Not put back: ${lost('lib')}.`, 'mine']);
		assert.deepStrictEqual(await play('rm -rf lib/in lib && node change.js', gone, { ignored: ['lib/u.txt', 'lib/in/v.txt'] }), [['/proj/lib', '/proj/lib/in'], `Not put back: ${lost('lib/in')}; ${lost('lib')}.`, undefined]);
		// (git lists them, whoever looks at them)
		const both = { head: { 'lib/u.txt': 'mine', 'lib/in/v.txt': 'mine too' } }, listed = [{ rel: 'lib/u.txt' }, { rel: 'lib/in/v.txt' }];
		assert.deepStrictEqual(await play('rm -rf lib && node change.js', async (d, git) => { await gone(d); git.state = listed; }, { ...both, watched: ['/proj/lib/u.txt', '/proj/lib/in/v.txt'] }), [['/proj/lib/in/v.txt', '/proj/lib/u.txt'], undefined, 'mine']);
		// (a file took its place: that is a new one, and all goes back)
		assert.deepStrictEqual(await play('rm -rf lib && node change.js && echo n > lib', async (d, git) => { await gone(d); await d.write('/proj/lib', 'n', d.ofPrograms); git.state = [...listed, { rel: 'lib', isNew: true }]; }, both), [['/proj/lib', '/proj/lib/in/v.txt', '/proj/lib/u.txt'], undefined, 'mine']);
	});

	test('AI-43: the user saves a file while a command runs, and the command takes it away: it is told, and comes back', async () => {
		const play = async (last: (d: D) => Promise<unknown>) => {
			const t = await backAfter({ '/proj/a.txt': 'old' }, 'sleep 2; rm a.txt; node change.js', async d => { await d.write('/proj/a.txt', 'saved'); await last(d); });
			return [t.changed, await t.d.read('/proj/a.txt').catch(() => undefined)];
		};
		assert.deepStrictEqual(await play(d => d.ofPrograms.del(URI.file('/proj/a.txt'))), [['/proj/a.txt'], 'old']);
		// (deleted by the user: that is no work of the command)
		assert.deepStrictEqual(await play(d => d.files.del(URI.file('/proj/a.txt'))), [[], undefined]);
	});

	test('AI-36: a text of which git may change the line ends goes back with those it had, and only when that is certain', async () => {
		const back = async (sizes: Record<string, number>, more: (d: D) => Promise<unknown> = async () => { }) => {
			const t = await backAfter({ '/proj/a.csv': 'a\nb\n' }, 'node change.js', async (d, git) => {
				await d.write('/proj/a.csv', 'other', d.ofPrograms);
				await more(d);
				git.state = [{ rel: 'a.csv' }];
			}, { head: { 'a.csv': 'a\nb\n' }, attributes: { text: 'auto', eol: 'crlf' }, sizes });
			const r = await use(t.restore, { action: 'restore', point: 1, path: 'a.csv' });
			return [await t.d.read('/proj/a.csv'), r.data.error];
		};
		const notKnown = 'Nothing was put back. a.csv: its content at point 1 was not kept (its content before the command is not known).';
		assert.deepStrictEqual(await back({ 'a.csv': 4 }), ['a\nb\n', undefined]);
		assert.deepStrictEqual(await back({ 'a.csv': 6 }), ['a\r\nb\r\n', undefined]);
		assert.deepStrictEqual([await back({}), await back({ 'a.csv': 9 })], [['other', notKnown], ['other', notKnown]]);
		// (the command had git look at the files again: the size is that of now)
		assert.deepStrictEqual(await back({ 'a.csv': 4 }, async d => { await d.write('/proj/.git/index', 'INDEX 2', d.ofPrograms); }), ['other', notKnown]);
	});

	test('AI-36: how a file lay in the folder nobody can say when the command changed what git does with files, or when it was a link', async () => {
		const attributes = await backAfter({ '/proj/a.txt': 'one' }, 'node change.js *.txt', async (d, git) => {
			await d.write('/proj/a.txt', 'two', d.ofPrograms);
			await d.write('/proj/.gitattributes', '* text=auto', d.ofPrograms);
			git.state = [{ rel: 'a.txt' }, { rel: '.gitattributes', isNew: true }];
		}, { head: { 'a.txt': 'one' } });
		assert.match(attributes.said ?? '', /^Not put back: a\.txt: its content at point 1 was not kept/);
		assert.strictEqual(await attributes.d.read('/proj/a.txt'), 'two');
		// (it led to a folder and leads to another one now: there is nothing to read, and it is told all the same)
		const link = await backAfter({ '/proj/releases/1/x': '1' }, 'node change.js latest', async (d, git) => {
			await d.ofPrograms.createFolder(URI.file('/proj/latest'));
			git.state = [{ rel: 'latest', line: '1 .M N... 120000 120000 120000 OID OID latest' }];
		}, { head: { latest: 'releases/1' } });
		assert.deepStrictEqual(link.changed, ['/proj/latest']);
		assert.match(link.said ?? '', /^Not put back: latest: /);
	});

	test('the tool: outside a card run it says so; going back needs "Change files" and the folder, looking only needs reading', async () => {
		const d = disk();
		const { coding } = await setup(d);
		await d.write('/proj/a.ts', 'a0');
		assert.match((await coding.run(RESTORE_POINTS_TOOL, { action: 'list' }, context(), CancellationToken.None)).text, /only works inside an AI Agent card run/);
		const points = await coding.restorePoints('card', undefined, () => context());
		const writes = points.begin();
		const w = await coding.run('anyagent_write_file', { path: '/proj/a.ts', content: 'a1', overwrite: true }, context({ restore: writes }), CancellationToken.None);
		assert.ok(w.file, w.text);
		await writes.after([w.file]);
		const restore = points.begin();
		const readOnly = context({ restore, permissions: ['files.read'] });
		const refused = await coding.run(RESTORE_POINTS_TOOL, { action: 'restore', point: 1 }, readOnly, CancellationToken.None);
		assert.ok(refused.isError && refused.ask, refused.text);
		assert.strictEqual(await d.read('/proj/a.ts'), 'a1');
		assert.strictEqual((await coding.run(RESTORE_POINTS_TOOL, { action: 'compare', point: 1 }, readOnly, CancellationToken.None)).isError, false);
		// the folder was taken away meanwhile
		const outside = await coding.run(RESTORE_POINTS_TOOL, { action: 'restore', point: 1 }, context({ restore, allowedFolders: ['/elsewhere'] }), CancellationToken.None);
		assert.ok(outside.isError);
		assert.strictEqual(await d.read('/proj/a.ts'), 'a1');
		assert.strictEqual((await coding.run(RESTORE_POINTS_TOOL, { action: 'restore', point: 1 }, context({ restore }), CancellationToken.None)).isError, false);
		assert.strictEqual(await d.read('/proj/a.ts'), 'a0');
	});

	// ----- the plan, the reminder and the timeline -----

	test('commits: only the plan says whether the task asks for them; the rules are part of the plan call', () => {
		const plan = (more: object) => parseIntentPlan(JSON.stringify({ items: [{ title: 'Commit the page', done_when: 'x' }], ...more }), 'git commit it', true).plan.commits;
		assert.deepStrictEqual([plan({}), plan({ commits: false }), plan({ commits: 'true' }), plan({ commits: true })], [undefined, undefined, undefined, true]);
		assert.ok(buildPlanRequest('Do it.', undefined, undefined, 'Commit after each part.').includes('Commit after each part.'));
		assert.ok(!buildPlanRequest('Do it.', undefined, undefined, ' ').includes('THE RULES'));
		const t = new IntentTracker({ items: [{ title: 'A', doneWhen: 'x' }], order: [1], commits: true }, undefined, false, true);
		assert.strictEqual(t.resumeState(1)!.commits, true);
	});

	const parts = { step_why: 'w', step_expect: 'e', last_result: 'met: ok', last_progress: 'half: going well', last_decision: 'continue: ok' };
	const tool = (name: string, args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name, args: { ...parts, ...args } }] });
	const write = (path: string, content: string, more: Record<string, unknown> = {}) => tool('anyagent_write_file', { path, content, overwrite: true, ...more });
	/** A file that is there is read before all of it is replaced. */
	const rewrite = (path: string, content: string, more: Record<string, unknown> = {}): ScriptedReply => ({ tools: [{ name: 'anyagent_read_file', args: { ...parts, path, ...more } }, { name: 'anyagent_write_file', args: { ...parts, path, content, overwrite: true, ...more } }] });
	const back = (point: number, more: Record<string, unknown> = {}) => tool(RESTORE_POINTS_TOOL, { action: 'restore', point, ...more });

	async function card(d: D, o: { replies: (r: IRecordedRequest, n: number) => ScriptedReply; commits?: boolean; instructions?: string; resume?: IAiAgentProgress; agentTools?: IAiAgentConfig['agentTools']; git?: (g: IFakeGit) => void }) {
		const { coding, git } = await setup(d);
		o.git?.(git);
		const item = (title: string) => ({ title, done_when: `${title} is there`, output: 'change' });
		const transport = new FakeLlmTransport(o.replies, { plan: () => ({ text: JSON.stringify({ items: [item('Page'), item('Notes')], order: [1, 2], ...(o.commits !== undefined ? { commits: o.commits } : {}) }) }), stepFields: 'fill' });
		const cred: IAgentCredential = { id: 'c1', name: 'K', providerId: 'custom-openai', customUrl: 'https://llm.example.com/v1', createdAt: 0, cachedModels: ['big'] };
		const agentTools = o.agentTools ?? ['files.read', 'files.create', 'files.change', 'commands.run'];
		const ctx = context({ permissions: agentTools });
		const saved: IAiAgentRunInProgress[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'big', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {}, command: {}, overwrite: {} } } }),
				invokeTool: async () => ({ content: [{ kind: 'text', value: '{"success":true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: ctx,
				run: (toolId: string, args: Record<string, unknown>, token: CancellationToken, c?: ICodingToolContext) => coding.run(toolId, args, c ?? ctx, token),
				restorePoints: (key: string, id: string | undefined) => coding.restorePoints(key, id, () => ctx)
			}
		} as unknown as Parameters<typeof runAiAgentCard>[0], {
			config: effectiveAiAgentConfig({}, { agentTools, agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'big', agentMaxSteps: 0 }),
			cardLabel: 'AI Agent', cardKey: '/ws/U1-0001#agent-1',
			ticket: { id: 'U1-0001', title: 'T', path: '/U1-0001', folder: '/ws/U1-0001' }, workspace: { folder: '/ws', code: 'U1' },
			goal: 'Do it.', instructions: o.instructions ?? '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None,
			...(o.resume ? { resume: o.resume } : {}),
			onStepDone: make => { void make().then(x => saved.push(x)); } // as AiAgentProgressSaver does, while the run goes on
		});
		const told = transport.requests.map(r => JSON.stringify(r.body));
		const notes = record.intent?.entries.flatMap(e => e.k === 'replan' && (e.note === 'kept' || e.note === 'wentBack') ? [`${e.note}: ${e.why}`] : []) ?? [];
		return { record, transport, told, notes, git, saved };
	}
	const COMMIT = /The task asks for commits/;

	test('CI-248: what is saved after a step can be made while the run goes on, and names the restore points', async () => {
		const run = await card(disk(), { replies: (_r, n) => [write('/proj/a.ts', '1', { plan_item: 1 }), write('/proj/b.ts', '2', { plan_item: 1 })][n] ?? { text: 'Done.' } });
		assert.ok(run.saved.length >= 2);
		assert.ok(run.saved.every(x => x.whatWasDone && x.progress.restorePoints));
	});

	test('a run: a point after each finished item, going back, and both on the timeline; without a request for commits nothing about them', async () => {
		const d = disk();
		await d.write('/proj/page.ts', 'v0');
		const gitBefore = { '/proj/.git/HEAD': 'ref: refs/heads/main\n', '/proj/.git/index': 'INDEX' };
		const run = await card(d, {
			git: g => { g.state = [{ rel: 'page.ts' }]; },
			replies: (_r, n) => [
				rewrite('/proj/page.ts', 'works', { plan_item: 1 }),
				write('/proj/notes.md', 'half', { plan_item: 2, item_done: '1: page.ts is written' }),
				write('/proj/page.ts', 'broken', { plan_item: 2 }),
				back(2, { plan_item: 2 }),
				write('/proj/notes.md', 'all', { plan_item: 2 })
			][n] ?? { text: 'Done: page.ts and notes.md are written.' }
		});
		assert.strictEqual(run.record.stopReason, 'done', run.record.error);
		assert.deepStrictEqual([await d.read('/proj/page.ts'), await d.read('/proj/notes.md')], ['works', 'all']);
		assert.deepStrictEqual(run.notes.slice(0, 2), ['kept: 2, after item 1 (Page): page.ts', 'wentBack: 2, after item 1 (Page): page.ts, notes.md (undo: point 3)'], run.notes.join('\n'));
		assert.ok(run.told[2].includes('Restore point 2 kept (after item 1 (Page)).'));
		assert.ok(!run.told.some(t => COMMIT.test(t)));
		assert.deepStrictEqual(await snapshot(d, '/proj/.git'), gitBefore);
		const box = document.createElement('div');
		renderIntentTimeline(box, run.record.intent!, { stepText: () => undefined, write: () => { }, open: new Set() } as unknown as Parameters<typeof renderIntentTimeline>[2]);
		assert.match(box.textContent!, /Restore point kept/);
		assert.match(box.textContent!, /Went back to restore point/);
	});

	test('the task asks for commits: reminded after a finished item while files are not committed, and once before the end; not when all is committed', async () => {
		const replies = (_r: IRecordedRequest, n: number) => [write('/proj/page.ts', 'v1', { plan_item: 1 }), write('/proj/notes.md', 'n1', { plan_item: 2, item_done: '1: page.ts is written' })][n] ?? { text: 'Done: both are written.' };
		const open = await card(disk(), { commits: true, instructions: 'Commit after each part.', replies, git: g => { g.state = [{ rel: 'page.ts', isNew: true }, { rel: 'users-own.ts' }]; } });
		assert.ok(JSON.stringify(open.transport.planRequests[0].body).includes('Commit after each part.'));
		assert.match(open.told[2], /The task asks for commits, and this is not committed yet: page\.ts\. Commit now/);
		assert.ok(!open.told.some(t => /not committed yet: [^.]*users-own/.test(t)));
		const last = open.told.at(-1)!;
		assert.strictEqual(last.split('The task asks for commits').length - 1, 2, 'after the item, and once before the end');
		const clean = await card(disk(), { commits: true, replies });
		assert.ok(!clean.told.some(t => COMMIT.test(t)));
		const off = await card(disk(), { commits: false, replies, git: g => { g.state = [{ rel: 'page.ts', isNew: true }]; } });
		assert.ok(!off.told.some(t => COMMIT.test(t)));
	});

	test('Stop, then Continue: the saved progress knows the points, and the agent goes back to one of the first round', async () => {
		const d = disk();
		await d.write('/proj/page.ts', 'v0');
		const first = await card(d, { replies: (_r, n) => n === 0 ? rewrite('/proj/page.ts', 'v1', { plan_item: 1 }) : { status: 400, error: 'gone' } });
		const progress = pickAiAgentProgress(JSON.parse(JSON.stringify(first.record.progress)))!;
		assert.ok(progress.restorePoints, JSON.stringify(first.record.error));
		const second = await card(d, { resume: progress, replies: (_r, n) => n === 0 ? back(1, { plan_item: 1 }) : { text: 'Went back; nothing else to do.' } });
		assert.strictEqual(await d.read('/proj/page.ts'), 'v0', second.told.at(-1));
		assert.strictEqual(second.notes[0], 'wentBack: 1, before your first change: page.ts (undo: point 2)');
	});

	test('the tool is only there when the card may change files, and its text is short', async () => {
		const names = (r: IRecordedRequest) => JSON.stringify(r.body.tools ?? []);
		const reply = (): ScriptedReply => ({ text: 'Nothing to do.' });
		assert.ok(names((await card(disk(), { replies: reply })).transport.requests[0]).includes(RESTORE_POINTS_TOOL));
		assert.ok(!names((await card(disk(), { replies: reply, agentTools: ['files.read'] })).transport.requests[0]).includes(RESTORE_POINTS_TOOL));
		assert.ok(JSON.stringify(RESTORE_POINTS_TOOL_DEF).length < 800, String(JSON.stringify(RESTORE_POINTS_TOOL_DEF).length));
	});
});
