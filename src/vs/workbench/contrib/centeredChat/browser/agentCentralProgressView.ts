/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { AgentCentralProgress, AgentStepRowState, clockTime, formatDuration, IAgentStepRow } from '../common/agentCentralProgress.js';

const STATE_ICON: Record<AgentStepRowState, ThemeIcon> = {
	running: Codicon.loading,
	ok: Codicon.check,
	failed: Codicon.error,
	blocked: Codicon.circleSlash,
	stopped: Codicon.debugStop,
};

const STATE_WORDS: Record<AgentStepRowState, string> = {
	running: 'running',
	ok: 'done',
	failed: 'failed',
	blocked: 'not run',
	stopped: 'stopped',
};

/**
 * UI-169 (ANYAG-0807): the Copy on each step row. `rowText(i)` gives the complete original text of row i (read when
 * Copy is clicked, so a running answer copies what it has so far); `write` puts it on the clipboard.
 */
export interface IAgentProgressRowCopy {
	rowText(index: number): string;
	write(text: string): Promise<void>;
}

/** UI-169: how long a row's Copy says "Copied" */
const COPIED_MS = 2000;

function iconEl(icon: ThemeIcon, spin = false): HTMLElement {
	const el = $('span' + ThemeIcon.asCSSSelector(icon));
	if (spin) {
		el.classList.add('codicon-modifier-spin');
	}
	return el;
}

/**
 * UI-154: the step box at the top of an Agent Central answer. While the answer runs: the status line (spinner, what
 * happens now, "Step 3 / 40 · 12 s · 4.1k tokens") and one row per model / tool call (the current one with the
 * spinner) and the "Thinking" blocks. When it is finished: one summary line ("8 steps · 12 tool calls · 46 s · 31k
 * tokens"); clicking it shows the rows again. Call {@link update} after events and every second while it runs.
 */
export class AgentCentralProgressView {
	readonly element: HTMLElement;
	private readonly status: HTMLElement;
	private readonly statusIcon: HTMLElement;
	private readonly activity: HTMLElement;
	private readonly meta: HTMLElement;
	private readonly summaryBtn: HTMLButtonElement;
	private readonly summaryText: HTMLElement;
	private readonly summaryChevron: HTMLElement;
	private readonly list: HTMLElement;
	/** CI-193: the tokens of each model, under the summary line */
	private readonly models: HTMLElement;
	private readonly rowEls: { el: HTMLElement; sig: string }[] = [];
	private readonly thinkingEls = new Map<number, { el: HTMLDetailsElement; head: HTMLElement; body: HTMLElement; text: string }>();
	private expanded = false;
	private wasDone = false;

	constructor(private readonly progress: AgentCentralProgress, private readonly rowCopy?: IAgentProgressRowCopy) {
		this.element = $('.centered-chat-progress');
		this.status = append(this.element, $('.centered-chat-progress-status', { role: 'status', 'aria-live': 'polite' }));
		this.statusIcon = append(this.status, iconEl(Codicon.loading, true));
		this.activity = append(this.status, $('span.centered-chat-progress-activity'));
		this.meta = append(this.status, $('span.centered-chat-progress-meta'));
		this.summaryBtn = append(this.element, $<HTMLButtonElement>('button.centered-chat-progress-summary', { type: 'button', title: 'Show the steps of this answer', 'aria-expanded': 'false' }));
		this.summaryChevron = append(this.summaryBtn, iconEl(Codicon.chevronRight));
		append(this.summaryBtn, iconEl(Codicon.checklist));
		this.summaryText = append(this.summaryBtn, $('span.centered-chat-progress-summary-text'));
		this.summaryBtn.onclick = e => {
			e.stopPropagation();
			this.expanded = !this.expanded;
			this.update();
		};
		this.models = append(this.element, $('.centered-chat-progress-models'));
		this.list = append(this.element, $('.centered-chat-progress-rows'));
		this.update();
	}

	update(): void {
		const p = this.progress;
		const done = p.done;
		this.element.classList.toggle('done', done);
		if (done && !this.wasDone) {
			// the list collapses into the summary line when the answer is finished
			this.wasDone = true;
			this.expanded = false;
		}
		this.status.style.display = done ? 'none' : '';
		this.summaryBtn.style.display = done ? '' : 'none';
		if (!done) {
			this.statusIcon.className = ThemeIcon.asClassName(Codicon.loading) + ' codicon-modifier-spin';
			this.activity.textContent = p.activityText();
			this.meta.textContent = p.metaText();
		} else {
			this.summaryText.textContent = p.summary();
			this.summaryChevron.className = ThemeIcon.asClassName(this.expanded ? Codicon.chevronDown : Codicon.chevronRight);
			this.summaryBtn.setAttribute('aria-expanded', String(this.expanded));
			this.summaryBtn.title = this.expanded ? 'Hide the steps of this answer' : 'Show the steps of this answer';
		}
		const models = done ? p.modelsText() : '';
		this.models.textContent = models;
		this.models.style.display = models ? '' : 'none';
		const showList = !done || this.expanded;
		this.list.style.display = showList && p.rows.length ? '' : 'none';
		if (!showList) {
			return;
		}
		const atBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 8;
		p.rows.forEach((row, i) => {
			this.drawRow(row, i);
			if (row.kind === 'model') {
				this.drawThinking(row.step);
			}
		});
		if (!done && atBottom) {
			this.list.scrollTop = this.list.scrollHeight;
		}
	}

