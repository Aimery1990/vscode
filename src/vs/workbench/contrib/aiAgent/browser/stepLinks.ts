/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { isOwnStepLine, stepMentions } from '../common/stepMentions.js';

/*
 * UI-208 (ANYAG-1026): a step number in a text ("done again in step 208") goes to that step on a click.
 */

export interface IStepLinks {
	/** Whether the run has step `no`. */
	has(no: number): boolean;
	/** Goes to it, opens it and makes it visible. */
	go(no: number): void;
}

function stepLink(text: string, no: number, links: IStepLinks): HTMLElement {
	const a = $('a.intent-step-link', { role: 'link', tabindex: '0', 'data-step': String(no), title: `Go to step ${no}` }, text);
	const go = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
		links.go(no);
	};
	a.addEventListener('click', go);
	a.addEventListener('keydown', e => {
		if (e.key === 'Enter' || e.key === ' ') {
			go(e);
		}
	});
	return a;
}

/** Adds `text` to `host`, its step numbers clickable. */
export function appendWithStepLinks(host: HTMLElement, text: string, links: IStepLinks): void {
	let at = 0;
	for (const m of stepMentions(text)) {
		if (links.has(m.no)) {
			append(host, text.slice(at, m.start), stepLink(text.slice(m.start, m.end), m.no, links));
			at = m.end;
		}
	}
	if (at < text.length) {
		append(host, text.slice(at));
	}
}

/** An answer as plain text: the step numbers of AnyAgent's own lines in it are clickable (never "Step 1" of the AI's text). */
export function appendAnswerWithStepLinks(host: HTMLElement, answer: string, links: IStepLinks): void {
	let plain = '';
	for (const line of answer.split(/(?<=\n)/)) {
		if (isOwnStepLine(line)) {
			append(host, plain);
			plain = '';
			appendWithStepLinks(host, line, links);
		} else {
			plain += line;
		}
	}
	append(host, plain);
}

/** The same for an answer that is already drawn (Markdown). */
export function linkOwnStepLines(host: HTMLElement, links: IStepLinks): void {
	for (const el of Array.from(host.children)) {
		if (!isHTMLElement(el)) {
			continue;
		}
		if (el.tagName !== 'P') {
			linkOwnStepLines(el, links);
			continue;
		}
		// UI-217: a line break ends a line (where single line breaks are shown)
		const lines: ChildNode[][] = [[]];
		for (const node of Array.from(el.childNodes)) {
			if (node.nodeName === 'BR') {
				lines.push([]);
			} else {
				lines[lines.length - 1].push(node);
			}
		}
		for (const line of lines) {
			if (!isOwnStepLine(line.map(n => n.textContent ?? '').join(''))) {
				continue;
			}
			for (const node of line) {
				if (node.nodeType === 3 && node.textContent) {
					const span = $('span');
					appendWithStepLinks(span, node.textContent, links);
					node.replaceWith(...Array.from(span.childNodes));
				}
			}
		}
	}
}
