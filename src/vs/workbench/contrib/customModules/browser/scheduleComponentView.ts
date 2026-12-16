/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import {
	describeMonthEndRule, describeSchedule, describeScheduleStatus, IScheduleCardState, IScheduleComponentConfig, normalizeScheduleDate, pickScheduleConfig,
	SCHEDULE_WEEKDAYS, ScheduleRepeat, scheduleConfigProblems, weekdayLabel
} from '../common/scheduleComponent.js';
import { accButton, accFilterPill, accIconButton, accSelectWrap, accToggle, accToggleRow } from './componentCardStyles.js';

/*
 * DOM of the Schedule component (CI-179), shared by the template / node designer and the ticket card. Everything is
 * picked by clicking, like an alarm clock: times (hour and minute lists, "+ Add time"), Repeat (Only once / Every day /
 * Every week / Every month), the days (tick boxes), the On / Off switch, then the rule as one plain sentence. The status
 * view shows the card's last output: next run, last run, missed and skipped times.
 */

const REPEAT_LABELS: Record<ScheduleRepeat, string> = { once: 'Only once', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };
const HINT_STYLE = 'font-size: 11.5px; color: var(--acc-muted); line-height: 1.45;';
const LABEL_STYLE = 'font-size: 11.5px; color: var(--acc-muted);';

export interface IScheduleConfigFormOptions {
	readonly readOnly?: boolean;
	/** Today's date for the "Today" / "Tomorrow" date buttons (tests); default: now. */
	readonly now?: () => number;
}

