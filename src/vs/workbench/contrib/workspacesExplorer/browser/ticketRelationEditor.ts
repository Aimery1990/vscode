/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { raceTimeout } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { parseTicketRelationEntries, sameTicketId, ticketIdOfRef } from '../common/ticketRelations.js';
import { hiddenPickTicketsLine } from '../common/ticketWaitGraph.js';
import { ensureThemedControlRules, THEMED_DESCRIPTION_COLOR, THEMED_INPUT_COLORS, THEMED_MENU_COLORS, THEMED_PRIMARY_BUTTON_COLORS, THEMED_SECONDARY_BUTTON_COLORS, themedOverlayHost } from './workspaceLabelsEditor.js';

/*
 * UI-98 / UI-99: the small editors of the ticket page's relation lists (Depends On, Link To; UI-98b: Linked By is read-only) and of the
 * Current AI Agent. One shared control: a text box with the entries (typed IDs still work, invalid entries keep their
 * marker) and a ticket picker below it (search by ID or title, click to add; several in a row). UI-102: the picker
 * offers the tickets of every managed workspace, grouped, the current workspace first. UI-105: it lists the current
 * workspace's most recently updated tickets at once (from the Workspaces tree's cached ticket index); the other
 * workspaces are loaded only on a search or "Show tickets from other workspaces", each listed as it arrives.
 */

/** A ticket the picker offers. */
export interface ITicketPickCandidate {
	readonly id: string;
	/** What is added to the list: the ID, or the Ticket Path when the ID is used by more than one folder. */
	readonly ref: string;
	readonly title: string;
	readonly type: string;
	readonly ticketPath: string;
	/** UI-102: the group the picker shows it under (`Workspace name (CODE)`); undefined: a single unnamed group. */
	readonly group?: string;
	/** UI-102: the ticket is in another workspace than the edited ticket. */
	readonly otherWorkspace?: boolean;
	/** UI-105: Last Updated At (else Created At), epoch ms; undefined when unknown. */
	readonly updated?: number;
	/** CI-135: the ticket's folder (to leave out the tickets the picker must not offer). */
	readonly folderUri?: URI;
}

/** The fields of a scanned ticket the picker needs (see `IWorkspaceTicket`, `IRelationPickTicket`). */
export interface ITicketPickSource {
	readonly id: string;
	readonly title: string;
	readonly type: string;
	readonly ticketPath: string;
	readonly folderUri: URI;
	readonly removed: boolean;
	readonly isWorkspaceRoot: boolean;
	/** UI-105: Last Updated At (else Created At), epoch ms. */
	readonly updated?: number;
}

/** How many tickets use each ID (case-insensitive). */
function idCounts(tickets: readonly ITicketPickSource[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const t of tickets) {
		const k = t.id.trim().toLowerCase();
		counts.set(k, (counts.get(k) ?? 0) + 1);
	}
	return counts;
}

/**
 * The tickets a relation editor of the ticket at `self` offers: every ticket of the workspace but the ticket itself,
 * the workspace root and Removed tickets. With `pathForSharedIds`, a ticket whose ID is used by more than one folder
 * is offered by its Ticket Path (the relation tools need it to name exactly one ticket).
 */
export function ticketPickCandidates(tickets: readonly ITicketPickSource[], self: URI | undefined, pathForSharedIds: boolean): ITicketPickCandidate[] {
	const counts = pathForSharedIds ? idCounts(tickets) : undefined;
	return tickets
		.filter(t => !t.isWorkspaceRoot && !t.removed && !(self && isEqual(t.folderUri, self)) && !!t.id)
		.map(t => {
			const shared = !!counts && (counts.get(t.id.trim().toLowerCase()) ?? 0) > 1;
			return { id: t.id, ref: shared ? t.ticketPath : t.id, title: t.title, type: t.type, ticketPath: t.ticketPath, folderUri: t.folderUri, ...(t.updated !== undefined ? { updated: t.updated } : {}) };
		});
}

/** UI-102: one workspace of the picker (see `IRelationWorkspace`). */
export interface ITicketPickWorkspace {
	readonly name: string;
	readonly code: string;
	readonly isCurrent: boolean;
	readonly tickets: readonly ITicketPickSource[];
}

/** UI-102: the group header of a workspace: its name and code (`Demo Workspace (DEMOW)`). */
export function ticketPickGroupLabel(ws: Pick<ITicketPickWorkspace, 'name' | 'code'>): string {
	return ws.code && ws.code !== ws.name ? `${ws.name} (${ws.code})` : ws.name;
}

