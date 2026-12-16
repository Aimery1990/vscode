/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * The Schedule component (CI-179): the ticket (or the workflow ticket whose node holds the card) runs by itself at set
 * times, like pressing Run. No cron and no rule text: times of day plus a repeat choice, all picked by clicking.
 *
 * ```yaml
 *   - id: schedule_1
 *     label: Schedule 1
 *     type: schedule
 *     scheduleTimes: ['09:00', '18:00']   # times of day, 24-hour HH:MM, this computer's time zone
 *     scheduleRepeat: weekly               # once | daily (default) | weekly | monthly
 *     scheduleWeekdays: [mon, thu]         # weekly: the days
 *     scheduleMonthDays: ['1', '15', '31'] # monthly: days of the month (a month without that day: its last day)
 *     scheduleDate: '2026-12-22'           # once: the date
 *     schedulePaused: false                # true: never runs (the On / Off switch)
 * ```
 *
 * Rules (decided for CI-179):
 * - Month end: a picked day the month does not have (29 / 30 / 31) runs on the month's last day, once.
 * - Missed: a time that passed while AnyAgent was closed or the computer was asleep is not made up; the card says
 *   "Missed: ..." for the last one.
 * - Still running: a time that comes while the ticket's run is still going is skipped ("Skipped: still running").
 * - Daylight saving time: a time that does not exist that day (02:30 when clocks jump from 02:00 to 03:00) runs an hour
 *   later (03:30); a time that exists twice (01:30 when clocks go back) runs once, the first time.
 *
 * A ticket may keep its own settings in its value (ticket.md, JSON like the Check card); they win over the template.
 * What the scheduler did (last run, missed, skipped) is kept in `<ticket>/.agents/schedule_state.json`.
 *
 * Pure module: no I/O, no UI. Every function that needs "now" or a calendar gets it injected (tests).
 */

export const SCHEDULE_COMPONENT_TYPE = 'schedule';

export type ScheduleRepeat = 'once' | 'daily' | 'weekly' | 'monthly';
export const SCHEDULE_REPEATS: readonly ScheduleRepeat[] = ['once', 'daily', 'weekly', 'monthly'];

/** Weekday ids in display order (Mon first). Index in JS `getDay()` order: see {@link weekdayIndex}. */
export const SCHEDULE_WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type ScheduleWeekday = typeof SCHEDULE_WEEKDAYS[number];
const WEEKDAY_SHORT: Record<ScheduleWeekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
/** JS `getDay()` (0 = Sunday) -> id. */
const JS_DAY_IDS: readonly ScheduleWeekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** A missed time is still started when the app notices it at most this long after it (a slow tick, a busy moment). */
export const SCHEDULE_GRACE_MS = 2 * 60 * 1000;
/** File of the scheduler's notes in the ticket folder's `.agents`. */
export const SCHEDULE_STATE_FILE_NAME = 'schedule_state.json';
/** `runBy` of runs started by a Schedule card. */
export const SCHEDULE_RUN_BY = 'Schedule';

/** The settings of a Schedule card (template, ticket value or workflow node). */
export interface IScheduleComponentConfig {
	scheduleTimes?: string[];
	scheduleRepeat?: ScheduleRepeat;
	scheduleDate?: string;
	scheduleWeekdays?: string[];
	scheduleMonthDays?: string[];
	schedulePaused?: boolean;
}

export const SCHEDULE_CONFIG_KEYS = ['scheduleTimes', 'scheduleRepeat', 'scheduleDate', 'scheduleWeekdays', 'scheduleMonthDays', 'schedulePaused'] as const;

