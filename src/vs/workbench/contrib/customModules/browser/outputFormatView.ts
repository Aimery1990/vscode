/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/outputFormat.css';
import { isHTMLElement } from '../../../../base/browser/dom.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import * as marked from '../../../../base/common/marked/marked.js';
import { hash } from '../../../../base/common/hash.js';
import { escape } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { shortenForDisplay } from '../common/fullCopyText.js';
import { isMarkdownText, markdownForDisplay } from '../common/markdownOutput.js';
import { ACC_HIDDEN_CLASS, accButton, setShortenedHint } from './componentCardStyles.js';

/*
 * UI-217 (ANYAG-1082): the output of an AI Prompt card (its box, its conversation, the test preview, a workflow node) and
 * the answer of an AI Agent card: plain text, as the model wrote it, until the user clicks the button "Formatted" of that
 * answer; then its Markdown is shown formatted and the button reads "Plain text". Only what is shown changes: whoever
 * needs the value reads the original text, never the box. The text comes from a model, so nothing
 * in it runs: no HTML, no commands, no pictures loaded (a picture is a link), links only to the web and mail.
 */

/** Characters of a formatted text that is not shortened as plain text (more would hold up the page). */
const FORMATTED_MAX_CHARS = 90_000;

const OPENS = /^(?:https?:\/\/|mailto:)/i;

/** What a page gives the output boxes: the user's choice per answer and opening a link. */
export interface IOutputFormatHost {
	isFormatted(answer: string): boolean;
	setFormatted(answer: string, formatted: boolean): void;
	openLink(url: string): void;
}

const FORMATTED_KEY = 'anyagent.output.formattedAnswers.v1';
const FORMATTED_MAX = 1000;

