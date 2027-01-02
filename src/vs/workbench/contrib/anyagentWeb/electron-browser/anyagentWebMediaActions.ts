/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-332 (ANYAG-1329): hands the file and the subtitles of an MP3 / MP4 Player card, or the sound and the sentences of an
 * Audio / TTS card, to AnyAgent Web and keeps the dictation answers given there in the ticket (rules: anyagentWebMedia.ts).
 */

import { SequencerByKey, timeout } from '../../../../base/common/async.js';
import { decodeBase64, encodeBase64, encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { noteDictationSavedElsewhere } from '../../voiceModels/common/dictationElsewhere.js';
import { readMediaSubtitleDocument, resolveMediaUri } from '../../voiceModels/browser/mediaSubtitleJob.js';
import { decodeAudioTo16kMono } from '../../voiceModels/browser/subtitleExtractor.js';
import { IDictationAnswer, mergeDictation } from '../../voiceModels/common/dictation.js';
import { parseMediaSubtitlesState } from '../../voiceModels/common/subtitleConfig.js';
import { ISubtitleSegment, readingSentences, timeSentences } from '../../voiceModels/common/subtitles.js';
import { ASR_SAMPLE_RATE, detectSpeechRegions, measureLevels } from '../../voiceModels/common/wavAudio.js';
import { ITicketWorkflowRuntimeService } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { parseTicketMdValues } from '../../workspacesExplorer/common/ticketCustomValues.js';
import { checkWebAudioPath, looksLikeAudio, parseTemplateSound, webAudioFileRefusal } from '../common/anyagentWebAudio.js';
import { checkWebMediaPath, findMediaField, isTtsCard, looksLikeMedia, mediaOfCard, mediaValueOf, readTtsDictation, soundCopyName, subtitlesForWeb, ttsDictationFile, ttsOfCard, ttsSubtitlesForWeb, WEB_MEDIA_PIECE_BYTES, webMediaFileError, WebMediaRequest, WebMediaSubtitles, webMediaVersion, webSubtitlesFile } from '../common/anyagentWebMedia.js';
import { ANYAGENT_WEB_RUN_BY_NAME } from '../common/anyagentWebRequests.js';
import { scheduleValueKey, setTicketMdCustomValue } from '../common/anyagentWebSchedule.js';
import { isReaderCard } from '../common/anyagentWebReader.js';
import { AnyAgentWebActions } from './anyagentWebActions.js';
import { IWebFile, readerFile, readerInfo } from './anyagentWebReader.js';
import { takeSoundOut } from './mediaSoundCopy.js';

/** Sound-only copies are kept on this computer for later downloads; the oldest go first. */
const SOUND_COPIES_MAX_BYTES = 1024 * 1024 * 1024;
/** `media.info` waits this long for the sound-only copy (a call may take 20 s); then it says "making". */
const SOUND_WAIT_MS = 10_000;
/** A card looked up for one piece serves the next pieces for this long. */
const CARD_KEPT_MS = 10_000;
/** `media.info` waits this long for the sentences of an Audio / TTS card (seconds only for a very long sound). */
const SENTENCES_WAIT_MS = 12_000;

interface IMediaFile extends IWebFile { readonly kind: 'audio' | 'video'; readonly rate: number; readonly label: string; readonly subtitles: () => Promise<WebMediaSubtitles> }
interface WebCard { readonly t: Awaited<ReturnType<AnyAgentWebActions['find']>>; readonly field: Record<string, unknown>; readonly ticketMd: URI; readonly content: string; readonly key: string; readonly stored: string | undefined }
interface ISoundCopy { readonly uri: URI; readonly size: number }

export class AnyAgentWebMedia {
	/** version of the video → its sound-only copy, being made or ready (failed ones may be tried again) */
	private readonly sounds = new Map<string, Promise<ISoundCopy>>();
	/** Saving answers, one after another per ticket. */
	private readonly saving = new SequencerByKey<string>();
	/** sound and text of an Audio / TTS card → when its sentences are heard */
	private readonly sentences = new Map<string, Promise<ISubtitleSegment[]>>();
	/** file, size and time → the name of its content */
	private readonly contents = new Map<string, string>();
	private readonly kept = new Map<string, { readonly at: number; readonly file: Promise<IWebFile> }>();

	constructor(
		private readonly actions: AnyAgentWebActions,
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@ITicketWorkflowRuntimeService private readonly runtime: ITicketWorkflowRuntimeService,
		@ILogService private readonly logService: ILogService
	) { }

	async handle(r: WebMediaRequest): Promise<unknown> {
		if (r.action === 'info') {
			const c = await this.card(r);
			if (isReaderCard(c.field)) {
				return readerInfo(this.fileService, { ...c, folder: c.t.folder });
			}
			const f = await this.file(c);
			return { label: f.label, name: f.name, kind: f.kind, mime: f.mime, size: f.size, version: f.version, rate: f.rate, ...(r.sound ? f.kind === 'video' ? { sound: await this.soundInfo(f) } : {} : { subtitles: await f.subtitles() }) };
		}
		if (r.action === 'dictation') {
			return this.saving.queue(`${r.workspaceId}\n${r.ticketId}`, () => this.saveDictation(r));
		}
		const f = await this.keptFile(r);
		if (r.version && r.version !== f.version) {
			throw new Error('The file of this card changed on the computer. Refresh the page.');
		}
		if (r.variant === 'sound' && f.kind === 'video') {
			const copy = await this.sound(f);
			return this.piece(copy.uri, copy.size, r, { name: soundCopyName(f.name), mime: 'audio/mp4', version: f.version }).catch(err => {
				this.sounds.delete(f.version); // the copy may be gone from the disk: the next try makes it again
				throw err;
			});
		}
		return this.piece(f.uri, f.size, r, { name: f.name, mime: f.mime, version: f.version });
	}

	private async card(r: WebMediaRequest): Promise<WebCard> {
		const t = await this.actions.find(r.workspaceId, r.ticketId);
		const ticket = await this.runtime.getTicket(t.workspaceUri, t.folder.toString());
		if (!ticket.success) {
			throw new Error(`Ticket ${t.ticketId} could not be read on the computer. Original error: ${ticket.error || 'unknown'}`);
		}
		const field = findMediaField(ticket.schema?.fields as unknown[] | undefined, r.cardId);
		if (!field) {
			throw new Error(`Ticket ${t.ticketId} does not have this card any more. Refresh the page.`);
		}
		const ticketMd = joinPath(t.folder, '.agents', 'ticket.md');
		const content = await readTicketFileResolved(this.fileService, ticketMd, { form: 'exact' });
		const values = parseTicketMdValues(content).custom;
		const key = scheduleValueKey(field, values);
		return { t, field, ticketMd, content, key, stored: values[key] };
	}

	/** Answers given on the phone: of the same sentence the newer one counts. Nothing else of the card changes. */
	private async saveDictation(r: Extract<WebMediaRequest, { action: 'dictation' }>): Promise<unknown> {
		const c = await this.card(r);
		if (isReaderCard(c.field)) {
			throw new Error('A Reader card has no dictation.');
		}
		if (c.t.node?.removed || c.t.node?.category === 'Removed') {
			throw new Error('This ticket is removed, so the dictation is not saved in it.');
		}
		if (isTtsCard(c.field)) {
			const { version } = await this.ttsFile(c);
			const answers = mergeDictation(await this.ttsAnswers(c, version), r.answers);
			await this.fileService.writeFile(joinPath(c.t.folder, ttsDictationFile(c.key)), VSBuffer.fromString(JSON.stringify({ version: 1, ticket: c.t.ticketId, sound: version, dictation: answers }, undefined, '\t')));
			return { answers };
		}
		const value = mediaValueOf(c.stored);
		const before = parseMediaSubtitlesState(value).dictation ?? {};
		const answers = mergeDictation(before, r.answers);
		if (Object.entries(answers).some(([key, a]) => a !== before[key])) {
			const stored = JSON.stringify({ ...value, dictation: answers });
			await writeTicketFile(this.fileService, c.ticketMd, setTicketMdCustomValue(c.content, c.key, stored), { kind: 'User', name: ANYAGENT_WEB_RUN_BY_NAME });
			noteDictationSavedElsewhere(c.t.folder, c.key, answers, stored);
		}
		return { answers };
	}

	/** The file the card points to now. */
	private async file(c: WebCard): Promise<IMediaFile> {
		if (isTtsCard(c.field)) {
			return this.ttsFile(c);
		}
		const { t, field, stored } = c;
		const card = mediaOfCard(field, stored);
		const type = checkWebMediaPath(card);
		if (hasKey(type, { error: true })) {
			throw new Error(type.error);
		}
		const uri = resolveMediaUri(card.path, t.folder)!;
		let stat;
		try {
			stat = await this.fileService.stat(uri);
		} catch {
			throw new Error(`"${card.name}" was not found on the computer.${/\{[^}]+\}/.test(card.path) ? ' Its path has a {variable}, which is only filled in on the computer.' : ''}`);
		}
		const refused = webMediaFileError(card.name, { isFile: stat.isFile, isLink: stat.isSymbolicLink, size: stat.size ?? 0 });
		if (refused) {
			throw new Error(refused);
		}
		const size = stat.size!;
		if (!looksLikeMedia((await this.fileService.readFile(uri, { position: 0, length: 64 })).value.buffer)) {
			throw new Error(`"${card.name}" is not a sound or video file, so it is not sent to the web.`);
		}
		return {
			uri, name: card.name, kind: type.kind, mime: type.mime, size, version: webMediaVersion(uri.toString(), size, stat.mtime ?? 0), rate: card.rate, label: String(field.label || field.id || 'Player'),
			subtitles: async () => {
				const value = mediaValueOf(stored);
				const doc = await readMediaSubtitleDocument(this.fileService, t.folder, webSubtitlesFile(field, value)).catch(() => undefined);
				return subtitlesForWeb(field, value, doc, { name: card.name, path: uri.fsPath, sizeBytes: size });
			}
		};
	}

	// ---- an Audio / TTS card ----

	private async ttsFile(c: WebCard): Promise<IMediaFile> {
		const card = ttsOfCard(c.field, c.stored);
		const of = (uri: URI, size: number, version: string, type: { readonly name: string; readonly mime: string }): IMediaFile => ({
			uri, size, version, mime: type.mime, kind: 'audio', rate: card.rate, label: card.label, name: `${card.label}.${type.name.split('.').pop()}`,
			subtitles: () => this.ttsSubtitles(c, card.text, uri, version)
		});
		if (card.path) {
			const audio = checkWebAudioPath(card.path);
			if (!audio.ok) {
				throw new Error(audio.error);
			}
			const f = await this.actions.ttsSoundFile(c.t, audio.value);
			const state = `${f.file.toString()}\n${f.size}\n${f.mtime}`;
			let version = this.contents.get(state);
			if (!version) {
				version = await contentVersion((await this.fileService.readFile(f.file)).value);
				this.contents.set(state, version);
			}
			return of(f.file, f.size, version, audio.value);
		}
		const sound = parseTemplateSound(card.template);
		if (!sound) {
			throw new Error('No sound made yet. Make it on the computer.');
		}
		const bytes = decodeBase64(sound.base64);
		const refused = webAudioFileRefusal(sound.name, { folderIsLink: false, folderIsDirectory: true, isLink: false, isFile: true, size: bytes.byteLength });
		if (refused || !looksLikeAudio(bytes.buffer.subarray(0, 16))) {
			throw new Error(refused ?? 'The sound saved in the template is not a sound file, so it is not sent to the web.');
		}
		const version = await contentVersion(bytes);
		const uri = joinPath(this.copies, `${version}.${sound.name.split('.').pop()}`);
		if (!await this.fileService.exists(uri)) {
			await this.keepCopy(uri, bytes);
		}
		return of(uri, bytes.byteLength, version, sound);
	}

	private async ttsAnswers(c: WebCard, sound: string): Promise<Readonly<Record<string, IDictationAnswer>>> {
		const file = joinPath(c.t.folder, ttsDictationFile(c.key));
		return await this.fileService.exists(file) ? readTtsDictation((await this.fileService.readFile(file)).value.toString(), c.t.ticketId, sound) : {};
	}

	private async ttsSubtitles(c: WebCard, text: string, uri: URI, version: string): Promise<WebMediaSubtitles> {
		const sentences = readingSentences(text);
		if (!sentences.length) {
			return { state: 'none', note: 'No single sentences: this card has no text that is exactly what is heard.' };
		}
		const key = `${version}\n${text}`;
		let job = this.sentences.get(key);
		if (!job) {
			job = this.timeSentences(sentences, uri);
			this.sentences.set(key, job);
			job.catch(() => this.sentences.delete(key));
		}
		try {
			const segments = await Promise.race([job, timeout(SENTENCES_WAIT_MS).then(() => undefined)]);
			return segments ? ttsSubtitlesForWeb(segments, await this.ttsAnswers(c, version)) : { state: 'none', note: 'The computer is still looking for the sentences in this long sound. Open the ticket again in a moment.' };
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			this.logService.warn(`[AnyAgentWeb] the sentences of a sound were not found: ${why}`);
			return { state: 'none', note: `The sentences were not found in the sound. Original error: ${why}` };
		}
	}

	private async timeSentences(sentences: readonly string[], uri: URI): Promise<ISubtitleSegment[]> {
		const bytes = (await this.fileService.readFile(uri)).value.buffer;
		const samples = await decodeAudioTo16kMono(new Uint8Array(bytes).buffer);
		const segments = timeSentences(sentences, detectSpeechRegions(samples, ASR_SAMPLE_RATE, { minSilenceSeconds: 0.08, frameSeconds: 0.02 }), measureLevels(samples, ASR_SAMPLE_RATE));
		if (!segments.length) {
			throw new Error('No speech was detected in the sound.');
		}
		return segments;
	}

	private keptFile(r: Extract<WebMediaRequest, { action: 'piece' }>): Promise<IWebFile> {
		const key = [r.workspaceId, r.ticketId, r.cardId, r.variant].join('\n');
		const now = Date.now();
		const known = this.kept.get(key);
		if (known && now - known.at < CARD_KEPT_MS) {
			return known.file;
		}
		for (const [k, v] of this.kept) {
			if (now - v.at >= CARD_KEPT_MS) {
				this.kept.delete(k);
			}
		}
		const file = this.card(r).then(c => isReaderCard(c.field) ? readerFile(this.fileService, { ...c, folder: c.t.folder }, r.variant) : this.file(c));
		this.kept.set(key, { at: now, file });
		file.catch(() => this.kept.delete(key));
		return file;
	}

	private async piece(uri: URI, size: number, { offset, length }: { readonly offset: number; readonly length?: number }, of: { readonly name: string; readonly mime: string; readonly version: string }): Promise<unknown> {
		if (offset >= size) {
			throw new Error(`"${of.name}" has only ${size} bytes.`);
		}
		const bytes = (await this.fileService.readFile(uri, { position: offset, length: Math.min(length ?? WEB_MEDIA_PIECE_BYTES, WEB_MEDIA_PIECE_BYTES, size - offset) })).value;
		if (!bytes.byteLength) {
			throw new Error('The file of this card changed on the computer. Refresh the page.');
		}
		return { ...of, size, offset, length: bytes.byteLength, done: offset + bytes.byteLength >= size, data: encodeBase64(bytes) };
	}

	// ---- the sound of a video ----

	private async soundInfo(f: IWebFile): Promise<{ state: 'ready'; size: number } | { state: 'making' } | { state: 'none'; error: string }> {
		try {
			const copy = await Promise.race([this.sound(f), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), SOUND_WAIT_MS))]);
			return copy ? { state: 'ready', size: copy.size } : { state: 'making' };
		} catch (err) {
			return { state: 'none', error: err instanceof Error ? err.message : String(err) };
		}
	}

	private sound(f: IWebFile): Promise<ISoundCopy> {
		let job = this.sounds.get(f.version);
		if (!job) {
			job = this.makeSound(f);
			this.sounds.set(f.version, job);
			job.catch(err => {
				this.sounds.delete(f.version);
				this.logService.warn(`[AnyAgentWeb] the sound of a video could not be taken out: ${err instanceof Error ? err.message : err}`);
			});
		}
		return job;
	}

	private async makeSound(f: IWebFile): Promise<ISoundCopy> {
		const uri = joinPath(this.copies, `${f.version}.m4a`);
		try {
			const there = await this.fileService.stat(uri);
			if (there.size) {
				return { uri, size: there.size };
			}
		} catch { /* not made yet */ }
		const bytes = await takeSoundOut(f.size, async (position, length) => (await this.fileService.readFile(f.uri, { position, length })).value.buffer);
		await this.keepCopy(uri, VSBuffer.wrap(bytes));
		return { uri, size: bytes.byteLength };
	}

	private get copies(): URI {
		return joinPath(this.environmentService.cacheHome, 'anyagentWebSound');
	}

	private async keepCopy(uri: URI, bytes: VSBuffer): Promise<void> {
		await this.makeRoom(this.copies, bytes.byteLength);
		// written under another name first: a half-written copy is never taken for a whole one
		const part = uri.with({ path: `${uri.path}.part` });
		await this.fileService.writeFile(part, bytes);
		await this.fileService.move(part, uri, true);
	}

	private async makeRoom(folder: URI, size: number): Promise<void> {
		let files;
		try {
			files = (await this.fileService.resolve(folder, { resolveMetadata: true })).children ?? [];
		} catch {
			return; // no copies yet
		}
		let total = size + files.reduce((sum, c) => sum + c.size, 0);
		for (const old of [...files].sort((a, b) => a.mtime - b.mtime)) {
			if (total <= SOUND_COPIES_MAX_BYTES) {
				return;
			}
			total -= old.size;
			this.sounds.delete(old.name.replace(/\.[^.]+$/, ''));
			await this.fileService.del(old.resource).catch(() => { });
		}
	}
}

/** The same sound has the same name, wherever its file is. */
async function contentVersion(bytes: VSBuffer): Promise<string> {
	return encodeHex(VSBuffer.wrap(new Uint8Array(await crypto.subtle.digest('SHA-1', new Uint8Array(bytes.buffer))))).slice(0, 20);
}