/** The settings a new Schedule card starts with: every day at 09:00. */
export function defaultScheduleConfig(): IScheduleComponentConfig {
	return { scheduleTimes: ['09:00'], scheduleRepeat: 'daily', scheduleWeekdays: [], scheduleMonthDays: [], schedulePaused: false };
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
	return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

function pad2(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

/** "9:5" / "09:05" / "9.05" / "0905" -> "09:05"; undefined when it is not a time of day. */
export function normalizeScheduleTime(raw: unknown): string | undefined {
	const text = String(raw ?? '').trim();
	const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?$/i.exec(text) ?? /^(\d{1,2}):(\d{1,2})$/.exec(text);
	if (!m) {
		return undefined;
	}
	const h = Number(m[1]);
	const min = m[2] === undefined ? 0 : Number(m[2]);
	if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
		return undefined;
	}
	return `${pad2(h)}:${pad2(min)}`;
}

/** "Monday" / "mon" / "MO" / 1 (Mon) .. 7 (Sun) -> "mon"; undefined otherwise. */
export function normalizeScheduleWeekday(raw: unknown): ScheduleWeekday | undefined {
	if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 7) {
		return SCHEDULE_WEEKDAYS[raw - 1];
	}
	const key = String(raw ?? '').trim().toLowerCase();
	if (!key) {
		return undefined;
	}
	return SCHEDULE_WEEKDAYS.find(d => key === d || (key.length >= 2 && d.startsWith(key.slice(0, 3))) || key.startsWith(d));
}

function normalizeRepeat(raw: unknown): ScheduleRepeat | undefined {
	const key = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
	switch (key) {
		case 'once': case 'only once': case 'one time': return 'once';
		case 'daily': case 'every day': case 'day': return 'daily';
		case 'weekly': case 'every week': case 'week': return 'weekly';
		case 'monthly': case 'every month': case 'month': return 'monthly';
		default: return undefined;
	}
}

/** "2026-12-22" (also "2026-12-2") -> "2026-12-22"; undefined when it is not a real date. */
export function normalizeScheduleDate(raw: unknown): string | undefined {
	const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(raw ?? '').trim());
	if (!m) {
		return undefined;
	}
	const y = Number(m[1]);
	const mo = Number(m[2]);
	const d = Number(m[3]);
	if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
		return undefined;
	}
	return `${y}-${pad2(mo)}-${pad2(d)}`;
}

function toList(raw: unknown): unknown[] {
	if (Array.isArray(raw)) {
		return raw;
	}
	if (typeof raw === 'string') {
		const text = raw.trim();
		if (text.startsWith('[')) {
			try {
				const parsed = JSON.parse(text);
				return Array.isArray(parsed) ? parsed : [];
			} catch {
				return [];
			}
		}
		return text ? text.split(/[\s,;]+/).filter(Boolean) : [];
	}
	if (typeof raw === 'number') {
		return [raw];
	}
	return [];
}

/**
 * The Schedule settings of a component (or of a ticket value): only the keys that are set, each normalized (times
 * "HH:MM" sorted without duplicates, weekdays "mon".."sun" in week order, month days "1".."31" ascending). Values that
 * cannot be read are dropped (see {@link scheduleConfigProblems} for the messages).
 */
export function pickScheduleConfig(source: Readonly<Record<string, unknown>> | IScheduleComponentConfig | undefined): IScheduleComponentConfig {
	const out: IScheduleComponentConfig = {};
	if (!source) {
		return out;
	}
	const raw = source as Record<string, unknown>;
	if (raw.scheduleTimes !== undefined && raw.scheduleTimes !== null) {
		const times = toList(raw.scheduleTimes).map(normalizeScheduleTime).filter((t): t is string => !!t);
		out.scheduleTimes = Array.from(new Set(times)).sort();
	}
	const repeat = normalizeRepeat(raw.scheduleRepeat);
	if (repeat) {
		out.scheduleRepeat = repeat;
	}
	if (typeof raw.scheduleDate === 'string') {
		out.scheduleDate = normalizeScheduleDate(raw.scheduleDate) ?? raw.scheduleDate.trim();
	}
	if (raw.scheduleWeekdays !== undefined && raw.scheduleWeekdays !== null) {
		const days = new Set(toList(raw.scheduleWeekdays).map(normalizeScheduleWeekday).filter((d): d is ScheduleWeekday => !!d));
		out.scheduleWeekdays = SCHEDULE_WEEKDAYS.filter(d => days.has(d));
	}
	if (raw.scheduleMonthDays !== undefined && raw.scheduleMonthDays !== null) {
		const days = new Set(toList(raw.scheduleMonthDays).map(v => Number(String(v).trim())).filter(n => Number.isInteger(n) && n >= 1 && n <= 31));
		out.scheduleMonthDays = Array.from(days).sort((a, b) => a - b).map(String);
	}
	if (raw.schedulePaused !== undefined && raw.schedulePaused !== null) {
		out.schedulePaused = raw.schedulePaused === true || String(raw.schedulePaused).toLowerCase() === 'true';
	}
	return out;
}

