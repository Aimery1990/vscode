/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { barRuns, chainText, entryText, finalEvalLines, groupAnchor, IIntentEntry, IIntentItem, IIntentStepEntry, IIntentTimeline, intentWords, itemConclusion, itemMadeText, itemProgress, itemStateText, itemTitleText, orderLine, overallProgress, producedNothing, reasonCounts, stepChain, timelineText } from '../common/intentPlan.js';
import './media/intentTimeline.css';

/*
 * UI-188 (ANYAG-0916): how the AI worked on the request, shared by Agent Central (above the answer) and the AI Agent
 * card (its run view): "I understood you want:" with the items (circle: not started, spinner: working, check: answered,
 * filled check: done with evidence, error: could not finish), the order and why, then per item its steps as
 * "why -> verdict", each step folded with its full tool call and result (its Copy copies all of it), the changes of
 * approach (also CI-247: an item set aside for later and the return to it) and the "already covered" lines. The head's Copy copies the whole timeline with every step in full.
 *
 * UI-190 (ANYAG-0923): the overall progress ("1 of 3 items done" with a small bar) and how many calls were sent back
 * for missing parts; each item lane shows its steps' checks (a bar of one segment per step); each step is its chain:
 * "Step N" and the Reason, then Expected / Action / Result / Check / Progress / Decision as labelled lines (the Decision
 * last and in bold, a fix links to the step that does it), the wrong mark ("Wrong - fixed in step 7" / "not fixed") or
 * the fix it does ("Fixing step 3: why it was wrong"). Parts filled in by code say "(auto)"; parts the AI did not give
 * are in the warning colour. The raw call stays folded under the step. At the end, the final check.
 *
 * UI-190 tree (user's layout): the items in their number order, each a collapsible node (chevron, status icon, title,
 * "done 2nd" when the order differs) holding a collapsible "Steps (N)" group (each step collapsible: one line Reason ->
 * Result with its check icon; open: the 7 parts and, one level deeper, the raw tool call) and the item's Conclusion (its
 * part of the final answer, from the [eval] block, else from its evidence, marked auto). The final check is the last
 * node. Text buttons: Conclusions only / Expand all / Collapse all. Open / closed is kept per answer while the view is
 * open (`open`: the nodes toggled away from their default); default: items and conclusions open, steps closed.
 */

export interface IIntentTimelineViewOptions {
	/** The full text of step entry `index` (its tool call: parameters and result), undefined when there is none. */
	stepText(index: number): string | undefined;
	write(text: string): Promise<void> | void;
	/**
	 * The nodes the user toggled away from their default (kept when the view is drawn again): a step entry index, or a
	 * node key from {@link treeKey} (items, step groups, raw calls, conclusions, the final check).
	 */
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
		case 'aside': return icon(Codicon.clock, 'intent-part');
		case 'active': return running && !t.ended ? icon(Codicon.loading, 'intent-run', true) : icon(Codicon.circleLargeOutline);
		default: return icon(Codicon.circleLargeOutline, t.ended ? 'intent-bad' : 'intent-muted');
	}
}

function entryIcon(e: IIntentEntry, running: boolean): HTMLElement {
	if (e.k === 'step' && e.wrong) {
		return e.wrong.fixedIn !== undefined ? icon(Codicon.wrench, 'intent-part') : icon(Codicon.warning, 'intent-bad');
	}
	if (e.k === 'replan') {
		return e.capped ? icon(Codicon.error, 'intent-bad') : icon(e.split ? Codicon.listTree : e.remind ? Codicon.edit : e.aside ? Codicon.clock : e.back === 'return' ? Codicon.discard : Codicon.sync, 'intent-part');
	}
	if (e.k === 'done') {
		return icon(Codicon.passFilled, 'intent-ok');
	}
	if (e.verdict === 'met') {
		// CI-249: it met its own expectation but produced nothing: not a green check
		return icon(Codicon.check, producedNothing(e) ? 'intent-muted' : 'intent-ok');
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
			const head = e.no !== undefined ? intentWords().stepNo(e.no) : entryText(t, e);
			// allow-any-unicode-next-line
			steps.push(`--- Item ${e.item} · ${head} ---\n${e.no !== undefined ? `${chainText(t, e).join('\n')}\n\n` : ''}${full ?? e.tool}`);
		}
	});
	return steps.length ? `${timelineText(t)}\n\n${steps.join('\n\n')}` : timelineText(t);
}

