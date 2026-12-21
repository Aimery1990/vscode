/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { chainText, entryText, finalEvalLines, groupedTimeline, IIntentEntry, IIntentItem, IIntentStepEntry, IIntentTimeline, intentWords, itemProgress, itemStateText, itemTitleText, orderLine, overallProgress, stepChain, timelineText } from '../common/intentPlan.js';
import './media/intentTimeline.css';

/*
 * UI-188 (ANYAG-0916): how the AI worked on the request, shared by Agent Central (above the answer) and the AI Agent
 * card (its run view): "I understood you want:" with the items (circle: not started, spinner: working, check: answered,
 * filled check: done with evidence, error: could not finish), the order and why, then per item its steps as
 * "why -> verdict", each step folded with its full tool call and result (its Copy copies all of it), the changes of
 * approach and the "already covered" lines. The head's Copy copies the whole timeline with every step in full.
 *
 * UI-190 (ANYAG-0923): the overall progress ("1 of 3 items done" with a small bar) and how many calls were sent back
 * for missing parts; each item lane shows its steps' checks (a bar of one segment per step); each step is its chain:
 * "Step N" and the Reason, then Expected / Action / Result / Check / Progress / Decision as labelled lines (the Decision
 * last and in bold, a fix links to the step that does it), the wrong mark ("Wrong - fixed in step 7" / "not fixed") or
 * the fix it does ("Fixing step 3: why it was wrong"). Parts filled in by code say "(auto)"; parts the AI did not give
 * are in the warning colour. The raw call stays folded under the step. At the end, the final check.
 */

export interface IIntentTimelineViewOptions {
	/** The full text of step entry `index` (its tool call: parameters and result), undefined when there is none. */
	stepText(index: number): string | undefined;
	write(text: string): Promise<void> | void;
	/** The step entries the user opened (kept when the view is drawn again). */
	readonly open: Set<number>;
	/** The run is still going on (the item worked on shows a spinner). */
	readonly running?: boolean;
}

function icon(i: ThemeIcon, cls?: string, spin = false): HTMLElement {
	const el = $('span' + ThemeIcon.asCSSSelector(i), { 'aria-hidden': 'true' });
	if (cls) {
		el.classList.add(cls);
	}
	if (spin) {
		el.classList.add('codicon-modifier-spin');
	}
	return el;
}

function itemIcon(t: IIntentTimeline, it: IIntentItem, running: boolean): HTMLElement {
	switch (it.state) {
		case 'done': return icon(Codicon.passFilled, 'intent-ok');
		case 'answered': return icon(Codicon.check, 'intent-ok');
		case 'failed': return icon(Codicon.error, 'intent-bad');
		case 'active': return running && !t.ended ? icon(Codicon.loading, 'intent-run', true) : icon(Codicon.circleLargeOutline);
		default: return icon(Codicon.circleLargeOutline, t.ended ? 'intent-bad' : 'intent-muted');
	}
}

function entryIcon(e: IIntentEntry, running: boolean): HTMLElement {
	if (e.k === 'step' && e.wrong) {
		return e.wrong.fixedIn !== undefined ? icon(Codicon.wrench, 'intent-part') : icon(Codicon.warning, 'intent-bad');
	}
	if (e.k === 'replan') {
		return e.capped ? icon(Codicon.error, 'intent-bad') : icon(Codicon.sync, 'intent-part');
	}
	if (e.k === 'done') {
		return icon(Codicon.passFilled, 'intent-ok');
	}
	if (e.verdict === 'met') {
		return icon(Codicon.check, 'intent-ok');
	}
	if (e.verdict === 'partly') {
		return icon(Codicon.dash, 'intent-part');
	}
	if (e.verdict === 'not') {
		return icon(Codicon.close, 'intent-bad');
	}
	switch (e.state) {
		case 'running': return running ? icon(Codicon.loading, 'intent-run', true) : icon(Codicon.circleLargeOutline, 'intent-muted');
		case 'failed': return icon(Codicon.error, 'intent-bad');
		case 'blocked': return icon(Codicon.circleSlash, 'intent-muted');
		// ran; the model has not judged its result yet
		default: return icon(Codicon.circleSmallFilled, 'intent-muted');
	}
}

