/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-176: the one time format of work log entries that people see: `2026-12-18 17:55:16` (local time, 24 hours,
 * seconds, no time zone), then ` · ` and the entry title, e.g. `2026-12-18 17:55:16 · Workflow Execution`.
 *
 * Writers use {@link formatWorklogTime} / {@link worklogHeading}. Older entries in users' worklog.md files keep their
 * text (`20261218 1755 - Workflow Execution`, `2026-12-18 17:55:16 -05:00 · Field changes`, `2026-12-18 17:55 X`,
 * ISO forms); the page shows them through {@link formatWorklogHeadingForDisplay}, which converts a time with a time
 * zone to local time and never adds seconds a heading did not have.
 */

/** Separator between the time and the title of a work log heading. */
export const WORKLOG_HEADING_SEPARATOR = ' · ';

const pad = (n: number) => String(n).padStart(2, '0');

function formatLocal(d: Date, withTime: boolean, withSeconds: boolean): string {
	const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	if (!withTime) {
		return date;
	}
	const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	return withSeconds ? `${date} ${time}:${pad(d.getSeconds())}` : `${date} ${time}`;
}

/** `2026-12-18 17:55:16`: local time, 24 hours, with seconds, no time zone. */
export function formatWorklogTime(d: Date): string {
	return formatLocal(d, true, true);
}

/** A work log heading (without the `## `): `2026-12-18 17:55:16 · <title>`. */
export function worklogHeading(d: Date, title: string): string {
	const t = title.replace(/\s+/g, ' ').trim();
	return t ? `${formatWorklogTime(d)}${WORKLOG_HEADING_SEPARATOR}${t}` : formatWorklogTime(d);
}

export interface IWorklogHeadingTime {
	/** The time as a local Date (a time zone in the text is converted). */
	readonly date: Date;
	/** The text had a time of day (not only a date). */
	readonly hasTime: boolean;
	/** The text had seconds. */
	readonly hasSeconds: boolean;
	/** The rest of the heading after the time and its separator (`-`, `·`, `|`, `:`), trimmed; '' when none. */
	readonly title: string;
}

// date (`2026-12-18` or `20261218`), optional time (` 17:55[:16]`, `T17:55:16.123`, ` 1755`, `_175516`), optional zone
// (`Z`, ` UTC`, ` -05:00`, `+0800`); a sign directly followed by digits only, so `17:55 - 1234` keeps `- 1234` as text
const HEADING_TIME_RE = /^(\d{4})(-?)(\d{2})\2(\d{2})(?:(?:[ T]+|_)(\d{2}):?(\d{2})(?::?(\d{2})(?:[.,]\d+)?)?)?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})(?![\d:]))?(?![\d])/i;

/** The time at the start of a work log heading, or `undefined` when it does not start with a valid date. */
export function parseWorklogHeadingTime(heading: string): IWorklogHeadingTime | undefined {
	const text = (heading || '').trim();
	const m = HEADING_TIME_RE.exec(text);
	if (!m) {
		return undefined;
	}
	const [whole, ys, , mos, ds, hs, mis, ss, zone] = m;
	const y = Number(ys), mo = Number(mos), d = Number(ds);
	const h = hs === undefined ? 0 : Number(hs), mi = mis === undefined ? 0 : Number(mis), s = ss === undefined ? 0 : Number(ss);
	if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
		return undefined;
	}
	const hasTime = hs !== undefined;
	let date: Date;
	if (zone && hasTime) {
		let offsetMin = 0;
		const z = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
		if (z) {
			offsetMin = (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3]));
		}
		date = new Date(Date.UTC(y, mo - 1, d, h, mi, s) - offsetMin * 60_000);
	} else {
		date = new Date(y, mo - 1, d, h, mi, s);
	}
	if (isNaN(date.getTime()) || (!zone && date.getDate() !== d)) {
		return undefined; // e.g. 2026-02-31
	}
	const title = text.slice(whole.length).replace(/^\s*(?:[-\u2013\u2014\u00b7|:,]\s*)?/, '').trim();
	return { date, hasTime, hasSeconds: ss !== undefined, title };
}

/**
 * How a work log heading is shown: `<local time> · <title>`, the time as {@link formatWorklogTime} (without seconds
 * when the heading had none, date only when it had no time). A heading without a date at its start is unchanged.
 */
export function formatWorklogHeadingForDisplay(heading: string): string {
	const parsed = parseWorklogHeadingTime(heading);
	if (!parsed) {
		return (heading || '').trim();
	}
	const time = formatLocal(parsed.date, parsed.hasTime, parsed.hasSeconds);
	return parsed.title ? `${time}${WORKLOG_HEADING_SEPARATOR}${parsed.title}` : time;
}
