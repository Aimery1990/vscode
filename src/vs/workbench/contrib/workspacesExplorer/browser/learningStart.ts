/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-285: "Start Learning" and "New Learning Page": a normal Freestyle ticket that already has a Reader, a Quiz and a player.

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createComponentField, findPaletteItem } from '../../customModules/common/componentPalette.js';
import { insertComponent } from '../../customModules/common/componentSchemaEdits.js';
import { createDefaultFreestyleSchema, FREESTYLE_TICKET_TYPE, isFreestyleTicketType, readFreestyleSchema, writeFreestyleSchema } from '../../customModules/common/freestyleTicket.js';
import { IMarketInstallService } from '../../market/common/marketInstallService.js';
import { workspaceFolderName } from '../common/gitFolder.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';

export const LEARNING_WORKSPACE_NAME = 'My Learning';
export const FIRST_LESSON_TITLE = 'My First Lesson';
export const NEXT_LESSON_TITLE = 'New Lesson';
const LEARNING_COMPONENTS = ['reader', 'quiz', 'media_player'];

export interface ILearningPage {
	readonly workspace: URI;
	readonly ticket: URI;
	readonly title: string;
	/** The components that could not be installed; their cards are not on the page. */
	readonly missing: readonly { readonly name: string; readonly error: string }[];
}

/** Says which step failed and keeps the original error below it. */
async function step<T>(what: string, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (err) {
		throw new Error(`${what}\nOriginal error: ${err instanceof Error ? err.message : String(err)}`);
	}
}

export class LearningStart {
	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspacesExplorerService private readonly explorer: IWorkspacesExplorerService,
		@IMarketInstallService private readonly market: IMarketInstallService
	) { }

	/** The learning workspace in `<home>/AnyAgent` and its page; what is not there yet is made. */
	async start(home: URI): Promise<ILearningPage> {
		const workspace = await step('The workspace could not be made.', () => this.workspaceIn(URI.joinPath(home, 'AnyAgent')));
		const pages = (await step('The pages of the workspace could not be read.', () => this.explorer.scanWorkspaceChildren(workspace)))
			.filter(t => !t.isMissing && t.type !== 'folder' && t.type !== 'file' && t.type !== 'workflow');
		const lesson = pages.find(t => t.title === FIRST_LESSON_TITLE) ?? pages[0];
		if (!lesson) {
			return this.newTicket(workspace, FIRST_LESSON_TITLE);
		}
		// a start that stopped before the cards were written goes on here; any other page is only opened
		const unfinished = lesson.title === FIRST_LESSON_TITLE && isFreestyleTicketType(lesson.type) && await this.hasNoCards(lesson.uri);
		return { workspace, ticket: lesson.uri, title: lesson.title ?? lesson.name, missing: unfinished ? await this.addCards(lesson.uri) : [] };
	}

	/** One more page with the same cards in `workspace`. */
	newPage(workspace: URI): Promise<ILearningPage> {
		return this.newTicket(workspace, NEXT_LESSON_TITLE);
	}

	/** The first of My-Learning, My-Learning-2 ... that is free or already a workspace. A folder with other files is left alone. */
	private async workspaceIn(parent: URI): Promise<URI> {
		for (let i = 1; ; i++) {
			const name = i === 1 ? LEARNING_WORKSPACE_NAME : `${LEARNING_WORKSPACE_NAME} ${i}`;
			const folder = URI.joinPath(parent, workspaceFolderName(name));
			if (!await this.fileService.exists(folder) || await this.explorer.isWorkspaceFolder(folder)) {
				return (await this.explorer.createWorkspace({ name, title: name, type: 'workspace', targetParentUri: parent })).uri;
			}
		}
	}

	private async newTicket(workspace: URI, title: string): Promise<ILearningPage> {
		const { uri } = await step('The page could not be made.', () => this.explorer.createResourceUnderWorkspace({ workspaceUri: workspace, type: FREESTYLE_TICKET_TYPE, name: 'AUTO', title, allowFreestyle: true }));
		return { workspace, ticket: uri, title, missing: await this.addCards(uri) };
	}

	private async hasNoCards(ticket: URI): Promise<boolean> {
		const own = new Set((createDefaultFreestyleSchema().fields ?? []).map(f => f.id));
		return ((await readFreestyleSchema(this.fileService, ticket))?.fields ?? []).every(f => own.has(f.id));
	}

	private async addCards(ticket: URI): Promise<ILearningPage['missing']> {
		const missing: { name: string; error: string }[] = [];
		await step('The Reader, the Quiz and the player could not be put on the page.', async () => {
			await this.market.whenLoaded();
			let schema = await readFreestyleSchema(this.fileService, ticket) ?? createDefaultFreestyleSchema();
			for (const type of LEARNING_COMPONENTS) {
				const item = findPaletteItem(type)!;
				try {
					await this.market.install([{ kind: 'component', id: type }], 'user'); // (nothing happens when it is installed)
				} catch (err) {
					missing.push({ name: item.label, error: err instanceof Error ? err.message : String(err) });
					continue;
				}
				schema = insertComponent(schema, createComponentField(item, schema.fields ?? [], { defaultModel: { providerId: '', modelId: '' }, defaultTicketType: '' }));
			}
			await writeFreestyleSchema(this.fileService, ticket, schema);
		});
		return missing;
	}
}
