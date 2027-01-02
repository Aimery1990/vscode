/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { raceTimeout } from '../../../../base/common/async.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { callChainAiAgentKeys, ISubWorkflowCallChain, runsTogetherOf } from '../common/subWorkflowCallGraph.js';

/** Locks all windows of the program see; a closed window loses them. The second one only says who holds the first. */
const PROJECT_LOCK = 'anyagent.project:', HOLDER_LOCK = 'anyagent.projectHolder:';

export interface ICardOfProject {
	/** See aiAgentLiveRuns.cardKey. */
	readonly key: string;
	readonly chain?: ISubWorkflowCallChain;
	/** How the waiting card names it. */
	readonly title: string;
	/** The folders on the card it may change files in. Not the workspace every card may use: nearly all cards would wait for each other. */
	readonly folders: readonly string[];
	readonly isCancelled: () => boolean;
	/** What the card says while it waits; undefined: it goes on. */
	readonly onWait: (text: string | undefined) => void;
}

/** The lock of one run on one project: held, or waited for. */
interface IHold {
	readonly project: string;
	/** Cards of one run share the project, as before. */
	readonly together: object;
	/** The cards that use it: the lock goes with the last of them. */
	readonly cards: Map<string, { readonly key: string; readonly unsay: () => void }>;
	isHeld: boolean;
	readonly held: Promise<void>;
	readonly release: () => void;
}

const nameOf = (title: string) => {
	const t = title.replace(/\s+/g, ' ').trim();
	return t.length > 60 ? `${t.slice(0, 59)}…` : t;
};

/**
 * CI-359: cards that change files of the same git repository work one after another. A check puts files back to how they were
 * before, builds and runs them: a second card at work there would lose files or try half a change. Who comes later waits until
 * the card before it has ended, however it ended.
 *
 * No two cards wait for each other: the cards of one run (the nodes of a workflow) share the project, a card that a working
 * card started does not wait while that one holds a project, and who needs several projects takes them in one order.
 */
export class ProjectTurns {
	private readonly holds = new Set<IHold>();

	constructor(private readonly files: Pick<IFileService, 'exists' | 'realpath' | 'resolve'>, private readonly look = 500) { }

	/** Returns when the card may begin, or was cancelled. The result is called when its run is over. */
	async enter(card: ICardOfProject): Promise<() => void> {
		const locks = mainWindow.navigator?.locks;
		const projects = locks && card.folders.length ? await this.projectsOf(card.folders) : [];
		const id = generateUuid(), mine: IHold[] = [], together = card.chain ? runsTogetherOf(card.chain) : {};
		const leave = () => mine.splice(0).forEach(h => this.leave(h, id));
		const above = card.chain ? callChainAiAgentKeys(card.chain.frames).filter(k => k !== card.key) : [];
		let waits: string | undefined;
		for (const project of projects) {
			let hold = [...this.holds].find(h => h.project === project && h.together === together);
			const isBelow = card.chain?.isBelowAnyCard || [...this.holds].some(h => h.isHeld && [...h.cards.values()].some(c => above.includes(c.key)));
			if (card.isCancelled() || !hold && isBelow && !await this.isFree(project)) {
				continue;
			}
			hold ??= this.ask(locks!, project, together);
			hold.cards.set(id, { key: card.key, unsay: () => { } });
			mine.push(hold);
			while (!hold.isHeld && !card.isCancelled()) {
				await raceTimeout(hold.held, waits ? this.look : Math.min(this.look, 50));
				const text = hold.isHeld ? undefined : `Waits for ${await this.holderOf(project) ?? 'another card'} to finish. Both change the same project.`;
				if (text && text !== waits && !hold.isHeld) {
					card.onWait(waits = text);
				}
			}
			if (hold.isHeld) {
				hold.cards.set(id, { key: card.key, unsay: this.lock(locks!, HOLDER_LOCK + JSON.stringify([project, nameOf(card.title), id])).release });
			}
		}
		if (card.isCancelled()) {
			leave();
		}
		if (waits) {
			card.onWait(undefined);
		}
		return leave;
	}

	private ask(locks: LockManager, project: string, together: object): IHold {
		const { held, release } = this.lock(locks, PROJECT_LOCK + project);
		const hold: IHold = { project, together, cards: new Map(), isHeld: false, held, release };
		void held.then(() => { hold.isHeld = true; });
		this.holds.add(hold);
		return hold;
	}

	private leave(hold: IHold, id: string): void {
		hold.cards.get(id)?.unsay();
		hold.cards.delete(id);
		if (!hold.cards.size && this.holds.delete(hold)) {
			hold.release();
		}
	}

	/** `release` also takes back a lock that is still waited for. */
	private lock(locks: LockManager, name: string): { readonly held: Promise<void>; readonly release: () => void } {
		const waiting = new AbortController();
		let end = () => { };
		const over = new Promise<void>(resolve => { end = resolve; });
		const held = new Promise<void>(resolve => {
			// (a lock that cannot be asked for holds nobody up)
			locks.request(name, { signal: waiting.signal }, () => { resolve(); return over; }).catch(() => resolve());
		});
		return { held, release: () => { end(); waiting.abort(); } };
	}

	private async heldLocks(): Promise<readonly string[]> {
		try {
			return (await mainWindow.navigator.locks.query()).held?.flatMap(l => l.name ? [l.name] : []) ?? [];
		} catch {
			return [];
		}
	}

	private async isFree(project: string): Promise<boolean> {
		return !(await this.heldLocks()).includes(PROJECT_LOCK + project);
	}

	private async holderOf(project: string): Promise<string | undefined> {
		for (const name of await this.heldLocks()) {
			if (name.startsWith(HOLDER_LOCK)) {
				const [of, title] = JSON.parse(name.slice(HOLDER_LOCK.length)) as string[];
				if (of === project) {
					return title;
				}
			}
		}
		return undefined;
	}

	/** The git repositories the folders lie in, or that lie in them up to two levels down, by their real places. */
	private async projectsOf(folders: readonly string[]): Promise<string[]> {
		const out = new Set<string>();
		const isProject = (folder: URI) => this.files.exists(joinPath(folder, '.git')).catch(() => false);
		const down = async (folder: URI, levels: number): Promise<void> => {
			const inside = (await this.files.resolve(folder).catch(() => undefined))?.children?.filter(c => c.isDirectory && !c.isSymbolicLink && !/^(\..*|node_modules)$/.test(c.name)) ?? [];
			await Promise.all(inside.map(async c => {
				if (await isProject(c.resource)) {
					out.add(c.resource.fsPath);
				} else if (levels > 1) {
					await down(c.resource, levels - 1);
				}
			}));
		};
		for (const folder of folders) {
			const real = await this.files.realpath(URI.file(folder)).catch(() => undefined) ?? URI.file(folder);
			let around: URI | undefined = real;
			while (around && !await isProject(around)) {
				const parent = dirname(around);
				around = parent.path === around.path ? undefined : parent;
			}
			if (around) {
				out.add(around.fsPath);
			} else {
				await down(real, 2);
			}
		}
		return [...out].sort();
	}
}
