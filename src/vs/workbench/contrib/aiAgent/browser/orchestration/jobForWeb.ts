/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, isHTMLElement } from '../../../../../base/browser/dom.js';
import { hash } from '../../../../../base/common/hash.js';
import { ACC_HIDDEN_CLASS } from '../../../customModules/browser/componentCardStyles.js';
import { IWebJob } from '../../common/orchestration/jobWebSteps.js';
import { boxesAcross, layoutJobGraph, linkLook, slowestLinks } from '../../common/orchestration/jobGraphLayout.js';
import { currentStep, IJob, IJobAttempt, IJobTask, JobEvent, planSteps, taskOf } from '../../common/orchestration/jobModel.js';
import { repliesOf, shareReplies } from '../../common/orchestration/repliesNow.js';
import { mapRecordTexts, PROTECTED_NOT_RECORDED } from '../../common/protectedRecord.js';
import { IWebGraph, IWebGraphPicture, IWebGraphRequest, WebPart } from '../../common/webGraph.js';
import { boxWords, lineHeight, WIDE } from './jobGraphView.js';
import { callKey, stepKey } from './jobStepView.js';
import { JobView } from './jobView.js';

/*
 * UI-236 (ANYAG-1184): the graph of the tasks and the inside of a task for the phone. Both are what this computer shows:
 * the places come from jobGraphLayout.ts, the inside of a task is drawn by JobView, never seen here, and goes to the page
 * as a small tree of words and class names (no HTML).
 *
 * `safe` goes over the texts of the job before anything is drawn (a drawing shortens and cuts texts, and a cut path or
 * key is not recognized any more), and once more over what was drawn.
 */

type Safe = (text: string) => string;

/** The room a graph from left to right has for its rows. */
const HIGH = 420;
const PHONE = 360;

export async function webGraphOfJob(w: IWebJob, request: IWebGraphRequest, safe: Safe): Promise<IWebGraph> {
	const running = w.running && !w.job.end;
	const replies = repliesOf(w.job);
	const asked = JSON.stringify([w.job.id, request.task, request.open, request.width]);
	// (each of these grows with every change, so nothing has to be drawn to know that nothing changed)
	const v = `${w.events.length}.${replies.version}.${w.protectedCalls.size}.${w.noReason?.size ?? 0}.${Number(running)}.${hash(asked)}`;
	const base = { at: Date.now(), v, running };
	if (request.known === v) {
		return { ...base, same: true };
	}
	if (request.task === undefined) {
		const job = safeJob(w, safe);
		return {
			...base, head: partsOf(w, job, { turned: [] }, safe),
			...(job.tasks.length ? { graph: pictureOf(job, request.width ?? PHONE, running, safe) } : { none: running ? 'The graph appears here as soon as the work is planned.' : 'This run ended before its work was planned.' })
		};
	}
	const t = taskOf(w.job, request.task);
	if (!t) {
		return { ...base, none: 'This task is not there any more.' };
	}
	const open = request.open ?? openAtFirst(t);
	const calls = new Map<number, string | undefined>();
	for (const key of open) {
		const no = Number(/^c:(\d+)$/.exec(key)?.[1] ?? NaN);
		if (key === callKey(no) && !w.protectedCalls.has(no)) {
			calls.set(no, await w.callText(no));
		}
	}
	return { ...base, task: { id: t.id, open, parts: partsOf(w, safeJob(w, safe, t.id), { task: t.id, turned: open }, safe, no => { const text = calls.get(no); return text && safe(text); }) } };
}

/** The step a task is at (when it is over: the last one) is what the user comes for. */
function openAtFirst(t: IJobTask): readonly string[] {
	const step = currentStep(t) ?? planSteps(t).at(-1);
	return step ? [stepKey(step.id)] : [];
}

// ----- nothing protected leaves -----

/** A copy of the job with safe texts. `whole`: this task with all of them, of the others only what is seen from outside. */
function safeJob(w: IWebJob, safe: Safe, whole?: string): IJob {
	const { job, protectedCalls, noReason } = w;
	const attempt = (a: IJobAttempt, all: boolean): IJobAttempt => ({
		...a,
		actions: a.actions.map(c => protectedCalls.has(c.no) ? { ...c, on: PROTECTED_NOT_RECORDED, changed: undefined, why: noReason?.has(c.no) ? undefined : c.why } : c),
		...(all ? {} : { report: a.report && { ...a.report, text: '' }, check: a.check.map(r => ({ ...r, evidence: '' })) })
	});
	const copy: IJob = mapRecordTexts({ ...job, tasks: job.tasks.map(t => ({ ...t, steps: t.steps.map(s => ({ ...s, attempts: s.attempts.map(a => attempt(a, t.id === whole)) })) })) }, safe);
	shareReplies(copy, job);
	return copy;
}