/**
 * UI-102 / UI-105: the tickets of other workspaces the relation editors offer, in workspace order. A ticket of another
 * workspace is named by its bare ID, so it is offered only when that ID names it alone: not when the current
 * workspace (`local`) has a ticket with the same ID, nor when the ID is used more than once in the other workspaces
 * (relations store bare IDs). Linear in the number of tickets (UI-105: no pairwise comparison).
 */
export function otherWorkspacePickCandidates(local: readonly ITicketPickSource[], others: readonly Pick<ITicketPickWorkspace, 'name' | 'code' | 'tickets'>[], self: URI | undefined): ITicketPickCandidate[] {
	const localIds = idCounts(local);
	const elsewhere = idCounts(others.flatMap(w => w.tickets));
	const out: ITicketPickCandidate[] = [];
	for (const ws of others) {
		const group = ticketPickGroupLabel(ws);
		for (const t of ws.tickets) {
			if (t.isWorkspaceRoot || t.removed || !t.id || (self && isEqual(t.folderUri, self))) {
				continue;
			}
			const k = t.id.trim().toLowerCase();
			if (localIds.has(k) || (elsewhere.get(k) ?? 0) > 1) {
				continue;
			}
			out.push({ id: t.id, ref: t.id, title: t.title, type: t.type, ticketPath: t.ticketPath, folderUri: t.folderUri, group, otherWorkspace: true, ...(t.updated !== undefined ? { updated: t.updated } : {}) });
		}
	}
	return out;
}

/**
 * UI-102: the tickets the relation editors offer, across every managed workspace: the current workspace first (see
 * {@link ticketPickCandidates}), then the others in order (see {@link otherWorkspacePickCandidates}).
 */
export function workspacePickCandidates(workspaces: readonly ITicketPickWorkspace[], self: URI | undefined, pathForSharedIds: boolean): ITicketPickCandidate[] {
	const current = workspaces.find(w => w.isCurrent);
	const out: ITicketPickCandidate[] = current ? ticketPickCandidates(current.tickets, self, pathForSharedIds).map(c => ({ ...c, group: ticketPickGroupLabel(current) })) : [];
	out.push(...otherWorkspacePickCandidates(current?.tickets ?? [], workspaces.filter(w => !w.isCurrent), self));
	return out;
}

/**
 * UI-105: the candidates newest first (Last Updated At, else Created At), each group kept together in its first-seen
 * order; tickets without a date keep their order after the dated ones of their group.
 */
export function newestFirst(candidates: readonly ITicketPickCandidate[]): ITicketPickCandidate[] {
	const groups: string[] = [];
	for (const c of candidates) {
		if (!groups.includes(c.group ?? '')) {
			groups.push(c.group ?? '');
		}
	}
	return candidates
		.map((c, i) => ({ c, i, g: groups.indexOf(c.group ?? '') }))
		.sort((a, b) => a.g - b.g || (b.c.updated ?? -Infinity) - (a.c.updated ?? -Infinity) || a.i - b.i)
		.map(x => x.c);
}

/** UI-105: the lower-cased text a candidate is searched in, built once per candidate. */
const haystacks = new WeakMap<ITicketPickCandidate, string>();
function haystackOf(c: ITicketPickCandidate): string {
	let h = haystacks.get(c);
	if (h === undefined) {
		h = `${c.id} ${c.title} ${c.ticketPath} ${c.group ?? ''}`.toLowerCase();
		haystacks.set(c, h);
	}
	return h;
}

/** Whether a candidate is already in the list text (valid or invalid entry; by Ticket Path or by ID). */
function isListed(c: ITicketPickCandidate, listed: readonly string[]): boolean {
	return listed.some(l => /[/\\]/.test(l) ? !c.otherWorkspace && l.replace(/^[/\\]+/, '') === c.ticketPath.replace(/^[/\\]+/, '') : sameTicketId(l, c.id));
}

/**
 * The candidates matching `query` (every word in the ID, title, Ticket Path or workspace, case-insensitive) that are
 * not in the list text yet, in order (UI-102: the current workspace first), at most `max`; `more` counts the matches
 * left out.
 */
export function filterTicketPickCandidates(candidates: readonly ITicketPickCandidate[], query: string, listText: string, max = 50): { shown: ITicketPickCandidate[]; more: number } {
	const listed = parseTicketRelationEntries(listText).map(e => e.id);
	const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const matches = candidates.filter(c => !isListed(c, listed) && (words.length === 0 || words.every(w => haystackOf(c).includes(w))));
	return { shown: matches.slice(0, max), more: Math.max(0, matches.length - max) };
}

