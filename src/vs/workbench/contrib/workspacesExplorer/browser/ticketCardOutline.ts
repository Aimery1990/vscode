/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { accAdoptTypeInfo } from '../../customModules/browser/componentCardAdopt.js';
import { cardKey, firstIn } from './ticketPageFind.js';

/*
 * UI-262: the list of the cards of a ticket page, as "Go to Symbol" lists those of a file: in the order of the page,
 * with a filter on top; a click goes to the card.
 */

/** The page of a ticket: the find box and the list of its cards. */
export interface ITicketPageNavigation {
	openFind(): void;
	openCardOutline(): void;
}

/** A workflow editor shows its ticket's page (the Details or Board view) and not the canvas. */
export const TICKET_PAGE_IN_WORKFLOW = new RawContextKey<boolean>('anyagentTicketPageInWorkflow', false);
const embeddedPages = new Map<number, ITicketPageNavigation>();
const onDidChangeEmbedded = new Emitter<void>();
export const onDidChangeEmbeddedTicketPage = onDidChangeEmbedded.event;

export function embeddedTicketPage(group: IEditorGroup): ITicketPageNavigation | undefined {
	return embeddedPages.get(group.id);
}

export function setEmbeddedTicketPage(group: IEditorGroup, page: ITicketPageNavigation, isShown: boolean): void {
	if (isShown) {
		embeddedPages.set(group.id, page);
	} else if (embeddedPages.get(group.id) === page) {
		embeddedPages.delete(group.id);
	}
	onDidChangeEmbedded.fire();
}

export interface IOutlineCard {
	readonly key: string;
	readonly name: string;
	readonly icon: string;
	/** As it stands at the right of the card's title: "Done (3m 20s)"; '' when the card has no run. */
	readonly state: string;
	readonly stateIcon?: string;
	readonly element: HTMLElement;
}

const STATE_ICONS: Readonly<Record<string, ThemeIcon>> = { running: ThemeIcon.modify(Codicon.loading, 'spin'), success: Codicon.check, failed: Codicon.error, ignored: Codicon.warning, skipped: Codicon.circleSlash };
/** The parts of the page that are no component. */
const OWN_ICONS: Readonly<Record<string, ThemeIcon>> = { Description: Codicon.note, Summary: Codicon.listUnordered, 'Work Logs': Codicon.history };

const words = (el: Element | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const has = (c: string) => (el: HTMLElement) => el.classList.contains(c);

export function outlineCardOf(element: HTMLElement): IOutlineCard {
	const title = firstIn(element, el => el.classList.contains('section-title') || el.classList.contains('acc-card-header'));
	const name = element.getAttribute('data-field-label') || words((title && firstIn(title, has('acc-card-title')) || (title && firstIn(title, el => el.tagName === 'SPAN' && !!words(el) && !el.classList.contains('codicon')))) || (element.tagName === 'DETAILS' ? element.firstElementChild ?? undefined : undefined)) || localize('ticketOutline.noName', "Card without a name");
	const icon = title && firstIn(title, has('acc-card-icon'));
	const badge = title && firstIn(title, has('ticket-step-badge'));
	const kind = Object.keys(STATE_ICONS).find(k => badge?.classList.contains(k));
	return {
		key: cardKey(element) || name, name, element, state: words(badge),
		icon: icon ? Array.from(icon.classList).filter(c => c.startsWith('codicon')).join(' ') : ThemeIcon.asClassName(OWN_ICONS[name] ?? accAdoptTypeInfo(element.getAttribute('data-field-type') ?? undefined)?.icon ?? Codicon.symbolField),
		...(kind ? { stateIcon: `$(${ThemeIcon.modify(STATE_ICONS[kind], undefined).id}${kind === 'running' ? '~spin' : ''})` } : {})
	};
}

interface ICardItem extends IQuickPickItem {
	readonly card: IOutlineCard;
}

export function showCardOutline(quickInputService: IQuickInputService, page: { cards(): readonly IOutlineCard[]; current(): string | undefined; pick(card: HTMLElement): void }): void {
	const store = new DisposableStore();
	const pick = store.add(quickInputService.createQuickPick<ICardItem>());
	pick.placeholder = localize('ticketOutline.placeholder', "Go to a card: type a part of its name");
	pick.matchOnDescription = true;
	pick.sortByLabel = false;
	pick.keepScrollPosition = true;
	const current = page.current();
	let shown = '';
	// (a card that is running says so here too, and the row the user is on stays)
	const draw = () => {
		const cards = page.cards();
		const now = JSON.stringify(cards.map(c => [c.key, c.name, c.state]));
		if (now === shown) {
			return;
		}
		const active = shown ? pick.activeItems[0]?.card.key : current;
		shown = now;
		const items = cards.map((card): ICardItem => ({
			card, label: card.name, iconClass: card.icon,
			description: [card.state && `${card.stateIcon ?? ''} ${card.state}`.trim(), card.key === current ? `$(eye) ${localize('ticketOutline.here', "You are here")}` : ''].filter(Boolean).join('   ')
		}));
		pick.items = items;
		const item = items.find(i => i.card.key === active);
		if (item) {
			pick.activeItems = [item];
		}
	};
	draw();
	store.add(pick.onDidAccept(() => {
		const key = pick.selectedItems[0]?.card.key;
		// (the page may have been drawn anew since)
		const card = page.cards().find(c => c.key === key);
		pick.hide();
		if (card) {
			page.pick(card.element);
		}
	}));
	store.add(pick.onDidHide(() => store.dispose()));
	pick.show();
	const first = page.cards()[0]?.element;
	if (first) {
		const win = getWindow(first);
		const timer = win.setInterval(draw, 1000);
		store.add(toDisposable(() => win.clearInterval(timer)));
	}
}