	private drawRow(row: IAgentStepRow, index: number): void {
		const p = this.progress;
		const label = p.rowLabel(row);
		const duration = row.state === 'running' ? '' : formatDuration(row.ms ?? 0, true);
		const sig = `${row.state}|${label}|${duration}`;
		let entry = this.rowEls[index];
		if (!entry) {
			entry = { el: $('.centered-chat-progress-row'), sig: '' };
			this.rowEls[index] = entry;
			this.list.appendChild(entry.el);
		}
		if (entry.sig === sig) {
			return;
		}
		entry.sig = sig;
		const el = entry.el;
		el.textContent = '';
		el.className = `centered-chat-progress-row ${row.kind} ${row.state}`;
		el.dataset.state = row.state;
		el.dataset.kind = row.kind;
		if (row.tool) {
			el.dataset.tool = row.tool;
		}
		el.title = `${label}${row.tool ? ` (${row.tool})` : ''}: ${STATE_WORDS[row.state]}${duration ? `, ${duration}` : ''}`;
		append(el, $('span.centered-chat-progress-time')).textContent = clockTime(p.startedAt + row.at);
		append(el, iconEl(STATE_ICON[row.state], row.state === 'running')).classList.add('centered-chat-progress-state');
		append(el, $('span.centered-chat-progress-label')).textContent = label;
		append(el, $('span.centered-chat-progress-duration')).textContent = duration;
		if (this.rowCopy) {
			this.drawCopyButton(el, index, label);
		}
	}

	/** UI-169: the row's Copy (copies the complete original text of the step; never opens or closes anything). */
	private drawCopyButton(rowEl: HTMLElement, index: number, label: string): void {
		const rowCopy = this.rowCopy!;
		const btn = append(rowEl, $<HTMLButtonElement>('button.centered-chat-progress-copy', { type: 'button', title: 'Copy', 'aria-label': `Copy the full text of this step: ${label}` }));
		const icon = append(btn, iconEl(Codicon.copy));
		const text = append(btn, $('span.centered-chat-progress-copy-label'));
		text.textContent = 'Copy';
		let timer: ReturnType<typeof setTimeout> | undefined;
		btn.onmousedown = e => e.stopPropagation();
		btn.onclick = async e => {
			e.preventDefault();
			e.stopPropagation();
			let ok = true;
			try {
				await rowCopy.write(rowCopy.rowText(index));
			} catch {
				ok = false;
			}
			icon.className = ThemeIcon.asClassName(ok ? Codicon.check : Codicon.error);
			text.textContent = ok ? 'Copied' : 'Copy failed';
			btn.title = ok ? 'Copied' : 'Copy failed';
			btn.classList.add('copied');
			if (timer) {
				clearTimeout(timer);
			}
			timer = setTimeout(() => {
				icon.className = ThemeIcon.asClassName(Codicon.copy);
				text.textContent = 'Copy';
				btn.title = 'Copy';
				btn.classList.remove('copied');
			}, COPIED_MS);
		};
	}

	private drawThinking(step: number): void {
		const text = this.progress.thinking.get(step);
		if (!text) {
			return;
		}
		let entry = this.thinkingEls.get(step);
		if (!entry) {
			const el = $<HTMLDetailsElement>('details.centered-chat-progress-thinking');
			const summary = append(el, $('summary'));
			append(summary, iconEl(Codicon.lightbulb));
			const head = append(summary, $('span.centered-chat-progress-thinking-head'));
			const body = append(el, $('.centered-chat-progress-thinking-body'));
			entry = { el, head, body, text: '' };
			this.thinkingEls.set(step, entry);
			this.list.appendChild(el);
		}
		if (entry.text !== text) {
			entry.text = text;
			const oneLine = text.replace(/\s+/g, ' ').trim();
			entry.head.textContent = `Thinking: ${oneLine.length > 90 ? `${oneLine.slice(0, 90)}…` : oneLine}`;
			entry.body.textContent = text;
		}
	}
}