/** The list text with `ref` added at the end (`A, B` + `C` -> `A, B, C`); unchanged when it is listed already. */
export function appendRelationRef(listText: string, ref: string): string {
	const text = listText.trim().replace(/[,;\s]+$/, '');
	if (parseTicketRelationEntries(text).some(e => sameTicketId(e.id, ref) || sameTicketId(ticketIdOfRef(e.id), ref))) {
		return text;
	}
	return text && !/^none$/i.test(text) ? `${text}, ${ref}` : ref;
}

export interface ITicketRelationEditorOptions {
	readonly anchor: HTMLElement;
	/** The field name, shown as the editor title (`Depends On`, `Link To`). */
	readonly field: string;
	/** CSS class of the editor (e.g. `ticket-depends-on-editor`). */
	readonly className: string;
	readonly text: string;
	readonly placeholder: string;
	readonly inputLabel: string;
	/** One short line under the title, e.g. what saving also changes. */
	readonly hint?: string;
	/** Controls between the picker and the buttons (e.g. a checkbox). */
	readonly extra?: readonly HTMLElement[];
	/** CI-313: exactly one ticket: a click in the picker replaces what is in the box. */
	readonly one?: boolean;
	/**
	 * UI-105: what the picker offers. The current workspace's tickets are loaded at once (its most recent ones shown);
	 * the other workspaces only when the person searches or asks for them, each listed as soon as it arrives.
	 */
	readonly loadPicker: () => Promise<ITicketPickSetup>;
	/** Saves the list text; returns an error to show in the editor (it stays open, nothing is saved), else undefined. */
	readonly save: (text: string) => Promise<string | undefined>;
}

/** UI-105: a workspace of the picker; its tickets are read only when `loadTickets` is called. */
export interface ITicketPickWorkspaceRef {
	readonly name: string;
	readonly code: string;
	/** `partial`: not every ticket could be listed (a very large workspace). */
	loadTickets(): Promise<{ readonly tickets: readonly ITicketPickSource[]; readonly partial?: boolean }>;
}

/** UI-105: the picker's workspaces (see {@link ITicketRelationEditorOptions.loadPicker}). */
export interface ITicketPickSetup {
	/** The edited ticket's folder (never offered). */
	readonly self: URI | undefined;
	/** Offer a ticket of the current workspace whose ID is used by more than one folder by its Ticket Path. */
	readonly pathForSharedIds: boolean;
	readonly current: ITicketPickWorkspaceRef | undefined;
	readonly others: readonly ITicketPickWorkspaceRef[];
	/**
	 * CI-135: tickets the picker does not offer (picking them would make tickets wait for each other, or link both
	 * ways); a line under the list says how many and why. Loaded next to the tickets; until it arrives none is hidden.
	 */
	readonly hidden?: { readonly kind: 'cycle' | 'mutual'; load(): Promise<readonly URI[]> };
}

/** UI-105: how many of the current workspace's tickets the picker lists before a search (the most recently updated). */
export const TICKET_PICK_RECENT_COUNT = 30;
/** UI-105: how many matches of a search the picker lists per workspace. */
export const TICKET_PICK_MATCH_COUNT = 50;
/** UI-105: a workspace whose tickets have not arrived after this long is reported, not waited for. */
const TICKET_PICK_LOAD_TIMEOUT_MS = 30000;

/** Loads a workspace's tickets; never rejects and never waits forever. */
async function loadPickTickets(ws: ITicketPickWorkspaceRef): Promise<{ tickets: readonly ITicketPickSource[]; partial: boolean; error?: string }> {
	try {
		const r = await raceTimeout(ws.loadTickets(), TICKET_PICK_LOAD_TIMEOUT_MS);
		return r ? { tickets: r.tickets, partial: !!r.partial } : { tickets: [], partial: false, error: 'it took too long to load' };
	} catch (err) {
		return { tickets: [], partial: false, error: err instanceof Error ? err.message : String(err) };
	}
}

export interface ITicketPopover {
	readonly element: HTMLElement;
	close(): void;
}

function iconButton(icon: ThemeIcon, title: string, primary: boolean): HTMLButtonElement {
	return $<HTMLButtonElement>(`button.${primary ? 'anyag-btn-primary' : 'anyag-btn-secondary'}`, { type: 'button', title, 'aria-label': title, style: `display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 24px; padding: 0; border-radius: 4px; cursor: pointer; ${primary ? THEMED_PRIMARY_BUTTON_COLORS : THEMED_SECONDARY_BUTTON_COLORS}` },
		$('span' + ThemeIcon.asCSSSelector(icon), { style: 'font-size: 13px; pointer-events: none;' })
	);
}