/** The ticket's own settings win over the template's (a setting the ticket does not have keeps the template value). */
export function effectiveScheduleConfig(template: IScheduleComponentConfig, ticket: IScheduleComponentConfig | undefined): IScheduleComponentConfig {
	const out: IScheduleComponentConfig = { ...pickScheduleConfig(template) };
	const own = pickScheduleConfig(ticket);
	for (const key of SCHEDULE_CONFIG_KEYS) {
		if (own[key] !== undefined) {
			Reflect.set(out, key, own[key]);
		}
	}
	return out;
}

/** Whether a parsed ticket value is the value of a Schedule card. */
export function isScheduleTicketValue(raw: unknown): boolean {
	return isRecord(raw) && SCHEDULE_CONFIG_KEYS.some(k => raw[k] !== undefined);
}

/** The ticket's own Schedule settings (JSON text or object), or undefined when the value is not one. */
export function normalizeScheduleTicketValue(raw: unknown): IScheduleComponentConfig | undefined {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		const text = raw.trim();
		if (!text.startsWith('{')) {
			return undefined;
		}
		try {
			value = JSON.parse(text);
		} catch {
			return undefined;
		}
	}
	return isScheduleTicketValue(value) ? pickScheduleConfig(value as Record<string, unknown>) : undefined;
}

/** Only the settings that differ from the template (what the ticket keeps as its own value). */
export function scheduleOwnSettings(template: IScheduleComponentConfig, next: IScheduleComponentConfig): IScheduleComponentConfig {
	const base = pickScheduleConfig(template);
	const want = pickScheduleConfig(next);
	const own: IScheduleComponentConfig = {};
	for (const key of SCHEDULE_CONFIG_KEYS) {
		const a = JSON.stringify(base[key] ?? defaultFor(key));
		const b = JSON.stringify(want[key] ?? defaultFor(key));
		if (a !== b) {
			Reflect.set(own, key, want[key]);
		}
	}
	return own;
}

function defaultFor(key: typeof SCHEDULE_CONFIG_KEYS[number]): unknown {
	switch (key) {
		case 'scheduleTimes': case 'scheduleWeekdays': case 'scheduleMonthDays': return [];
		case 'scheduleRepeat': return 'daily';
		case 'schedulePaused': return false;
		default: return '';
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// The rule, normalized
// ---------------------------------------------------------------------------------------------------------------------

export interface INormalizedSchedule {
	readonly times: readonly { readonly h: number; readonly m: number }[];
	readonly repeat: ScheduleRepeat;
	/** once: [year, month 1-12, day]. */
	readonly date?: readonly [number, number, number];
	/** weekly: JS weekday numbers (0 = Sunday). */
	readonly weekdays: ReadonlySet<number>;
	/** monthly: days of the month 1-31. */
	readonly monthDays: readonly number[];
	readonly paused: boolean;
}

export function normalizeSchedule(config: IScheduleComponentConfig | undefined): INormalizedSchedule {
	const c = pickScheduleConfig(config);
	const times = (c.scheduleTimes ?? []).map(t => ({ h: Number(t.slice(0, 2)), m: Number(t.slice(3, 5)) }));
	const date = c.scheduleDate ? normalizeScheduleDate(c.scheduleDate) : undefined;
	return {
		times,
		repeat: c.scheduleRepeat ?? 'daily',
		...(date ? { date: [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))] as const } : {}),
		weekdays: new Set((c.scheduleWeekdays ?? []).map(d => JS_DAY_IDS.indexOf(d as ScheduleWeekday)).filter(i => i >= 0)),
		monthDays: (c.scheduleMonthDays ?? []).map(Number),
		paused: c.schedulePaused === true
	};
}

/**
 * What is missing or wrong, in plain words (empty: the schedule can run). `raw` is the stored config before
 * normalization, so unreadable values are reported too.
 */
