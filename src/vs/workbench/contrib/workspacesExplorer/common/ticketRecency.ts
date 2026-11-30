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

// ------------------------------------------------------------------------------------------------
// UI-68: Last Updated At / By of a content change
// ------------------------------------------------------------------------------------------------

/** A ticket timestamp as the app writes `Created At` / `Last Updated At`: `YYYY-MM-DD HH:mm` (local time). */
export function formatTicketTimestamp(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const LAST_UPDATED_LINE_RE = /^-\s*\*\*Last Updated (?:At|By)\*\*:/i;

function setProfileLine(lines: string[], key: string, value: string, insertAt: () => number | undefined): void {
	const re = new RegExp(`^(-\\s*\\*\\*${key}\\*\\*:)[ \\t]*.*$`, 'i');
	const idx = lines.findIndex(l => re.test(l));
	if (idx >= 0) {
		lines[idx] = lines[idx].replace(re, `$1 ${value}`);
		return;
	}
	const at = insertAt();
	if (at !== undefined) {
		lines.splice(at, 0, `- **${key}**: ${value}`);
	}
}

/**
 * UI-68: sets `Last Updated At` / `Last Updated By` of a ticket.md text (each line replaced in place; a missing line is
 * added at the end of the Profile Data list, a ticket.md without Profile Data is left as it is). Returns the same
 * string when nothing changed.
 */
export function stampTicketLastUpdated(content: string, at: string, by: string): string {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);
	const endOfProfile = (): number | undefined => {
		const start = lines.findIndex(l => /^###\s+Profile Data/i.test(l));
		if (start < 0) {
			return undefined;
		}
		let last = start;
		for (let i = start + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]) && !lines[i].startsWith('---'); i++) {
			if (/^-\s*\*\*[^*]+\*\*:/.test(lines[i])) {
				last = i;
			}
		}
		return last + 1;
	};
	setProfileLine(lines, 'Last Updated At', at, endOfProfile);
	setProfileLine(lines, 'Last Updated By', by, () => {
		const atIdx = lines.findIndex(l => /^-\s*\*\*Last Updated At\*\*:/i.test(l));
		return atIdx >= 0 ? atIdx + 1 : endOfProfile();
	});
	const next = lines.join(eol);
	return next === content ? content : next;
}

/**
 * UI-68: the ticket.md text that is not a tracked field value (those are compared resolved by the change log) and not
 * `Last Updated At / By`: trimmed, blank lines left out. Two contents with the same text here differ at most in how they
 * are serialized (whitespace, a value inline or in its field file), which is no change of the ticket.
 */
export function ticketMdUntrackedText(content: string, trackedSpans: readonly { readonly startLine: number; readonly endLine: number }[]): string {
	const lines = content.split(/\r?\n/);
	const skip = new Array<boolean>(lines.length).fill(false);
	for (const s of trackedSpans) {
		for (let i = s.startLine; i < s.endLine && i < lines.length; i++) {
			skip[i] = true;
		}
	}
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (!skip[i] && t && !LAST_UPDATED_LINE_RE.test(t)) {
			out.push(t);
		}
	}
	return out.join('\n');
}