/** Places a fixed popover under `anchor` (above it when there is no room below) and closes it on an outside click. */
function placePopover(anchor: HTMLElement, el: HTMLElement, width: number, onOutside: (e: MouseEvent) => void): void {
	const rect = anchor.getBoundingClientRect();
	const left = Math.max(8, Math.min(Math.round(rect.right - width), mainWindow.innerWidth - width - 8));
	el.style.left = `${left}px`;
	el.style.top = `${Math.round(rect.bottom + 4)}px`;
	ensureThemedControlRules();
	themedOverlayHost(anchor).appendChild(el);
	const h = el.offsetHeight;
	if (rect.bottom + 4 + h > mainWindow.innerHeight - 8) {
		el.style.top = `${Math.max(8, Math.round(Math.min(rect.top - 4 - h, mainWindow.innerHeight - 8 - h)))}px`;
	}
	mainWindow.document.addEventListener('mousedown', onOutside, true);
}

const ERROR_STYLE = 'display: none; padding: 5px 7px; border-radius: 4px; font-size: 11.5px; line-height: 1.4; white-space: pre-wrap; color: var(--vscode-errorForeground); background: var(--vscode-inputValidation-errorBackground, rgba(239, 68, 68, 0.1)); border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));';

/**
 * The relation list editor (UI-99): the entries as text (typed IDs work; invalid entries show with their marker and
 * stay unless deleted), a ticket picker below (search by ID or title; a click adds the ticket, so several can be added
 * in a row) and Cancel / Save. An error of `save` is shown in the editor, which stays open.
 */
