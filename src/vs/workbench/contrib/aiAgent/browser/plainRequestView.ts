/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IPermissionRequest } from '../common/permissionRequest.js';
import { FACTS_COUNT, IPlainPlace, placesText, PLACES_IN_CARD, plainRequest, shortPlace, showAllLabel } from '../common/plainRequest.js';

/*
 * UI-210 (ANYAG-1055): the plain words of a permission request as every view of this computer shows them: the AI's
 * sentence (or AnyAgent's title until there is one), what the call really does, what it touches one per line, and the
 * folded Details with the whole call. The buttons are drawn by permissionRequests.ts between the two parts.
 * What the user opened (all places, Details, a whole path) belongs to the request: a card that is drawn again keeps it.
 */

export interface IRequestViewState {
	all?: boolean;
	details?: boolean;
	readonly whole: Set<number>;
}

const states = new Map<string, IRequestViewState>();

export function requestViewState(id: string): IRequestViewState {
	let s = states.get(id);
	if (!s) {
		s = { whole: new Set() };
		states.set(id, s);
	}
	return s;
}

export function dropRequestViewState(id: string): void {
	states.delete(id);
}

/** Copies a text; set once by the window (codingTools.contribution.ts). */
let copyText: (text: string) => Promise<void> = async () => { };
export function setRequestCopy(copy: (text: string) => Promise<void>): void {
	copyText = copy;
}

const TEXT_BUTTON = 'font: inherit; background: none; border: none; padding: 0; margin: 0; cursor: pointer; text-align: left; min-width: 0;';
/** (under its word when a narrow side bar leaves no room next to it) */
const PLACE_TEXT = 'flex: 1 1 120px; min-width: 0;';
const ICON_BUTTON = `${TEXT_BUTTON} color: var(--vscode-icon-foreground, inherit); display: inline-flex; padding: 2px; border-radius: 3px; flex: none;`;

function icon(name: string, style = ''): HTMLElement {
	return $(`span${ThemeIcon.asCSSSelector(ThemeIcon.fromId(name))}`, { 'aria-hidden': 'true', style: `flex: none; ${style}` });
}

function copyButton(cls: string, title: string, text: () => string): HTMLButtonElement {
	const b = $<HTMLButtonElement>(`button.${cls}`, { type: 'button', title, 'aria-label': title, style: ICON_BUTTON });
	const i = append(b, icon('copy', 'font-size: 14px;'));
	b.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		void copyText(text()).then(() => {
			i.className = ThemeIcon.asClassName(Codicon.check);
			mainWindow.setTimeout(() => { i.className = ThemeIcon.asClassName(Codicon.copy); }, 1200);
		});
	};
	return b;
}

/** 'AI Agent "Reader" asks for your permission' */
export function renderAsks(box: HTMLElement, r: IPermissionRequest): void {
	const head = append(box, $('div.anyagent-permission-request-title', { style: 'display: flex; align-items: center; gap: 6px; font-weight: 600;' }));
	const id = r.kind === 'protected' || r.kind === 'wait' || r.kind === 'private' ? 'lock' : 'shield';
	append(head, icon(id, 'color: var(--vscode-editorWarning-foreground, #cca700);'));
	append(head, $('span', { style: 'min-width: 0; overflow-wrap: anywhere;' }, plainRequest(r).asks));
}

/** The AI's sentence, marked as its own; AnyAgent's title until it comes (or when it never does). */
export function renderWants(box: HTMLElement, r: IPermissionRequest, words: () => string | undefined): () => void {
	const el = append(box, $('div.anyagent-permission-request-wants', { style: 'font-size: 13.5px; line-height: 1.45; overflow-wrap: anywhere; min-width: 0;' }));
	let shown: string | undefined;
	const draw = () => {
		const said = words();
		if (el.firstChild && said === shown) {
			return;
		}
		shown = said;
		el.textContent = '';
		el.dataset.from = said ? 'ai' : 'anyagent';
		if (said) {
			el.style.cssText += 'border-left: 3px solid var(--vscode-textBlockQuote-border, var(--vscode-panel-border)); padding-left: 8px;';
			append(el, $('div.anyagent-permission-request-says', { style: 'font-size: 11.5px; opacity: 0.8;' }, 'The AI says:'));
			append(el, $('div.anyagent-permission-request-words', { dir: 'auto' }, said));
		} else {
			append(el, $('div.anyagent-permission-request-words', { style: 'font-weight: 600;' }, `${plainRequest(r).title}.`));
		}
	};
	draw();
	return draw;
}

