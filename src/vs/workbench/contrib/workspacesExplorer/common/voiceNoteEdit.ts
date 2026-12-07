/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-100: hand edits of a Voice Note card's transcripts (the AI can write the card's value). The value is a JSON
 * object { voiceClips: [{ transcript, ... }], voiceTranscript, ... }; voiceTranscript is the clips' transcripts joined
 * by a blank line (as the template designer and the runtime build it), or its own text when there are no clips.
 */

export interface IVoiceNoteValue {
	voiceClips?: Array<Record<string, unknown> & { transcript?: string }>;
	voiceTranscript?: string;
	[key: string]: unknown;
}

/** The stored value as an object (other keys kept); `{}` for an empty / non-JSON value. */
export function parseVoiceNoteValue(raw: unknown): IVoiceNoteValue {
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		return { ...(raw as IVoiceNoteValue) };
	}
	if (typeof raw === 'string' && raw.trim().startsWith('{')) {
		try {
			const v = JSON.parse(raw.trim());
			return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
		} catch {
			return {};
		}
	}
	return {};
}

/**
 * The value with the transcript of clip `index` (0-based) set to `text` and the combined transcript rebuilt; with
 * `index` -1 (no clips) the combined transcript itself is set. `clips` are the clips shown (used when the value has none).
 */
export function setVoiceNoteTranscript(value: IVoiceNoteValue, clips: readonly (Record<string, unknown> & { transcript?: string })[], index: number, text: string): IVoiceNoteValue {
	const t = text.replace(/\r\n?/g, '\n').trim();
	const list = (Array.isArray(value.voiceClips) ? value.voiceClips : clips).map(c => ({ ...c }));
	if (index < 0 || index >= list.length) {
		return { ...value, voiceClips: list, voiceTranscript: t };
	}
	list[index] = { ...list[index], transcript: t };
	return { ...value, voiceClips: list, voiceTranscript: list.map(c => String(c.transcript || '').trim()).filter(Boolean).join('\n\n') };
}