export function showTicketRelationEditor(o: ITicketRelationEditorOptions): ITicketPopover {
	const doc = mainWindow.document;
	const width = 320;
	const input = $<HTMLInputElement>('input.anyag-themed-input.ticket-relation-editor-input', { type: 'text', placeholder: o.placeholder, 'aria-label': o.inputLabel, style: `width: 100%; box-sizing: border-box; padding: 4px 6px; border-radius: 4px; font-size: 12px; ${THEMED_INPUT_COLORS}` });
	input.value = o.text;
	const search = $<HTMLInputElement>('input.anyag-themed-input.ticket-relation-picker-search', { type: 'search', placeholder: 'Search tickets by ID or title', 'aria-label': `Search tickets to add to ${o.field}`, style: `width: 100%; box-sizing: border-box; padding: 4px 6px; border-radius: 4px; font-size: 12px; ${THEMED_INPUT_COLORS}` });
	const list = $('div.ticket-relation-picker-list', { role: 'listbox', 'aria-label': `Tickets to add to ${o.field}`, style: 'max-height: 168px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px;' });
	const status = $('div.ticket-relation-picker-status', { role: 'status', style: `font-size: 11px; line-height: 1.4; padding: 2px 4px; white-space: pre-line; ${THEMED_DESCRIPTION_COLOR}` }, 'Loading this workspace\'s tickets...');
	// UI-105: the other workspaces are loaded only when asked (or on a search)
	const othersBtn = $<HTMLButtonElement>('button.anyag-btn-secondary.ticket-relation-picker-other-workspaces', { type: 'button', style: `display: none; align-self: flex-start; padding: 3px 8px; border-radius: 4px; font-size: 11.5px; cursor: pointer; ${THEMED_SECONDARY_BUTTON_COLORS}` }, 'Show tickets from other workspaces');
	const error = $('div.ticket-relation-editor-error', { role: 'alert', style: ERROR_STYLE });
	const saveBtn = iconButton(Codicon.check, o.one ? 'Save' : `Save ${o.field}`, true);
	const cancelBtn = iconButton(Codicon.close, 'Cancel', false);
	const editor = $(`div.ticket-relation-editor.${o.className}`, { role: 'dialog', 'aria-label': o.field, style: `position: fixed; width: ${width}px; z-index: 10000; box-sizing: border-box; padding: 10px; display: flex; flex-direction: column; gap: 8px; border-radius: 8px; font-size: 12px; ${THEMED_MENU_COLORS}` },
		$('div', { style: 'font-weight: 600;' }, o.field),
		...(o.hint ? [$('div', { style: `font-size: 11px; line-height: 1.4; margin-top: -4px; ${THEMED_DESCRIPTION_COLOR}` }, o.hint)] : []),
		input,
		$('div.ticket-relation-picker', { style: 'display: flex; flex-direction: column; gap: 4px; padding: 6px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35));' },
			$('div', { style: `font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; ${THEMED_DESCRIPTION_COLOR}` }, o.one ? 'Choose a ticket' : 'Add tickets'),
			search,
			list,
			status,
			othersBtn
		),
		...(o.extra ?? []),
		error,
		$('div', { style: 'display: flex; justify-content: flex-end; gap: 6px;' }, cancelBtn, saveBtn)
	);

	// UI-105: the current workspace's tickets come first (its most recent ones before a search); the other workspaces
	// are read only on a search or the button, each listed as soon as it arrives. Every load ends in a list or a message.
	let setup: ITicketPickSetup | undefined;
	let setupError: string | undefined;
	let localSources: readonly ITicketPickSource[] | undefined;
	let local: ITicketPickCandidate[] = [];
	let localError: string | undefined;
	let othersState: 'idle' | 'loading' | 'done' = 'idle';
	const othersLoaded: (readonly ITicketPickSource[] | undefined)[] = [];
	const othersFailed: string[] = [];
	const partial: string[] = [];
	let others: ITicketPickCandidate[] = [];
	// CI-135: the tickets not offered (their folder paths) and the line saying why
	let hiddenPaths = new Set<string>();
	let hiddenLine = '';
	const offered = (c: ITicketPickCandidate) => !c.folderUri || !hiddenPaths.has(c.folderUri.path);
	const rebuildOthers = () => {
		const s = setup;
		if (!s) {
			return;
		}
		const loaded = s.others.flatMap((ws, i) => othersLoaded[i] ? [{ name: ws.name, code: ws.code, tickets: othersLoaded[i]! }] : []);
		others = newestFirst(otherWorkspacePickCandidates(localSources ?? [], loaded, s.self));
	};
	const loadOthers = () => {
		const s = setup;
		if (!s || othersState !== 'idle' || s.others.length === 0) {
			return;
		}
		othersState = 'loading';
		let pending = s.others.length;
		s.others.forEach((ws, i) => {
			void loadPickTickets(ws).then(r => {
				othersLoaded[i] = r.tickets;
				if (r.error) {
					othersFailed.push(`${ticketPickGroupLabel(ws)} (${r.error})`);
				}
				if (r.partial) {
					partial.push(ticketPickGroupLabel(ws));
				}
				if (--pending === 0) {
					othersState = 'done';
				}
				rebuildOthers();
				render();
			});
		});
	};

	let items: HTMLElement[] = [];
	const render = () => {
		clearNode(list);
		items = [];
		const query = search.value.trim();
		const limit = query ? TICKET_PICK_MATCH_COUNT : TICKET_PICK_RECENT_COUNT;
		const mine = filterTicketPickCandidates(local.filter(offered), query, input.value, limit);
		const shown = [...mine.shown];
		let more = mine.more;
		if (othersState !== 'idle') {
			// each other workspace lists up to `limit` of its own tickets / matches
			for (const group of [...new Set(others.map(c => c.group ?? ''))]) {
				const r = filterTicketPickCandidates(others.filter(c => (c.group ?? '') === group && offered(c)), query, input.value, limit);
				shown.push(...r.shown);
				more += r.more;
			}
		}
		// UI-102: a header per workspace (the current one first) once tickets of other workspaces are offered
		const grouped = othersState !== 'idle' && others.length > 0;
		let lastGroup: string | undefined;
		for (const c of shown) {
			if (grouped && c.group !== lastGroup) {
				lastGroup = c.group;
				append(list, $('div.ticket-relation-picker-group', { role: 'presentation', 'data-other-workspace': String(!!c.otherWorkspace), style: `font-size: 10.5px; font-weight: 600; padding: 4px 6px 2px; ${THEMED_DESCRIPTION_COLOR}` }, c.group ?? ''));
			}
			const item = append(list, $('div.anyag-menu-row.ticket-relation-picker-item', { role: 'option', tabindex: '-1', 'data-ticket-id': c.id, 'data-ticket-ref': c.ref, title: `${o.one ? 'Choose' : 'Add'} ${c.ref}${c.title ? `: ${c.title}` : ''}`, style: 'display: flex; align-items: center; gap: 6px; padding: 3px 6px; border-radius: 4px; cursor: pointer; outline-offset: -1px;' },
				$('span' + ThemeIcon.asCSSSelector(o.one ? Codicon.arrowRight : Codicon.add), { style: 'font-size: 12px; flex-shrink: 0; pointer-events: none;' }),
				$('span', { style: 'font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; font-weight: 600; flex-shrink: 0;' }, c.ref),
				$('span', { style: `flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; ${THEMED_DESCRIPTION_COLOR}` }, c.title)
			));
			if (c.otherWorkspace) {
				item.setAttribute('data-other-workspace', 'true');
			}
			item.onmousedown = e => e.preventDefault();
			item.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				input.value = o.one ? c.ref : appendRelationRef(input.value, c.ref);
				render();
				search.focus();
			};
			items.push(item);
		}
		const lines: string[] = [];
		const othersPending = othersState === 'loading';
		if (setupError !== undefined) {
			lines.push(`Could not load the tickets: ${setupError}`);
		} else if (!setup || localSources === undefined) {
			lines.push('Loading this workspace\'s tickets...');
		} else {
			if (localError !== undefined) {
				lines.push(`Could not load this workspace's tickets: ${localError}`);
			}
			if (shown.length === 0 && !(othersPending && query)) {
				const anyTicket = local.length > 0 || others.length > 0;
				lines.push(query ? 'No matching tickets.' : anyTicket ? 'Every ticket is in the list.' : othersState === 'idle' && setup.others.length > 0 ? 'No other tickets in this workspace.' : 'No other tickets.');
			} else if (more > 0) {
				lines.push(query ? `${more} more: refine the search.` : `Showing the ${TICKET_PICK_RECENT_COUNT} most recently updated tickets. Search to find others.`);
			}
		}
		if (hiddenLine) {
			lines.push(hiddenLine);
		}
		if (othersPending) {
			const done = othersLoaded.filter(Boolean).length;
			lines.push(`Loading tickets of other workspaces (${done} of ${setup?.others.length ?? 0} done)...`);
		}
		if (othersFailed.length > 0) {
			lines.push(`Could not load the tickets of ${othersFailed.join(', ')}.`);
		}
		if (partial.length > 0) {
			lines.push(`${partial.join(', ')}: not every ticket could be listed (a very large workspace). Type the ID in the box above.`);
		}
		status.textContent = lines.join('\n');
		status.style.display = status.textContent ? 'block' : 'none';
		othersBtn.style.display = setup && setupError === undefined && setup.others.length > 0 && othersState === 'idle' ? 'inline-block' : 'none';
	};
	void (async () => {
		try {
			setup = await o.loadPicker();
		} catch (err) {
			setupError = err instanceof Error ? err.message : String(err);
			render();
			return;
		}
		const s = setup;
		render();
		if (s.hidden) {
			const kind = s.hidden.kind;
			void s.hidden.load().then(folders => {
				hiddenPaths = new Set(folders.map(f => f.path));
				hiddenLine = hiddenPickTicketsLine(hiddenPaths.size, kind);
				render();
			}, () => { /* nothing hidden: a save still checks every entry */ });
		}
		if (!s.current) {
			localSources = [];
		} else {
			const r = await loadPickTickets(s.current);
			localSources = r.tickets;
			localError = r.error;
			if (r.partial) {
				partial.unshift(ticketPickGroupLabel(s.current));
			}
			const group = ticketPickGroupLabel(s.current);
			local = newestFirst(ticketPickCandidates(r.tickets, s.self, s.pathForSharedIds).map(c => ({ ...c, group })));
		}
		rebuildOthers();
		if (search.value.trim()) {
			loadOthers();
		}
		render();
	})();
	othersBtn.onclick = e => {
		e.preventDefault();
		loadOthers();
		render();
		search.focus();
	};

	const close = () => {
		doc.removeEventListener('mousedown', onOutside, true);
		editor.remove();
	};
	const onOutside = (e: MouseEvent) => {
		if (!editor.contains(e.target as Node) && !o.anchor.contains(e.target as Node)) {
			close();
		}
	};
	let saving = false;
	const save = async () => {
		if (saving) {
			return;
		}
		saving = true;
		saveBtn.disabled = true;
		error.style.display = 'none';
		try {
			const problem = await o.save(input.value);
			if (problem) {
				error.textContent = problem;
				error.style.display = 'block';
			} else {
				close();
			}
		} catch (err) {
			error.textContent = err instanceof Error ? err.message : String(err);
			error.style.display = 'block';
		} finally {
			saving = false;
			saveBtn.disabled = false;
		}
	};
	saveBtn.onclick = () => { void save(); };
	cancelBtn.onclick = () => close();
	input.oninput = () => render();
	search.oninput = () => {
		if (search.value.trim()) {
			loadOthers();
		}
		render();
	};
	editor.onkeydown = e => {
		e.stopPropagation();
		const idx = items.indexOf(doc.activeElement as HTMLElement);
		if (e.key === 'Escape') {
			e.preventDefault();
			close();
			o.anchor.focus();
		} else if (e.key === 'Enter' && e.target === input) {
			e.preventDefault();
			void save();
		} else if (e.key === 'Enter' && (e.target === search || idx !== -1)) {
			e.preventDefault();
			(idx !== -1 ? items[idx] : items[0])?.click();
		} else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.target === search || idx !== -1) && items.length > 0) {
			e.preventDefault();
			if (idx === -1) {
				items[e.key === 'ArrowDown' ? 0 : items.length - 1].focus();
			} else {
				const next = idx + (e.key === 'ArrowDown' ? 1 : -1);
				(next < 0 || next >= items.length ? search : items[next]).focus();
			}
		}
	};
	placePopover(o.anchor, editor, width, onOutside);
	input.focus();
	return { element: editor, close };
}