export function scheduleConfigProblems(raw: Readonly<Record<string, unknown>> | IScheduleComponentConfig | undefined): { prop: string; message: string }[] {
	const problems: { prop: string; message: string }[] = [];
	const r = (raw ?? {}) as Record<string, unknown>;
	const c = pickScheduleConfig(r);
	const badTimes = toList(r.scheduleTimes).filter(t => !normalizeScheduleTime(t));
	if (badTimes.length) {
		problems.push({ prop: 'scheduleTimes', message: `${badTimes.map(t => `"${String(t)}"`).join(', ')} is not a time of day. Use 24-hour HH:MM, e.g. "09:00".` });
	}
	if (!c.scheduleTimes?.length) {
		problems.push({ prop: 'scheduleTimes', message: 'Add at least one time, e.g. ["09:00"].' });
	}
	if (r.scheduleRepeat !== undefined && r.scheduleRepeat !== null && r.scheduleRepeat !== '' && !normalizeRepeat(r.scheduleRepeat)) {
		problems.push({ prop: 'scheduleRepeat', message: 'Must be once, daily, weekly or monthly.' });
	}
	const repeat = c.scheduleRepeat ?? 'daily';
	if (repeat === 'weekly') {
		const badDays = toList(r.scheduleWeekdays).filter(d => !normalizeScheduleWeekday(d));
		if (badDays.length) {
			problems.push({ prop: 'scheduleWeekdays', message: `${badDays.map(d => `"${String(d)}"`).join(', ')} is not a day. Use mon, tue, wed, thu, fri, sat, sun.` });
		}
		if (!c.scheduleWeekdays?.length) {
			problems.push({ prop: 'scheduleWeekdays', message: 'Every week: pick at least one day, e.g. ["mon"].' });
		}
	}
	if (repeat === 'monthly') {
		const badDays = toList(r.scheduleMonthDays).filter(d => { const n = Number(String(d).trim()); return !Number.isInteger(n) || n < 1 || n > 31; });
		if (badDays.length) {
			problems.push({ prop: 'scheduleMonthDays', message: `${badDays.map(d => `"${String(d)}"`).join(', ')} is not a day of the month (1 to 31).` });
		}
		if (!c.scheduleMonthDays?.length) {
			problems.push({ prop: 'scheduleMonthDays', message: 'Every month: pick at least one day of the month, e.g. ["1"].' });
		}
	}
	if (repeat === 'once' && !(c.scheduleDate && normalizeScheduleDate(c.scheduleDate))) {
		problems.push({ prop: 'scheduleDate', message: 'Only once: pick the date (YYYY-MM-DD).' });
	}
	return problems;
}

// ---------------------------------------------------------------------------------------------------------------------
// Calendar (local time zone by default; a named time zone for tests)
// ---------------------------------------------------------------------------------------------------------------------

/** Wall-clock parts of a moment. `mo` is 1-12, `wd` is the JS weekday (0 = Sunday). */
export interface IWallTime {
	readonly y: number;
	readonly mo: number;
	readonly d: number;
	readonly h: number;
	readonly mi: number;
	readonly wd: number;
}

/** Converts between moments (ms since 1970) and wall-clock time in one time zone. */
export interface IScheduleCalendar {
	parts(epoch: number): IWallTime;
	/** The moment of a wall-clock time (a time that does not exist moves forward by the gap; a doubled time: the first). */
	at(y: number, mo: number, d: number, h: number, mi: number): number;
}

/** This computer's time zone (JS Date). */
export const LOCAL_SCHEDULE_CALENDAR: IScheduleCalendar = {
	parts(epoch) {
		const t = new Date(epoch);
		return { y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate(), h: t.getHours(), mi: t.getMinutes(), wd: t.getDay() };
	},
	at(y, mo, d, h, mi) {
		return new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
	}
};