/** What it really does (AnyAgent's own check) and what it touches. */
export function renderFacts(box: HTMLElement, r: IPermissionRequest): void {
	const p = plainRequest(r);
	const color = p.level === 'danger' ? 'var(--vscode-errorForeground, #f14c4c)' : p.level === 'care' ? 'var(--vscode-editorWarning-foreground, #cca700)' : 'var(--vscode-testing-iconPassed, #73c991)';
	const facts = append(box, $('div.anyagent-permission-request-facts', { 'data-level': p.level, style: 'display: flex; gap: 6px; line-height: 1.45; min-width: 0;' }));
	append(facts, icon(p.level === 'safe' ? 'eye' : 'warning', `color: ${color}; margin-top: 1px;`));
	const text = append(facts, $('div', { style: 'min-width: 0; overflow-wrap: anywhere;' }));
	for (const line of p.does) {
		append(text, $('div.anyagent-permission-request-does', { style: p.level === 'safe' ? '' : 'font-weight: 600;' }, line));
	}
	append(text, $('div.anyagent-permission-request-checked', { style: 'font-size: 11.5px; opacity: 0.8;' }, p.level === 'safe' ? 'Checked by AnyAgent, not by the AI.' : FACTS_COUNT));
	if (!p.places.length && !p.unclear) {
		return;
	}
	const list = append(box, $('div.anyagent-permission-request-places', { style: 'display: flex; flex-direction: column; gap: 3px; padding: 6px 30px 6px 8px; border-radius: 4px; background: var(--vscode-textCodeBlock-background); min-width: 0; position: relative;' }));
	const state = requestViewState(r.id);
	const row = (place: IPlainPlace, i: number) => {
		const el = append(rows, $('div.anyagent-permission-place', { 'data-verb': place.verb, style: 'display: flex; flex-wrap: wrap; gap: 0 6px; align-items: baseline; min-width: 0; line-height: 1.45;' }));
		append(el, icon(place.icon, `font-size: 14px; align-self: flex-start; margin-top: 2px; color: ${place.verb === 'Look at' || place.verb === 'Get from' || place.verb === 'Run in' ? 'inherit' : color};`));
		append(el, $('span.anyagent-permission-place-verb', { style: 'flex: none; font-weight: 600;' }, place.verb));
		const short = shortPlace(place.text);
		if (short === place.text) {
			append(el, $('span.anyagent-permission-place-text', { style: `${PLACE_TEXT} overflow-wrap: anywhere; user-select: text; -webkit-user-select: text;` }, place.text));
			return;
		}
		const b = append(el, $<HTMLButtonElement>('button.anyagent-permission-place-text', { type: 'button', style: `${TEXT_BUTTON} ${PLACE_TEXT} color: inherit; overflow-wrap: anywhere; text-decoration: underline dotted; user-select: text; -webkit-user-select: text;` }));
		const draw = () => {
			const whole = state.whole.has(i);
			b.textContent = whole ? place.text : short;
			b.title = whole ? 'Show it shorter' : 'Show all of it';
			b.setAttribute('aria-expanded', String(whole));
		};
		// (the click goes on to the card: it stops a countdown)
		b.onclick = () => {
			if (!state.whole.delete(i)) {
				state.whole.add(i);
			}
			draw();
		};
		draw();
	};
	const rows = append(list, $('div', { style: 'display: flex; flex-direction: column; gap: 3px; min-width: 0;' }));
	const draw = () => {
		rows.textContent = '';
		// (CI-310: every value a tool of an MCP server gets is on the card)
		const all = state.all || r.mcp || p.places.length <= PLACES_IN_CARD + 1;
		(all ? p.places : p.places.slice(0, PLACES_IN_CARD)).forEach(row);
		if (!all) {
			const more = append(rows, $<HTMLButtonElement>('button.anyagent-permission-show-all', { type: 'button', style: `${TEXT_BUTTON} color: var(--vscode-textLink-foreground); text-decoration: underline; align-self: flex-start;` }, showAllLabel(p.places.length)));
			more.onclick = () => {
				state.all = true;
				draw();
			};
		}
		if (p.unclear) {
			append(rows, $('div.anyagent-permission-unclear', { style: 'display: flex; gap: 6px; line-height: 1.45;' }, icon('question', 'font-size: 14px; margin-top: 2px;'), $('span', undefined, p.unclear)));
		}
	};
	draw();
	if (p.places.length) {
		const copy = append(list, copyButton('anyagent-permission-copy-places', p.places.length > 1 ? 'Copy all of these' : 'Copy this', () => placesText(p)));
		copy.style.cssText += 'position: absolute; top: 5px; right: 5px;';
	}
}

/** What "Always allow" covers, under the buttons. */
export function renderCovers(box: HTMLElement, r: IPermissionRequest): void {
	append(box, $('div.anyagent-permission-request-covers', { style: 'font-size: 11.5px; line-height: 1.45; opacity: 0.9; overflow-wrap: anywhere;' }, plainRequest(r).covers));
}

/** Details: the whole call, folded. */
export function renderDetails(box: HTMLElement, r: IPermissionRequest): void {
	const state = requestViewState(r.id);
	const call = append(box, $('details.anyagent-permission-request-call', { style: 'font-size: 11.5px; min-width: 0;' })) as HTMLDetailsElement;
	call.open = !!state.details;
	call.addEventListener('toggle', () => { state.details = call.open; });
	append(call, $('summary', { style: 'cursor: pointer; opacity: 0.85;' }, 'Details'));
	for (const d of plainRequest(r).details) {
		const head = append(call, $('div', { style: 'display: flex; align-items: center; gap: 4px; margin-top: 6px;' }));
		append(head, $('span.anyagent-permission-detail-label', { style: 'opacity: 0.85;' }, d.label));
		append(head, copyButton('anyagent-permission-request-copy', `Copy: ${d.label}`, () => d.text));
		append(call, $(`pre${d.part ? `.anyagent-permission-request-${d.part}` : ''}`, { style: 'margin: 2px 0 0; padding: 6px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 260px; overflow: auto; font-family: var(--monaco-monospace-font); background: var(--vscode-textCodeBlock-background); user-select: text; -webkit-user-select: text;' }, d.text));
	}
}