/** The choice is kept on this computer (the newest answers only), never in the ticket's files. */
export class OutputFormatHost implements IOutputFormatHost {
	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IOpenerService private readonly openerService: IOpenerService
	) { }

	private answers(): string[] {
		const saved = this.storageService.getObject<unknown[]>(FORMATTED_KEY, StorageScope.APPLICATION);
		return Array.isArray(saved) ? saved.filter((a): a is string => typeof a === 'string') : [];
	}

	isFormatted(answer: string): boolean {
		return this.answers().includes(answer);
	}

	setFormatted(answer: string, formatted: boolean): void {
		const others = this.answers().filter(a => a !== answer);
		this.storageService.store(FORMATTED_KEY, formatted ? [...others, answer].slice(-FORMATTED_MAX) : others, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	openLink(url: string): void {
		if (OPENS.test(url)) {
			void this.openerService.open(URI.parse(url), { openExternal: true, fromUserGesture: true, allowCommands: false });
		}
	}
}

// ---------------- Markdown to elements ----------------

/** The text of a token is HTML: written text is escaped. */
const textToken = (html: string): marked.Tokens.Text => ({ type: 'text', raw: html, text: html });

function become(token: marked.Token, next: marked.Token): void {
	for (const key of Object.keys(token)) {
		Reflect.deleteProperty(token, key);
	}
	Object.assign(token, next);
}

/** Written HTML is shown as text; only a line break (often used in table cells) works. */
function htmlTokens(html: string): marked.Token[] {
	const out: marked.Token[] = [];
	html.split(/(<br\s*\/?>|\n)/i).forEach((piece, i) => {
		if (i % 2) {
			out.push({ type: 'br', raw: piece });
		} else if (piece) {
			out.push(textToken(escape(piece)));
		}
	});
	return out;
}

/** A picture is never loaded by itself: a link to it. */
function imageToken(image: marked.Tokens.Image, inLink: boolean): marked.Token {
	const label = `Image: ${image.text || escape(image.href)}`;
	return !inLink && OPENS.test(image.href) ? { type: 'link', raw: image.raw, href: image.href, title: null, text: label, tokens: [textToken(label)] } satisfies marked.Tokens.Link : textToken(label);
}

function makeSafe(token: marked.Token): void {
	switch (token.type) {
		case 'html': {
			const block = !!(token as marked.Tokens.HTML).block;
			const tokens = htmlTokens(block ? token.raw.trimEnd() : token.raw);
			const only = tokens.length === 1 ? tokens[0] : undefined;
			become(token, !block && only ? only : block ? { type: 'paragraph', raw: token.raw, text: token.raw, tokens } : { type: 'text', raw: token.raw, text: token.raw, tokens });
			break;
		}
		case 'image':
			become(token, imageToken(token as marked.Tokens.Image, false));
			break;
		case 'link': {
			const link = token as marked.Tokens.Link;
			for (const t of link.tokens) {
				if (t.type === 'image') {
					become(t, imageToken(t as marked.Tokens.Image, true));
				}
			}
			if (!OPENS.test(link.href)) {
				become(token, { type: 'text', raw: link.raw, text: link.text, tokens: link.tokens });
			}
			break;
		}
		case 'text': {
			// marked leaves the text after a written <pre>, <code>, <kbd> or <script> unescaped
			const text = token as marked.Tokens.Text;
			if (!text.tokens) {
				text.text = text.text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
			}
			break;
		}
	}
}

/**
 * Bold next to Chinese, Japanese or Korean text: a bold part that ends with punctuation is not bold by the Markdown rules (they need a space
 * after the closing punctuation), but models write it all the time.
 */
const cjkBold: marked.TokenizerExtension = {
	name: 'strong',
	level: 'inline',
	start: src => src.indexOf('**'),
	tokenizer(this: marked.TokenizerThis, src: string): marked.Tokens.Strong | undefined {
		const m = /^\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*(?!\*)/.exec(src);
		if (!m || !/^[\p{P}\p{S}]|[\p{P}\p{S}]$/u.test(m[1]) || !/[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(m[1] + (src[m[0].length] ?? ''))) {
			return undefined;
		}
		return { type: 'strong', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
	}
};

const SHOWN_TAGS = Object.freeze(['a', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'input', 'li', 'ol', 'p', 'pre', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul']);

/** Markdown from a model as elements (`.rendered-markdown`: a selection in it makes a ticket with its formatting). */
export function markdownElement(markdown: string): HTMLElement {
	const rendered = renderMarkdown(new MarkdownString(markdown, { isTrusted: false, supportHtml: false, supportThemeIcons: false }), {
		markedOptions: { gfm: true, breaks: true },
		markedExtensions: [{ extensions: [cjkBold], walkTokens: makeSafe }],
		sanitizerConfig: { replaceWithPlaintext: true, allowedTags: { override: SHOWN_TAGS }, remoteImageIsAllowed: () => false }
	});
	rendered.dispose(); // it holds no listeners: the box itself listens for clicks on links
	rendered.element.classList.add('rendered-markdown', 'acc-output-markdown');
	return rendered.element;
}

// ---------------- one answer and its button ----------------

export interface IOutputText {
	/** The complete original text. */
	readonly text: string;
	/** What the box shows as plain text when that is not the text itself (e.g. shortened). */
	readonly plainText?: string;
	/** The hint "Shown shortened. Copy gets the full text." of the box. */
	readonly hint?: HTMLElement;
	/** The model is writing the text now: plain text, no button. */
	readonly live?: boolean;
	/** Draws the plain text itself (e.g. with links to steps). */
	readonly drawPlain?: (box: HTMLElement) => void;
	/** After the formatted text was drawn. */
	readonly onFormatted?: (box: HTMLElement) => void;
}

const listening = new WeakMap<HTMLElement, OutputFormatView>();

/**
 * One answer: its box and its button "Formatted" / "Plain text". Put `button` in the header of the answer, next to its
 * Copy; it is hidden while the box shows no finished text with Markdown. `place`: the card (and the round of its
 * conversation); together with the text it names the answer, so a new answer starts as plain text.
 */
export class OutputFormatView {
	readonly button: HTMLButtonElement;
	private readonly label: HTMLElement;
	private shown: { readonly box: HTMLElement; readonly state: IOutputText; readonly answer: string } | undefined;
	private formatted = false;

	constructor(private readonly host: IOutputFormatHost | undefined, private readonly place: string) {
		this.button = accButton('', 'secondary', { small: true, className: 'acc-output-format' });
		this.label = this.button.lastElementChild as HTMLElement;
		this.button.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			const shown = this.shown;
			if (shown) {
				this.formatted = !this.formatted;
				this.host?.setFormatted(shown.answer, this.formatted);
				this.updateButton();
				keepPlace(shown.box, () => this.draw(shown.box, shown.state));
			}
		};
		this.updateButton();
	}

	/** Shows the answer in `box`. */
	show(box: HTMLElement, state: IOutputText): void {
		if (!state.live && isMarkdownText(state.text)) {
			const text = state.text.trim(); // a saved value is trimmed, the answer that was just received is not
			const answer = `${this.place}#${text.length}.${(hash(text) >>> 0).toString(36)}`;
			// without a page to keep the choice it lasts as long as the same answer is shown here
			this.formatted = this.host ? this.host.isFormatted(answer) : this.formatted && this.shown?.answer === answer;
			this.shown = { box, state, answer };
		} else {
			this.shown = undefined;
			this.formatted = false;
		}
		box.style.minHeight = '';
		this.updateButton();
		this.draw(box, state);
	}

	/** `box` shows something else now (a placeholder, a progress or error text): drawn by the caller after this. */
	release(box?: HTMLElement): void {
		this.shown = undefined;
		this.formatted = false;
		box?.classList.remove('acc-output-formatted');
		box?.style.removeProperty('min-height');
		this.updateButton();
	}

	private updateButton(): void {
		this.button.classList.toggle(ACC_HIDDEN_CLASS, !this.shown);
		this.label.textContent = this.formatted ? 'Plain text' : 'Formatted';
		this.button.title = this.formatted ? 'Show this answer exactly as the AI wrote it' : 'Show this answer with its formatting (headings, lists, tables ...)';
	}

	private draw(box: HTMLElement, state: IOutputText): void {
		box.classList.toggle('acc-output-formatted', this.formatted);
		if (this.formatted) {
			const display = markdownForDisplay(state.text, state.plainText !== undefined ? undefined : FORMATTED_MAX_CHARS);
			box.replaceChildren(markdownElement(display.markdown));
			setShortenedHint(state.hint, display.shortened);
			this.listen(box);
			state.onFormatted?.(box);
			return;
		}
		const text = state.plainText ?? state.text;
		const node = box.firstChild;
		if (state.drawPlain) {
			box.replaceChildren();
			state.drawPlain(box);
		} else if (state.live && node?.nodeType === 3 && box.childNodes.length === 1 && text.startsWith((node as Text).data)) {
			// new words are added to the text that is there: a selection in it stays
			if (text.length > (node as Text).length) {
				(node as Text).appendData(text.slice((node as Text).length));
			}
		} else {
			box.textContent = text;
		}
		setShortenedHint(state.hint, text !== state.text);
	}

	private listen(box: HTMLElement): void {
		if (listening.has(box)) {
			listening.set(box, this);
			return;
		}
		listening.set(box, this);
		const onClick = (e: MouseEvent) => {
			const link = isHTMLElement(e.target) ? e.target.closest('a[data-href]') : null;
			if (!isHTMLElement(link) || !box.contains(link)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			if (e.button <= 1 && link.dataset.href) {
				listening.get(box)?.host?.openLink(link.dataset.href);
			}
		};
		box.addEventListener('click', onClick);
		box.addEventListener('auxclick', e => {
			if (e.button === 1) {
				onClick(e);
			}
		});
	}
}

/** Shows `text` in `box` as plain text, shortened when long, with the hint. */
export function plainOutput(text: string, hint?: HTMLElement): IOutputText {
	return { text, plainText: shortenForDisplay(text).text, hint };
}

/** The page stays where it is and the box at the same part of the text when `draw` changes the box's height. */
function keepPlace(box: HTMLElement, draw: () => void): void {
	const scrolled: { el: HTMLElement; top: number }[] = [];
	for (let el = box.parentElement; el; el = el.parentElement) {
		if (el.scrollTop > 0) {
			scrolled.push({ el, top: el.scrollTop });
		}
	}
	const height = box.getBoundingClientRect().height;
	const room = box.scrollHeight - box.clientHeight;
	const part = room > 0 ? box.scrollTop / room : 0;
	box.style.minHeight = '';
	draw();
	const back = () => scrolled.forEach(s => { s.el.scrollTop = s.top; });
	back();
	// the page got too short to stay where it is: the box keeps its height until the next output
	if (scrolled.some(s => Math.abs(s.el.scrollTop - s.top) > 1)) {
		box.style.minHeight = `${Math.ceil(height)}px`;
		box.style.boxSizing = 'border-box';
		back();
	}
	box.scrollTop = part * Math.max(0, box.scrollHeight - box.clientHeight);
}