/** UI-190: a small bar of segments (`cls` per segment: intent-seg-ok / -part / -bad / -muted). */
function segmentBar(parent: HTMLElement, segments: readonly string[], label: string): void {
	// UI-207: many steps are one fixed-width strip (runs of equal checks as one block) so the bar never spills over its text
	const { dense, runs } = barRuns(segments);
	const bar = append(parent, $(`span.intent-bar${dense ? '.intent-bar-dense' : ''}`, { role: 'img', 'aria-label': label, title: label, 'data-segments': String(segments.length) }));
	for (const { cls, n } of runs) {
		const seg = append(bar, $(`span.intent-seg.${cls}`));
		if (dense) {
			seg.style.flexGrow = String(n);
			seg.dataset.n = String(n);
		}
	}
}

function stepSegment(e: IIntentStepEntry): string {
	if (e.wrong && e.wrong.fixedIn === undefined) {
		return 'intent-seg-bad';
	}
	return e.verdict === 'met' ? (producedNothing(e) ? 'intent-seg-muted' : 'intent-seg-ok') : e.verdict === 'partly' ? 'intent-seg-part' : e.verdict === 'not' || e.state === 'failed' ? 'intent-seg-bad' : 'intent-seg-muted';
}

/** UI-190: the key of a tree node in `open` (step entries use their index, below these ranges). */
export const treeKey = {
	raw: (index: number) => 1_000_000 + index,
	steps: (item: number) => 2_000_000 + item,
	item: (item: number) => 3_000_000 + item,
	conclusion: (item: number) => 4_000_000 + item,
	final: 5_000_000
} as const;

/** UI-190: the chain lines of a step (all 7 parts, then the wrong / fixing marks). */
function renderChain(host: HTMLElement, t: IIntentTimeline, e: IIntentStepEntry, skip: readonly string[] = []): void {
	const lines = stepChain(t, e).filter(l => !skip.includes(l.part));
	if (!lines.length) {
		return;
	}
	const colon = ': ';
	const box = append(host, $('div.intent-chain'));
	for (const l of lines) {
		const row = append(box, $(`div.intent-chain-line.intent-chain-${l.part}`, { 'data-part': l.part, ...(l.kind ? { 'data-kind': l.kind } : {}), ...(l.link !== undefined ? { 'data-link': String(l.link) } : {}) }));
		if (l.part === 'wrong' || l.part === 'fixing') {
			append(row, icon(l.part === 'fixing' ? Codicon.wrench : l.kind === 'fixed' ? Codicon.wrench : Codicon.warning, l.kind === 'wrong' ? 'intent-bad' : 'intent-part'));
		}
		append(row, $('span.intent-chain-label')).textContent = l.part === 'wrong' || l.part === 'fixing' ? `${l.label}${l.text ? colon : ''}` : l.label;
		append(row, $('span.intent-chain-text')).textContent = l.text;
	}
}

/** A small text button (the fold button look). */
function textButton(label: string, onClick: () => void): HTMLButtonElement {
	const btn = $<HTMLButtonElement>('button.intent-tree-btn', { type: 'button' });
	btn.textContent = label;
	btn.onmousedown = e => e.stopPropagation();
	btn.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		onClick();
	};
	return btn;
}