export interface IValuePickerOption {
	readonly value: string;
	readonly label: string;
	readonly detail?: string;
}

export interface IValuePickerOptions {
	readonly anchor: HTMLElement;
	readonly title: string;
	readonly className: string;
	readonly current: string | undefined;
	readonly options: readonly IValuePickerOption[];
	/** The first row: picking it clears the value (e.g. `Unassigned`); none when the value cannot be cleared. */
	readonly unsetLabel?: string;
	readonly placeholder: string;
	/** Saves the picked value (undefined: cleared); returns an error to show in the picker, else undefined. */
	readonly pick: (value: string | undefined) => Promise<string | undefined>;
}

/**
 * A single-choice picker with a search box (UI-98, Current AI Agent): the "unset" row, the options matching the
 * search and, when the typed text is no option, a "Use ..." row for it. A click saves; an error stays in the picker.
 */
export function showValuePicker(o: IValuePickerOptions): ITicketPopover {
	const doc = mainWindow.document;
	const width = 260;
	const search = $<HTMLInputElement>('input.anyag-themed-input.value-picker-search', { type: 'text', placeholder: o.placeholder, 'aria-label': o.placeholder, style: `width: 100%; box-sizing: border-box; padding: 4px 6px; border-radius: 4px; font-size: 12px; ${THEMED_INPUT_COLORS}` });
	const list = $('div.value-picker-list', { role: 'listbox', 'aria-label': o.title, style: 'max-height: 220px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px;' });
	const error = $('div.value-picker-error', { role: 'alert', style: ERROR_STYLE });
	const picker = $(`div.value-picker.${o.className}`, { role: 'dialog', 'aria-label': o.title, style: `position: fixed; width: ${width}px; z-index: 10000; box-sizing: border-box; padding: 8px; display: flex; flex-direction: column; gap: 6px; border-radius: 8px; font-size: 12px; ${THEMED_MENU_COLORS}` },
		$('div', { style: `font-size: 10.5px; padding: 0 2px; text-transform: uppercase; letter-spacing: 0.04em; ${THEMED_DESCRIPTION_COLOR}` }, o.title),
		search,
		list,
		error
	);
	let items: HTMLElement[] = [];
	const isCurrent = (v: string | undefined) => (v ?? '').toLowerCase() === (o.current ?? '').toLowerCase();
	const row = (label: string, value: string | undefined, detail?: string, icon?: ThemeIcon) => {
		const current = isCurrent(value);
		const item = append(list, $('div.anyag-menu-row.value-picker-item', { role: 'option', tabindex: '-1', 'aria-selected': String(current), 'data-value': value ?? '', title: detail ? `${label} (${detail})` : label, style: `display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 4px; cursor: pointer; outline-offset: -1px;${current ? ' background: var(--vscode-list-inactiveSelectionBackground, rgba(128, 128, 128, 0.16));' : ''}` },
			$('span' + ThemeIcon.asCSSSelector(icon ?? Codicon.check), { style: `font-size: 12px; width: 14px; flex-shrink: 0; visibility: ${current || icon ? 'visible' : 'hidden'};` }),
			$('span', { style: `flex-shrink: 0;${current ? ' font-weight: 700;' : ''}` }, label),
			...(detail ? [$('span', { style: `flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; ${THEMED_DESCRIPTION_COLOR}` }, detail)] : [])
		));
		item.onmouseenter = () => item.focus();
		item.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			void choose(value);
		};
		items.push(item);
	};
	const render = () => {
		clearNode(list);
		items = [];
		const q = search.value.trim();
		const words = q.toLowerCase().split(/\s+/).filter(Boolean);
		if (!q && o.unsetLabel) {
			row(o.unsetLabel, undefined);
		}
		const shown = o.options.filter(op => words.every(w => `${op.label} ${op.detail ?? ''}`.toLowerCase().includes(w)));
		for (const op of shown) {
			row(op.label, op.value, op.detail);
		}
		if (q && !o.options.some(op => op.value.toLowerCase() === q.toLowerCase())) {
			row(`Use "${q}"`, q, undefined, Codicon.add);
		}
	};
	const close = () => {
		doc.removeEventListener('mousedown', onOutside, true);
		picker.remove();
	};
	const onOutside = (e: MouseEvent) => {
		if (!picker.contains(e.target as Node) && !o.anchor.contains(e.target as Node)) {
			close();
		}
	};
	let busy = false;
	const choose = async (value: string | undefined) => {
		if (busy) {
			return;
		}
		busy = true;
		error.style.display = 'none';
		try {
			const problem = await o.pick(value);
			if (problem) {
				error.textContent = problem;
				error.style.display = 'block';
			} else {
				close();
			}
		} finally {
			busy = false;
		}
	};
	search.oninput = () => render();
	picker.onkeydown = e => {
		e.stopPropagation();
		const idx = items.indexOf(doc.activeElement as HTMLElement);
		if (e.key === 'Escape') {
			e.preventDefault();
			close();
			o.anchor.focus();
		} else if (e.key === 'Enter') {
			e.preventDefault();
			(idx !== -1 ? items[idx] : items[0])?.click();
		} else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length > 0) {
			e.preventDefault();
			const next = idx === -1 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : idx + (e.key === 'ArrowDown' ? 1 : -1);
			(next < 0 || next >= items.length ? search : items[next]).focus();
		}
	};
	render();
	placePopover(o.anchor, picker, width, onOutside);
	search.focus();
	return { element: picker, close };
}

