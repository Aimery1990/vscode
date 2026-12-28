/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-303: a matching question of the Quiz card. Two columns; the learner connects a left item with a right item by a line:
 * click one, then the other; or drag from one to the other; or with the keyboard on the round buttons. A left item and a
 * right item have one line at most. The lines are drawn over the items and follow them (size, folding, late pictures).
 */

import { $, addDisposableListener, append, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { contentText, IQuizQuestion, matchConnect, matchRightItems, QuizContent } from '../common/quizComponent.js';
import { accIconButton, accPill } from './componentCardStyles.js';

export interface IQuizMatchOptions {
	/** The learner's answer: the id of a right item per pair, '' for no line. */
	readonly answer: readonly string[];
	/** Nothing can be changed (submitted, or a read-only page). */
	readonly locked: boolean;
	/** Right and wrong are shown. */
	readonly submitted: boolean;
	/** Draws a content; `key` names its plays. */
	readonly renderContent: (host: HTMLElement, content: QuizContent, key: string) => void;
	/** Shows a picture large; the focus goes back to `from`. */
	readonly enlarge: (file: string, alt: string, from: HTMLElement) => void;
	readonly onChange: (answer: string[]) => void;
}

interface ISide { readonly id: string; readonly el: HTMLElement; readonly dot: HTMLButtonElement; readonly text: string }

/** Pixels the pointer moves before it is a drag. */
const DRAG_START = 5;
const SVG_NS = 'http://www.w3.org/2000/svg';

export function renderQuizMatch(host: HTMLElement, q: IQuizQuestion, options: IQuizMatchOptions, store: DisposableStore): void {
	const pairs = q.pairs ?? [];
	const known = new Set([...pairs, ...(q.extras ?? [])].map(x => x.id));
	let answer = pairs.map((_, i) => known.has(options.answer[i]) ? options.answer[i] : '');
	let selected: { side: 'left' | 'right'; index: number } | undefined;
	const { locked, submitted } = options;

	if (!submitted) {
		append(host, $('div.quiz-hint', undefined, `Click an item on the left, then the one on the right that belongs to it. Or drag a line from one to the other.${q.extras?.length ? ' Some items on the right belong to nothing.' : ''}`));
	}
	const wrap = append(host, $('div.quiz-match', { role: 'group', 'aria-label': 'Connect what belongs together' }));
	wrap.classList.toggle('quiz-match-locked', locked);
	const columns = { left: append(wrap, $('div.quiz-match-col.quiz-match-left')), right: append(wrap, $('div.quiz-match-col.quiz-match-right')) };
	const win = getWindow(wrap);
	const svg = win.document.createElementNS(SVG_NS, 'svg');
	svg.classList.add('quiz-match-lines');
	svg.setAttribute('aria-hidden', 'true');
	wrap.appendChild(svg);

	const side = (name: 'left' | 'right', id: string, content: QuizContent): ISide => {
		const el = append(columns[name], $('div.quiz-match-item', { 'data-match-id': id }));
		const body = append(el, $('div.quiz-match-content'));
		options.renderContent(body, content, `${q.id}.${id}.${name === 'left' ? 'l' : 'r'}`);
		const picture = content.find(p => p.type === 'image');
		if (!locked && picture?.type === 'image') {
			// a click on a picture chooses its item; this button enlarges it
			const zoom = append(el, accIconButton(Codicon.zoomIn, 'Enlarge the picture', undefined, 'quiz-match-zoom'));
			zoom.onclick = e => { e.preventDefault(); e.stopPropagation(); options.enlarge(picture.file, picture.alt || picture.file, zoom); };
		}
		const dot = append(el, $<HTMLButtonElement>('button.quiz-match-dot', { type: 'button' }));
		dot.disabled = locked;
		return { id, el, dot, text: contentText(content, true) };
	};
	const left = pairs.map(p => side('left', p.id, p.left));
	const right = matchRightItems(q).map(x => side('right', x.id, x.content));
	const removes = left.map((l, i) => {
		const b = accIconButton(Codicon.close, 'Remove this line', undefined, 'quiz-match-remove');
		b.onclick = e => { e.preventDefault(); e.stopPropagation(); selected = undefined; change(i, ''); l.dot.focus({ preventScroll: true }); };
		if (!locked) {
			append(l.el, b);
		}
		return b;
	});

	if (submitted) {
		left.forEach((l, i) => append(l.el, answer[i] === l.id ? accPill('Right', 'success', Codicon.check) : answer[i] ? accPill('Wrong', 'warning', Codicon.close) : accPill('No line', 'neutral', Codicon.circleSlash)).classList.add('quiz-match-mark'));
		const extras = new Set(q.extras?.map(x => x.id));
		right.filter(r => extras.has(r.id)).forEach(r => append(r.el, accPill('Belongs to nothing', 'neutral')).classList.add('quiz-match-mark'));
	}

	// ---------------- lines ----------------
	const point = (dot: HTMLElement, box: DOMRect) => { const r = dot.getBoundingClientRect(); return { x: r.left + r.width / 2 - box.left, y: r.top + r.height / 2 - box.top }; };
	const drawLines = (free?: { from: HTMLElement; x: number; y: number }) => {
		const box = wrap.getBoundingClientRect();
		svg.replaceChildren();
		if (!box.width) {
			return; // folded: drawn when it is open again
		}
		svg.setAttribute('width', String(box.width));
		svg.setAttribute('height', String(box.height));
		const line = (a: { x: number; y: number }, b: { x: number; y: number }, cls: string) => {
			const l = win.document.createElementNS(SVG_NS, 'line');
			for (const [k, v] of Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })) {
				l.setAttribute(k, String(Math.round(v * 10) / 10));
			}
			l.setAttribute('class', `quiz-match-line ${cls}`);
			svg.appendChild(l);
		};
		answer.forEach((id, i) => {
			const to = id ? right.find(r => r.id === id) : undefined;
			if (to) {
				line(point(left[i].dot, box), point(to.dot, box), submitted ? id === left[i].id ? 'quiz-match-right-line' : 'quiz-match-wrong-line' : '');
			}
		});
		if (free) {
			line(point(free.from, box), { x: free.x - box.left, y: free.y - box.top }, 'quiz-match-free-line');
		}
	};

	/** The state of every item: its number, chosen, connected. The contents stay as they are (a clip goes on playing). */
	const update = () => {
		left.forEach((l, i) => {
			const to = right.find(r => r.id === answer[i]);
			const on = selected?.side === 'left' && selected.index === i;
			l.el.classList.toggle('quiz-match-selected', on);
			l.el.classList.toggle('quiz-match-connected', !!to);
			l.dot.textContent = String(i + 1);
			l.dot.setAttribute('aria-pressed', String(on));
			l.dot.setAttribute('aria-label', `Left item ${i + 1}: ${l.text}. ${to ? `Connected to ${to.text}` : 'No line yet'}`);
			removes[i].style.visibility = to ? '' : 'hidden';
		});
		right.forEach((r, i) => {
			const from = answer.indexOf(r.id);
			const on = selected?.side === 'right' && selected.index === i;
			r.el.classList.toggle('quiz-match-selected', on);
			r.el.classList.toggle('quiz-match-connected', from >= 0);
			// the number of its left item: which line it is can be told without following it
			r.dot.textContent = from >= 0 ? String(from + 1) : '';
			r.dot.setAttribute('aria-pressed', String(on));
			r.dot.setAttribute('aria-label', `Right item ${i + 1}: ${r.text}. ${from >= 0 ? `Connected to left item ${from + 1}` : 'No line yet'}`);
		});
		drawLines();
	};
	const change = (leftIndex: number, rightId: string) => {
		answer = matchConnect(answer, leftIndex, rightId, pairs.length);
		options.onChange(answer);
		update();
	};
	const pick = (name: 'left' | 'right', index: number) => {
		if (selected && selected.side !== name) {
			const [l, r] = name === 'right' ? [selected.index, index] : [index, selected.index];
			selected = undefined;
			change(l, right[r].id);
			return;
		}
		selected = selected?.index === index ? undefined : { side: name, index };
		update();
	};

	if (!locked) {
		let drag: { side: 'left' | 'right'; index: number; x: number; y: number; id: number; moved: boolean } | undefined;
		let justDragged = false;
		const listen = (name: 'left' | 'right', s: ISide, index: number) => {
			store.add(addDisposableListener(s.el, 'click', (e: MouseEvent) => {
				// (the click that ends a drag; one of the keyboard has no `detail`)
				const ofDrag = justDragged && e.detail > 0;
				justDragged = false;
				if (ofDrag) {
					return;
				}
				// the buttons of a sound or picture do their own thing
				const on = e.target instanceof win.HTMLElement ? e.target : undefined;
				const media = on?.tagName === 'IMG' ? null : on?.closest('.quiz-media, button');
				if (media && media !== s.dot) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				pick(name, index);
			}, true));
			store.add(addDisposableListener(s.el, 'selectstart', e => e.preventDefault()));
			store.add(addDisposableListener(s.el, 'keydown', (e: KeyboardEvent) => {
				if (e.key === 'Escape' && selected) {
					e.stopPropagation();
					selected = undefined;
					update();
				}
			}));
			store.add(addDisposableListener(s.el, 'dragstart', (e: DragEvent) => e.preventDefault()));
			store.add(addDisposableListener(s.el, 'pointerdown', (e: PointerEvent) => {
				justDragged = false;
				// (a finger scrolls the page; it connects by taps)
				if (e.button === 0 && e.pointerType !== 'touch' && !(e.target instanceof win.HTMLElement && e.target.tagName !== 'IMG' && e.target.closest('.quiz-media, .quiz-match-remove, .quiz-match-zoom'))) {
					drag = { side: name, index, x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
				}
			}));
		};
		left.forEach((s, i) => listen('left', s, i));
		right.forEach((s, i) => listen('right', s, i));
		store.add(addDisposableListener(win, 'pointermove', (e: PointerEvent) => {
			if (!drag || e.pointerId !== drag.id || (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_START)) {
				return;
			}
			drag.moved = true;
			selected = undefined;
			wrap.classList.add('quiz-match-dragging');
			drawLines({ from: (drag.side === 'left' ? left : right)[drag.index].dot, x: e.clientX, y: e.clientY });
		}));
		const end = (e: PointerEvent, cancelled: boolean) => {
			if (!drag || e.pointerId !== drag.id) {
				return;
			}
			const from = drag;
			drag = undefined;
			wrap.classList.remove('quiz-match-dragging');
			if (!from.moved) {
				return;
			}
			justDragged = true;
			const at = cancelled ? null : win.document.elementFromPoint(e.clientX, e.clientY);
			const to = (from.side === 'left' ? right : left).findIndex(s => s.el.contains(at));
			if (to >= 0) {
				change(from.side === 'left' ? from.index : to, right[from.side === 'left' ? to : from.index].id);
			} else {
				update();
			}
		};
		store.add(addDisposableListener(win, 'pointerup', (e: PointerEvent) => end(e, false)));
		store.add(addDisposableListener(win, 'pointercancel', (e: PointerEvent) => end(e, true)));
	}
	const resize = new win.ResizeObserver(() => drawLines());
	for (const el of [wrap, ...left.map(s => s.el), ...right.map(s => s.el)]) {
		resize.observe(el);
	}
	store.add(toDisposable(() => resize.disconnect()));
	update();
}