/** Draws `t` into `parent` (its content is replaced). */
export function renderIntentTimeline(parent: HTMLElement, t: IIntentTimeline, o: IIntentTimelineViewOptions): void {
	clearNode(parent);
	const w = intentWords();
	const running = !!o.running && !t.ended;
	const chained = t.entries.some(e => e.k === 'step' && e.no !== undefined);
	const colon = ': ';
	const redraw = () => renderIntentTimeline(parent, t, o);
	/** A collapsible node: open = its default unless the user toggled it (`key` in `o.open`). */
	const node = (host: HTMLElement, cls: string, key: number, def: boolean, attrs: Record<string, string> = {}) => {
		const d = append(host, $<HTMLDetailsElement>(`details.${cls}`, attrs));
		d.open = def !== o.open.has(key);
		d.addEventListener('toggle', () => {
			if (d.open !== def) {
				o.open.add(key);
			} else {
				o.open.delete(key);
			}
		});
		return d;
	};
	const chevron = (host: HTMLElement) => append(host, icon(Codicon.chevronRight, 'intent-chevron'));
	// the default open state of each node
	const stepsDefault = running;
	const groups = [...t.items].sort((a, b) => a.n - b.n).map(item => ({ item, entries: t.entries.map((e, index) => ({ e, index })).filter(x => x.e.item === item.n) }));
	const setAll = (want: (kind: 'item' | 'steps' | 'step' | 'conclusion' | 'final') => boolean) => {
		o.open.clear();
		const set = (key: number, def: boolean, v: boolean) => { if (v !== def) { o.open.add(key); } };
		for (const g of groups) {
			set(treeKey.item(g.item.n), true, want('item'));
			set(treeKey.steps(g.item.n), stepsDefault, want('steps'));
			set(treeKey.conclusion(g.item.n), true, want('conclusion'));
			for (const x of g.entries) {
				if (x.e.k === 'step') {
					set(x.index, false, want('step'));
				}
			}
		}
		set(treeKey.final, true, want('final'));
		redraw();
	};

	/** UI-190: a group of steps with one shared reason: one node ("Steps 3-6", Reason -> Result, "4 actions"); open: the reason, each action (its raw call folded), then the group's Result / Check / Progress / Decision once. */
	const renderGroupStep = (host: HTMLElement, members: readonly { e: IIntentStepEntry; index: number }[]) => {
		const first = members[0];
		const last = members[members.length - 1].e;
		const anchor = groupAnchor(t, first.e) ?? first.e;
		const grp = node(host, 'intent-step.intent-step-group', first.index, false, { 'data-entry': String(first.index), 'data-group': String(anchor.no ?? ''), 'data-count': String(members.length), 'data-state': last.state, ...(last.verdict ? { 'data-verdict': last.verdict } : {}) });
		const summary = append(grp, $('summary.intent-node-head', { 'data-no-ticket-mentions': 'true' }));
		chevron(summary);
		append(summary, entryIcon(last, running));
		const text = append(summary, $('span.intent-entry-text'));
		append(text, $('span.intent-step-no')).textContent = w.stepsRange(first.e.no ?? 0, last.no ?? 0);
		append(text, $('span.intent-step-why')).textContent = anchor.why ?? '';
		const lastLines = stepChain(t, last);
		const result = lastLines.find(l => l.part === 'result');
		if (result?.text) {
			append(text, $('span.intent-step-arrow')).textContent = ' → ';
			append(text, $('span.intent-step-result')).textContent = result.text;
		}
		append(text, $('span.intent-group-count')).textContent = ` · ${w.actions(members.length)}`;
		const copyText = () => [w.stepsRange(first.e.no ?? 0, last.no ?? 0), `${w.part.why}${colon}${anchor.why ?? ''}`, ...members.map(m => `- ${w.stepNo(m.e.no ?? 0)}: ${m.e.act ?? m.e.tool} -> ${m.e.got ?? ''}\n${o.stepText(m.index) ?? m.e.tool}`), ...chainText(t, last).filter(l => [w.part.result, w.part.check, w.part.progress, w.part.decision].some(label => l.startsWith(label)))].join('\n');
		append(summary, copyButton('Copy these steps (full calls and results)', copyText, o));
		const detail = append(grp, $('.intent-node-body.intent-step-detail'));
		const box = append(detail, $('div.intent-chain'));
		const line = (part: string, label: string, value: string, kind?: string) => {
			const row = append(box, $(`div.intent-chain-line.intent-chain-${part}`, { 'data-part': part, ...(kind ? { 'data-kind': kind } : {}) }));
			append(row, $('span.intent-chain-label')).textContent = label;
			append(row, $('span.intent-chain-text')).textContent = value;
		};
		line('why', w.part.why, anchor.why ?? '');
		line('expect', w.part.expect, anchor.expect ?? w.notGiven, anchor.expect ? undefined : 'muted');
		const acts = append(detail, $('.intent-group-actions'));
		for (const m of members) {
			const raw = node(acts, 'intent-node.intent-raw.intent-action', treeKey.raw(m.index), false, { 'data-entry': String(m.index), 'data-no': String(m.e.no ?? '') });
			const rh = append(raw, $('summary.intent-node-head'));
			chevron(rh);
			append(rh, entryIcon(m.e, running));
			append(rh, $('span.intent-action-text')).textContent = `${w.stepNo(m.e.no ?? 0)}${colon}${m.e.act ?? m.e.tool}${m.e.got ? ` → ${m.e.got}` : ''}`;
			const rawBody = append(raw, $('.intent-step-body'));
			const fill = () => {
				if (raw.open && !rawBody.textContent) {
					rawBody.textContent = o.stepText(m.index) ?? m.e.tool;
				}
			};
			raw.addEventListener('toggle', fill);
			fill();
		}
		// the group's own lines: Result / Check / Progress / Decision (the reason and expected are above)
		renderChain(detail, t, { ...last, why: anchor.why, expect: anchor.expect, same: false, group: undefined }, ['why', 'expect', 'action']);
	};

	const root = append(parent, $('.intent-timeline', { 'data-items': String(t.items.length), 'data-ended': String(!!t.ended) }));
	const head = append(root, $('.intent-head'));
	append(head, icon(Codicon.checklist));
	append(head, $('span.intent-head-text')).textContent = w.understood;
	append(head, copyButton('Copy how the AI worked (every step in full)', () => intentTimelineCopyText(t, o.stepText), o));
	const tools = append(root, $('.intent-tree-tools'));
	append(tools, textButton(w.conclusionsOnly, () => setAll(k => k === 'item' || k === 'conclusion' || k === 'final'))).dataset.action = 'conclusions';
	append(tools, textButton(w.expandAll, () => setAll(() => true))).dataset.action = 'expand';
	append(tools, textButton(w.collapseAll, () => setAll(() => false))).dataset.action = 'collapse';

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
	// UI-196: the Standard level's compact timeline: no reason counts, no Check / Progress lanes, no auto conclusions
	const light = !!t.light;
	if (chained && !light) {
		// UI-190: how many steps gave their own reason, said "same as above", or were filled in
		const rc = reasonCounts(t);
		append(root, $('.intent-note.intent-reason-counts', { 'data-own': String(rc.own), 'data-same': String(rc.same), 'data-auto': String(rc.auto) })).textContent = rc.text;
	}
	if (t.planNote) {
		const note = append(root, $('.intent-note'));
		append(note, icon(Codicon.info));
		append(note, $('span.intent-entry-text')).textContent = t.planNote;
	}

	const tree = append(root, $('.intent-tree'));
	for (const g of groups) {
		const it = g.item;
		// the item node
		const itemNode = node(tree, 'intent-node.intent-group.intent-item', treeKey.item(it.n), true, { 'data-item': String(it.n), 'data-state': it.state });
		const ih = append(itemNode, $('summary.intent-node-head.intent-group-title'));
		chevron(ih);
		append(ih, itemIcon(t, it, running));
		const title = append(ih, $('span.intent-item-text'));
		append(title, $('span.intent-item-title')).textContent = itemTitleText(it);
		append(title, $('span.intent-item-state')).textContent = ` (${itemStateText(t, it)})`;
		const k = t.order.indexOf(it.n);
		if (t.items.length > 1 && k >= 0 && t.order.join() !== [...t.order].sort((a, b) => a - b).join()) {
			append(title, $('span.intent-run-order')).textContent = w.runOrder(k + 1);
		}
		const body = append(itemNode, $('.intent-node-body'));
		if (it.doneWhen) {
			append(body, $('.intent-done-when')).textContent = `${w.doneWhen}${colon}${it.doneWhen}`;
		}
		if (it.whyHere && t.items.length > 1) {
			append(body, $('.intent-why-here')).textContent = it.whyHere;
		}
		// CI-249: what the item has to give and what it really produced so far
		const made = itemMadeText(t, it);
		if (made) {
			append(body, $('.intent-done-when.intent-made', { 'data-produced': String(!!it.made && (it.made.changes.length + it.made.checks.length + it.made.found.length) > 0) })).textContent = made;
		}
		// the steps group
		const stepsOf = g.entries.map(x => x.e).filter((e): e is IIntentStepEntry => e.k === 'step');
		if (g.entries.length) {
			const stepsNode = node(body, 'intent-node.intent-steps', treeKey.steps(it.n), stepsDefault, { 'data-item': String(it.n) });
			const sh = append(stepsNode, $('summary.intent-node-head'));
			chevron(sh);
			append(sh, $('span.intent-steps-title')).textContent = w.stepsNode(stepsOf.length);
			if (chained && stepsOf.length && !light) {
				const p = itemProgress(t, it.n);
				const lane = append(sh, $('span.intent-lane-progress'));
				segmentBar(lane, stepsOf.map(stepSegment), p.text);
				append(lane, $('span.intent-lane-text')).textContent = `${p.text}${p.last && !it.output ? ` · ${w.part.progress}${colon}${w.level[p.last.level]}` : ''}`;
			}
			const sb = append(stepsNode, $('.intent-node-body'));
			const consumed = new Set<number>();
			for (const [pos, { e, index }] of g.entries.entries()) {
				if (consumed.has(index)) {
					continue;
				}
				// UI-190: steps that share one reason ("same as above") are one node
				if (e.k === 'step' && e.group !== undefined) {
					const members: { e: IIntentStepEntry; index: number }[] = [];
					for (const x of g.entries.slice(pos)) {
						if (x.e.k !== 'step' || x.e.group !== e.group) {
							break;
						}
						members.push({ e: x.e, index: x.index });
					}
					if (members.length > 1) {
						members.forEach(m => consumed.add(m.index));
						renderGroupStep(sb, members);
						continue;
					}
				}
				const words = entryText(t, e);
				if (e.k !== 'step') {
					const row = append(sb, $(`.intent-${e.k}`, { 'data-entry': String(index), ...(e.k === 'replan' && e.capped ? { 'data-capped': 'true' } : {}), ...(e.k === 'replan' && e.aside ? { 'data-aside': 'true' } : {}), ...(e.k === 'replan' && e.split ? { 'data-split': e.split.join(',') } : {}), ...(e.k === 'replan' && e.remind ? { 'data-remind': String(e.remind) } : {}), ...(e.k === 'replan' && e.back ? { 'data-back': e.back } : {}), ...(e.k === 'replan' && e.byModel ? { 'data-by-model': 'true' } : {}) }));
					append(row, entryIcon(e, running));
					append(row, $('span.intent-entry-text')).textContent = words;
					continue;
				}
				const chain = e.no !== undefined;
				const step = node(sb, 'intent-step', index, false, { 'data-entry': String(index), 'data-state': e.state, ...(e.no !== undefined ? { 'data-no': String(e.no) } : {}), ...(e.verdict ? { 'data-verdict': e.verdict } : {}), ...(e.why ? {} : { 'data-no-reason': 'true' }), ...(e.made ? { 'data-made': e.made } : {}), ...(e.wrong ? { 'data-wrong': e.wrong.fixedIn !== undefined ? 'fixed' : 'open' } : {}), ...(e.fixes ? { 'data-fixes': String(e.fixes.step) } : {}) });
				// a click opens / closes the step only: its ticket IDs are not made into ticket links on the ticket page (the
				// NO_TICKET_MENTIONS_ATTRIBUTE of workspacesExplorer/browser/ticketMentionChips.ts); the IDs in the full call are
				const summary = append(step, $('summary.intent-node-head', { title: 'Click to open this step', 'data-no-ticket-mentions': 'true' }));
				chevron(summary);
				append(summary, entryIcon(e, running));
				const text = append(summary, $('span.intent-entry-text'));
				if (chain) {
					// collapsed: "Step N  Reason -> Result" on one line
					const lines = stepChain(t, e);
					const reason = lines[0];
					const result = lines.find(l => l.part === 'result');
					append(text, $('span.intent-step-no')).textContent = w.stepNo(e.no!);
					append(text, $('span.intent-step-why', { ...(reason.kind ? { 'data-kind': reason.kind } : {}) })).textContent = reason.text;
					if (result?.text) {
						append(text, $('span.intent-step-arrow')).textContent = ' → ';
						append(text, $('span.intent-step-result')).textContent = result.text;
					}
					append(text, $('span.intent-step-tool')).textContent = e.tool;
				} else {
					append(text, $('span')).textContent = words;
					append(text, $('span.intent-step-tool')).textContent = e.tool;
				}
				append(summary, copyButton('Copy this step (full call and result)', () => `${chain ? `${w.stepNo(e.no!)}\n${chainText(t, e).join('\n')}` : words}\n\n${o.stepText(index) ?? e.tool}`, o));
				const detail = append(step, $('.intent-node-body.intent-step-detail'));
				if (chain) {
					renderChain(detail, t, e);
				}
				// the raw call: one level deeper, looked up only when it is open (a long answer is drawn again while it runs)
				const raw = node(detail, 'intent-node.intent-raw', treeKey.raw(index), false);
				const rh = append(raw, $('summary.intent-node-head'));
				chevron(rh);
				append(rh, $('span.intent-raw-title')).textContent = w.toolCall;
				const rawBody = append(raw, $('.intent-step-body'));
				const fill = () => {
					if (raw.open && !rawBody.textContent) {
						rawBody.textContent = o.stepText(index) ?? e.tool;
					}
				};
				raw.addEventListener('toggle', fill);
				fill();
			}
		}
		// the item's conclusion (its part of the final answer)
		const c = light ? undefined : itemConclusion(t, it.n);
		if (c) {
			const cn = node(body, 'intent-node.intent-conclusion', treeKey.conclusion(it.n), true, { 'data-item': String(it.n), 'data-check': c.check });
			const chd = append(cn, $('summary.intent-node-head'));
			chevron(chd);
			append(chd, c.check === 'met' ? icon(Codicon.passFilled, 'intent-ok') : c.check === 'partly' ? icon(Codicon.dash, 'intent-part') : icon(Codicon.close, 'intent-bad'));
			append(chd, $('span.intent-conclusion-title')).textContent = w.conclusion;
			const cb = append(cn, $('.intent-node-body'));
			append(cb, $('.intent-conclusion-text', { ...(c.textAuto ? { 'data-kind': 'auto' } : {}) })).textContent = `${c.text}${c.textAuto ? w.auto : ''}`;
			append(cb, $('.intent-conclusion-check', { ...(c.checkAuto ? { 'data-kind': 'auto' } : {}) })).textContent = `${c.checkLine}${c.checkAuto ? w.auto : ''}`;
		}
	}
	// UI-190: the final evaluation (the overall check, the wrong changes, the next decision): the last node
	const fin = finalEvalLines(t);
	if (fin.length) {
		const fn = node(tree, 'intent-node.intent-final', treeKey.final, true);
		const fh = append(fn, $('summary.intent-node-head.intent-group-title'));
		chevron(fh);
		append(fh, icon(Codicon.checklist));
		append(fh, $('span.intent-item-text')).textContent = w.finalHead;
		const fb = append(fn, $('.intent-node-body'));
		for (const l of fin) {
			const row = append(fb, $('.intent-final-line', { ...(l.kind ? { 'data-kind': l.kind } : {}) }));
			if (l.kind === 'wrong' || l.kind === 'fixed') {
				append(row, icon(l.kind === 'wrong' ? Codicon.warning : Codicon.wrench, l.kind === 'wrong' ? 'intent-bad' : 'intent-part'));
			}
			append(row, $('span.intent-entry-text')).textContent = l.text;
		}
	}
}
