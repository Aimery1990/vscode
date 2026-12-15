/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/ticketSummary.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { ITicketSummary, ITicketSummaryService, TICKET_SUMMARY_FAILED_SENTENCE, TicketSummaryRefreshResult } from '../common/ticketSummary.js';

/*
 * CI-163 (ANYAG-0704): the "Summary" section of the ticket page, above the Work Logs. Collapsed by default. The header
 * shows when the summary was updated, a "Refresh summary" text button and Copy (copies the whole summary.md). Open,
 * it shows the summary as plain text and what it covers. A refresh runs in the background (the page stays usable);
 * its result is a plain sentence, a failure keeps the original error below it.
 */

export interface ITicketSummarySectionOptions {
	readonly ticketFolder: URI;
	readonly service: ITicketSummaryService;
	/** Copies the text (the page's clipboard + "Copied" status). */
	copy(text: string): void;
	/** Starts expanded (e.g. the page re-rendered while the user had it open). */
	readonly expanded?: boolean;
	onExpandedChange?(expanded: boolean): void;
}

export interface ITicketSummarySection extends IDisposable {
	readonly element: HTMLElement;
}

interface ISummaryNote {
	readonly text: string;
	readonly error?: string;
}

/**
 * The result of the last "Refresh summary" per ticket folder: the page may be drawn again while (or after) the summary
 * is made (e.g. a file of the ticket changed), and the new section still shows the result.
 */
const lastNotes = new Map<string, ISummaryNote>();
const onDidChangeNote = new Emitter<string>();

function icon(id: ThemeIcon): HTMLElement {
	return $(`span${ThemeIcon.asCSSSelector(id)}`, { 'aria-hidden': 'true' });
}

export function renderTicketSummarySection(options: ITicketSummarySectionOptions): ITicketSummarySection {
	const store = new DisposableStore();
	const { ticketFolder, service } = options;
	let expanded = !!options.expanded;
	let summary: ITicketSummary | undefined;
	const key = ticketFolder.toString();
	let disposed = false;

	const card = $('div.section-card.ticket-summary-card', { 'data-section': 'summary' });
	const title = append(card, $('div.section-title.ticket-summary-title'));
	const chevron = icon(Codicon.chevronRight);
	const toggle = append(title, $('button.ticket-summary-toggle', { type: 'button', title: 'Show or hide the summary' }, chevron, $('span', undefined, 'Summary'))) as HTMLButtonElement;
	const actions = append(title, $('div.ticket-summary-actions'));
	const updated = append(actions, $('span.ticket-summary-updated'));
	const refreshBtn = append(actions, $('button.btn-secondary.ticket-summary-refresh', { type: 'button', title: 'Make the summary again from the old summary and the newer work log entries, with your Default Model' }, 'Refresh summary')) as HTMLButtonElement;
	const copyBtn = append(actions, $('button.ticket-summary-copy', { type: 'button', title: 'Copy the full summary', 'aria-label': 'Copy the full summary' }, icon(Codicon.copy))) as HTMLButtonElement;
	const body = append(card, $('div.ticket-summary-body'));
	const noteEl = append(body, $('div.ticket-summary-note', { role: 'status' }));
	const content = append(body, $('div.ticket-summary-content'));

	const render = () => {
		const note = lastNotes.get(key);
		card.classList.toggle('expanded', expanded);
		toggle.setAttribute('aria-expanded', String(expanded));
		chevron.className = ThemeIcon.asClassName(expanded ? Codicon.chevronDown : Codicon.chevronRight);
		const running = service.isRunning(ticketFolder);
		updated.textContent = running ? 'Making the summary...' : summary?.updated ? `Updated ${summary.updated}` : 'No summary yet';
		refreshBtn.disabled = running;
		refreshBtn.textContent = running ? 'Refreshing...' : 'Refresh summary';
		copyBtn.disabled = !summary;
		clearNode(noteEl);
		noteEl.classList.toggle('is-error', !!note?.error);
		noteEl.style.display = note ? '' : 'none';
		if (note) {
			append(noteEl, $('div.ticket-summary-note-sentence', undefined, note.text));
			if (note.error) {
				append(noteEl, $('div.ticket-summary-note-original-label', undefined, 'Original error:'));
				append(noteEl, $('pre.ticket-summary-note-original', undefined, note.error));
			}
		}
		clearNode(content);
		if (summary) {
			append(content, $('pre.ticket-summary-text', undefined, summary.body));
			append(content, $('div.ticket-summary-covers', undefined, summary.coversUntil ? `Covers the work log up to ${summary.coversUntil}.` : 'Covers no work log entries yet.'));
		} else {
			append(content, $('div.ticket-summary-empty', undefined, 'There is no summary yet. It is made by itself after 10 new work log entries and when the ticket is Done or Removed, or click "Refresh summary".'));
		}
	};

	const load = async () => {
		const s = await service.read(ticketFolder).catch(() => undefined);
		if (!disposed) {
			summary = s;
			render();
		}
	};

	const setExpanded = (value: boolean) => {
		expanded = value;
		options.onExpandedChange?.(expanded);
		render();
	};

	toggle.onclick = () => setExpanded(!expanded);
	copyBtn.onclick = () => {
		if (summary) {
			options.copy(summary.text);
		}
	};
	refreshBtn.onclick = async () => {
		lastNotes.delete(key);
		const job = service.refresh(ticketFolder, 'manual');
		render();
		const result: TicketSummaryRefreshResult = await job;
		lastNotes.set(key, result.status === 'failed' ? { text: TICKET_SUMMARY_FAILED_SENTENCE, error: result.error } : { text: result.message });
		if (!disposed) {
			if (result.status === 'made') {
				summary = result.summary;
			}
			expanded = true;
			options.onExpandedChange?.(expanded);
		}
		onDidChangeNote.fire(key);
	};

	store.add(service.onDidChangeSummary(folder => {
		if (isEqual(folder, ticketFolder)) {
			void load();
		}
	}));
	store.add(service.onDidChangeRunning(folder => {
		if (isEqual(folder, ticketFolder)) {
			render();
		}
	}));
	store.add(onDidChangeNote.event(changed => {
		if (changed === key && !disposed) {
			// a section drawn again while the summary was made opens to show the result
			if (!expanded) {
				expanded = true;
				options.onExpandedChange?.(expanded);
			}
			void load();
		}
	}));
	store.add({ dispose: () => { disposed = true; } });

	render();
	void load();
	return { element: card, dispose: () => store.dispose() };
}
