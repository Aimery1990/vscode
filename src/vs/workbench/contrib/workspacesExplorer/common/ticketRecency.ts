/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-67: when a ticket was created and last updated, and by whom, read from the Profile Data lines of its ticket.md
 * (`Created At`, `Created By`, `Last Updated At`, `Last Updated By`). Profile Data sits right after the Overview at the
 * top of the file, so the head read of the tree scan (UI-43 / UI-62) already holds it: no extra read.
 */

export interface ITicketRecency {
	/** Raw `Created At` value, e.g. `2026-11-27 13:29` (local time). */
	readonly createdAt?: string;
	readonly createdBy?: string;
	/** Raw `Last Updated At` value. */
	readonly updatedAt?: string;
	readonly updatedBy?: string;
}

function profileLine(text: string, key: string): string | undefined {
	const m = text.match(new RegExp(`^-\\s*\\*\\*${key}\\*\\*:[ \\t]*(\\S[^\\r\\n]*)`, 'im'));
	const v = m?.[1].trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	return v && v.toLowerCase() !== 'none' ? v : undefined;
}

/** The four Profile Data values of a ticket.md (head) text; missing / `None` values are left out. */
export function readTicketRecency(text: string): ITicketRecency {
	const out: { -readonly [K in keyof ITicketRecency]: ITicketRecency[K] } = {};
	const createdAt = profileLine(text, 'Created At');
	const createdBy = profileLine(text, 'Created By');
	const updatedAt = profileLine(text, 'Last Updated At');
	const updatedBy = profileLine(text, 'Last Updated By');
	if (createdAt) {
		out.createdAt = createdAt;
	}
	if (createdBy) {
		out.createdBy = createdBy;
	}
	if (updatedAt) {
		out.updatedAt = updatedAt;
	}
	if (updatedBy) {
		out.updatedBy = updatedBy;
	}
	return out;
}

/**
 * Epoch ms of a ticket timestamp: `YYYY-MM-DD HH:mm[:ss]` (local time, as the app writes it), `YYYY-MM-DD` (local
 * midnight), or any ISO string with a zone. Undefined when it cannot be read.
 */
export function parseTicketTimestamp(value: string | undefined): number | undefined {
	if (!value) {
		return undefined;
	}
	const v = value.trim();
	const local = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
	if (local) {
		const [, y, mo, d, h, mi, s] = local;
		const t = new Date(Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0)).getTime();
		return Number.isFinite(t) ? t : undefined;
	}
	const t = Date.parse(v);
	return Number.isFinite(t) ? t : undefined;
}