function copyButton(tooltip: string, text: () => string, o: IIntentTimelineViewOptions): HTMLButtonElement {
	const btn = copyIconButton('intent-copy', tooltip);
	btn.onmousedown = e => e.stopPropagation();
	btn.onclick = async e => {
		e.preventDefault();
		e.stopPropagation();
		let ok = true;
		try {
			await o.write(text());
		} catch {
			ok = false;
		}
		showCopied(btn, ok);
	};
	return btn;
}

/** The whole timeline with every step's full call and result (the head's Copy). */
export function intentTimelineCopyText(t: IIntentTimeline, stepText: (index: number) => string | undefined): string {
	const steps: string[] = [];
	t.entries.forEach((e, i) => {
		if (e.k === 'step') {
			const full = stepText(i);
			// allow-any-unicode-next-line
			const head = e.no !== undefined ? intentWords(t.zh).stepNo(e.no) : entryText(t, e);
			// allow-any-unicode-next-line
			steps.push(`--- ${t.zh ? '第' : 'Item '}${e.item}${t.zh ? ' 项' : ''} · ${head} ---\n${e.no !== undefined ? `${chainText(t, e).join('\n')}\n\n` : ''}${full ?? e.tool}`);
		}
	});
	return steps.length ? `${timelineText(t)}\n\n${steps.join('\n\n')}` : timelineText(t);
}

/** UI-190: a small bar of segments (`cls` per segment: intent-seg-ok / -part / -bad / -muted). */
function segmentBar(parent: HTMLElement, segments: readonly string[], label: string): void {
	const bar = append(parent, $('span.intent-bar', { role: 'img', 'aria-label': label, title: label }));
	for (const cls of segments) {
		append(bar, $(`span.intent-seg.${cls}`));
	}
}

function stepSegment(e: IIntentStepEntry): string {
	if (e.wrong && e.wrong.fixedIn === undefined) {
		return 'intent-seg-bad';
	}
	return e.verdict === 'met' ? 'intent-seg-ok' : e.verdict === 'partly' ? 'intent-seg-part' : e.verdict === 'not' || e.state === 'failed' ? 'intent-seg-bad' : 'intent-seg-muted';
}

/** UI-190: the chain lines of a step (Reason is the step's head; the others are labelled lines under it). */
function renderChain(host: HTMLElement, t: IIntentTimeline, e: IIntentStepEntry): void {
	const lines = stepChain(t, e).filter(l => l.part !== 'why');
	if (!lines.length) {
		return;
	}
	// allow-any-unicode-next-line
	const colon = t.zh ? '：' : ': ';
	const box = append(host, $('span.intent-chain'));
	for (const l of lines) {
		const row = append(box, $(`span.intent-chain-line.intent-chain-${l.part}`, { 'data-part': l.part, ...(l.kind ? { 'data-kind': l.kind } : {}), ...(l.link !== undefined ? { 'data-link': String(l.link) } : {}) }));
		if (l.part === 'wrong' || l.part === 'fixing') {
			append(row, icon(l.part === 'fixing' ? Codicon.wrench : l.kind === 'fixed' ? Codicon.wrench : Codicon.warning, l.kind === 'wrong' ? 'intent-bad' : 'intent-part'));
		}
		append(row, $('span.intent-chain-label')).textContent = l.part === 'wrong' || l.part === 'fixing' ? `${l.label}${l.text ? colon : ''}` : l.label;
		append(row, $('span.intent-chain-text')).textContent = l.text;
	}
}

