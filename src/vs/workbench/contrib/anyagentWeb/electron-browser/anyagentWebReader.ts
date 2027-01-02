/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** CI-335 (ANYAG-1332): finds the document, the notes and the readings of a Reader card for the web (rules: anyagentWebReader.ts). It only reads. */

import { joinPath } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { READER_AUDIO_FOLDER } from '../../reader/common/reader.js';
import { readNoteBodyText, readNoteChildren } from '../../reader/common/readerNotes.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { looksLikeAudio, webAudioFileRefusal } from '../common/anyagentWebAudio.js';
import { webMediaFileError, webMediaVersion } from '../common/anyagentWebMedia.js';
import { IWebReaderNote, READER_MIMES, readerNotesForWeb, readerShown, readerValueOf, readingWithId } from '../common/anyagentWebReader.js';

export interface IWebFile { readonly uri: URI; readonly name: string; readonly mime: string; readonly size: number; readonly version: string; readonly kind?: 'audio' | 'video' }

interface IReaderCardOfWeb { readonly folder: URI; readonly field: Record<string, unknown>; readonly stored: string | undefined }

export async function readerInfo(fileService: IFileService, c: IReaderCardOfWeb): Promise<unknown> {
	const value = readerValueOf(c.field, c.stored);
	const entries = await readNoteChildren(c.folder, fileService);
	const notes = await withSoundSizes(fileService, c, readerNotesForWeb(await Promise.all(entries.map(async entry => ({ entry, body: await readNoteBodyText(entry, fileService) }))), value.audioClips ?? [], maskSecretsInTextForWeb));
	const of = { label: String(c.field.label || c.field.id || 'Reader'), kind: 'reader', notes };
	const shown = readerShown(value, await attachmentNames(fileService, c.folder));
	if (!shown) {
		return { ...of, doc: 'none' };
	}
	if (hasKey(shown, { website: true })) {
		return { ...of, doc: 'website', ...shown.website };
	}
	try {
		const { name, mime, size, version } = await readerDocument(fileService, c);
		return { ...of, doc: shown.doc, name, mime, size, version, ...(value.page && name === value.fileName ? { page: value.page } : {}) };
	} catch (err) {
		return { ...of, doc: 'none', problem: err instanceof Error ? err.message : String(err) }; // the notes are still there
	}
}

/** The size of each sound the phone can download; a sound that is not sent has none (playing it says why). */
function withSoundSizes(fileService: IFileService, c: IReaderCardOfWeb, notes: readonly IWebReaderNote[]): Promise<IWebReaderNote[]> {
	return Promise.all(notes.map(async note => {
		const soundSize = note.sound ? await readerFile(fileService, c, note.sound).then(f => f.size, () => undefined) : undefined;
		return soundSize ? { ...note, soundSize } : note;
	}));
}

/** The document the card shows now, or the sound of one of its readings. */
export function readerFile(fileService: IFileService, c: IReaderCardOfWeb, variant: string): Promise<IWebFile> {
	return variant === 'full' ? readerDocument(fileService, c) : readingSound(fileService, c, variant.replace('reading-', ''));
}

async function attachmentNames(fileService: IFileService, folder: URI): Promise<string[]> {
	const attachments = joinPath(folder, 'attachments');
	return await fileService.exists(attachments) ? ((await fileService.resolve(attachments)).children ?? []).filter(f => !f.isDirectory).map(f => f.name) : [];
}

async function readerDocument(fileService: IFileService, c: IReaderCardOfWeb): Promise<IWebFile> {
	const shown = readerShown(readerValueOf(c.field, c.stored), await attachmentNames(fileService, c.folder));
	if (!shown || hasKey(shown, { website: true })) {
		throw new Error('This Reader card does not show a file now. Refresh the page.');
	}
	const { file: name, doc } = shown;
	const attachments = joinPath(c.folder, 'attachments');
	const uri = joinPath(attachments, name);
	const [folderStat, stat] = await Promise.all([fileService.stat(attachments), fileService.stat(uri)]);
	const refused = webMediaFileError(name, { isFile: stat.isFile, isLink: stat.isSymbolicLink || folderStat.isSymbolicLink, size: stat.size ?? 0 });
	if (refused) {
		throw new Error(refused);
	}
	return { uri, name, mime: READER_MIMES[doc], size: stat.size!, version: webMediaVersion(uri.toString(), stat.size!, stat.mtime ?? 0) };
}

async function readingSound(fileService: IFileService, c: IReaderCardOfWeb, id: string): Promise<IWebFile> {
	const clip = readingWithId(readerValueOf(c.field, c.stored), id);
	if (!clip) {
		throw new Error('This reading is not on the card any more. Refresh the page.');
	}
	const name = clip.fileName;
	if (/[\\/]/.test(name)) {
		throw new Error(`"${name}" is not in the folder of the readings, so it is not sent to the web.`);
	}
	const attachments = joinPath(c.folder, 'attachments');
	const folder = joinPath(attachments, READER_AUDIO_FOLDER);
	const uri = joinPath(folder, name);
	let stats;
	try {
		stats = await Promise.all([attachments, folder, uri].map(u => fileService.stat(u)));
	} catch {
		throw new Error(`The sound file "${name}" was not found on the computer. Read it aloud again on the computer.`);
	}
	const [attachmentsStat, folderStat, stat] = stats;
	const refused = webAudioFileRefusal(name, { folderIsLink: attachmentsStat.isSymbolicLink || folderStat.isSymbolicLink, folderIsDirectory: folderStat.isDirectory, isLink: stat.isSymbolicLink, isFile: stat.isFile, size: stat.size });
	if (refused || !looksLikeAudio((await fileService.readFile(uri, { position: 0, length: 16 })).value.buffer)) {
		throw new Error(refused ?? `"${name}" is not a sound file, so it is not sent to the web.`);
	}
	return { uri, name, mime: 'audio/wav', size: stat.size, version: webMediaVersion(uri.toString(), stat.size, stat.mtime) };
}