function pad2(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

function localDate(epoch: number): string {
	const t = new Date(epoch);
	return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
}

function select(className: string, ariaLabel: string, options: readonly { value: string; label: string }[], value: string, disabled: boolean, onChange: (v: string) => void): HTMLElement {
	const el = $<HTMLSelectElement>(`select.${className}`, { 'aria-label': ariaLabel, title: ariaLabel });
	for (const o of options) {
		append(el, $<HTMLOptionElement>('option', { value: o.value }, o.label));
	}
	el.value = value;
	el.disabled = disabled;
	el.onchange = () => onChange(el.value);
	const wrap = accSelectWrap(el);
	wrap.style.width = 'auto';
	return wrap;
}

/**
 * The Schedule settings. `onChange` gets the whole new (normalized) config after every click; the form redraws itself
 * so the sentence, the day boxes and the warnings always match.
 */
export function renderScheduleConfigForm(container: HTMLElement, initial: IScheduleComponentConfig, onChange: (next: IScheduleComponentConfig) => void, options: IScheduleConfigFormOptions = {}): void {
	let config: IScheduleComponentConfig = { ...pickScheduleConfig(initial) };
	const readOnly = !!options.readOnly;
	const root = append(container, $('div.schedule-config-form', { style: 'display: flex; flex-direction: column; gap: 12px;' }));
	const now = () => options.now?.() ?? Date.now();
	const emit = (next: IScheduleComponentConfig) => {
		config = pickScheduleConfig(next);
		onChange({ ...config });
		draw();
	};

	const draw = () => {
		clearNode(root);
		const times = config.scheduleTimes ?? [];
		const repeat: ScheduleRepeat = config.scheduleRepeat ?? 'daily';

		// On / Off
		const toggle = accToggle({
			checked: !config.schedulePaused,
			ariaLabel: 'Schedule on',
			title: 'On: runs at the set times. Off: never runs until you turn it on again.',
			disabled: readOnly,
			className: 'schedule-on-toggle',
			onChange: on => emit({ ...config, schedulePaused: !on })
		});
		append(root, $('div.acc-row', undefined, accToggleRow(config.schedulePaused ? 'Off' : 'On', toggle, config.schedulePaused ? 'default' : 'success', 'schedule-on-row')));

		// Times
		const timesBox = append(root, $('div.schedule-times', { style: 'display: flex; flex-direction: column; gap: 6px;' }));
		append(timesBox, $('div', { style: LABEL_STYLE }, 'Times'));
		const hours = Array.from({ length: 24 }, (_, h) => ({ value: pad2(h), label: pad2(h) }));
		const minutes = Array.from({ length: 60 }, (_, m) => ({ value: pad2(m), label: pad2(m) }));
		times.forEach((time, index) => {
			const row = append(timesBox, $('div.schedule-time-row.acc-row', { 'data-time': time }));
			const setTime = (h: string, m: string) => {
				const next = [...times];
				next[index] = `${h}:${m}`;
				emit({ ...config, scheduleTimes: next });
			};
			append(row, select('schedule-hour', `Hour of time ${index + 1}`, hours, time.slice(0, 2), readOnly, h => setTime(h, time.slice(3, 5))));
			append(row, $('span', { style: 'font-weight: 600;' }, ':'));
			append(row, select('schedule-minute', `Minute of time ${index + 1}`, minutes, time.slice(3, 5), readOnly, m => setTime(time.slice(0, 2), m)));
			if (!readOnly) {
				const remove = append(row, accIconButton(Codicon.close, `Remove ${time}`, undefined, 'schedule-remove-time'));
				remove.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					emit({ ...config, scheduleTimes: times.filter((_, i) => i !== index) });
				};
			}
		});
		if (!times.length) {
			append(timesBox, $('div.schedule-no-times', { style: HINT_STYLE }, 'No time yet. Add one.'));
		}
		if (!readOnly) {
			const add = append(timesBox, accButton('Add time', 'secondary', { icon: Codicon.add, small: true, className: 'schedule-add-time' }));
			add.style.alignSelf = 'flex-start';
			add.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				// the next free full hour after the last time (09:00 for the first one)
				let h = times.length ? (Number(times[times.length - 1].slice(0, 2)) + 1) % 24 : 9;
				while (times.includes(`${pad2(h)}:00`) && h < 23) { h++; }
				emit({ ...config, scheduleTimes: [...times, `${pad2(h)}:00`] });
			};
		}

		// Repeat
		const repeatRow = append(root, $('div.schedule-repeat-row', { style: 'display: flex; flex-direction: column; gap: 6px;' }));
		append(repeatRow, $('div', { style: LABEL_STYLE }, 'Repeat'));
		const repeatSelect = select('schedule-repeat', 'Repeat', (Object.keys(REPEAT_LABELS) as ScheduleRepeat[]).map(r => ({ value: r, label: REPEAT_LABELS[r] })), repeat, readOnly, v => {
			const next: IScheduleComponentConfig = { ...config, scheduleRepeat: v as ScheduleRepeat };
			if (v === 'once' && !normalizeScheduleDate(next.scheduleDate)) {
				next.scheduleDate = localDate(now());
			}
			emit(next);
		});
		repeatSelect.style.maxWidth = '220px';
		append(repeatRow, repeatSelect);

		if (repeat === 'once') {
			const dateRow = append(root, $('div.schedule-date-row.acc-row'));
			append(dateRow, $('span', { style: LABEL_STYLE }, 'Date'));
			const dateInput = append(dateRow, $<HTMLInputElement>('input.schedule-date.acc-input', { type: 'date', 'aria-label': 'Date', title: 'The day it runs' }));
			dateInput.value = normalizeScheduleDate(config.scheduleDate) ?? '';
			dateInput.disabled = readOnly;
			dateInput.onchange = () => emit({ ...config, scheduleDate: dateInput.value });
			if (!readOnly) {
				for (const [label, days] of [['Today', 0], ['Tomorrow', 1]] as const) {
					const value = localDate(now() + days * 86400000);
					const b = append(dateRow, accFilterPill(label, normalizeScheduleDate(config.scheduleDate) === value, { title: value }));
					b.classList.add(`schedule-date-${label.toLowerCase()}`);
					b.onclick = e => {
						e.preventDefault();
						e.stopPropagation();
						emit({ ...config, scheduleDate: localDate(now() + days * 86400000) });
					};
				}
			}
		} else if (repeat === 'weekly') {
			const box = append(root, $('div', { style: 'display: flex; flex-direction: column; gap: 6px;' }));
			append(box, $('div', { style: LABEL_STYLE }, 'On these days'));
			const row = append(box, $('div.schedule-weekdays.acc-filter-row', { role: 'group', 'aria-label': 'Days of the week' }));
			const picked = new Set(config.scheduleWeekdays ?? []);
			for (const day of SCHEDULE_WEEKDAYS) {
				const pill = append(row, accFilterPill(weekdayLabel(day), picked.has(day), { 'data-day': day, title: picked.has(day) ? `Runs on ${weekdayLabel(day)}. Click to remove.` : `Click to run on ${weekdayLabel(day)} too.` }));
				pill.disabled = readOnly;
				pill.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					const next = new Set(picked);
					if (next.has(day)) { next.delete(day); } else { next.add(day); }
					emit({ ...config, scheduleWeekdays: SCHEDULE_WEEKDAYS.filter(d => next.has(d)) });
				};
			}
		} else if (repeat === 'monthly') {
			const box = append(root, $('div', { style: 'display: flex; flex-direction: column; gap: 6px;' }));
			append(box, $('div', { style: LABEL_STYLE }, 'On these days of the month'));
			const grid = append(box, $('div.schedule-monthdays', { role: 'group', 'aria-label': 'Days of the month', style: 'display: grid; grid-template-columns: repeat(7, 34px); gap: 4px;' }));
			const picked = new Set((config.scheduleMonthDays ?? []).map(Number));
			for (let d = 1; d <= 31; d++) {
				const pill = append(grid, accFilterPill(String(d), picked.has(d), { 'data-day': String(d), title: picked.has(d) ? `Runs on day ${d}. Click to remove.` : `Click to run on day ${d} too.` }));
				pill.style.justifyContent = 'center';
				pill.style.padding = '0';
				pill.disabled = readOnly;
				const day = d;
				pill.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					const next = new Set(picked);
					if (next.has(day)) { next.delete(day); } else { next.add(day); }
					emit({ ...config, scheduleMonthDays: Array.from(next).sort((a, b) => a - b).map(String) });
				};
			}
			const endRule = describeMonthEndRule(config);
			if (endRule) {
				append(box, $('div.schedule-month-end-note', { style: HINT_STYLE }, endRule));
			}
		}

		// The rule in one sentence, plus what is missing
		const problems = scheduleConfigProblems(config);
		append(root, $('div.schedule-summary', { style: `display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; color: ${problems.length ? 'var(--acc-warning)' : 'var(--acc-fg)'};` },
			$(`span${ThemeIcon.asCSSSelector(problems.length ? Codicon.warning : Codicon.clock)}`, { 'aria-hidden': 'true' }),
			$('span.schedule-summary-text', undefined, config.schedulePaused && !problems.length ? `${describeSchedule(config)} (off)` : describeSchedule(config))));
		append(root, $('div.schedule-note', { style: HINT_STYLE }, 'Times use this computer\'s time zone. It runs only while AnyAgent is open; missed times are not made up.'));
	};
	draw();
}

/** The card's last output: Next run, Last run, Missed, Skipped, Could not start. */
export function renderScheduleStatusView(container: HTMLElement, config: IScheduleComponentConfig, state: IScheduleCardState | undefined, now: number): void {
	clearNode(container);
	const box = append(container, $('div.schedule-status', { style: 'display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--acc-radius-sm, 4px); border: 1px solid var(--acc-field-border, rgba(128,128,128,0.35)); background: var(--acc-field-bg, transparent);' }));
	for (const line of describeScheduleStatus(config, state, now)) {
		const color = line.tone === 'warning' ? 'var(--acc-warning)' : line.tone === 'error' ? 'var(--vscode-errorForeground)' : line.tone === 'muted' ? 'var(--acc-muted)' : 'var(--acc-fg)';
		append(box, $('div.schedule-status-line', { 'data-label': line.label, style: `display: flex; gap: 6px; font-size: 12px; line-height: 1.5; color: ${color};` },
			$('span.schedule-status-label', { style: 'font-weight: 600; white-space: nowrap;' }, `${line.label}:`),
			$('span.schedule-status-text', { style: 'word-break: break-word;' }, line.text)));
	}
}
