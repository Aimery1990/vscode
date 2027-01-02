/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ensureFreestyleSchema, readFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { IMarketItemRef } from '../../../market/common/marketInstalled.js';
import { IMarketInstallService } from '../../../market/common/marketInstallService.js';
import { workspaceFolderName } from '../../common/gitFolder.js';
import { ICreateResourceOptions, IWorkspaceChildItem, IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { LearningStart } from '../../browser/learningStart.js';

suite('UI-285 a page for studying with one click', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const home = URI.file('/home/ann');

	function world(refuse: string[] = []) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const pages: IWorkspaceChildItem[] = [];
		const installed: string[] = [];
		const workspaces = new Set<string>();
		const explorer = new class extends mock<IWorkspacesExplorerService>() {
			override async isWorkspaceFolder(folder: URI) { return workspaces.has(folder.path); }
			override async createWorkspace(o: ICreateResourceOptions) {
				const uri = URI.joinPath(o.targetParentUri!, workspaceFolderName(o.name));
				await files.createFolder(uri);
				workspaces.add(uri.path);
				return { uri };
			}
			override async scanWorkspaceChildren() { return pages; }
			override async createResourceUnderWorkspace(o: ICreateResourceOptions) {
				const name = `MYLEA-000${pages.length + 1}`, uri = URI.joinPath(o.workspaceUri!, name);
				await ensureFreestyleSchema(files, uri);
				pages.push({ id: name, name, uri, type: o.type, title: o.title });
				return { uri };
			}
		};
		const market = new class extends mock<IMarketInstallService>() {
			override async whenLoaded() { }
			override async install(refs: readonly IMarketItemRef[]) {
				if (refuse.includes(refs[0].id)) {
					throw new Error('no space left');
				}
				installed.push(refs[0].id);
				return [...refs];
			}
		};
		const cards = async (ticket: URI) => (await readFreestyleSchema(files, ticket))?.fields?.map(f => f.type);
		return { files, pages, installed, workspaces, cards, learning: new LearningStart(files, explorer, market) };
	}
	const ALL = ['text', 'textarea', 'reader', 'quiz', 'media_player'];

	test('an empty computer: the workspace, the page and its three cards; a second start opens the same page', async () => {
		const w = world();
		const first = await w.learning.start(home);
		const again = await w.learning.start(home);
		const more = await w.learning.newPage(first.workspace);
		assert.deepStrictEqual({
			workspace: first.workspace.path, title: first.title, cards: await w.cards(first.ticket), missing: first.missing, installed: w.installed.slice(0, 3),
			again: again.ticket.path === first.ticket.path, more: [more.title, more.ticket.path, await w.cards(more.ticket)], pages: w.pages.length
		}, {
			workspace: '/home/ann/AnyAgent/My-Learning', title: 'My First Lesson', cards: ALL, missing: [], installed: ['reader', 'quiz', 'media_player'],
			again: true, more: ['New Lesson', '/home/ann/AnyAgent/My-Learning/MYLEA-0002', ALL], pages: 2
		});
	});

	test('a folder with other files is left alone, the next name is used', async () => {
		const w = world();
		const note = URI.joinPath(home, 'AnyAgent', 'My-Learning', 'note.txt');
		await w.files.writeFile(note, VSBuffer.fromString('mine'));
		const page = await w.learning.start(home);
		assert.deepStrictEqual([page.workspace.path, (await w.files.readFile(note)).value.toString(), (await w.files.resolve(URI.joinPath(note, '..'))).children?.length], ['/home/ann/AnyAgent/My-Learning-2', 'mine', 1]);
	});

	test('a start that stopped before the cards goes on; a page of the user is opened as it is', async () => {
		const w = world();
		const ws = URI.joinPath(home, 'AnyAgent', 'My-Learning');
		w.workspaces.add(ws.path);
		await w.files.createFolder(ws);
		const page = (name: string, title: string) => ({ id: name, name, uri: URI.joinPath(ws, name), type: 'freestyle', title });
		w.pages.push(page('MYLEA-0001', 'Chemistry'));
		await ensureFreestyleSchema(w.files, w.pages[0].uri);
		const own = await w.learning.start(home);
		w.pages.push(page('MYLEA-0002', 'My First Lesson'));
		await ensureFreestyleSchema(w.files, w.pages[1].uri);
		const unfinished = await w.learning.start(home);
		assert.deepStrictEqual([own.title, await w.cards(own.ticket), unfinished.title, await w.cards(unfinished.ticket), w.pages.length], ['Chemistry', ['text', 'textarea'], 'My First Lesson', ALL, 2]);
	});

	test('a player that cannot be installed is named; Reader and Quiz are there', async () => {
		const w = world(['media_player']);
		const page = await w.learning.start(home);
		assert.deepStrictEqual([await w.cards(page.ticket), page.missing], [['text', 'textarea', 'reader', 'quiz'], [{ name: 'MP3 / MP4 Player', error: 'no space left' }]]);
	});

	test('a failed step is named, with the original error', async () => {
		const w = world();
		await w.files.writeFile(URI.joinPath(home, 'AnyAgent'), VSBuffer.fromString('a file'));
		await assert.rejects(w.learning.start(home), /^Error: The workspace could not be made\.\nOriginal error: ./);
	});
});
