/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Shared helpers of the Reader (document) component (UI-178).
 *
 * Everything here is plain data: no services, no DOM. It is used by the card in the ticket
 * page (`entityDetailEditor.ts`), by the Reader widget and by the unit tests, so a change
 * in behaviour shows up in `reader/test/common/reader.test.ts` first.
 */

/** The document kinds the Reader can open. */
export type ReaderKind = 'pdf' | 'markdown' | 'text' | 'unknown';

/** One reading aloud result kept on the card: an audio file of the ticket plus the text it speaks. */
export interface IReaderAudioClip {
	/** File name inside `attachments/reader-audio/` (for example `20260114-0930-a-quick.wav`). */
	readonly fileName: string;
	/** The text that was spoken; the Reader shows it next to the audio so the user can practise listening. */
	readonly text: string;
	/** Where the audio came from: the imported document name. */
	readonly source?: string;
	/** `Date.now()` of the moment the audio was made. */
	readonly createdAt?: number;
	/** The page of the document the selection came from (PDF), when the selection had one. */
	readonly page?: number;
	/** Set when no speech model is configured: the card speaks the text with the browser's own voices (Web Speech API) instead of a saved file. */
	readonly browserVoice?: boolean;

	/**
	 * Why the browser voice was used instead of a speech model (DEMOW-0137): the generation error when a speech model
	 * existed but failed, or a short reason when none was configured. Shown in the clip's status line.
	 */
	readonly fallbackReason?: string;
	/**
	 * The Note child ticket made for this clip (DEMOW-0123 / 0129: a read aloud keeps a note with the spoken
	 * text and the audio). Its folder path, so the card can open the note again later; empty for a browser
	 * voice clip, which makes no note.
	 */
	readonly noteTicket?: string;
}

/** What one Reader card stores in the ticket value (JSON text). */
export interface IReaderCardValue {
	/** Path of the document: absolute, or relative to the ticket folder. */
	readonly filePath?: string;
	/** Name shown in the card header. */
	readonly fileName?: string;
	readonly kind?: ReaderKind;
	/** 1-based page the reader last showed (PDF only). */
	readonly page?: number;
	/** Zoom in percent (PDF only). */
	readonly zoom?: number;
	/** Reading aloud results of this card. */
	readonly audioClips?: readonly IReaderAudioClip[];
	/**
	 * Only in values saved by older versions: the clip that was to start by itself. It is ignored and not written
	 * any more (DEMOW-0147): what starts by itself lives in this window only, see readerReadings.ts.
	 */
	readonly autoplayClip?: IReaderAudioClip;
	/**
	 * DEMOW-0159 card 7: the share of the LEFT column (0 - 1) the user dragged the sash of this card to. Kept per card
	 * in its value, so the split survives a re-open; the window growing or shrinking keeps the same share. Unset: the
	 * default {@link READER_DEFAULT_SPLIT}.
	 */
	readonly splitFraction?: number;
	/** Card 10: the share of the Notes box (0 - 1) in the height the Notes and the chat share. Unset: the default heights. */
	readonly notesFraction?: number;
	/**
	 * DEMOW-0159 card 8: the websites this card opened, oldest first. They stand in the File dropdown next to the
	 * files (their name is the title of the page, the address behind it) and are stored with the card value, so a
	 * re-open of the ticket shows the last website again. A website is only a name and an address: no page content is
	 * stored here. Unset: the card has no website.
	 */
	readonly websites?: readonly IReaderWebsiteEntry[];
	/**
	 * DEMOW-0159 card 8: the address of the website the left column shows now (the last one the user picked or opened);
	 * it is one of {@link websites}. Unset: the card shows a file (or nothing).
	 */
	readonly websiteUrl?: string;
}

/**
 * DEMOW-0159 card 8: one website of a Reader card: the address it was opened at and the title of the page as the
 * page named itself (absent while the page has no title or before it loaded). Pure data.
 */
export interface IReaderWebsiteEntry {
	readonly url: string;
	readonly title?: string;
}

