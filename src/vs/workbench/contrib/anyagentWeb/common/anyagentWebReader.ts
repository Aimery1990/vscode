/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-335 (ANYAG-1332): a ticket's Reader card for AnyAgent Web, to be read on the phone. It uses the channel of CI-332
 * (anyagentWebMedia.ts): `media.info` says what the card shows now, with its notes and readings, and `media.piece` hands
 * out the document (`full`) or the sound of one reading (`reading-<id>`). The website only names the card: which file is
 * sent is worked out here, from the card and the ticket's attachments folder, like the card itself does. Nothing of the
 * card is changed from the web. Pure module: no I/O.
 */

import { IReaderAudioClip, IReaderCardValue, parseReaderCardValue, readerKindForFileName, ReaderKind } from '../../reader/common/reader.js';
import { IReaderNoteEntry, noteBodySections, noteCardText, readChatNote, splitMyNotesSection } from '../../reader/common/readerNotes.js';
import { webMediaVersion } from './anyagentWebMedia.js';

const READER_TYPE = 'reader';
/** All notes of one answer together: an answer of more than 5 MB would not get through. */
const NOTES_TEXT_MAX = 1_000_000;

export const isReaderCard = (field: Readonly<Record<string, unknown>>): boolean => String(field.type || '').toLowerCase() === READER_TYPE;

/** The card's value: the ticket's, else the settings of the card (like the ticket page does). */
export function readerValueOf(field: Readonly<Record<string, unknown>>, stored: string | undefined): IReaderCardValue {
	const raw = (stored ?? '').trim();
	return parseReaderCardValue(raw && raw !== 'None' ? raw : {
		filePath: field.readerFilePath, fileName: field.readerFileName, kind: field.readerKind, page: field.readerPage, zoom: field.readerZoom, audioClips: field.readerAudioClips
	});
}

/** What the card shows now, from the names of the files in the attachments folder (ReaderWidget.fillFileSelect). */
export function readerShown(value: IReaderCardValue, attachments: readonly string[]): { readonly website: { readonly url: string; readonly title?: string } } | { readonly file: string; readonly doc: ReaderKind } | undefined {
	const website = value.websites?.find(s => s.url === value.websiteUrl);
	if (website) {
		return { website };
	}
	const files = attachments.filter(n => readerKindForFileName(n) !== 'unknown').sort((a, b) => a.localeCompare(b));
	const file = files.find(n => n === value.fileName) ?? files[0];
	return file === undefined ? undefined : { file, doc: readerKindForFileName(file) };
}

export const READER_MIMES: Readonly<Record<ReaderKind, string>> = { pdf: 'application/pdf', markdown: 'text/markdown', text: 'text/plain', unknown: 'application/octet-stream' };

/** The name a reading has on the web; it is looked up among the card's readings, never turned into a path. */
export const readingId = (clip: IReaderAudioClip): string => webMediaVersion(clip.fileName, 0, clip.createdAt ?? 0);

export const readingWithId = (value: IReaderCardValue, id: string): IReaderAudioClip | undefined => value.audioClips?.find(c => !!c.fileName && readingId(c) === id);

/** One card of the Notes column: a note, or a reading with the words it speaks. */
export interface IWebReaderNote {
	readonly id: string;
	readonly title?: string;
	readonly text: string;
	/** the text is Markdown (a note made of chat messages) */
	readonly markdown?: boolean;
	/** a reading: the variant its sound is asked with */
	readonly sound?: string;
	/** the bytes of that sound, when it can be downloaded */
	readonly soundSize?: number;
	/** a reading without a sound: why */
	readonly problem?: string;
	readonly answer?: string;
	readonly mine?: string;
	readonly source?: string;
	readonly page?: number;
}

/** The Notes column as the card draws it: notes and readings, earliest first; the note of a reading is part of it. */
export function readerNotesForWeb(notes: readonly { readonly entry: IReaderNoteEntry; readonly body: string }[], clips: readonly IReaderAudioClip[], mask: (text: string) => string): IWebReaderNote[] {
	const noteOf = (clip: IReaderAudioClip) => clip.noteTicket ? notes.find(n => n.entry.id === clip.noteTicket || n.entry.uri.toString() === clip.noteTicket) : undefined;
	const ofClips = new Set(clips.map(noteOf));
	const from = (source: string | undefined, page: number | undefined) => ({ ...(source ? { source: mask(source) } : {}), ...(page ? { page } : {}) });
	const all: { readonly at: number; readonly note: IWebReaderNote }[] = [];
	for (const n of notes) {
		if (ofClips.has(n)) {
			continue;
		}
		const chat = n.entry.fromChat ? readChatNote(n.body) : undefined;
		const { main, myNotes } = splitMyNotesSection(n.body || n.entry.excerpt);
		const mine = !chat && myNotes ? noteCardText(myNotes) : '';
		all.push({
			at: n.entry.createdAt ?? 0,
			note: {
				id: n.entry.id, title: mask(n.entry.title), text: mask(chat ? chat.text : noteCardText(main) || n.entry.excerpt), ...(chat ? { markdown: true } : {}),
				...(mine ? { mine: mask(mine) } : {}), ...from(n.entry.source, n.entry.page)
			}
		});
	}
	for (const clip of clips) {
		const { answer, myNotes } = noteBodySections(noteOf(clip)?.body ?? '');
		const id = readingId(clip);
		all.push({
			at: clip.createdAt ?? 0,
			note: {
				id, text: mask(clip.text), ...(clip.fileName ? { sound: `reading-${id}` } : { problem: mask(clip.fallbackReason ?? 'This reading has no sound.') }),
				...(answer ? { answer: mask(answer) } : {}), ...(myNotes ? { mine: mask(myNotes) } : {}), ...from(clip.source, clip.page)
			}
		});
	}
	let room = NOTES_TEXT_MAX;
	return all.sort((a, b) => a.at - b.at).map(({ note }) => {
		const length = note.text.length + (note.answer?.length ?? 0) + (note.mine?.length ?? 0);
		if (length > room) {
			const { answer: _answer, mine: _mine, markdown: _markdown, ...rest } = note;
			return { ...rest, text: 'There is too much text in the notes of this ticket for the phone. Read this one on the computer.' };
		}
		room -= length;
		return note;
	});
}
