/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { IReaderAudioClip, readerAudioFileName, READER_AUDIO_FOLDER } from '../common/reader.js';

/**
 * UI-178 Reader: "Read aloud". The selected text is synthesized with the user's Default Model voice
 * (`IAgentCredentialService.getDefaultModel()` + `synthesizeSpeech`); the audio is written as a wav
 * file into the ticket's `attachments/reader-audio/` (inside `withTicketAttachmentChange`, so it is
 * logged like any other attachment) and reported back as an {@link IReaderAudioClip} (file + text)
 * so the card can list it and re-open it later.
 */

export interface IReaderTtsOptions {
	readonly ticketFolder: URI;
	readonly credentialService: IAgentCredentialService;
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	/** Called with the saved clip (file name + text) so the card can store it. */
	readonly onClipSaved: (clip: IReaderAudioClip) => void;
}

export class ReaderTts extends Disposable {

	private readonly options: IReaderTtsOptions;

	constructor(options: IReaderTtsOptions) {
		super();
		this.options = options;
	}

	/**
	 * Synthesizes `text` and saves the audio under the ticket's attachments. Resolves to the saved
	 * clip, or undefined when it failed (the user is told, in plain words + the original error).
	 */
	async readAloud(text: string, source?: string): Promise<IReaderAudioClip | undefined> {
		const trimmed = (text ?? '').trim();
		if (!trimmed) {
			this.options.notificationService.info('Select some text first to read it aloud.');
			return undefined;
		}
		const model = this.options.credentialService.getDefaultModel();
		if (!model) {
			this.options.notificationService.info('No default voice is set. Choose a Default Model in Settings > AI LLM Providers first.');
			return undefined;
		}
		try {
			const result = await this.options.credentialService.synthesizeSpeech({
				text: trimmed,
				modelId: model.modelId,
				providerId: model.providerId,
				credentialId: model.credentialId,
				format: 'wav'
			});
			if (!result.success || !result.audioBuffer) {
				this.options.notificationService.error(`Could not generate audio. Original error: ${result.error || 'the speech service returned no audio'}`);
				return undefined;
			}
			const fileName = readerAudioFileName(trimmed);
			const dir = URI.joinPath(this.options.ticketFolder, 'attachments', READER_AUDIO_FOLDER);
			await withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
				if (!(await this.options.fileService.exists(dir))) {
					await this.options.fileService.createFolder(dir);
				}
				await this.options.fileService.writeFile(URI.joinPath(dir, fileName), VSBuffer.wrap(result.audioBuffer!));
			});
			const clip: IReaderAudioClip = { fileName, text: trimmed, source, createdAt: Date.now() };
			this.options.onClipSaved(clip);
			return clip;
		} catch (err) {
			this.options.notificationService.error(`Could not generate audio. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return undefined;
		}
	}
}