/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-198 (ANYAG-0952): voice input of the AnyAgent Web chat. The website records the user's voice and sends the
 * recording to this computer with `chat.transcribe`, in parts of at most WEB_VOICE_PART_MAX_BASE64 characters (the relay
 * takes at most 5 MB per message). This computer puts the parts together in memory and transcribes the recording with
 * the user's voice model, the same way as dictation in Agent Central (IVoiceModelService.transcribeAudio, which splits
 * a long recording itself, UI-121). The text goes back to the website, which puts it into its message box.
 * The recording is never sent to the AI, never kept as an attachment (UI-191) and never written anywhere: it is dropped
 * as soon as its text was handed out, or after WEB_VOICE_KEEP_MS.
 *
 * `chat.transcribe` params:
 *   { action: 'part', upload_id, index, total, mime_type, data }  one part (base64); the last one starts the transcription
 *   { action: 'status', upload_id }                               the state: receiving / transcribing (n / m) / done
 *   { action: 'cancel', upload_id }                               drops it
 * The transcription is read with 'status' because it can take longer than one relay call may wait.
 */

/** The longest recording, as in Agent Central (MAX_RECORDING_SECONDS). */
export const WEB_VOICE_MAX_SECONDS = 300;
/** The most base64 characters of one part (well under the relay's 5 MB per message). */
export const WEB_VOICE_PART_MAX_BASE64 = 1_000_000;
/** The largest recording (5 minutes even at a high bit rate). */
export const WEB_VOICE_MAX_BYTES = 12 * 1024 * 1024;
/** The most parts of one recording. */
export const WEB_VOICE_MAX_PARTS = 20;
/** How long an unfinished upload or an unread result is kept. */
export const WEB_VOICE_KEEP_MS = 10 * 60_000;
/** The most recordings kept at the same time. */
export const WEB_VOICE_MAX_UPLOADS = 3;

/** Shown when this computer has no voice model. */
export const WEB_VOICE_NO_MODEL = 'Set a voice model in AnyAgent on your computer (Settings > Voice & Audio Models).';

/** The recording types the website may send (what MediaRecorder makes in Chrome, Safari and Firefox). */
const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/aac', 'audio/x-m4a'];

const UPLOAD_ID = /^[A-Za-z0-9_-]{8,80}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type WebVoiceRequest =
	| { readonly action: 'part'; readonly uploadId: string; readonly index: number; readonly total: number; readonly mimeType: string; readonly data: string }
	| { readonly action: 'status' | 'cancel'; readonly uploadId: string };

/** The audio type without its parameters ("audio/webm;codecs=opus" is "audio/webm"); undefined when not allowed. */
export function webVoiceMimeType(raw: unknown): string | undefined {
	const t = typeof raw === 'string' ? raw.split(';')[0].trim().toLowerCase() : '';
	return AUDIO_TYPES.includes(t) ? t : undefined;
}

/** The params of `chat.transcribe`, checked; one plain sentence when they are not valid. */
export function parseWebVoiceRequest(p: Record<string, unknown>): { readonly ok: true; readonly request: WebVoiceRequest } | { readonly ok: false; readonly error: string } {
	const uploadId = typeof p.upload_id === 'string' && UPLOAD_ID.test(p.upload_id) ? p.upload_id : undefined;
	if (!uploadId) {
		return { ok: false, error: 'upload_id is missing.' };
	}
	if (p.action === 'status' || p.action === 'cancel') {
		return { ok: true, request: { action: p.action, uploadId } };
	}
	if (p.action !== 'part') {
		return { ok: false, error: 'action must be "part", "status" or "cancel".' };
	}
	const index = typeof p.index === 'number' && Number.isInteger(p.index) ? p.index : -1;
	const total = typeof p.total === 'number' && Number.isInteger(p.total) ? p.total : 0;
	if (total < 1 || total > WEB_VOICE_MAX_PARTS || index < 0 || index >= total) {
		return { ok: false, error: `The recording must come in 1 to ${WEB_VOICE_MAX_PARTS} parts.` };
	}
	const mimeType = webVoiceMimeType(p.mime_type);
	if (!mimeType) {
		return { ok: false, error: 'This kind of recording cannot be transcribed (webm, mp4, ogg, mpeg, wav or aac).' };
	}
	const data = typeof p.data === 'string' ? p.data : '';
	if (!data || data.length > WEB_VOICE_PART_MAX_BASE64 || data.length % 4 !== 0 || !BASE64.test(data)) {
		return { ok: false, error: 'A part of the recording is not valid.' };
	}
	return { ok: true, request: { action: 'part', uploadId, index, total, mimeType, data } };
}

/** What the website reads with 'status' (and gets back for a part). */
export interface IWebVoiceStatus {
	readonly status: 'receiving' | 'transcribing' | 'done' | 'unknown';
	/** receiving: parts received so far */
	readonly received?: number;
	/** transcribing: a long recording in parts (UI-121): `done` of `total` */
	readonly progress?: { readonly done: number; readonly total: number };
	/** done: the text (may be partial when `error` is set) */
	readonly text?: string;
	/** done: one plain sentence first, then the original error */
	readonly error?: string;
	/** done, error: 'no_voice_model' when no voice model is set on this computer */
	readonly code?: string;
}

