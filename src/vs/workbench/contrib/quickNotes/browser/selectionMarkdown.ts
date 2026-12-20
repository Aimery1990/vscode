/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';

/**
 * UI-177: the text selected inside an element. Where the element shows plain text (a user message, the AI Agent
 * answer box, step texts) the selection is the original text as it is. Where it shows rendered Markdown (an AI answer
 * in Agent Central) the selected part is turned back into Markdown (headings, lists, code, bold, links, quotes,
 * tables), so the ticket keeps the formatting.
 */
export interface ISelectedText {
	/** What Copy copies (the selection as the browser gives it). */
	readonly plain: string;
	/** What the ticket gets: Markdown where the selection was rendered Markdown, else the same as {@link plain}. */
	readonly markdown: string;
}

/**
 * The class a place puts on an element that shows rendered Markdown (e.g. an AI answer in Agent Central): a selection
 * in it is turned back into Markdown. `.rendered-markdown` (VS Code's own renderer class) counts too.
 */
export const RENDERED_MARKDOWN_CLASS = 'selection-markdown-source';
const RENDERED_MARKDOWN = `.${RENDERED_MARKDOWN_CLASS}, .rendered-markdown`;

/** The selection of the element's window, when it is non-empty and starts and ends inside `element`. */
export function selectedTextIn(element: HTMLElement): ISelectedText | undefined {
	const sel = getWindow(element).getSelection();
	if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
		return undefined;
	}
	const range = sel.getRangeAt(0);
	if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) {
		return undefined;
	}
	const plain = sel.toString();
	if (!plain.trim()) {
		return undefined;
	}
	return { plain, markdown: rangeToMarkdown(range) ?? plain };
}

/** The range as Markdown when it touches rendered Markdown; `undefined` for plain text. */
export function rangeToMarkdown(range: Range): string | undefined {
	const common = range.commonAncestorContainer;
	const commonEl = common.nodeType === 1 ? common as Element : common.parentElement;
	const fragment = range.cloneContents();
	const inMarkdown = !!commonEl?.closest(RENDERED_MARKDOWN) || descendants(fragment).some(el => el.matches(RENDERED_MARKDOWN));
	if (!inMarkdown) {
		return undefined;
	}
	// a selection inside one code block: its text as it is
	const pre = commonEl?.closest('pre');
	if (pre) {
		return fragment.textContent ?? '';
	}
	return fragmentToMarkdown(fragment);
}

/** Rendered Markdown (a fragment or element) back to Markdown text. */
export function fragmentToMarkdown(root: Node): string {
	const out = blocks(root, '').replace(/\n{3,}/g, '\n\n').trim();
	return out;
}

const SKIP_TAGS = new Set(['BUTTON', 'SCRIPT', 'STYLE', 'svg', 'SVG']);
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'PRE', 'BLOCKQUOTE', 'TABLE', 'HR', 'LI']);

function isSkipped(el: Element): boolean {
	return SKIP_TAGS.has(el.tagName) || el.getAttribute('aria-hidden') === 'true' || el.classList.contains('codicon');
}

/** Block content: paragraphs separated by blank lines, each line prefixed by `prefix` (quotes). */
function blocks(node: Node, prefix: string): string {
	const parts: string[] = [];
	let inline = '';
	const flush = () => {
		if (inline.trim()) {
			parts.push(inline.trim());
		}
		inline = '';
	};
	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === 3) {
			inline += collapse(child.textContent ?? '');
			continue;
		}
		if (child.nodeType !== 1) {
			continue;
		}
		const el = child as Element;
		if (isSkipped(el)) {
			continue;
		}
		if (!BLOCK_TAGS.has(el.tagName)) {
			inline += inlineOf(el);
			continue;
		}
		flush();
		const block = blockOf(el);
		if (block.trim()) {
			parts.push(block.replace(/\s+$/, ''));
		}
	}
	flush();
	const text = parts.join('\n\n');
	return prefix ? text.split('\n').map(l => l ? `${prefix}${l}` : prefix.trimEnd()).join('\n') : text;
}