/** DEMOW-0159 card 7: the share of the left column a card starts with when it has none saved (the design's 58 / 42). */
export const READER_DEFAULT_SPLIT = 0.58;
/** DEMOW-0159 card 7: the least width of the left column (the document) while the two columns stand side by side. */
export const READER_MIN_LEFT_WIDTH = 200;
/** DEMOW-0159 card 7: the least width of the right column (the notes and the chat) while the two columns stand side by side. */
export const READER_MIN_RIGHT_WIDTH = 260;
/** Card 10: the height of the chat when the user did not drag the line between the Notes and the chat. */
export const READER_CHAT_HEIGHT = 372;
/** Card 10: the least height of the messages of the chat (`min-height` of the messages in media/reader.css). */
export const READER_MIN_MESSAGES_HEIGHT = 80;
/** Card 10: the least height of the Notes box: its title row and a little of its content. */
export const READER_MIN_NOTES_HEIGHT = 100;
/** Card 10: the gap between the Notes box and the chat. */
export const READER_ROW_GAP = 8;

/**
 * Card 10: the height of the chat in a right column of `height` pixels: the share the user dragged to (else the default),
 * never below `leastChat` (its header, 80 px of messages and the whole input area) and never so high that the Notes box
 * loses its title row.
 */
export function readerChatHeight(height: number, notesFraction: number | undefined, leastChat: number): number {
	const room = Math.max(0, height - READER_ROW_GAP);
	const wanted = notesFraction === undefined ? READER_CHAT_HEIGHT : room * (1 - notesFraction);
	return Math.round(Math.max(Math.min(wanted, room - READER_MIN_NOTES_HEIGHT), Math.min(leastChat, room - READER_MIN_NOTES_HEIGHT / 2)));
}

/** The gap between the two columns of a Reader card (`.reader-columns` in media/reader.css), in pixels. */
export const READER_COLUMN_GAP = 10;

/**
 * DEMOW-0159 card 7: a saved split of a card value: a number above 0 and up to 1, else undefined (a hand-written or
 * half-written value gives no split and the card uses the default).
 */
export function readerSplitOf(raw: unknown): number | undefined {
	const n = typeof raw === 'string' ? Number(raw) : raw;
	return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 1 ? n : undefined;
}

/** DEMOW-0159 card 8: the only two schemes a Reader website may have. */
export const READER_WEBSITE_SCHEMES = ['http:', 'https:'];

/**
 * DEMOW-0159 card 8 (item 1 and the security rule): the address of what the user typed in the website box, or one
 * plain sentence when it is not a web address. `en.wikipedia.org` needs no scheme (it gets `https://`), a scheme of
 * its own is kept as written, and anything else - `ftp:`, `file:`, `javascript:`, a word with no website name - gets
 * the sentence. No address is invented: the result carries `url` only when the address can be opened.
 */