interface IUpload {
	readonly mimeType: string;
	readonly total: number;
	readonly parts: (string | undefined)[];
	bytes: number;
	at: number;
	state: IWebVoiceStatus;
}

/** Decoded size of a base64 text. */
function base64Bytes(b64: string): number {
	return b64.length / 4 * 3 - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
}

/**
 * The recordings being received / transcribed (in memory only). `transcribe` is called once with the whole recording
 * when its last part arrived; its result is kept until the website reads it.
 */
export class WebVoiceUploads {
	private readonly uploads = new Map<string, IUpload>();

	constructor(
		private readonly transcribe: (audio: Uint8Array, mimeType: string, onProgress: (done: number, total: number) => void) => Promise<IWebVoiceStatus>,
		private readonly now: () => number = () => Date.now()
	) { }

	/** One part; the last one starts the transcription. Throws one plain sentence when the part does not fit. */
	part(r: Extract<WebVoiceRequest, { action: 'part' }>, decode: (b64: string) => Uint8Array): IWebVoiceStatus {
		this.dropOld();
		let u = this.uploads.get(r.uploadId);
		if (!u) {
			if (this.uploads.size >= WEB_VOICE_MAX_UPLOADS) {
				throw new Error('The computer is still transcribing other recordings. Try again in a moment.');
			}
			u = { mimeType: r.mimeType, total: r.total, parts: new Array(r.total).fill(undefined), bytes: 0, at: this.now(), state: { status: 'receiving', received: 0 } };
			this.uploads.set(r.uploadId, u);
		}
		if (u.state.status !== 'receiving' || u.total !== r.total || u.mimeType !== r.mimeType) {
			throw new Error('This part does not belong to the recording.');
		}
		if (u.parts[r.index] === undefined) {
			u.bytes += base64Bytes(r.data);
		}
		if (u.bytes > WEB_VOICE_MAX_BYTES) {
			this.uploads.delete(r.uploadId);
			throw new Error(`The recording is too large (over ${WEB_VOICE_MAX_BYTES / (1024 * 1024)} MB).`);
		}
		u.parts[r.index] = r.data;
		u.at = this.now();
		const received = u.parts.filter(x => x !== undefined).length;
		if (received < u.total) {
			u.state = { status: 'receiving', received };
			return u.state;
		}
		// all parts: one recording; the parts (base64) are dropped now
		const chunks = u.parts.map(x => decode(x!));
		u.parts.fill(undefined);
		const audio = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
		let at = 0;
		for (const c of chunks) {
			audio.set(c, at);
			at += c.byteLength;
		}
		const upload = u;
		upload.state = { status: 'transcribing' };
		void this.transcribe(audio, upload.mimeType, (done, total) => {
			if (upload.state.status === 'transcribing') {
				upload.state = { status: 'transcribing', ...(total > 1 ? { progress: { done, total } } : {}) };
			}
		}).then(s => s, err => ({ status: 'done' as const, text: '', error: `Could not transcribe the recording. Original error: ${err instanceof Error ? err.message : String(err)}` })).then(s => {
			upload.state = s;
			upload.at = this.now();
		});
		return upload.state;
	}

	/** The state; a finished result is handed out once (then dropped with the recording). */
	status(uploadId: string): IWebVoiceStatus {
		this.dropOld();
		const u = this.uploads.get(uploadId);
		if (!u) {
			return { status: 'unknown' };
		}
		if (u.state.status === 'done') {
			this.uploads.delete(uploadId);
		}
		return u.state;
	}

	cancel(uploadId: string): IWebVoiceStatus {
		this.uploads.delete(uploadId);
		return { status: 'unknown' };
	}

	/** How many are kept (tests). */
	get size(): number {
		return this.uploads.size;
	}

	private dropOld(): void {
		const now = this.now();
		for (const [id, u] of this.uploads) {
			if (now - u.at > WEB_VOICE_KEEP_MS && u.state.status !== 'transcribing') {
				this.uploads.delete(id);
			}
		}
	}
}

/**
 * The website's result of a transcription (desktop words, UI-121): the text, or a plain sentence when nothing was
 * recognized / it failed; a missing voice model gets {@link WEB_VOICE_NO_MODEL}.
 */
export function webVoiceResult(r: { readonly text: string; readonly error?: string }, hasModel: boolean): IWebVoiceStatus {
	if (!hasModel) {
		return { status: 'done', text: '', error: WEB_VOICE_NO_MODEL, code: 'no_voice_model' };
	}
	const text = (r.text || '').trim();
	if (r.error) {
		return { status: 'done', text, error: text ? r.error : `Could not transcribe the recording. Original error: ${r.error}` };
	}
	return text ? { status: 'done', text } : { status: 'done', text: '', error: 'No speech was recognized in the recording.' };
}
