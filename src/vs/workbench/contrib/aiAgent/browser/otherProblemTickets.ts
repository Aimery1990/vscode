/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { TicketDataEngine } from '../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { readTicketStatus } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import type { AnswerLanguage } from '../common/answerLanguage.js';
import { foundAgainLine, IKnownProblem, IMadeProblem, IOtherProblem, IOtherProblemsRecord, IOtherProblemTicket, IProblemFinder, IProblemWithoutTicket, OTHER_PROBLEMS_HERE, otherProblemDescription, readOtherProblemsList, withoutTicket } from '../common/otherProblems.js';

/*
 * CI-313: makes the tickets of the problems a card found beside its task. The user's setting on the card is the consent: no
 * tool of the AI and none of its permissions are used. Protected locations stay closed.
 */

export interface IProblemTicket {
	readonly id: string;
	readonly path: string;
	readonly title: string;
	readonly folder: string;
	/** Not Done, Archived or Removed. */
	readonly open: boolean;
}

/** The tickets of the workspace, as this needs them. */
export interface IProblemTicketStore {
	/** Undefined: there is none (any more), or it is Removed. */
	find(ref: string): Promise<IProblemTicket | undefined>;
	create(o: { readonly parent: IProblemTicket; readonly title: string; readonly description: string; readonly linkTo?: string }): Promise<{ readonly id: string; readonly path: string; readonly warning?: string }>;
	addLine(ticket: IProblemTicket, line: string): Promise<void>;
	isProtected(folder: string): Promise<boolean>;
	readList(ticket: IProblemTicket): Promise<string | undefined>;
	writeList(ticket: IProblemTicket, text: string): Promise<void>;
}

export interface IOtherProblemsHost {
	/** The still open tickets this card made before. */
	known(): Promise<readonly IKnownProblem[]>;
	save(problems: readonly IOtherProblem[], language: AnswerLanguage | undefined): Promise<IOtherProblemsRecord | undefined>;
}

/** One after the other in the window: two cards that end together must not take the same ticket number, or write one list twice. */
const queue = new Sequencer();