/** A named IANA time zone (e.g. America/New_York), through Intl; same rules as {@link LOCAL_SCHEDULE_CALENDAR}. */
export function zonedScheduleCalendar(timeZone: string): IScheduleCalendar {
	const fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
	const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	const parts = (epoch: number): IWallTime => {
		const p: Record<string, string> = {};
		for (const part of fmt.formatToParts(new Date(epoch))) {
			p[part.type] = part.value;
		}
		return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), wd: WD.indexOf(p.weekday) };
	};
	const offset = (epoch: number): number => {
		const w = parts(epoch);
		return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(epoch / 60000) * 60000;
	};
	return {
		parts,
		at(y, mo, d, h, mi) {
			const guess = Date.UTC(y, mo - 1, d, h, mi);
			const t1 = guess - offset(guess);
			const t2 = guess - offset(t1);
			const matches = (t: number) => { const w = parts(t); return w.y === y && w.mo === mo && w.d === d && w.h === h && w.mi === mi; };
			const hits = [t1, t2].filter(matches).sort((a, b) => a - b);
			if (hits.length) {
				return hits[0];
			}
			// the time does not exist (clocks jumped forward): use the offset from before the jump
			return guess - offset(guess - 86400000);
		}
	};
}

function daysInMonth(y: number, mo: number): number {
	return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/** Days since 1970-01-01 of a calendar date (for walking days without time zone effects). */
function dayNumber(y: number, mo: number, d: number): number {
	return Math.floor(Date.UTC(y, mo - 1, d) / 86400000);
}

function dateOfDayNumber(n: number): { y: number; mo: number; d: number; wd: number } {
	const t = new Date(n * 86400000);
	return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

/** Whether the rule runs on that calendar day. */
function runsOnDay(s: INormalizedSchedule, y: number, mo: number, d: number, wd: number): boolean {
	switch (s.repeat) {
		case 'once':
			return !!s.date && s.date[0] === y && s.date[1] === mo && s.date[2] === d;
		case 'daily':
			return true;
		case 'weekly':
			return s.weekdays.has(wd);
		case 'monthly': {
			if (s.monthDays.includes(d)) {
				return true;
			}
			// month end: a picked day this month does not have runs on its last day
			const last = daysInMonth(y, mo);
			return d === last && s.monthDays.some(md => md > last);
		}
	}
}

/** Longest gap between two runs of a rule that can run at all (a monthly 31st in February ... a once date far away). */
const MAX_SCAN_DAYS = 400;

/**
 * The run times of the rule in (`from`, `to`] (moments, ascending, at most `limit`). Paused or not set up: none.
 */
export function scheduleOccurrencesBetween(config: IScheduleComponentConfig | undefined, from: number, to: number, calendar: IScheduleCalendar = LOCAL_SCHEDULE_CALENDAR, limit = 500): number[] {
	const s = normalizeSchedule(config);
	if (s.paused || !s.times.length || !(to > from) || scheduleConfigProblems(config).length) {
		return [];
	}
	const start = calendar.parts(from);
	const end = calendar.parts(to);
	const out: number[] = [];
	// one day before / after: DST moves a wall-clock time across midnight boundaries of the other calendar
	for (let n = dayNumber(start.y, start.mo, start.d) - 1, last = dayNumber(end.y, end.mo, end.d) + 1; n <= last && out.length < limit; n++) {
		const day = dateOfDayNumber(n);
		if (!runsOnDay(s, day.y, day.mo, day.d, day.wd)) {
			continue;
		}
		const moments = Array.from(new Set(s.times.map(t => calendar.at(day.y, day.mo, day.d, t.h, t.m)))).sort((a, b) => a - b);
		for (const t of moments) {
			if (t > from && t <= to) {
				out.push(t);
			}
		}
	}
	return out.sort((a, b) => a - b).slice(0, limit);
}

/** The first run time after `after` (exclusive), or undefined (paused, not set up, a one-time date already over). */
export function nextScheduleRun(config: IScheduleComponentConfig | undefined, after: number, calendar: IScheduleCalendar = LOCAL_SCHEDULE_CALENDAR): number | undefined {
	const s = normalizeSchedule(config);
	if (s.paused || !s.times.length || scheduleConfigProblems(config).length) {
		return undefined;
	}
	const p = calendar.parts(after);
	for (let n = dayNumber(p.y, p.mo, p.d) - 1, last = dayNumber(p.y, p.mo, p.d) + MAX_SCAN_DAYS; n <= last; n++) {
		const day = dateOfDayNumber(n);
		if (s.repeat === 'once' && s.date && n > dayNumber(s.date[0], s.date[1], s.date[2]) + 1) {
			return undefined;
		}
		if (!runsOnDay(s, day.y, day.mo, day.d, day.wd)) {
			continue;
		}
		const hits = s.times.map(t => calendar.at(day.y, day.mo, day.d, t.h, t.m)).filter(t => t > after);
		if (hits.length) {
			return Math.min(...hits);
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// What to do now (one check of the scheduler)
// ---------------------------------------------------------------------------------------------------------------------

export interface IScheduleCheckInput {
	readonly config: IScheduleComponentConfig | undefined;
	/** When the scheduler last checked (times up to here were handled). */
	readonly lastCheckAt: number;
	readonly now: number;
	/** The ticket's run is still going. */
	readonly running: boolean;
	/** The run time the schedule last started a run for (never started twice). */
	readonly lastRunFor?: number;
	readonly graceMs?: number;
	readonly calendar?: IScheduleCalendar;
}

export interface IScheduleCheckDecision {
	/** Start a run now, for this run time. */
	readonly startFor?: number;
	/** The last run time that passed unnoticed (app closed, computer asleep): not made up. */
	readonly missed?: number;
	/** A run time that came while the run was still going: skipped. */
	readonly skipped?: number;
}

/**
 * One check of a Schedule card: the run times in (`lastCheckAt`, `now`] that were not started yet. A time noticed within
 * the grace period starts a run (the latest one, if several), or is skipped while the ticket still runs; older ones are
 * missed (the latest is reported).
 */
export function decideScheduleCheck(input: IScheduleCheckInput): IScheduleCheckDecision {
	const grace = input.graceMs ?? SCHEDULE_GRACE_MS;
	const due = scheduleOccurrencesBetween(input.config, input.lastCheckAt, input.now, input.calendar)
		.filter(t => input.lastRunFor === undefined || t > input.lastRunFor);
	if (!due.length) {
		return {};
	}
	const recent = due.filter(t => input.now - t <= grace);
	const old = due.filter(t => input.now - t > grace);
	const out: { startFor?: number; missed?: number; skipped?: number } = {};
	if (old.length) {
		out.missed = old[old.length - 1];
	}
	if (recent.length) {
		const target = recent[recent.length - 1];
		if (input.running) {
			out.skipped = target;
		} else {
			out.startFor = target;
		}
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Plain words
// ---------------------------------------------------------------------------------------------------------------------

/** "a", "a and b", "a, b and c". */
export function joinWords(items: readonly string[]): string {
	if (items.length <= 1) {
		return items[0] ?? '';
	}
	return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** 1 -> "1st", 22 -> "22nd". */
export function ordinal(n: number): string {
	const mod100 = n % 100;
	const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
	return `${n}${suffix}`;
}

/** Short weekday name ("Mon"). */
export function weekdayLabel(day: string): string {
	const id = normalizeScheduleWeekday(day);
	return id ? WEEKDAY_SHORT[id] : day;
}

/**
 * The rule as one plain sentence, e.g. "Every Mon and Thu at 09:00 and 18:00", "Every day at 09:00", "Every month on
 * the 1st and 15th at 08:30", "Once on Tue 12/22/2026 at 09:00". Not set up: what is missing.
 */
export function describeSchedule(config: IScheduleComponentConfig | undefined): string {
	const problems = scheduleConfigProblems(config);
	if (problems.length) {
		return `Not set up yet: ${problems[0].message}`;
	}
	const c = pickScheduleConfig(config);
	const at = `at ${joinWords(c.scheduleTimes ?? [])}`;
	switch (c.scheduleRepeat ?? 'daily') {
		case 'once': {
			const date = normalizeScheduleDate(c.scheduleDate)!;
			const [y, mo, d] = [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))];
			const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
			return `Once on ${WEEKDAY_SHORT[JS_DAY_IDS[wd]]} ${mo}/${d}/${y} ${at}`;
		}
		case 'daily':
			return `Every day ${at}`;
		case 'weekly': {
			const days = c.scheduleWeekdays ?? [];
			if (days.length === 7) {
				return `Every day ${at}`;
			}
			if (days.length === 5 && !days.includes('sat') && !days.includes('sun')) {
				return `Every weekday (Mon to Fri) ${at}`;
			}
			return `Every ${joinWords(days.map(weekdayLabel))} ${at}`;
		}
		case 'monthly':
			return `Every month on the ${joinWords((c.scheduleMonthDays ?? []).map(d => ordinal(Number(d))))} ${at}`;
	}
}

/** The month-end rule in plain words when it matters (a picked day 29 / 30 / 31), else undefined. */
export function describeMonthEndRule(config: IScheduleComponentConfig | undefined): string | undefined {
	const c = pickScheduleConfig(config);
	if ((c.scheduleRepeat ?? 'daily') !== 'monthly') {
		return undefined;
	}
	const high = (c.scheduleMonthDays ?? []).map(Number).filter(d => d >= 29);
	if (!high.length) {
		return undefined;
	}
	return `A month without the ${joinWords(high.map(ordinal))} runs on its last day instead.`;
}

/** A run time for people: "Mon 12/22 09:00" (with the year when it is not this year's). */
export function formatScheduleTime(epoch: number, now: number, calendar: IScheduleCalendar = LOCAL_SCHEDULE_CALENDAR): string {
	const w = calendar.parts(epoch);
	const year = calendar.parts(now).y === w.y ? '' : `/${w.y}`;
	return `${WEEKDAY_SHORT[JS_DAY_IDS[w.wd]]} ${w.mo}/${w.d}${year} ${pad2(w.h)}:${pad2(w.mi)}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The scheduler's notes (schedule_state.json) and the card's status
// ---------------------------------------------------------------------------------------------------------------------

/** What the scheduler did for one card (ISO times). */
export interface IScheduleCardState {
	/** The run time the last started run was for. */
	readonly lastRunFor?: string;
	/** When that run was started. */
	readonly lastRunAt?: string;
	/** The last run time that passed while AnyAgent was closed or the computer was asleep. */
	readonly lastMissed?: string;
	/** The last run time skipped because the ticket was still running. */
	readonly lastSkipped?: string;
	/** The last start that failed (the run could not start), with its time. */
	readonly lastError?: string;
	readonly lastErrorAt?: string;
}

/** `<ticket>/.agents/schedule_state.json`: one entry per Schedule card (key: card id; workflow: `<node id>/<card id>`). */
export interface IScheduleStateFile {
	readonly version: 1;
	readonly cards: Readonly<Record<string, IScheduleCardState>>;
}

export function parseScheduleStateFile(text: string | undefined): IScheduleStateFile {
	try {
		const raw = JSON.parse(text ?? '');
		if (isRecord(raw) && isRecord(raw.cards)) {
			const cards: Record<string, IScheduleCardState> = {};
			for (const [k, v] of Object.entries(raw.cards)) {
				if (isRecord(v)) {
					const s: Record<string, string> = {};
					for (const key of ['lastRunFor', 'lastRunAt', 'lastMissed', 'lastSkipped', 'lastError', 'lastErrorAt']) {
						if (typeof v[key] === 'string' && v[key]) {
							s[key] = v[key] as string;
						}
					}
					cards[k] = s;
				}
			}
			return { version: 1, cards };
		}
	} catch {
		// unreadable: start empty
	}
	return { version: 1, cards: {} };
}

/** The file with one card's notes changed (`patch` keys set to undefined are removed). */
export function updateScheduleState(file: IScheduleStateFile, key: string, patch: Partial<Record<keyof IScheduleCardState, string | undefined>>): IScheduleStateFile {
	const next: Record<string, string> = {};
	for (const [k, v] of Object.entries(file.cards[key] ?? {})) {
		if (typeof v === 'string') {
			next[k] = v;
		}
	}
	for (const [k, v] of Object.entries(patch)) {
		if (v === undefined) {
			delete next[k];
		} else {
			next[k] = v;
		}
	}
	return { version: 1, cards: { ...file.cards, [key]: next } };
}

/** The key of a card in schedule_state.json: its id (a workflow node card: `<node id>/<card id>`). */
export function scheduleStateKey(cardId: string, nodeId?: string): string {
	return nodeId ? `${nodeId}/${cardId}` : cardId;
}

export type ScheduleStatusTone = 'normal' | 'muted' | 'warning' | 'error';

export interface IScheduleStatusLine {
	readonly label: string;
	readonly text: string;
	readonly tone: ScheduleStatusTone;
}

/**
 * The card's output lines (its last output, CI-179 point 4): "Next run", "Last run", "Missed", "Skipped" and a start
 * error, in plain words. Missed / skipped lines are shown only when they are newer than the last run.
 */
export function describeScheduleStatus(config: IScheduleComponentConfig | undefined, state: IScheduleCardState | undefined, now: number, calendar: IScheduleCalendar = LOCAL_SCHEDULE_CALENDAR): IScheduleStatusLine[] {
	const lines: IScheduleStatusLine[] = [];
	const c = pickScheduleConfig(config);
	const problems = scheduleConfigProblems(config);
	const fmt = (iso: string | undefined) => {
		const t = iso ? Date.parse(iso) : NaN;
		return Number.isFinite(t) ? formatScheduleTime(t, now, calendar) : undefined;
	};
	if (problems.length) {
		lines.push({ label: 'Next run', text: `None. ${problems[0].message}`, tone: 'warning' });
	} else if (c.schedulePaused) {
		lines.push({ label: 'Next run', text: 'None: the schedule is off. Turn it on to run again.', tone: 'muted' });
	} else {
		const next = nextScheduleRun(c, now, calendar);
		lines.push(next !== undefined
			? { label: 'Next run', text: formatScheduleTime(next, now, calendar), tone: 'normal' }
			: { label: 'Next run', text: 'None: the one-time run is over.', tone: 'muted' });
	}
	const lastRunFor = state?.lastRunFor ? Date.parse(state.lastRunFor) : undefined;
	const lastRun = fmt(state?.lastRunFor);
	lines.push(lastRun
		? { label: 'Last run', text: `${lastRun}, started by this schedule`, tone: 'normal' }
		: { label: 'Last run', text: 'Not started by this schedule yet.', tone: 'muted' });
	const newer = (iso: string | undefined) => !!iso && Number.isFinite(Date.parse(iso)) && (lastRunFor === undefined || Date.parse(iso) > lastRunFor);
	if (newer(state?.lastMissed)) {
		lines.push({ label: 'Missed', text: `${fmt(state!.lastMissed)} (AnyAgent was closed or the computer was asleep; missed runs are not made up)`, tone: 'warning' });
	}
	if (newer(state?.lastSkipped)) {
		lines.push({ label: 'Skipped', text: `${fmt(state!.lastSkipped)} (still running)`, tone: 'warning' });
	}
	if (state?.lastError && (!state.lastErrorAt || lastRunFor === undefined || Date.parse(state.lastErrorAt) > lastRunFor)) {
		lines.push({ label: 'Could not start', text: `${state.lastErrorAt ? `${fmt(state.lastErrorAt)}: ` : ''}${state.lastError}`, tone: 'error' });
	}
	return lines;
}

/** The card's output in a run (its {variable}): the rule as a sentence. */
export function scheduleMainOutput(config: IScheduleComponentConfig | undefined): string {
	return describeSchedule(config);
}

function isOff(v: unknown): boolean {
	return v === true || v === 'true';
}

/** The enabled Schedule cards of a workflow canvas (workflow_flowchart.json). */
export function scheduleCardsOfCanvas(canvas: unknown): { nodeId: string; card: Record<string, unknown> }[] {
	const out: { nodeId: string; card: Record<string, unknown> }[] = [];
	const nodes = isRecord(canvas) && Array.isArray(canvas.nodes) ? canvas.nodes : [];
	for (const node of nodes) {
		if (!isRecord(node) || isOff(node.disabled)) {
			continue;
		}
		for (const step of Array.isArray(node.pipeline) ? node.pipeline : []) {
			if (isRecord(step) && !isOff(step.disabled) && isRecord(step.component) && String(step.component.type || '').toLowerCase() === SCHEDULE_COMPONENT_TYPE && !isOff(step.component.disabled)) {
				out.push({ nodeId: String(node.id ?? ''), card: step.component });
			}
		}
	}
	return out;
}
