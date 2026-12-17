/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-168 (ANYAG-0806): the Schedule cards (CI-179) of a ticket for AnyAgent Web.
 * - `schedule.get` reads the Schedule cards of one ticket: the settings the ticket uses (its own win over the
 *   template's), the rule as a sentence and the card's last output (Next run, Last run, Missed, Skipped), worked out on
 *   this computer (its clock and time zone), like the desktop card shows them.
 * - `schedule.set` changes the settings of ONE Schedule card of one ticket. Only the six Schedule settings are taken
 *   (scheduleTimes, scheduleRepeat, scheduleWeekdays, scheduleMonthDays, scheduleDate, schedulePaused); anything else is
 *   refused. They are checked with the desktop card's rules (scheduleConfigProblems), then the ticket keeps only what
 *   differs from its template (scheduleOwnSettings), written like a desktop edit (ticket.md through the change
 *   recorder, so the ticket history says who changed it).
 * Pure module: no I/O.
 */

import {
	describeMonthEndRule, describeSchedule, describeScheduleStatus, effectiveScheduleConfig, IScheduleCalendar, IScheduleComponentConfig, IScheduleStateFile,
	LOCAL_SCHEDULE_CALENDAR, normalizeScheduleTicketValue, normalizeScheduleWeekday, pickScheduleConfig, SCHEDULE_COMPONENT_TYPE, SCHEDULE_CONFIG_KEYS, SCHEDULE_REPEATS,
	scheduleConfigProblems, scheduleOwnSettings, scheduleStateKey
} from '../../customModules/common/scheduleComponent.js';
import { ticketFieldValueForFile } from '../../workspacesExplorer/common/ticketFieldReferences.js';

/** A ticket may have at most this many times in one Schedule card when set from the web. */
export const WEB_SCHEDULE_MAX_TIMES = 48;

/** The words of a refused change (the web shows them as they are). */
export const WEB_SCHEDULE_NOT_SAVED = 'The schedule was not saved';

function isRecord(raw: unknown): raw is Record<string, unknown> {
	return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

/**
 * Checks the Schedule settings the web sent: an object with only the six Schedule keys, each of the right kind, and a
 * schedule the desktop card would accept (at least one time; weekly: a day; monthly: a day of the month; once: a date).
 * Returns the normalized settings, or the reason in plain words.
 */
export function checkWebScheduleSettings(raw: unknown): { readonly ok: true; readonly config: IScheduleComponentConfig } | { readonly ok: false; readonly error: string } {
	const fail = (why: string) => ({ ok: false as const, error: `${WEB_SCHEDULE_NOT_SAVED}: ${why}` });
	if (!isRecord(raw)) {
		return fail('settings must be an object like {"scheduleTimes": ["09:00"], "scheduleRepeat": "daily"}.');
	}
	const allowed = new Set<string>(SCHEDULE_CONFIG_KEYS);
	const extra = Object.keys(raw).filter(k => !allowed.has(k));
	if (extra.length) {
		return fail(`only the Schedule settings can be changed from the web (${SCHEDULE_CONFIG_KEYS.join(', ')}). Not allowed: ${extra.map(k => `"${k}"`).join(', ')}.`);
	}
	const times = raw.scheduleTimes;
	if (!Array.isArray(times) || times.some(t => typeof t !== 'string')) {
		return fail('scheduleTimes must be a list of times like ["09:00"].');
	}
	if (times.length > WEB_SCHEDULE_MAX_TIMES) {
		return fail(`at most ${WEB_SCHEDULE_MAX_TIMES} times.`);
	}
	if (typeof raw.scheduleRepeat !== 'string' || !(SCHEDULE_REPEATS as readonly string[]).includes(raw.scheduleRepeat)) {
		return fail('scheduleRepeat must be once, daily, weekly or monthly.');
	}
	const days = raw.scheduleWeekdays;
	if (days !== undefined && (!Array.isArray(days) || days.some(d => typeof d !== 'string' || !normalizeScheduleWeekday(d)) || days.length > 7)) {
		return fail('scheduleWeekdays must be a list of days: mon, tue, wed, thu, fri, sat, sun.');
	}
	const monthDays = raw.scheduleMonthDays;
	if (monthDays !== undefined && (!Array.isArray(monthDays) || monthDays.length > 31 || monthDays.some(d => (typeof d !== 'string' && typeof d !== 'number') || !/^\d{1,2}$/.test(String(d).trim()) || Number(d) < 1 || Number(d) > 31))) {
		return fail('scheduleMonthDays must be a list of days of the month, "1" to "31".');
	}
	if (raw.scheduleDate !== undefined && raw.scheduleDate !== null && typeof raw.scheduleDate !== 'string') {
		return fail('scheduleDate must be a date like "2026-12-22".');
	}
	if (raw.schedulePaused !== undefined && typeof raw.schedulePaused !== 'boolean') {
		return fail('schedulePaused must be true or false.');
	}
	// the desktop card's own rules (bad times, a missing day or date)
	const problems = scheduleConfigProblems(raw);
	if (problems.length) {
		return fail(problems.map(p => p.message).join(' '));
	}
	const config = pickScheduleConfig(raw);
	// keep the six settings complete, so "nothing set" never falls back to the template by accident
	return { ok: true, config: { scheduleTimes: config.scheduleTimes ?? [], scheduleRepeat: config.scheduleRepeat ?? 'daily', scheduleWeekdays: config.scheduleWeekdays ?? [], scheduleMonthDays: config.scheduleMonthDays ?? [], ...(config.scheduleDate ? { scheduleDate: config.scheduleDate } : {}), schedulePaused: config.schedulePaused === true } };
}

/** A card of a ticket's structure (template snapshot / Freestyle schema), as far as the Schedule card needs it. */
export interface IWebScheduleField {
	readonly id?: string;
	readonly label?: string;
	readonly type?: string;
	readonly disabled?: unknown;
	readonly [key: string]: unknown;
}

/** One Schedule card as the website shows it. */
export interface IWebScheduleCard {
	/** The card's id in the template (what schedule.set takes as `card_id`). */
	readonly card_id: string;
	readonly label: string;
	/** The settings the ticket uses (its own win over the template's), all six. */
	readonly config: IScheduleComponentConfig;
	/** The template's settings (what "only what differs is kept" compares with). */
	readonly template_config: IScheduleComponentConfig;
	/** Whether the ticket has settings of its own. */
	readonly has_own_settings: boolean;
	/** The rule in one sentence ("Every Mon and Thu at 09:00"), or what is missing. */
	readonly summary: string;
	readonly month_end_rule?: string;
	/** What is missing or wrong (empty: it can run). */
	readonly problems: string[];
	/** The card's last output: Next run, Last run, Missed, Skipped, Could not start. */
	readonly status: { label: string; text: string; tone: string }[];
	readonly disabled: boolean;
}

/** Whether a card of a ticket's structure is a Schedule card. */
export function isScheduleField(field: unknown): field is IWebScheduleField {
	return isRecord(field) && String(field.type || '').toLowerCase() === SCHEDULE_COMPONENT_TYPE;
}

function isOff(v: unknown): boolean {
	return v === true || v === 'true';
}

/** The key the ticket keeps the card's value under in ticket.md: the one it already has (label or id), else the label. */
export function scheduleValueKey(field: IWebScheduleField, values: Readonly<Record<string, string>> | undefined): string {
	const label = String(field.label || field.id || '');
	const id = String(field.id || '');
	const keys = Object.keys(values ?? {});
	for (const want of [label, id]) {
		if (want && keys.includes(want)) {
			return want;
		}
	}
	for (const want of [label, id]) {
		const hit = want ? keys.find(k => k.toLowerCase() === want.toLowerCase()) : undefined;
		if (hit) {
			return hit;
		}
	}
	return label || id;
}

/** The six settings, complete (unset lists empty, not paused). */
function complete(c: IScheduleComponentConfig): IScheduleComponentConfig {
	return { scheduleTimes: c.scheduleTimes ?? [], scheduleRepeat: c.scheduleRepeat ?? 'daily', scheduleWeekdays: c.scheduleWeekdays ?? [], scheduleMonthDays: c.scheduleMonthDays ?? [], ...(c.scheduleDate ? { scheduleDate: c.scheduleDate } : {}), schedulePaused: c.schedulePaused === true };
}

/**
 * The Schedule cards of a ticket for the website: every Schedule card of its structure (`fields`), with the ticket's
 * own settings (`values`, its ticket.md values) and what the scheduler noted (`state`, schedule_state.json). `mask`
 * hides secrets in free text.
 */
export function scheduleCardsForWeb(fields: readonly unknown[] | undefined, values: Readonly<Record<string, string>> | undefined, state: IScheduleStateFile, now: number, mask: (text: string) => string = t => t, calendar: IScheduleCalendar = LOCAL_SCHEDULE_CALENDAR): IWebScheduleCard[] {
	const out: IWebScheduleCard[] = [];
	for (const field of fields ?? []) {
		if (!isScheduleField(field)) {
			continue;
		}
		const label = String(field.label || field.id || 'Schedule');
		const cardId = String(field.id || label);
		const template = pickScheduleConfig(field as Record<string, unknown>);
		const own = normalizeScheduleTicketValue(values?.[scheduleValueKey(field, values)]);
		const config = complete(effectiveScheduleConfig(template, own));
		const cardState = state.cards[scheduleStateKey(cardId)];
		const monthEnd = describeMonthEndRule(config);
		out.push({
			card_id: cardId,
			label: mask(label),
			config,
			template_config: complete(template),
			has_own_settings: !!own && Object.keys(own).length > 0,
			summary: describeSchedule(config),
			...(monthEnd ? { month_end_rule: monthEnd } : {}),
			problems: scheduleConfigProblems(config).map(p => p.message),
			status: describeScheduleStatus(config, cardState, now, calendar).map(l => ({ label: l.label, text: mask(l.text), tone: l.tone })),
			disabled: isOff(field.disabled)
		});
	}
	return out;
}

/** The card `cardId` among a ticket's cards (by id, then by label, case does not matter). */
export function findScheduleField(fields: readonly unknown[] | undefined, cardId: string): IWebScheduleField | undefined {
	const list = (fields ?? []).filter(isScheduleField);
	const want = cardId.trim().toLowerCase();
	return list.find(f => String(f.id || '').toLowerCase() === want) ?? list.find(f => String(f.label || '').toLowerCase() === want);
}

/** What the ticket keeps as its value for `next`: only the settings that differ from the template, as JSON. */
export function scheduleValueForTicket(field: IWebScheduleField, next: IScheduleComponentConfig): string {
	return JSON.stringify(scheduleOwnSettings(pickScheduleConfig(field as Record<string, unknown>), next));
}

/**
 * ticket.md with the Self Defined Data value `key` set to `value` (one line; a multi-line old value is replaced
 * whole). A key the file does not have yet is added under "Self Defined Data Value", like the desktop page writes it.
 */
export function setTicketMdCustomValue(content: string, key: string, value: string): string {
	const valueText = ticketFieldValueForFile('ticket.md', value);
	const lines = content.split('\n');
	let inSelfDefined = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line.startsWith('### Self Defined Data')) {
			inSelfDefined = true;
			continue;
		}
		if (line.startsWith('### ') || (line.startsWith('## ') && !line.startsWith('## Overview'))) {
			inSelfDefined = false;
		}
		const m = /^\s+-\s*\*\*([^*]+)\*\*:/.exec(line);
		if (inSelfDefined && m && m[1].trim() === key) {
			let end = i + 1;
			while (end < lines.length && lines[end].trim() !== '' && !/^\s*-\s*\*\*/.test(lines[end]) && !lines[end].startsWith('#') && !lines[end].startsWith('---')) {
				end++;
			}
			lines.splice(i, end - i, `  - **${key}**: ${valueText}`);
			return lines.join('\n');
		}
	}
	if (/^-\s*\*\*Self Defined Data Value\*\*:/m.test(content)) {
		return content.replace(/(^-\s*\*\*Self Defined Data Value\*\*:)(?:[ \t]*None[ \t]*$)?/m, (_m, p1) => `${p1}\n  - **${key}**: ${valueText}`);
	}
	if (/^### Self Defined Data/m.test(content)) {
		return content.replace(/(^### Self Defined Data[^\n]*\n)/m, (_m, p1) => `${p1}- **Self Defined Data Value**:\n  - **${key}**: ${valueText}\n`);
	}
	return `${content.replace(/\s*$/, '')}\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **${key}**: ${valueText}\n`;
}

/** Why the web may not change this ticket's Schedule, or undefined. */
export function webScheduleRefusal(ticket: { readonly type?: string; readonly removed?: boolean; readonly category?: string; readonly isWorkspace?: boolean; readonly isWorkflow?: boolean }): string | undefined {
	if (ticket.isWorkspace) {
		return 'A workspace has no Schedule card. Open one of its tickets.';
	}
	if (ticket.isWorkflow) {
		return 'A workflow\'s Schedule card is set in its flowchart on the computer; it cannot be changed from the web.';
	}
	if (ticket.removed || ticket.category === 'Removed') {
		return 'This ticket is removed, so its schedule cannot be changed.';
	}
	return undefined;
}