export function readerWebsiteAddressOf(raw: string | undefined): { url?: string; message?: string } {
	const text = (raw ?? '').trim();
	if (!text) {
		return {}; // nothing typed yet: no address and no complaint
	}
	// `host:port` (localhost:8080, 127.0.0.1:3000/page) is an address without a scheme, not a scheme of its own: the
	// part before the colon is a host name and digits follow it
	const hostPort = /^[^\s:/?#]+\s*:\s*\d+(?:[/?#]\S*)?$/.test(text);
	const whole = hostPort || !/^[a-z][a-z0-9+.-]*:/i.test(text) ? `${readerDefaultSchemeOf(text)}${text}` : text;
	const at = whole.indexOf(':');
	const scheme = at > 0 ? whole.slice(0, at + 1).toLowerCase() : '';
	if (!READER_WEBSITE_SCHEMES.includes(scheme)) {
		return { message: `Only http and https addresses can be opened here. "${text}" is not one.` };
	}
	if (!/^https?:\/\/[^\s/?#]+/i.test(whole)) {
		return { message: `Only http and https addresses can be opened here. "${text}" has no website name in it.` };
	}
	// the name of the site (the part before the first `/`, `?` or `#`) must be a host: no blanks, letters, digits and a
	// few safe marks, an optional port - a phrase or a sentence with blanks is not a website name
	const authority = whole.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
	if (/\s/.test(authority) || !/^[A-Za-z0-9._~%-]+(:\d+)?$/.test(authority)) {
		return { message: `Only http and https addresses can be opened here. "${text}" has no website name in it.` };
	}
	return { url: readerWebsiteCanonical(whole) };
}

/**
 * DEMOW-0159 card 8: the scheme an address without one gets. A local site (localhost, 127.0.0.1, [::1], a private
 * address, a `.local` name) is served over plain http - a development site of the user - while any other site name gets
 * `https://`. Only used when what was typed has no scheme of its own.
 */
function readerDefaultSchemeOf(text: string): string {
	const host = text.split(/[/?#]/)[0].replace(/:\d+$/, '').toLowerCase();
	const local = host === 'localhost' || host === '[::1]' || host === '::1' || /^127\./.test(host)
		|| /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local');
	return local ? 'http://' : 'https://';
}

/**
 * DEMOW-0159 card 8: the address in one shape, so the same page is never listed twice: the address as written with the
 * trailing slashes of its end taken off (`http://127.0.0.1:8080/` and `http://127.0.0.1:8080` are the same page). Only
 * a whole http / https address is changed; anything else comes back as it was.
 */
export function readerWebsiteCanonical(url: string | undefined): string {
	const text = (url ?? '').trim();
	const cut = text.replace(/\/+$/, '');
	return /^https?:\/\/\S/.test(cut) ? cut : text;
}

/**
 * DEMOW-0159 card 8 (item 2): the name a website stands under in the File dropdown and in the source line of a note:
 * the title of the page with its address behind it (`Reader Home — http://127.0.0.1:8080/index.html`); the address
 * alone while the page has no title yet.
 */
export function readerWebsiteLabel(title: string | undefined, url: string | undefined): string {
	const at = (title ?? '').trim();
	const where = (url ?? '').trim();
	if (at && where) {
		return `${at} — ${where}`;
	}
	return at || where;
}

/**
 * DEMOW-0159 card 8: the web address inside the name of a website (the label `Title — https://...` that a note carries
 * as its source, or the address alone), when it has one. `undefined` for a plain file name, so a caller can tell a
 * website source from a file source. Pure text, no DOM.
 */
export function readerWebsiteUrlIn(label: string | undefined): string | undefined {
	// the address may hold brackets (a wiki page name like `Reader_(book)`); a `)` at its end that no `(` of the address
	// opens is not part of it (the label can go on after the address)
	const match = (label ?? '').match(/https?:\/\/[^\s—]+/i);
	if (!match) {
		return undefined;
	}
	let url = match[0];
	while (url.endsWith(')') && (url.match(/\)/g)?.length ?? 0) > (url.match(/\(/g)?.length ?? 0)) {
		url = url.slice(0, -1);
	}
	return url;
}

/**
 * DEMOW-0159: the settings of ONE Reader card (its "Component settings..."): which speech model and voice
 * Read aloud uses and which ticket type Make ticket creates. Stored in the card's structure (the ticket's
 * Freestyle schema / template field), so every card has its own settings and they survive a re-start. A card
 * without settings (an older card) uses the defaults: the Speech Model from Settings, the default voice of
 * that model and the {@link READER_DEFAULT_MAKE_TICKET_TYPE} type.
 */
export interface IReaderCardSettings {
	/** The speech model Read aloud speaks with; unset: the Speech Model the user set in Settings is used. */
	readonly speechModel?: string;
	/** The provider of `speechModel` (saved with it, so the request goes to the right provider). */
	readonly speechProvider?: string;
	/** The account (credential id) `speechModel` belongs to; unset: the service picks one that fits. */
	readonly speechCredentialId?: string;
	/** The voice Read aloud speaks with; unset: the default voice of the speech model. */
	readonly voice?: string;
	/** The ticket type Make ticket creates; unset: {@link READER_DEFAULT_MAKE_TICKET_TYPE}. */
	readonly makeTicketType?: string;
}

/** DEMOW-0159: the ticket type "Make ticket" creates when the card did not pick one. */
export const READER_DEFAULT_MAKE_TICKET_TYPE = 'task';

/** The Reader keys of a card's structure field (`entityPersistence` `ICustomField`), as {@link readerCardSettings} reads them. */
export interface IReaderCardSettingsField {
	readonly readerSpeechModel?: string;
	readonly readerSpeechProvider?: string;
	readonly readerSpeechCredentialId?: string;
	readonly readerVoice?: string;
	readonly readerMakeTicketType?: string;
}

/**
 * DEMOW-0159: the settings of a card structure field. Blank values stay out of the result (an empty setting is
 * the same as no setting: the default applies); a field without any of them (a card made before the settings
 * existed) gives the empty settings back.
 */
export function readerCardSettings(field: IReaderCardSettingsField | undefined | null): IReaderCardSettings {
	if (!field) {
		return {};
	}
	const text = (value: string | undefined): string | undefined =>
		typeof value === 'string' && value.trim() ? value.trim() : undefined;
	const settings: { -readonly [K in keyof IReaderCardSettings]: IReaderCardSettings[K] } = {};
	const model = text(field.readerSpeechModel);
	const provider = text(field.readerSpeechProvider);
	const credentialId = text(field.readerSpeechCredentialId);
	const voice = text(field.readerVoice);
	const makeTicketType = text(field.readerMakeTicketType);
	if (model) { settings.speechModel = model; }
	if (provider) { settings.speechProvider = provider; }
	if (credentialId) { settings.speechCredentialId = credentialId; }
	if (voice) { settings.voice = voice; }
	if (makeTicketType) { settings.makeTicketType = makeTicketType; }
	return settings;
}

/**
 * DEMOW-0159 (fix 3): the voice a card's Voice "Default" option names, which is the voice a reading actually uses
 * when the card did not pick one: the voice the Settings Speech Model carries itself (for example qwen3-tts-flash
 * with Cherry), else the first voice of the provider - the one a speech request sends for a model without a voice of
 * its own. Never undefined when `providerVoices` has one, so the label is never empty.
 */
export function readerDefaultVoice(cardModel: string | undefined, speechVoice: string | undefined, providerVoices: readonly string[]): string | undefined {
	return ((cardModel ?? '').trim() ? undefined : speechVoice) || providerVoices[0];
}

/**
 * DEMOW-0159 (fix 4): the voice a card keeps when its Speech Model changes: a voice the new model has (matched
 * without case) stays, in its spelling; a voice the new model does not have goes back to Default (undefined), so a
 * reading never asks for a voice the model does not speak and no "voice (not available)" is left.
 */
export function readerVoiceForModel(voice: string | undefined, providerVoices: readonly string[]): string | undefined {
	const v = (voice ?? '').trim();
	return v ? providerVoices.find(x => x.toLowerCase() === v.toLowerCase()) : undefined;
}

/** Folder (inside the ticket's `attachments/`) where the Reader puts reading aloud audio. */
export const READER_AUDIO_FOLDER = 'reader-audio';

/** Folder prefix used for the audio path written into a Note child ticket. */
export const READER_AUDIO_PREFIX = `attachments/${READER_AUDIO_FOLDER}/`;

/** Longest selection taken into an "Ask AI" prompt before it is cut. */
export const READER_MAX_QUOTE = 2000;

/** Longest selection turned into a ticket / note title. */
export const READER_MAX_TITLE = 60;

/**
 * The Reader kind of a file name. Unknown names still open as text: a document the Reader cannot
 * classify is better shown as raw text than refused.
 */
export function readerKindForFileName(fileName: string | undefined | null): ReaderKind {
	const name = (fileName ?? '').toLowerCase();
	const dot = name.lastIndexOf('.');
	const ext = dot >= 0 ? name.slice(dot + 1) : '';
	switch (ext) {
		case 'pdf': return 'pdf';
		case 'md': case 'markdown': return 'markdown';
		case 'txt': return 'text';
		default: return 'unknown';
	}
}

/** One line that says where a selection came from, for example `(Source: chapter1.pdf, page 3)`. */
export function readerSourceLabel(fileName: string | undefined | null, page?: number): string {
	const name = (fileName ?? '').trim();
	if (!name) {
		return '';
	}
	const pageNumber = typeof page === 'number' && page > 0 ? Math.floor(page) : 0;
	return pageNumber > 0 ? `(Source: ${name}, page ${pageNumber})` : `(Source: ${name})`;
}

/**
 * The text put into the chat by "Ask AI": the selection as a Markdown quote, then the source line,
 * then an empty line for the user's own question. Nothing is sent automatically: the user decides
 * what to ask about the quote.
 */
export function buildAskAiPrompt(selectedText: string, fileName?: string, page?: number): string {
	const quote = quoteSelection(selectedText);
	const source = readerSourceLabel(fileName, page);
	const parts: string[] = [];
	if (quote) {
		parts.push(quote);
	}
	if (source) {
		parts.push(source);
	}
	parts.push('');
	return parts.join('\n');
}

/** A selection as a Markdown quote, cut to {@link READER_MAX_QUOTE} characters with an ellipsis. */
export function quoteSelection(selectedText: string): string {
	const text = (selectedText ?? '').replace(/\r\n/g, '\n').trim();
	if (!text) {
		return '';
	}
	const cut = text.length > READER_MAX_QUOTE ? `${text.slice(0, READER_MAX_QUOTE)}...` : text;
	return cut.split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
}

/**
 * Title of the Note child ticket (or of a ticket made from a selection): the first line of the
 * selection, cut to {@link READER_MAX_TITLE} characters, with an ellipsis when it was cut.
 */
export function makeNoteTitle(selectedText: string): string {
	const text = (selectedText ?? '').replace(/\s+/g, ' ').trim();
	if (!text) {
		return 'Untitled note';
	}
	if (text.length <= READER_MAX_TITLE) {
		return text;
	}
	return `${text.slice(0, READER_MAX_TITLE - 1).trimEnd()}…`;
}

/**
 * Name of a reading aloud audio file: `<yyyyMMdd-HHmmss>-<slug>.wav`. The slug keeps the file name
 * readable and free of characters that break a path.
 */
export function readerAudioFileName(selectedText: string, now = Date.now()): string {
	return `${readerTimestamp(now)}-${audioSlug(selectedText)}.wav`;
}

/** Path of a reading aloud audio file relative to the ticket folder. */
export function readerAudioRelativePath(fileName: string): string {
	const name = (fileName ?? '').replace(/^[/\\]+/, '').split(/[\\/]/).pop() ?? '';
	return `${READER_AUDIO_PREFIX}${name}`;
}

/** `20260114-093005` of a timestamp (local time). */
export function readerTimestamp(now = Date.now()): string {
	const date = new Date(now);
	const pad = (value: number) => `${value}`.padStart(2, '0');
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** First words of a selection as a file-name safe slug (at most 40 characters). */
export function audioSlug(selectedText: string): string {
	const words = (selectedText ?? '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
	if (!words) {
		return 'audio';
	}
	return words.length <= 40 ? words : `${words.slice(0, 40).replace(/-+$/, '')}`;
}

/**
 * A Reader card value as stored in a ticket: it is kept as JSON text, so a hand-written or
 * half-written value must not break the card. Anything that is not a plain object gives the
 * empty value back.
 */
export function parseReaderCardValue(raw: unknown): IReaderCardValue {
	if (!raw) {
		return {};
	}
	let parsed: unknown = raw;
	if (typeof raw === 'string') {
		const text = raw.trim();
		if (!text) {
			return {};
		}
		try {
			parsed = JSON.parse(text);
		} catch {
			return {};
		}
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return {};
	}
	const source = parsed as Record<string, unknown>;
	// DEMOW-0147: the clip that shall start by itself when the card is drawn anew (stored with the value by a
	// Read aloud press; a card that only opens has no such key and autoplays nothing). The key is left out of the
	// value when there is none, so a round-trip of a value without it stays deep-equal.
	const autoplayClip = parseReaderClip(source['autoplayClip']);
	// DEMOW-0159 card 7: the share of the left column the user dragged the sash to (a card without one has none saved
	// and the card uses the default; the key stays out of the result so a round-trip of such a value stays deep-equal)
	const splitFraction = readerSplitOf(source['splitFraction']);
	const notesFraction = readerSplitOf(source['notesFraction']);
	// DEMOW-0159 card 8: the websites of this card and the one the left column shows now. A website without an address
	// is left out (it could never be opened); a websiteUrl that is not one of them is kept only when it is an http or
	// https address, so a hand-written value never breaks the card.
	const websites = parseReaderWebsites(source['websites']);
	const websiteUrl = readerWebsiteAddressOf(typeof source['websiteUrl'] === 'string' ? source['websiteUrl'] : undefined).url;
	const value: IReaderCardValue = {
		filePath: typeof source['filePath'] === 'string' ? source['filePath'] : undefined,
		fileName: typeof source['fileName'] === 'string' ? source['fileName'] : undefined,
		kind: readerKindOf(source['kind']),
		page: positiveInteger(source['page']),
		zoom: positiveInteger(source['zoom']),
		audioClips: parseAudioClips(source['audioClips']),
		...(autoplayClip ? { autoplayClip } : {}),
		...(splitFraction === undefined ? {} : { splitFraction }),
		...(notesFraction === undefined ? {} : { notesFraction }),
		...(websites ? { websites } : {}),
		...(websiteUrl ? { websiteUrl } : {}),
	};
	return value;
}

/**
 * DEMOW-0159 card 8: the websites a card value holds: only entries with an http or https address, oldest first, each
 * with its title when it has one. `undefined` when there are none, so a value without a website round-trips deep-equal.
 */
function parseReaderWebsites(raw: unknown): readonly IReaderWebsiteEntry[] | undefined {
	if (!Array.isArray(raw)) {
		return undefined;
	}
	const out: IReaderWebsiteEntry[] = [];
	for (const item of raw) {
		if (typeof item !== 'object' || item === null || Array.isArray(item)) {
			continue;
		}
		const entry = item as Record<string, unknown>;
		const url = readerWebsiteAddressOf(typeof entry['url'] === 'string' ? entry['url'] : undefined).url;
		if (!url) {
			continue; // no usable address: not a website the card could have opened
		}
		const title = typeof entry['title'] === 'string' ? entry['title'].trim() : '';
		out.push(title ? { url, title } : { url });
	}
	return out.length ? out : undefined;
}

/** The card value as it is written back to the ticket: JSON text without the empty keys. */
export function stringifyReaderCardValue(value: IReaderCardValue | undefined): string {
	const source = value ?? {};
	const result: Record<string, unknown> = {};
	if (source.filePath) {
		result['filePath'] = source.filePath;
	}
	if (source.fileName) {
		result['fileName'] = source.fileName;
	}
	if (source.kind && source.kind !== 'unknown') {
		result['kind'] = source.kind;
	}
	if (source.page && source.page > 0) {
		result['page'] = source.page;
	}
	if (source.zoom && source.zoom > 0) {
		result['zoom'] = source.zoom;
	}
	// DEMOW-0159 card 7: the share of the left column of this card, so the split the user dragged to is kept with the
	// value (a card without one writes no such key, as before)
	if (readerSplitOf(source.splitFraction) !== undefined) {
		result['splitFraction'] = source.splitFraction;
	}
	if (readerSplitOf(source.notesFraction) !== undefined) {
		result['notesFraction'] = source.notesFraction;
	}
	// DEMOW-0159 card 8: the websites of this card and the one shown now, so a re-open of the ticket goes back to the
	// same website (a card without any writes no such key, as before)
	const sites = (source.websites ?? []).filter(site => readerWebsiteAddressOf(site?.url)?.url);
	if (sites.length) {
		result['websites'] = sites.map(site => {
			const url = readerWebsiteAddressOf(site.url).url ?? site.url;
			const title = (site.title ?? '').trim();
			return title ? { url, title } : { url };
		});
	}
	const shown = readerWebsiteAddressOf(source.websiteUrl)?.url;
	if (shown) {
		result['websiteUrl'] = shown;
	}
	if (source.audioClips?.length) {
		result['audioClips'] = source.audioClips.map(clip => ({
			fileName: clip.fileName,
			text: clip.text,
			...(clip.source ? { source: clip.source } : {}),
			...(typeof clip.createdAt === 'number' ? { createdAt: clip.createdAt } : {}),
			// a clip without a file is a browser-voice reading aloud; keep the flag so the card
			// still speaks it with the Web Speech API after a re-open (DEMOW-0131)
			...(clip.browserVoice ? { browserVoice: true } : {}),
			// why the browser voice was used instead of a speech model (DEMOW-0137), so a re-opened clip can explain it
			...(clip.fallbackReason ? { fallbackReason: clip.fallbackReason } : {}),
			// the page of the document the selection came from, so a re-opened card shows where it was read from
			...(typeof clip.page === 'number' && clip.page > 0 ? { page: Math.floor(clip.page) } : {}),
			// the Note child ticket of the clip, so a re-opened card can still open the note it made
			...(clip.noteTicket ? { noteTicket: clip.noteTicket } : {}),
		}));
	}
	// DEMOW-0147: the clip that shall start by itself when the card is drawn anew is stored with the value (a save
	// can make the ticket page draw itself anew; the in-memory intent of the old card is lost then)
	if (source.autoplayClip?.fileName) {
		const clip = source.autoplayClip;
		result['autoplayClip'] = {
			fileName: clip.fileName,
			text: clip.text,
			...(clip.source ? { source: clip.source } : {}),
			...(typeof clip.createdAt === 'number' ? { createdAt: clip.createdAt } : {}),
			...(typeof clip.page === 'number' && clip.page > 0 ? { page: Math.floor(clip.page) } : {}),
		};
	}
	return JSON.stringify(result);
}

function readerKindOf(raw: unknown): ReaderKind | undefined {
	return raw === 'pdf' || raw === 'markdown' || raw === 'text' ? raw : undefined;
}

function positiveInteger(raw: unknown): number | undefined {
	return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
}

function parseAudioClips(raw: unknown): readonly IReaderAudioClip[] | undefined {
	if (!Array.isArray(raw)) {
		return undefined;
	}
	const clips = raw
		.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
		.map(item => ({
			fileName: typeof item['fileName'] === 'string' ? item['fileName'] : '',
			text: typeof item['text'] === 'string' ? item['text'] : '',
			// the same conditional style as stringifyReaderCardValue: a key that is not in the input
			// stays out of the parsed clip, so a deepStrictEqual round-trip comparison is not tripped
			// by `source: undefined`, `createdAt: undefined` or `page: undefined`
			...(typeof item['source'] === 'string' && item['source'] ? { source: item['source'] } : {}),
			...(positiveInteger(item['createdAt']) !== undefined ? { createdAt: positiveInteger(item['createdAt']) } : {}),
			// the page the selection came from, read back so the row can say where it was read from
			...(positiveInteger(item['page']) !== undefined ? { page: positiveInteger(item['page']) } : {}),
			// only a real browser-voice clip carries the flag; a normal clip has no key at all, so a
			// deepStrictEqual round-trip comparison is not tripped by `browserVoice: undefined`
			...(item['browserVoice'] === true ? { browserVoice: true } : {}),
			// why the browser voice was used instead of a speech model (DEMOW-0137), read back so a re-opened
			// clip can still explain it in its status line
			...(typeof item['fallbackReason'] === 'string' && item['fallbackReason'] ? { fallbackReason: item['fallbackReason'] } : {}),
			// the Note child ticket of the clip, read back so a re-opened card can still open the note it made
			...(typeof item['noteTicket'] === 'string' && item['noteTicket'] ? { noteTicket: item['noteTicket'] } : {}),
		}))
		.filter(clip => !!clip.fileName || !!clip.text); // a browser-voice clip has no file but keeps its text
	return clips.length ? clips : undefined;
}

/** DEMOW-0147: one stored clip (the autoplay clip of a card value); undefined when it is not a usable clip with a file. */
function parseReaderClip(raw: unknown): IReaderAudioClip | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
		return undefined;
	}
	const item = raw as Record<string, unknown>;
	const fileName = typeof item['fileName'] === 'string' ? item['fileName'] : '';
	const text = typeof item['text'] === 'string' ? item['text'] : '';
	if (!fileName || !text) {
		return undefined; // the autoplay clip is a real reading with an audio file and its text
	}
	return {
		fileName,
		text,
		...(typeof item['source'] === 'string' && item['source'] ? { source: item['source'] } : {}),
		...(positiveInteger(item['createdAt']) !== undefined ? { createdAt: positiveInteger(item['createdAt']) } : {}),
		...(positiveInteger(item['page']) !== undefined ? { page: positiveInteger(item['page']) } : {}),
	};
}