function safeEvents({ events, protectedCalls, noReason }: IWebJob): readonly JobEvent[] {
	return events.map(e => e.e === 'action' && protectedCalls.has(e.no) ? { ...e, target: PROTECTED_NOT_RECORDED, changed: undefined, why: noReason?.has(e.no) ? undefined : e.why } : e);
}

// ----- the graph -----

function pictureOf(job: IJob, width: number, running: boolean, safe: Safe): IWebGraphPicture {
	const direction = width >= WIDE ? 'right' : 'down';
	const layout = layoutJobGraph(job, { direction, across: boxesAcross(direction, (direction === 'right' ? HIGH : width) / 0.9) });
	const slowest = slowestLinks(job, layout);
	return {
		direction, width: layout.width, height: layout.height,
		boxes: layout.boxes.map(b => {
			const t = taskOf(job, b.id)!;
			const { visual, words, second, more, lines } = boxWords(job, t, running);
			return {
				id: b.id, x: b.x, y: b.y, w: b.width, h: b.height, title: safe(t.title), icon: visual.icon.id, tone: visual.tone, ...(visual.spin ? { spin: true } : {}),
				lines: lines.map(safe), label: safe([`${t.id} ${t.title}`, words, second, more].filter(x => x).join('. '))
			};
		}),
		lines: layout.edges.map(e => ({ d: e.path, ...linkLook(job, e), slow: slowest.has(e) })).sort((a, b) => lineHeight(a) - lineHeight(b))
			.map(({ d, kind, state, slow }) => ({ d, kind, state, ...(slow ? { slow } : {}) })),
		conditions: layout.conditions.map(c => ({ x: c.x, y: c.y, w: c.width, h: c.height, text: safe(`if ${c.text}`) }))
	};
}

// ----- what JobView draws, as parts -----

function partsOf(w: IWebJob, job: IJob, only: { readonly task?: string; readonly turned: readonly string[] }, safe: Safe, callText: (no: number) => string | undefined = () => undefined): WebPart[] {
	const host = $('div');
	const view = new JobView(host, { place: 'web', only, callText, copy: () => { } });
	try {
		const events = safeEvents(w);
		view.draw({ job, events, version: events.length, running: w.running });
		// (JobView draws a root with one element for the job, and in it its parts)
		return [...host.firstElementChild?.firstElementChild?.children ?? []].flatMap(el => isHTMLElement(el) ? partOf(el, safe) : []);
	} finally {
		view.dispose();
	}
}

const TAGS = ['span', 'ul', 'li', 'pre', 'button', 'details', 'summary'] as const;

/** Only what is listed here goes to the page; a button that does something on this computer only is left out. */
function partOf(el: HTMLElement, safe: Safe): WebPart[] {
	if (el.classList.contains(ACC_HIDDEN_CLASS) || el.classList.contains('acc-shortened-hint')) {
		// (the hint speaks of the copy button of this computer)
		return [];
	}
	const { since, turns, task, row } = el.dataset;
	const tag = el.localName;
	if (tag === 'button' && turns === undefined && !el.classList.contains('job-now-line')) {
		// (a link to another place of the view is a word here; an icon to copy is nothing)
		return el.classList.contains('acc-link') && el.textContent ? [{ t: 'span', n: [safe(el.textContent)] }] : [];
	}
	const n = [...el.childNodes].flatMap((c): WebPart[] => isHTMLElement(c) ? partOf(c, safe) : c.textContent ? [safe(c.textContent)] : []);
	const c = [...el.classList].filter(x => /^(job|codicon|acc-pill)/.test(x)).join(' ');
	const t = TAGS.find(x => x === tag);
	return [{
		...(t ? { t } : tag === 'div' ? {} : { t: 'span' }), ...(c ? { c } : {}),
		...(tag === 'details' && row !== undefined ? { k: row, ...((el as HTMLDetailsElement).open ? { o: true } : {}) } : turns !== undefined ? { k: turns } : {}),
		...(tag === 'button' && task !== undefined ? { task } : {}),
		...(since !== undefined ? { since: Number(since) } : {}),
		...(el.classList.contains('job-seg') ? { grow: Number(el.style.flexGrow) || 1 } : {}),
		...(n.length ? { n } : {})
	}];
}
