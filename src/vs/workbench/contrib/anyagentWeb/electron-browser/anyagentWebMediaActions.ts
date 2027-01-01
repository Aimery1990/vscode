/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** CI-332 (ANYAG-1329): hands the file of an MP3 / MP4 Player card to AnyAgent Web (rules: anyagentWebMedia.ts). */

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { resolveMediaUri } from '../../voiceModels/browser/mediaSubtitleJob.js';
import { ITicketWorkflowRuntimeService } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { readTicketFileResolved } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { parseTicketMdValues } from '../../workspacesExplorer/common/ticketCustomValues.js';
import { checkWebMediaPath, findMediaField, looksLikeMedia, mediaOfCard, soundCopyName, WEB_MEDIA_PIECE_BYTES, webMediaFileError, WebMediaRequest, webMediaVersion } from '../common/anyagentWebMedia.js';
import { scheduleValueKey } from '../common/anyagentWebSchedule.js';
import { AnyAgentWebActions } from './anyagentWebActions.js';
import { takeSoundOut } from './mediaSoundCopy.js';

/** Sound-only copies are kept on this computer for later downloads; the oldest go first. */
const SOUND_COPIES_MAX_BYTES = 1024 * 1024 * 1024;
/** `media.info` waits this long for the sound-only copy (a call may take 20 s); then it says "making". */
const SOUND_WAIT_MS = 10_000;
/** A card looked up for one piece serves the next pieces for this long. */
const CARD_KEPT_MS = 10_000;

interface IMediaFile { readonly uri: URI; readonly name: string; readonly kind: 'audio' | 'video'; readonly mime: string; readonly size: number; readonly version: string; readonly rate: number; readonly label: string }
interface ISoundCopy { readonly uri: URI; readonly size: number }

export class AnyAgentWebMedia {
	/** version of the video → its sound-only copy, being made or ready (failed ones may be tried again) */
	private readonly sounds = new Map<string, Promise<ISoundCopy>>();
	private readonly kept = new Map<string, { readonly at: number; readonly file: Promise<IMediaFile> }>();

	constructor(
		private readonly actions: AnyAgentWebActions,
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@ITicketWorkflowRuntimeService private readonly runtime: ITicketWorkflowRuntimeService,
		@ILogService private readonly logService: ILogService
	) { }

	async handle(r: WebMediaRequest): Promise<unknown> {
		if (r.action === 'info') {
			const f = await this.file(r);
			return { label: f.label, name: f.name, kind: f.kind, mime: f.mime, size: f.size, version: f.version, rate: f.rate, ...(r.sound && f.kind === 'video' ? { sound: await this.soundInfo(f) } : {}) };
		}
		const f = await this.keptFile(r);
		if (r.version && r.version !== f.version) {
			throw new Error('The file of this card changed on the computer. Refresh the page.');
		}
		if (r.variant === 'sound' && f.kind === 'video') {
			const copy = await this.sound(f);
			return this.piece(copy.uri, copy.size, r.offset, { name: soundCopyName(f.name), mime: 'audio/mp4', version: f.version }).catch(err => {
				this.sounds.delete(f.version); // the copy may be gone from the disk: the next try makes it again
				throw err;
			});
		}
		return this.piece(f.uri, f.size, r.offset, { name: f.name, mime: f.mime, version: f.version });
	}

	/** The file the card points to now. */
	private async file(r: WebMediaRequest): Promise<IMediaFile> {
		const t = await this.actions.find(r.workspaceId, r.ticketId);
		const ticket = await this.runtime.getTicket(t.workspaceUri, t.folder.toString());
		if (!ticket.success) {
			throw new Error(`Ticket ${t.ticketId} could not be read on the computer. Original error: ${ticket.error || 'unknown'}`);
		}
		const field = findMediaField(ticket.schema?.fields as unknown[] | undefined, r.cardId);
		if (!field) {
			throw new Error(`Ticket ${t.ticketId} does not have this player card any more. Refresh the page.`);
		}
		const values = parseTicketMdValues(await readTicketFileResolved(this.fileService, joinPath(t.folder, '.agents', 'ticket.md'), { form: 'exact' })).custom;
		const card = mediaOfCard(field, values[scheduleValueKey(field, values)]);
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
		return { uri, name: card.name, kind: type.kind, mime: type.mime, size, version: webMediaVersion(uri.toString(), size, stat.mtime ?? 0), rate: card.rate, label: String(field.label || field.id || 'Player') };
	}

	private keptFile(r: WebMediaRequest): Promise<IMediaFile> {
		const key = [r.workspaceId, r.ticketId, r.cardId].join('\n');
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
		const file = this.file(r);
		this.kept.set(key, { at: now, file });
		file.catch(() => this.kept.delete(key));
		return file;
	}

	private async piece(uri: URI, size: number, offset: number, of: { readonly name: string; readonly mime: string; readonly version: string }): Promise<unknown> {
		if (offset >= size) {
			throw new Error(`"${of.name}" has only ${size} bytes.`);
		}
		const bytes = (await this.fileService.readFile(uri, { position: offset, length: Math.min(WEB_MEDIA_PIECE_BYTES, size - offset) })).value;
		if (!bytes.byteLength) {
			throw new Error('The file of this card changed on the computer. Refresh the page.');
		}
		return { ...of, size, offset, length: bytes.byteLength, done: offset + bytes.byteLength >= size, data: encodeBase64(bytes) };
	}

	// ---- the sound of a video ----

	private async soundInfo(f: IMediaFile): Promise<{ state: 'ready'; size: number } | { state: 'making' } | { state: 'none'; error: string }> {
		try {
			const copy = await Promise.race([this.sound(f), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), SOUND_WAIT_MS))]);
			return copy ? { state: 'ready', size: copy.size } : { state: 'making' };
		} catch (err) {
			return { state: 'none', error: err instanceof Error ? err.message : String(err) };
		}
	}

	private sound(f: IMediaFile): Promise<ISoundCopy> {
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

	private async makeSound(f: IMediaFile): Promise<ISoundCopy> {
		const folder = joinPath(this.environmentService.cacheHome, 'anyagentWebSound');
		const uri = joinPath(folder, `${f.version}.m4a`);
		try {
			const there = await this.fileService.stat(uri);
			if (there.size) {
				return { uri, size: there.size };
			}
		} catch { /* not made yet */ }
		const bytes = await takeSoundOut(f.size, async (position, length) => (await this.fileService.readFile(f.uri, { position, length })).value.buffer);
		await this.makeRoom(folder, bytes.byteLength);
		// written under another name first: a half-written copy is never taken for a whole one
		const part = joinPath(folder, `${f.version}.part`);
		await this.fileService.writeFile(part, VSBuffer.wrap(bytes));
		await this.fileService.move(part, uri, true);
		return { uri, size: bytes.byteLength };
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