export interface ITextValueEditorOptions {
	readonly anchor: HTMLElement;
	/** The field name, shown as the editor title (e.g. `Agent Role`). */
	readonly title: string;
	/** CSS class of the editor (e.g. `agent-role-editor`). */
	readonly className: string;
	readonly value: string;
	readonly placeholder: string;
	/** One short line under the title. */
	readonly hint?: string;
	readonly maxLength?: number;
	/** Saves the text; returns an error to show in the editor (it stays open, nothing is saved), else undefined. */
	readonly save: (text: string) => Promise<string | undefined>;
}

/**
 * UI-100: a one-line text editor under `anchor` (same look as the relation editors): the value, Cancel / Save; Enter
 * saves, Escape cancels. An error of `save` is shown in the editor, which stays open.
 */
export function showTextValueEditor(o: ITextValueEditorOptions): ITicketPopover {
	const doc = mainWindow.document;
	const width = 300;
	const input = $<HTMLInputElement>('input.anyag-themed-input.text-value-editor-input', { type: 'text', placeholder: o.placeholder, 'aria-label': o.title, style: `width: 100%; box-sizing: border-box; padding: 4px 6px; border-radius: 4px; font-size: 12px; ${THEMED_INPUT_COLORS}` });
	input.value = o.value;
	if (o.maxLength) {
		input.maxLength = o.maxLength;
	}
	const error = $('div.text-value-editor-error', { role: 'alert', style: ERROR_STYLE });
	const saveBtn = iconButton(Codicon.check, `Save ${o.title}`, true);
	const cancelBtn = iconButton(Codicon.close, 'Cancel', false);
	const editor = $(`div.text-value-editor.${o.className}`, { role: 'dialog', 'aria-label': o.title, style: `position: fixed; width: ${width}px; z-index: 10000; box-sizing: border-box; padding: 10px; display: flex; flex-direction: column; gap: 8px; border-radius: 8px; font-size: 12px; ${THEMED_MENU_COLORS}` },
		$('div', { style: 'font-weight: 600;' }, o.title),
		...(o.hint ? [$('div', { style: `font-size: 11px; line-height: 1.4; margin-top: -4px; ${THEMED_DESCRIPTION_COLOR}` }, o.hint)] : []),
		input,
		error,
		$('div', { style: 'display: flex; justify-content: flex-end; gap: 6px;' }, cancelBtn, saveBtn)
	);
	const close = () => {
		doc.removeEventListener('mousedown', onOutside, true);
		editor.remove();
	};
	const onOutside = (e: MouseEvent) => {
		if (!editor.contains(e.target as Node) && !o.anchor.contains(e.target as Node)) {
			close();
		}
	};
	let saving = false;
	const save = async () => {
		if (saving) {
			return;
		}
		saving = true;
		saveBtn.disabled = true;
		error.style.display = 'none';
		try {
			const problem = await o.save(input.value);
			if (problem) {
				error.textContent = problem;
				error.style.display = 'block';
			} else {
				close();
			}
		} catch (err) {
			error.textContent = err instanceof Error ? err.message : String(err);
			error.style.display = 'block';
		} finally {
			saving = false;
			saveBtn.disabled = false;
		}
	};
	saveBtn.onclick = () => { void save(); };
	cancelBtn.onclick = () => close();
	editor.onkeydown = e => {
		e.stopPropagation();
		if (e.key === 'Escape') {
			e.preventDefault();
			close();
			o.anchor.focus();
		} else if (e.key === 'Enter' && e.target === input) {
			e.preventDefault();
			void save();
		}
	};
	placePopover(o.anchor, editor, width, onOutside);
	input.focus();
	input.select();
	return { element: editor, close };
}