/** "2026-12-30 06:31:25" */
export function localTimeText(d: Date): string {
	const two = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

const messageOf = (err: unknown) => err instanceof Error ? err.message : String(err);

export class OtherProblemTickets implements IOtherProblemsHost {
	/**
	 * `place`: the card's setting, not "Do not create".
	 * `own`: the ticket of the card now (it can be moved while the card runs).
	 */
	constructor(private readonly store: IProblemTicketStore, private readonly place: string, private readonly card: { readonly id: string; readonly title: string }, private readonly own: () => Promise<IProblemTicket | undefined>, private readonly at: string) { }

	async known(): Promise<readonly IKnownProblem[]> {
		const own = await this.own();
		return own ? (await this.openOnes(own)).map(({ made: { ticket, key, title, what } }) => ({ ticket, key, title, what })) : [];
	}

	private async openOnes(own: IProblemTicket): Promise<{ readonly made: IMadeProblem; readonly now: IProblemTicket }[]> {
		const mine = readOtherProblemsList(await this.store.readList(own), own.id).made.filter(m => m.card === this.card.id);
		const now = await Promise.all(mine.map(m => this.store.find(m.ticket)));
		return mine.flatMap((made, i) => now[i]?.open ? [{ made, now: now[i] }] : []);
	}

	save(problems: readonly IOtherProblem[], language: AnswerLanguage | undefined): Promise<IOtherProblemsRecord | undefined> {
		return problems.length ? queue.queue(() => this.saveNow(problems, language)) : Promise.resolve(undefined);
	}

	private async saveNow(problems: readonly IOtherProblem[], language: AnswerLanguage | undefined): Promise<IOtherProblemsRecord> {
		const notes: string[] = [], tickets: IOtherProblemTicket[] = [], noTicket: IProblemWithoutTicket[] = [];
		const own = await this.own();
		if (!own) {
			return { tickets, noTicket: problems.map(withoutTicket), notes: ['No tickets were created: the ticket of this card was not found.'] };
		}
		const parent = await this.parentOf(own, notes);
		const open = await this.openOnes(own);
		const finder: IProblemFinder = { card: this.card.title, ticket: own.id, at: this.at, language };
		const done = new Set<string>();
		for (const p of problems) {
			const mark = p.byThisRun ? { byThisRun: true as const } : {};
			const before = tickets.length;
			try {
				const again = open.find(o => o.made.key === p.key) ?? open.find(o => !!p.sameAs && o.made.ticket === p.sameAs);
				if (again) {
					if (!done.has(again.now.id)) {
						if (await this.store.isProtected(again.now.folder)) {
							notes.push(`${again.now.id} is in a protected location, so it was not noted there that the problem was found again.`);
							done.add(again.now.id);
							noTicket.push(withoutTicket(p));
							continue;
						}
						done.add(again.now.id);
						await this.store.addLine(again.now, foundAgainLine(finder));
						tickets.push({ id: again.now.id, path: again.now.path, title: again.now.title, again: true, ...mark });
					}
					continue;
				}
				if (!parent) {
					continue;
				}
				const title = p.title.replace(/\s+/g, ' ').trim();
				const made = await this.store.create({ parent, title, description: otherProblemDescription(p, finder), ...(parent.id !== own.id ? { linkTo: own.path } : {}) });
				tickets.push({ id: made.id, path: made.path, title, ...mark });
				done.add(made.id);
				if (made.warning) {
					notes.push(made.warning);
				}
				const entry: IMadeProblem = { card: this.card.id, ticket: made.id, key: p.key, title, what: p.what };
				// (the same problem twice in one result)
				open.push({ made: entry, now: { id: made.id, path: made.path, title, folder: '', open: true } });
				await this.remember(own, entry);
			} catch (err) {
				notes.push(`The ticket for "${p.title}" was not finished. Original error: ${messageOf(err)}`);
				if (tickets.length === before) {
					noTicket.push(withoutTicket(p));
				}
			}
		}
		if (!parent) {
			const left = problems.filter(p => !open.some(o => o.made.key === p.key || o.made.ticket === p.sameAs));
			if (left.length) {
				notes.push('No tickets were created, because the ticket of this card is in a protected location.');
				noTicket.push(...left.map(withoutTicket));
			}
		}
		return { tickets, ...(noTicket.length ? { noTicket } : {}), ...(notes.length ? { notes } : {}) };
	}

	/** Where new ones go; undefined: nowhere, all of it is protected. */
	private async parentOf(own: IProblemTicket, notes: string[]): Promise<IProblemTicket | undefined> {
		if (this.place !== OTHER_PROBLEMS_HERE) {
			const chosen = await this.store.find(this.place);
			if (chosen && !await this.store.isProtected(chosen.folder)) {
				return chosen;
			}
			notes.push(`${this.place}, the ticket chosen on this card, ${chosen ? 'is in a protected location' : 'does not exist any more'}. New tickets go under ${own.id}, the ticket of this card.`);
		}
		return await this.store.isProtected(own.folder) ? undefined : own;
	}

	/** Written after each ticket: what is made is known also when the program ends in between. */
	private async remember(own: IProblemTicket, entry: IMadeProblem): Promise<void> {
		const { made } = readOtherProblemsList(await this.store.readList(own), own.id);
		await this.store.writeList(own, JSON.stringify({ of: own.id, made: [...made.filter(m => m.card !== entry.card || m.key !== entry.key), entry] }, undefined, 2));
	}
}

const LIST_FILE = 'other_problems.json';

/** The tickets of one workspace on the disk. */
export class WorkspaceProblemTickets implements IProblemTicketStore {
	constructor(private readonly workspace: URI, private readonly engine: TicketDataEngine, private readonly explorer: Pick<IWorkspacesExplorerService, 'getStatusInfoForTicket'>, private readonly files: IFileService, readonly isProtected: (folder: string) => Promise<boolean>) { }

	async find(ref: string): Promise<IProblemTicket | undefined> {
		const id = ref.split('/').pop()!;
		const at = await this.engine.resolveTicketPaths(this.workspace, ref) ?? (id !== ref ? await this.engine.resolveTicketPaths(this.workspace, id) : undefined);
		if (!at || at.ticketId.toLowerCase() !== id.toLowerCase()) {
			return undefined;
		}
		const md = (await this.files.readFile(at.ticketMdUri)).value.toString();
		const category = (await this.explorer.getStatusInfoForTicket(at.folderUri, at.ticketType ?? 'task')).getCategory(readTicketStatus(md));
		if (category === 'Removed') {
			return undefined;
		}
		const title = /^-\s*\*\*Title\*\*:\s*(.*)$/m.exec(await this.textOf(at.readmeMdUri) ?? '')?.[1].trim();
		return { id: at.ticketId, path: this.pathOf(at.folderUri), title: title || at.ticketId, folder: at.folderUri.fsPath, open: category !== 'Done' && category !== 'Archived' };
	}

	private pathOf(folder: URI): string {
		return folder.path.slice(this.workspace.path.length).replace(/^\/+/, '');
	}

	private async textOf(file: URI): Promise<string | undefined> {
		try {
			return (await this.files.readFile(file)).value.toString();
		} catch {
			return undefined;
		}
	}

	async create(o: { readonly parent: IProblemTicket; readonly title: string; readonly description: string; readonly linkTo?: string }) {
		const said = { user_request: 'The setting "Create tickets for other problems under" of the AI Agent card', update_summary: 'Created for a problem an AI Agent card found beside its task', update_details: o.title, update_conclusion: 'Todo' };
		const made = await this.engine.createTicket({
			workspace_id: this.workspace.fsPath, parent_ticket: o.parent.path || '/', ticket_type: 'task', status: 'Todo', title: o.title, description: o.description, ...(o.linkTo ? { link_to: o.linkTo } : {}), worklog_record: said
		}, { normalizeAiText: true });
		const path = this.pathOf(URI.file(made.folder_path)).replace(/\/\.agents(?:\/.*)?$/, '');
		const linkWarning = (made as { readonly link_warning?: string }).link_warning;
		const warnings = linkWarning ? [`${made.ticket_id}: ${linkWarning}`] : [];
		try {
			// a problem that is solved later must not start the ticket of the card again ("Run this ticket after its children finish")
			await this.engine.updateTicket({ workspace_id: this.workspace.fsPath, ticket_id: path, independent_from_parent: true, worklog_record: said });
		} catch (err) {
			warnings.push(`${made.ticket_id} was created, but "Independent from Parent" was not set. Original error: ${messageOf(err)}`);
		}
		return { id: made.ticket_id, path, ...(warnings.length ? { warning: warnings.join(' ') } : {}) };
	}

	async addLine(ticket: IProblemTicket, line: string): Promise<void> {
		const now = await this.engine.getTicketData(this.workspace.fsPath, ticket.path) as { readonly description?: string };
		await this.engine.updateTicket({
			workspace_id: this.workspace.fsPath, ticket_id: ticket.path, updates: { '/Description': [now.description?.trim(), line].filter(Boolean).join('\n') },
			worklog_record: { user_request: 'The setting "Create tickets for other problems under" of the AI Agent card', update_summary: line, update_details: line, update_conclusion: 'The same problem is still there' }
		});
	}

	private listOf(ticket: IProblemTicket): URI {
		return URI.joinPath(URI.file(ticket.folder), '.agents', LIST_FILE);
	}

	readList(ticket: IProblemTicket): Promise<string | undefined> {
		return this.textOf(this.listOf(ticket));
	}

	async writeList(ticket: IProblemTicket, text: string): Promise<void> {
		await this.files.writeFile(this.listOf(ticket), VSBuffer.fromString(text));
	}
}
