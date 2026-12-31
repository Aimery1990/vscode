/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { drawKeyed, IKeyedPart } from '../../aiAgent/browser/liveDraw.js';
import { IRunList, IRunListFacts, runListWords, SHORT_RECORD_ONLY } from '../../aiAgent/common/aiAgentRunList.js';
import { RUN_RESULT_LABELS, RunResult } from '../../aiAgent/common/aiAgentRunRounds.js';
import { DONE_CONDITIONALLY, NOT_CHECKED } from '../../aiAgent/common/deliveryState.js';
import { showAnchoredPopup } from './componentCardStyles.js';

/*
 * UI-211 (ANYAG-1057): the arrow next to "Open run log" and the list it opens: the runs of an AI Agent card, newest first,
 * the rounds of a continued run under it. The list is not part of the card, so it stays while the card is drawn again.
 */

/** Where the list comes from (AiAgentRunHistory). */
export interface IRunListSource {
	/** The same for the same card, also after its page was drawn again. */
	readonly key: string;
	list(): Promise<IRunList>;
	open(id: string): void;
}

const RESULT_ICONS: Readonly<Record<RunResult, ThemeIcon>> = { running: Codicon.loading, done: Codicon.check, failed: Codicon.error, stopped: Codicon.circleSlash, interrupted: Codicon.warning };
/** While a run goes on the list is read again. */
const REFRESH_MS = 2000;

let opened: { readonly key: string; readonly close: () => void } | undefined;
/** The arrow of a card as it is on the page now. */
const arrows = new Map<string, WeakRef<HTMLButtonElement>>();

export function runListButton(source: () => IRunListSource | undefined): HTMLButtonElement {
	const key = source()?.key ?? '';
	const btn = $<HTMLButtonElement>('button.acc-btn.acc-btn-secondary.acc-btn-small.ai-agent-run-list-btn', {
		type: 'button', title: 'Show all runs of this card', 'aria-label': 'Show all runs of this card', 'aria-haspopup': 'dialog', 'aria-expanded': String(opened?.key === key), 'data-run-list': key
	}, $(`span${ThemeIcon.asCSSSelector(Codicon.chevronDown)}`, { 'aria-hidden': 'true' }));
	arrows.set(key, new WeakRef(btn));
	btn.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		const s = source();
		if (opened) {
			const same = opened.key === s?.key;
			opened.close();
			if (same) {
				return;
			}
		}
		if (s) {
			showRunList(btn, s);
		}
	};
	return btn;
}

interface IRow {
	readonly el: HTMLButtonElement;
	set(facts: IRunListFacts, label: string | undefined): void;
}

function createRow(id: string, round: boolean, onOpen: () => void): IRow {
	const el = $<HTMLButtonElement>(`button.ai-agent-run-row${round ? '.ai-agent-run-round' : ''}`, { type: 'button', tabindex: '-1', 'data-run-id': id });
	const name = append(el, $('span.ai-agent-run-name'));
	const label = append(name, $('span.ai-agent-run-label'));
	const when = append(name, $('span.ai-agent-run-when'));
	const short = append(name, $('span.ai-agent-run-short'));
	const issues = append(name, $('span.ai-agent-run-issues'));
	const result = append(el, $('span.ai-agent-run-result'));
	const icon = append(result, $('span', { 'aria-hidden': 'true' }));
	const word = append(result, $('span'));
	const steps = append(el, $('span.ai-agent-run-steps'));
	const time = append(el, $('span.ai-agent-run-time'));
	el.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		onOpen();
	};
	const text = (t: HTMLElement, v: string) => { if (t.textContent !== v) { t.textContent = v; } };
	return {
		el, set: (f, name) => {
			const w = runListWords(f);
			text(label, name ?? '');
			text(when, w.when);
			text(short, f.short ? SHORT_RECORD_ONLY : '');
			const found = f.issues ? `${f.issues} issue${f.issues === 1 ? '' : 's'} found` : '';
			text(issues, found);
			const said = f.open ?? (f.state ? RUN_RESULT_LABELS[f.state] : '');
			const conditional = f.open === DONE_CONDITIONALLY;
			const kind = conditional ? 'conditional' : f.open === NOT_CHECKED ? 'not_checked' : f.open ? 'open' : f.state ?? '';
			text(word, said);
			text(steps, w.steps);
			text(time, w.time);
			if (result.getAttribute('data-result') !== kind) {
				result.setAttribute('data-result', kind);
				icon.className = f.state ? `${ThemeIcon.asClassName(conditional ? Codicon.pass : f.open === NOT_CHECKED ? Codicon.question : f.open ? Codicon.warning : RESULT_ICONS[f.state])}${f.state === 'running' ? ' codicon-modifier-spin' : ''}` : '';
			}
			el.setAttribute('aria-label', [name, w.when, said, found, w.steps, w.time, f.short ? SHORT_RECORD_ONLY : ''].filter(Boolean).join(', '));
		}
	};
}