/** Draws `t` into `parent` (its content is replaced). */
export function renderIntentTimeline(parent: HTMLElement, t: IIntentTimeline, o: IIntentTimelineViewOptions): void {
	clearNode(parent);
	const w = intentWords(t.zh);
	const running = !!o.running && !t.ended;
	const chained = t.entries.some(e => e.k === 'step' && e.no !== undefined);
	const root = append(parent, $('.intent-timeline', { 'data-items': String(t.items.length), 'data-ended': String(!!t.ended) }));
	const head = append(root, $('.intent-head'));
	append(head, icon(Codicon.checklist));
	append(head, $('span.intent-head-text')).textContent = w.understood;
	// allow-any-unicode-next-line
	append(head, copyButton(t.zh ? '复制完整过程（每一步的调用和结果）' : 'Copy how the AI worked (every step in full)', () => intentTimelineCopyText(t, o.stepText), o));

	const list = append(root, $('.intent-items'));
	for (const it of t.items) {
		const row = append(list, $('.intent-item', { 'data-item': String(it.n), 'data-state': it.state }));
		append(row, itemIcon(t, it, running));
		const text = append(row, $('span.intent-item-text'));
		append(text, $('span.intent-item-title')).textContent = itemTitleText(it);
		// allow-any-unicode-next-line
		append(text, $('span.intent-item-state')).textContent = t.zh ? `（${itemStateText(t, it)}）` : ` (${itemStateText(t, it)})`;
		if (it.doneWhen) {
			// allow-any-unicode-next-line
			append(text, $('span.intent-done-when')).textContent = `${w.doneWhen}${t.zh ? '：' : ': '}${it.doneWhen}`;
		}
	}
	const order = orderLine(t);
	if (order) {
		append(root, $('.intent-order')).textContent = order;
	}
	if (chained) {
		// UI-190: the overall progress: items done of all items
		const overall = overallProgress(t);
		const row = append(root, $('.intent-overall'));
		const finalOf = (n: number) => t.final?.items.find(i => i.n === n)?.check;
		segmentBar(row, t.items.map(it => {
			const f = finalOf(it.n);
			if (f) {
				return f === 'met' ? 'intent-seg-ok' : f === 'partly' ? 'intent-seg-part' : 'intent-seg-bad';
			}
			return it.state === 'done' || it.state === 'answered' ? 'intent-seg-ok' : it.state === 'failed' ? 'intent-seg-bad' : it.state === 'active' ? 'intent-seg-part' : 'intent-seg-muted';
		}), overall.text);
		append(row, $('span.intent-overall-text')).textContent = overall.text;
	}
	if (t.gate?.rejected) {
		const gate = append(root, $('.intent-note.intent-gate'));
		append(gate, icon(Codicon.warning, 'intent-part'));
		append(gate, $('span.intent-entry-text')).textContent = w.gateLine(t.gate);
	}
	if (t.planNote) {
		const note = append(root, $('.intent-note'));
		append(note, icon(Codicon.info));
		append(note, $('span.intent-entry-text')).textContent = t.planNote;
	}
	const groups = groupedTimeline(t).filter(g => g.entries.length > 0);
	if (groups.length) {
		const box = append(root, $('.intent-groups'));
		for (const g of groups) {
			const group = append(box, $('.intent-group', { 'data-item': String(g.item.n), 'data-state': g.item.state }));
			const title = append(group, $('.intent-group-title'));
			append(title, itemIcon(t, g.item, running));
			append(title, $('span.intent-item-text')).textContent = `${itemTitleText(g.item)} · ${itemStateText(t, g.item)}`;
			if (g.item.whyHere && t.items.length > 1) {
				append(group, $('.intent-why-here')).textContent = g.item.whyHere;
			}
			const stepsOf = g.entries.map(x => x.e).filter((e): e is IIntentStepEntry => e.k === 'step');
			if (chained && stepsOf.length) {
				// UI-190: the item's lane progress: its steps' checks and the latest progress
				const p = itemProgress(t, g.item.n);
				const lane = append(group, $('.intent-lane-progress'));
				segmentBar(lane, stepsOf.map(stepSegment), p.text);
				// allow-any-unicode-next-line
				append(lane, $('span.intent-lane-text')).textContent = `${p.text}${p.last ? ` · ${w.part.progress}${t.zh ? '：' : ': '}${w.level[p.last.level]}` : ''}`;
			}
			for (const { e, index } of g.entries) {
				const words = entryText(t, e);
				if (e.k !== 'step') {
					const row = append(group, $(`.intent-${e.k}`, { 'data-entry': String(index), ...(e.k === 'replan' && e.capped ? { 'data-capped': 'true' } : {}), ...(e.k === 'replan' && e.byModel ? { 'data-by-model': 'true' } : {}) }));
					append(row, entryIcon(e, running));
					append(row, $('span.intent-entry-text')).textContent = words;
					continue;
				}
				const chain = e.no !== undefined;
				const step = append(group, $<HTMLDetailsElement>('details.intent-step', { 'data-entry': String(index), 'data-state': e.state, ...(e.no !== undefined ? { 'data-no': String(e.no) } : {}), ...(e.verdict ? { 'data-verdict': e.verdict } : {}), ...(e.why ? {} : { 'data-no-reason': 'true' }), ...(e.wrong ? { 'data-wrong': e.wrong.fixedIn !== undefined ? 'fixed' : 'open' } : {}), ...(e.fixes ? { 'data-fixes': String(e.fixes.step) } : {}), ...(o.open.has(index) ? { open: '' } : {}) }));

				// a click opens / closes the step only: its ticket IDs are not made into ticket links on the ticket page (the
				// NO_TICKET_MENTIONS_ATTRIBUTE of workspacesExplorer/browser/ticketMentionChips.ts); the IDs in the full call are
				// allow-any-unicode-next-line
				const summary = append(step, $('summary', { title: t.zh ? '点击查看这一步的完整调用和结果' : 'Click to see the full tool call and result of this step', 'data-no-ticket-mentions': 'true' }));
				append(summary, entryIcon(e, running));
				const text = append(summary, $('span.intent-entry-text'));
				if (chain) {
					// UI-190: "Step N" and the Reason, then the chain
					const headLine = append(text, $('span.intent-step-head'));
					append(headLine, $('span.intent-step-no')).textContent = w.stepNo(e.no!);
					const reason = stepChain(t, e)[0];
					// allow-any-unicode-next-line
					append(headLine, $('span.intent-chain-label')).textContent = `${w.part.why}${t.zh ? '：' : ': '}`;
					append(headLine, $('span.intent-step-why', { ...(reason.kind ? { 'data-kind': reason.kind } : {}) })).textContent = reason.text;
					append(headLine, $('span.intent-step-tool')).textContent = e.tool;
					renderChain(text, t, e);
				} else {
					append(text, $('span')).textContent = words;
					append(text, $('span.intent-step-tool')).textContent = e.tool;
				}
				// allow-any-unicode-next-line
				append(summary, copyButton(t.zh ? '复制这一步（完整调用和结果）' : 'Copy this step (full call and result)', () => `${chain ? `${w.stepNo(e.no!)}\n${chainText(t, e).join('\n')}` : words}\n\n${o.stepText(index) ?? e.tool}`, o));
				// the full call is looked up only when the step is open (a long answer is drawn again while it runs)
				const body = append(step, $('.intent-step-body'));
				const fill = () => {
					if (step.open && !body.textContent) {
						body.textContent = o.stepText(index) ?? e.tool;
					}
				};
				step.addEventListener('toggle', () => {
					if (step.open) {
						o.open.add(index);
					} else {
						o.open.delete(index);
					}
					fill();
				});
				fill();
			}
		}
	}
	// UI-190: the final evaluation (per item, the wrong changes, done or not, the next decision)
	const fin = finalEvalLines(t);
	if (fin.length) {
		const box = append(root, $('.intent-final'));
		const title = append(box, $('.intent-group-title'));
		append(title, icon(Codicon.checklist));
		append(title, $('span.intent-item-text')).textContent = w.finalHead;
		for (const l of fin) {
			const row = append(box, $('.intent-final-line', { ...(l.kind ? { 'data-kind': l.kind } : {}) }));
			if (l.kind === 'wrong' || l.kind === 'fixed') {
				append(row, icon(l.kind === 'wrong' ? Codicon.warning : Codicon.wrench, l.kind === 'wrong' ? 'intent-bad' : 'intent-part'));
			}
			append(row, $('span.intent-entry-text')).textContent = l.text;
		}
	}
}