function blockOf(el: Element): string {
	const tag = el.tagName;
	if (/^H[1-6]$/.test(tag)) {
		return `${'#'.repeat(Number(tag[1]))} ${inlineChildren(el).trim()}`;
	}
	switch (tag) {
		case 'P':
		case 'DIV':
			return blocks(el, '');
		case 'PRE': {
			const code = Array.from(el.children).find(c => c.tagName === 'CODE');
			const lang = /(?:^|\s)language-([\w+-]+)/.exec(code?.className ?? '')?.[1] ?? '';
			const text = textWithoutButtons(code ?? el).replace(/\n$/, '');
			return `\`\`\`${lang}\n${text}\n\`\`\``;
		}
		case 'BLOCKQUOTE':
			return blocks(el, '> ');
		case 'UL':
		case 'OL':
			return listOf(el, '');
		case 'LI':
			return `- ${blocks(el, '').trim()}`;
		case 'HR':
			return '---';
		case 'TABLE':
			return tableOf(el);
	}
	return blocks(el, '');
}

function listOf(list: Element, indent: string): string {
	const ordered = list.tagName === 'OL';
	let n = Number(list.getAttribute('start')) || 1;
	const lines: string[] = [];
	for (const li of Array.from(list.children)) {
		if (li.tagName !== 'LI') {
			continue;
		}
		const marker = ordered ? `${n++}. ` : '- ';
		const inner: string[] = [];
		const nested: string[] = [];
		for (const c of Array.from(li.childNodes)) {
			if (c.nodeType === 1 && ((c as Element).tagName === 'UL' || (c as Element).tagName === 'OL')) {
				nested.push(listOf(c as Element, indent + ' '.repeat(marker.length)));
			} else if (c.nodeType === 1 && (c as Element).tagName === 'P') {
				inner.push(inlineChildren(c as Element).trim());
			} else if (c.nodeType === 3) {
				inner.push(collapse(c.textContent ?? ''));
			} else if (c.nodeType === 1 && !isSkipped(c as Element)) {
				inner.push(inlineOf(c as Element));
			}
		}
		const checkbox = Array.from(li.children).find(c => c.tagName === 'INPUT' && c.getAttribute('type') === 'checkbox') as HTMLInputElement | undefined;
		const box = checkbox ? (checkbox.checked ? '[x] ' : '[ ] ') : '';
		lines.push(`${indent}${marker}${box}${inner.join('').trim()}`);
		lines.push(...nested);
	}
	return lines.join('\n');
}

function tableOf(table: Element): string {
	const rows = descendants(table).filter(e => e.tagName === 'TR').map(tr => Array.from(tr.children).map(c => inlineChildren(c).trim().replace(/\|/g, '\\|')));
	if (!rows.length) {
		return '';
	}
	const width = Math.max(...rows.map(r => r.length));
	const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
	return [line(rows[0]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
}

function inlineChildren(el: Element): string {
	let s = '';
	for (const c of Array.from(el.childNodes)) {
		if (c.nodeType === 3) {
			s += collapse(c.textContent ?? '');
		} else if (c.nodeType === 1 && !isSkipped(c as Element)) {
			s += inlineOf(c as Element);
		}
	}
	return s;
}

function inlineOf(el: Element): string {
	const inner = inlineChildren(el);
	switch (el.tagName) {
		case 'STRONG':
		case 'B':
			return inner.trim() ? `**${inner}**` : inner;
		case 'EM':
		case 'I':
			return inner.trim() ? `*${inner}*` : inner;
		case 'DEL':
		case 'S':
			return inner.trim() ? `~~${inner}~~` : inner;
		case 'CODE':
			return `\`${el.textContent ?? ''}\``;
		case 'A': {
			const href = el.getAttribute('data-href') || el.getAttribute('href') || '';
			return href && !href.startsWith('#') && href !== inner ? `[${inner}](${href})` : inner;
		}
		case 'BR':
			return '\n';
		case 'IMG':
			return `![${el.getAttribute('alt') ?? ''}](${el.getAttribute('src') ?? ''})`;
	}
	return inner;
}

function textWithoutButtons(el: Element): string {
	let s = '';
	for (const c of Array.from(el.childNodes)) {
		if (c.nodeType === 3) {
			s += c.textContent ?? '';
		} else if (c.nodeType === 1 && !isSkipped(c as Element)) {
			s += textWithoutButtons(c as Element);
		}
	}
	return s;
}

/** Every element under `root`, in document order. */
function descendants(root: Node): Element[] {
	const out: Element[] = [];
	const walk = (n: Node) => {
		for (const c of Array.from(n.childNodes)) {
			if (c.nodeType === 1) {
				out.push(c as Element);
				walk(c);
			}
		}
	};
	walk(root);
	return out;
}

function collapse(text: string): string {
	return text.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ');
}