function showRunList(anchor: HTMLButtonElement, source: IRunListSource): void {
	const win = getWindow(anchor);
	const popup = $('div.ai-agent-run-list', { role: 'dialog', 'aria-label': 'Runs of this card', tabindex: '-1' });
	const message = append(popup, $('div.ai-agent-run-list-message', { role: 'status' }, 'Loading the runs…'));
	const box = append(popup, $('div.ai-agent-run-list-rows'));
	let rows = new Map<string, IRow>();
	let order: HTMLButtonElement[] = [];
	let timer: number | undefined;
	let closed = false;
	anchor.setAttribute('aria-expanded', 'true');
	const { close, place } = showAnchoredPopup(anchor, popup, byEscape => {
		closed = true;
		win.clearTimeout(timer);
		opened = undefined;
		const arrow = arrows.get(source.key)?.deref();
		anchor.setAttribute('aria-expanded', 'false');
		arrow?.setAttribute('aria-expanded', 'false');
		if (byEscape) {
			(arrow?.isConnected ? arrow : anchor).focus();
		}
	}, true, target => isHTMLElement(target) && target.closest('.ai-agent-run-list-btn')?.getAttribute('data-run-list') === source.key);
	opened = { key: source.key, close };
	popup.focus();

	const focusAt = (i: number) => {
		const row = order[Math.max(0, Math.min(order.length - 1, i))];
		for (const r of order) {
			r.tabIndex = r === row ? 0 : -1;
		}
		row?.focus();
	};
	popup.onkeydown = e => {
		const at = order.findIndex(r => r === popup.ownerDocument.activeElement);
		const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at < 0 ? order.length - 1 : at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? order.length - 1 : undefined;
		if (to !== undefined) {
			e.preventDefault();
			focusAt(to);
		}
		if (e.key !== 'Escape' && e.key !== 'Tab') {
			e.stopPropagation(); // (the page behind has keys of its own)
		}
	};

	const draw = (list: IRunList) => {
		const active = order.findIndex(r => r === popup.ownerDocument.activeElement);
		const activeId = order[active]?.getAttribute('data-run-id');
		const next = new Map<string, IRow>();
		const part = (id: string, facts: IRunListFacts, label?: string): IKeyedPart => {
			const row = rows.get(id) ?? createRow(id, !!label, () => { close(); source.open(id); });
			next.set(id, row);
			row.set(facts, label);
			return { key: id, sig: '', create: () => row.el };
		};
		drawKeyed(box, list.runs.flatMap(run => [part(run.id, run), ...run.rounds.map(r => part(r.id, r, r.label))]));
		const grown = next.size !== rows.size;
		rows = next;
		order = [...next.values()].map(r => r.el);
		message.textContent = order.length ? '' : 'This card has no saved runs.';
		message.style.display = order.length ? 'none' : '';
		if (grown) {
			place();
		}
		if (active >= 0) {
			const same = activeId ? next.get(activeId)?.el : undefined;
			if (!same) {
				focusAt(active);
			}
		} else if (popup.ownerDocument.activeElement === popup) {
			focusAt(0);
		}
	};
	const load = async () => {
		try {
			const list = await source.list();
			if (closed) {
				return;
			}
			draw(list);
			if (list.runs.some(r => r.state === 'running')) {
				timer = win.setTimeout(load, REFRESH_MS);
			}
		} catch (err) {
			if (!closed) {
				message.style.display = '';
				message.textContent = `The runs could not be read.\nOriginal error: ${err instanceof Error ? err.message : String(err)}`;
				place();
			}
		}
	};
	void load();
}
