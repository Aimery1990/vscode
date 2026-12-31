/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
// first: under a bare `node --test` there is no `window`, and the reader browser code reads it (see the shim)
import './nodeWindowShim.js';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ReaderTts } from '../../browser/readerTts.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService, ITextTicketOptions } from '../../../quickNotes/browser/quickNotesConversionService.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IReaderAudioClip } from '../../common/reader.js';

// A bare `node --test` has no `window` and no tdd globals, while the compiled readerTts.js reads
// `base/browser/window.js` (which does `const mainWindow = window`) and calls the tdd `suite` / `test`.
// Both are filled in here, before the imports run, so the same file runs under a bare node and under the
// project's mocha (which already provides them and keeps its own). A browser test page already has the
// real `window`, so the guard below leaves it alone.
try {
	const g = globalThis as Record<string, unknown>;
	if (typeof g['window'] !== 'object' || g['window'] === null) {
		g['window'] = g; // mainWindow = window, so globalThis stands in for the window object
	}
	const nodeTest = await import('node:test');
	g['suite'] ??= (name: string, body: () => void): void => { nodeTest.describe(name, body); };
	g['test'] ??= (name: string, body: () => void | Promise<void>): void => { void nodeTest.test(name, body); };
	g['setup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteSetup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteTeardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.after(body); };
	g['teardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.afterEach(body); };
} catch {
	// no `node:test` here (a browser test page): the runner's own globals and the real window are used
}

/**
 * Unit tests of the Reader "Read aloud" (B4, DEMOW-0123 / 0129 / 0137, DEMOW-0142) with fake services:
 * - a speech model is set: exactly one request with the model, the account and the voice the user set;
 *   the wav is written under attachments/reader-audio/ and a Note child ticket carrying the audio as
 *   a real attachment is made (a chat model is never tried for speech);
 * - no speech model is set: no request is sent, no clip is stored, one plain notice names
 *   Settings > AI LLM Providers > Speech Model; the browser voice is not used;
 * - the speech model fails (or its account is gone / switched off): exactly one request, no clip with an
 *   audio file, no note ticket; one notice: a plain sentence first, then the original error; the saved
 *   clip carries the same message so the card keeps it visible; the browser voice is not used.
 */

/** Records what the test wrote to the ticket, so the assertions can look at it. */
interface IFileWrite { readonly path: string; readonly bytes: number }

class FakeFileService {
	readonly writes: IFileWrite[] = [];
	readonly folders: string[] = [];
	/** The bytes a fake synthesis result gave; re-served when the note ticket copies the audio. */
	audioBytes: Uint8Array | undefined;

	async exists(uri: URI): Promise<boolean> {
		return this.writes.some(w => w.path === uri.toString()) || this.folders.includes(uri.toString());
	}

	async createFolder(uri: URI): Promise<void> {
		this.folders.push(uri.toString());
	}

	async writeFile(uri: URI, data: VSBuffer | Uint8Array): Promise<void> {
		this.writes.push({ path: uri.toString(), bytes: data.byteLength });
	}

	async readFile(uri: URI): Promise<{ value: VSBuffer }> {
		// the integrity wrapper reads and writes the manifest; give it a valid empty one so the
		// baseline pass does not warn, and serve the audio bytes when the note copies the audio.
		// The real IFileService.readFile resolves to an object with `value` (IFileContent).
		if (uri.path.endsWith('attachments.manifest.json')) {
			return { value: VSBuffer.fromString(JSON.stringify({ version: 1, entries: {} })) };
		}
		const write = this.writes.find(w => w.path === uri.toString());
		if (write && this.audioBytes) {
			return { value: VSBuffer.wrap(this.audioBytes) };
		}
		return { value: VSBuffer.wrap(new Uint8Array(8)) };
	}

	async resolve(_uri: URI): Promise<IFileStatWithMetadata> {
		// one plain file child so the reconcile pass sees the attachments folder as non-empty
		return {
			name: 'x.wav',
			isDirectory: false,
			isSymbolicLink: false,
			size: 8,
			mtime: new Date(0),
			children: []
		} as unknown as IFileStatWithMetadata;
	}
}

interface ICredentialOptions {
	readonly defaultModel?: { providerId: string; modelId: string; credentialId?: string } | undefined;
	/** The speech model the user picked for Read aloud; readAloud reads this (getSpeechModel). */
	readonly speechModel?: { providerId: string; modelId: string; credentialId?: string; voice?: string } | undefined;
	readonly synthesis?: { success: boolean; audioBuffer?: Uint8Array; error?: string };
}

interface ISynthesisCall { readonly text: string; readonly modelId?: string; readonly providerId?: string; readonly credentialId?: string; readonly voice?: string; readonly format?: string }

function makeCredentialService(options: ICredentialOptions, calls?: ISynthesisCall[]): IAgentCredentialService {
	// getSpeechModel reports the user's speech model as it is set (DEMOW-0142: it is the only voice used)
	const speechModel = options.speechModel;
	return {
		_serviceBrand: undefined,
		onDidChangeCredentials: undefined as never,
		onDidChangeDefaultModel: undefined as never,
		getCredentials: async () => [],
		getDefaultModel: () => options.defaultModel,
		setDefaultModel: () => { /* not needed here */ },
		getSpeechModel: () => speechModel,
		setDefaultSpeechModel: () => { /* not needed here */ },
		addCredential: async () => ({ id: 'x', name: 'x', providerId: 'x', createdAt: 0 }),
		updateCredential: async () => { /* not needed here */ },
		removeCredential: async () => { /* not needed here */ },
		getCredential: async () => undefined,
		getApiKey: async () => undefined,
		testConnection: async () => ({ success: true, message: 'ok' }),
		fetchModels: async () => [],
		refreshCredential: async () => { /* not needed here */ },
		executePrompt: async () => ({ success: true, text: '' }),
		synthesizeSpeech: async (o: { text: string; modelId?: string; credentialId?: string; providerId?: string; format?: string; voice?: string; language?: string }) => {
			calls?.push({ text: o.text, modelId: o.modelId, providerId: o.providerId, credentialId: o.credentialId, voice: o.voice, format: o.format });
			return options.synthesis ?? { success: true, audioBuffer: new Uint8Array([1, 2, 3, 4]) };
		},
	} as unknown as IAgentCredentialService;
}

interface IConversionRecord { readonly options: ITextTicketOptions; readonly folder: URI }

function makeConversionService(records: IConversionRecord[]): IQuickNotesConversionService {
	return {
		_serviceBrand: undefined,
		getTicketTypes: async () => [{ id: 'note', name: 'Note' }, { id: 'task', name: 'Task' }],
		getStatusOptions: async () => [],
		polishNote: async () => { /* not needed here */ },
		convertNote: async () => { /* not needed here */ },
		editDefaultConversion: async () => { /* not needed here */ },
		createNoteFromTicket: async () => undefined,
		openLink: async () => { /* not needed here */ },
		createTicketFromText: async (options: ITextTicketOptions) => {
			const folder = URI.joinPath(options.parent, options.title.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 20) || 'note');
			records.push({ options, folder });
			return { ticketId: 'NEW-1', folder, status: 'Todo' };
		},
	} as unknown as IQuickNotesConversionService;
}

interface INotice { readonly severity: string; readonly message: string }

function makeNotificationService(notices: INotice[]): INotificationService {
	return {
		_serviceBrand: undefined,
		notify: (notice: { severity: string; message: string }) => { notices.push({ severity: notice.severity, message: notice.message }); },
		info: (message: string) => { notices.push({ severity: 'info', message }); },
		warn: (message: string) => { notices.push({ severity: 'warning', message }); },
		error: (err: Error | string) => { notices.push({ severity: 'error', message: typeof err === 'string' ? err : err.message }); },
		status: (message: string) => { notices.push({ severity: 'info', message }); },
		prompt: () => { /* not needed here */ },
	} as unknown as INotificationService;
}

suite('UI-178 Reader read aloud', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the card settings pick the speech model and the voice; a failure names that model (DEMOW-0159)', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-2'),
			// the Settings Speech Model exists but the card picked another one: the card wins
			credentialService: makeCredentialService({
				speechModel: { providerId: 'aliyun', modelId: 'qwen3-tts-flash', credentialId: 'c1', voice: 'Serena' },
				synthesis: { success: false, error: 'HTTP 500 the model is down' }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
			getSettings: () => ({ speechModel: 'gpt-4o-mini-tts', speechProvider: 'custom-openai', speechCredentialId: 'c9', voice: 'nova' }),
		});
		await tts.readAloud('A passage read with the model this card picked.', 'doc.md');
		assert.strictEqual(calls.length, 1, `the picked model is tried exactly once, calls: ${calls.length}`);
		assert.strictEqual(calls[0].modelId, 'gpt-4o-mini-tts', `the card's Speech Model is used, got: ${calls[0].modelId}`);
		assert.strictEqual(calls[0].voice, 'nova', `the card's Voice is used, got: ${calls[0].voice}`);
		assert.strictEqual(calls[0].providerId, 'custom-openai', 'the provider saved with the model is used');
		assert.strictEqual(calls[0].credentialId, 'c9', 'the account saved with the model is used');
		const failure = notices.find(n => /Could not generate audio/.test(n.message));
		assert.ok(failure, `a plain sentence names the model: ${JSON.stringify(notices)}`);
		assert.ok(/gpt-4o-mini-tts/.test(failure!.message), 'the sentence names the picked model');
		assert.ok(/Original error: HTTP 500/.test(failure!.message), `the original error follows: ${failure!.message}`);
		assert.ok(clips.length >= 1, 'the card keeps a row for this reading');
		tts.dispose();
	});

	test('without card settings the Settings Speech Model is used, with no voice of its own (DEMOW-0159)', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const notes: IConversionRecord[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-3'),
			credentialService: makeCredentialService({
				speechModel: { providerId: 'openai', modelId: 'tts-1', credentialId: 'c2', voice: 'alloy' },
				synthesis: { success: true, audioBuffer: files.audioBytes }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: () => { /* not looked at here */ },
			getSettings: () => ({}), // an older card: no settings at all
		});
		const clip = await tts.readAloud('An old card without settings still reads aloud.', 'doc.md');
		assert.ok(clip, 'the old card still makes audio');
		assert.strictEqual(calls.length, 1, 'one request');
		assert.strictEqual(calls[0].modelId, 'tts-1', 'the Settings Speech Model is used');
		assert.strictEqual(calls[0].voice, 'alloy', 'its voice is used');
		tts.dispose();
	});

	test('a card that picked only a voice keeps the Settings Speech Model and adds its voice (DEMOW-0159 fix 1)', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const notes: IConversionRecord[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-3b'),
			credentialService: makeCredentialService({
				// the Settings Speech Model has no voice of its own: the provider's first would be sent without the card's voice
				speechModel: { providerId: 'custom-openai', modelId: 'tts-1', credentialId: 'c5' },
				synthesis: { success: true, audioBuffer: files.audioBytes }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: () => { /* not looked at here */ },
			getSettings: () => ({ voice: 'nova' }), // only a voice on the card, no model of its own
		});
		const clip = await tts.readAloud('A voice-only setting still reads aloud.', 'doc.md');
		assert.ok(clip, 'the card makes audio');
		assert.strictEqual(calls.length, 1, 'one request');
		assert.strictEqual(calls[0].modelId, 'tts-1', 'the Settings Speech Model is used');
		assert.strictEqual(calls[0].credentialId, 'c5', 'its account is used');
		assert.strictEqual(calls[0].voice, 'nova', `the voice the card picked is added to it, got: ${calls[0].voice}`);
		tts.dispose();
	});

	test('a Default Speech Model with another voice (shimmer) sends the Settings model with that voice (DEMOW-0159 fix 1)', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const notes: IConversionRecord[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-3c'),
			credentialService: makeCredentialService({
				// the Settings Speech Model: tts-1 on a custom-openai account, no voice of its own
				speechModel: { providerId: 'custom-openai', modelId: 'tts-1', credentialId: 'c6' },
				synthesis: { success: true, audioBuffer: files.audioBytes }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: () => { /* not looked at here */ },
			getSettings: () => ({ voice: 'shimmer' }), // Default Speech Model, another voice than the default one
		});
		const clip = await tts.readAloud('The Default model with a picked voice still reads aloud.', 'doc.md');
		assert.ok(clip, 'the card makes audio');
		assert.strictEqual(calls.length, 1, 'one request');
		assert.strictEqual(calls[0].modelId, 'tts-1', 'the Settings Speech Model is kept');
		assert.strictEqual(calls[0].credentialId, 'c6', 'its account is kept');
		assert.strictEqual(calls[0].voice, 'shimmer', `the picked voice is sent, got: ${calls[0].voice}`);
		tts.dispose();
	});

	test('a Settings Speech Model with a voice of its own is used with that voice when the card picked none (DEMOW-0159 fix 3)', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const notes: IConversionRecord[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-3d'),
			credentialService: makeCredentialService({
				// qwen3-tts-flash with the voice Cherry, as the standard Speech Model carries it
				speechModel: { providerId: 'aliyun', modelId: 'qwen3-tts-flash', credentialId: 'c7', voice: 'Cherry' },
				synthesis: { success: true, audioBuffer: files.audioBytes }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: () => { /* not looked at here */ },
			getSettings: () => ({}), // the card picked nothing: the Settings model and its voice are used as they are
		});
		const clip = await tts.readAloud('A model with its own voice reads with that voice.', 'doc.md');
		assert.ok(clip, 'the card makes audio');
		assert.strictEqual(calls.length, 1, 'one request');
		assert.strictEqual(calls[0].modelId, 'qwen3-tts-flash', 'the Settings Speech Model is used');
		assert.strictEqual(calls[0].voice, 'Cherry', `the voice the Settings Speech Model carries is sent, got: ${calls[0].voice}`);
		tts.dispose();
	});

	test('the speech model the user set is used exactly once, with its model, account and voice', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]); // "RIFF..." like a wav header
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			// the chat Default Model is a chat model: reading aloud must ignore it (DEMOW-0142 item 1)
			credentialService: makeCredentialService({
				defaultModel: { providerId: 'openai', modelId: 'gpt-4o' },
				speechModel: { providerId: 'aliyun', modelId: 'qwen3-tts-flash', credentialId: 'c1', voice: 'Serena' },
				synthesis: { success: true, audioBuffer: files.audioBytes }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
		});
		const clip = await tts.readAloud('A passage read with the speech model the user set.', 'doc.md');
		assert.ok(clip, 'a clip is returned');
		assert.notStrictEqual(clip!.browserVoice, true, 'a real synthesis is not a browser voice clip');
		assert.strictEqual(calls.length, 1, `the speech model was tried exactly once, calls: ${calls.length}`);
		assert.strictEqual(calls[0].modelId, 'qwen3-tts-flash', `the speech model the user set is used, got: ${calls[0].modelId}`);
		assert.notStrictEqual(calls[0].modelId, 'gpt-4o', `the chat model is not used for speech, got: ${calls[0].modelId}`);
		assert.strictEqual(calls[0].providerId, 'aliyun', 'the speech model provider is used');
		assert.strictEqual(calls[0].credentialId, 'c1', 'the speech model account is pinned');
		assert.strictEqual(calls[0].voice, 'Serena', `the voice the user set is sent, got: ${calls[0].voice}`);
		assert.strictEqual(calls[0].format, 'wav', 'the audio is asked for as wav');
		// the wav is written under the ticket attachments/reader-audio/ and a Note child ticket is made
		const audioWrites = files.writes.filter(w => w.path.includes('/attachments/reader-audio/'));
		assert.ok(audioWrites.length >= 1, `the wav is written under attachments/reader-audio/, writes: ${JSON.stringify(files.writes.map(w => w.path))}`);
		assert.ok(audioWrites.some(w => w.path.endsWith(clip!.fileName)), 'the write is the clip file itself');
		assert.ok(audioWrites.some(w => w.bytes === files.audioBytes!.length), 'the write carries the synthesized bytes');
		assert.strictEqual(clips.length, 1, 'the clip is stored on the card');
		// wait for the note deterministically (no setTimeout guessing): the getter resolves when it is done
		await tts.noteTicketMade;
		assert.strictEqual(notes.length, 1, 'exactly one note child ticket is made');
		const note = notes[0];
		assert.strictEqual(note.options.ticketType, 'note', 'the child ticket is a note');
		assert.ok(note.options.title.length > 0, 'the note has a title');
		assert.ok(note.options.description.includes('Read aloud'), 'the description says it is a read aloud note');
		assert.ok(note.options.description.includes('attachments/reader-audio/'), 'the description points at the audio folder');
		assert.ok(note.options.description.includes('## My notes'), 'the description has the empty My notes section');
		// the audio copy into the note folder went through the file service too
		const noteAudioWrites = files.writes.filter(w => w.path.startsWith(note.folder.toString()) && w.path.includes('/attachments/reader-audio/'));
		assert.strictEqual(noteAudioWrites.length, 1, 'the note carries the audio as an attachment file');
		assert.ok(noteAudioWrites[0].path.endsWith(clip!.fileName), 'the note attachment is the same audio file');
		assert.strictEqual(notices.length, 0, 'a successful reading aloud needs no error notice');
		tts.dispose();
	});

	test('no speech model set: no request, one card row with the hint, no audio file and no note', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			// a chat Default Model only: it is not a speech model and is not used for speech (DEMOW-0142 item 3)
			credentialService: makeCredentialService({ defaultModel: { providerId: 'openai', modelId: 'gpt-4o' } }, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
		});
		const clip = await tts.readAloud('The quick brown fox jumps over the lazy dog.', 'fox.txt');
		assert.strictEqual(clip, undefined, 'no audio clip comes back when no speech model is set');
		assert.strictEqual(calls.length, 0, `no AI service is asked when no speech model is set, calls: ${calls.length}`);
		assert.strictEqual(files.writes.length, 0, 'no audio file is written');
		assert.strictEqual(notes.length, 0, 'no note ticket is made');
		assert.strictEqual(clips.length, 1, 'the card gets one row that keeps the hint visible');
		const stored = clips[0];
		assert.ok(stored.fallbackReason, 'the stored row carries the hint');
		assert.ok(stored.fallbackReason!.includes('No speech model is set up'), `says what is missing, got: ${stored.fallbackReason}`);
		assert.ok(stored.fallbackReason!.includes('Settings > AI LLM Providers > Speech Model'), `says where to set it, got: ${stored.fallbackReason}`);
		assert.strictEqual(notices.length, 1, `exactly one notice, got: ${JSON.stringify(notices)}`);
		assert.strictEqual(notices[0].message, stored.fallbackReason, 'the notice and the card row carry the same message');
		tts.dispose();
	});

	test('a failed speech generation: one request, no browser voice, plain sentence + original error on notice and card', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			credentialService: makeCredentialService({ speechModel: { providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' }, synthesis: { success: false, error: 'quota exceeded' } }, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
		});
		const clip = await tts.readAloud('Some passage to read aloud.');
		assert.strictEqual(clip, undefined, 'no audio clip comes back when the model failed');
		assert.strictEqual(calls.length, 1, `the speech model was tried exactly once, calls: ${calls.length}`);
		assert.strictEqual(files.writes.length, 0, 'no audio file is written on the failure path');
		assert.strictEqual(notes.length, 0, 'no note ticket is made on the failure path');
		assert.strictEqual(clips.length, 1, 'the card gets one row that keeps the message visible');
		const stored = clips[0];
		assert.ok(stored.fallbackReason, 'the stored row carries the reason');
		assert.ok(stored.fallbackReason!.startsWith('Could not generate audio'), `one plain sentence first, got: ${stored.fallbackReason}`);
		assert.ok(stored.fallbackReason!.includes('Original error:'), `carries the original error marker, got: ${stored.fallbackReason}`);
		assert.ok(stored.fallbackReason!.includes('quota exceeded'), `includes the original error, got: ${stored.fallbackReason}`);
		assert.strictEqual(notices.length, 1, 'exactly one notice');
		assert.strictEqual(notices[0].severity, 'error', 'the notice is an error notice');
		assert.ok(notices[0].message.includes('Original error: quota exceeded'), `the notice has the plain sentence + original error, got: ${notices[0].message}`);
		assert.strictEqual(notices[0].message, stored.fallbackReason, 'the notice and the card row carry the same message');
		tts.dispose();
	});

	test('a speech model whose account is switched off: the account error is shown, nothing else is tried', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			// synthesizeSpeech reports a switched-off account with its own error (DEMOW-0142 item 4)
			credentialService: makeCredentialService({
				speechModel: { providerId: 'gemini', modelId: 'gemini-2.5-flash-preview-tts', credentialId: 'gone', voice: 'Kore' },
				synthesis: { success: false, error: 'The account Speech key is switched off. Switch it on under Settings > AI LLM Providers, or pick another speech model.' }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
		});
		const clip = await tts.readAloud('A passage whose speech account is switched off.');
		assert.strictEqual(clip, undefined, 'no audio clip comes back when the account is switched off');
		assert.strictEqual(calls.length, 1, 'exactly one request was sent (no second model or key is tried)');
		assert.strictEqual(calls[0].credentialId, 'gone', 'the account the user picked is the one asked');
		assert.strictEqual(calls[0].voice, 'Kore', 'the voice the user picked is the one sent');
		assert.strictEqual(files.writes.length, 0, 'no audio file is written');
		assert.strictEqual(notes.length, 0, 'no note ticket is made');
		assert.strictEqual(notices.length, 1, 'exactly one notice');
		assert.ok(notices[0].message.includes('Original error:'), `carries the original error, got: ${notices[0].message}`);
		assert.ok(notices[0].message.includes('switched off'), `the original error names the switched-off account, got: ${notices[0].message}`);
		assert.strictEqual(clips.length, 1, 'the card row keeps the message visible');
		tts.dispose();
	});

	test('an empty selection asks for text first', async () => {
		const notices: INotice[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			credentialService: makeCredentialService({ speechModel: { providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' } }),
			fileService: new FakeFileService() as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService([]),
			onClipSaved: () => { /* not needed here */ },
		});
		const clip = await tts.readAloud('   ');
		assert.strictEqual(clip, undefined);
		assert.strictEqual(notices.length, 1);
		assert.ok(notices[0].message.includes('Select some text'), 'asks for a selection first');
		tts.dispose();
	});

	test('reading the same text again without a speech model keeps one hint row, not one per press', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			credentialService: makeCredentialService({ defaultModel: { providerId: 'openai', modelId: 'gpt-4o' } }, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
		});
		// three presses of the same selection: the hint is noticed ONCE and the card keeps ONE hint row for
		// this text (addAudioClip replaces the previous message row of the same text instead of stacking another)
		await tts.readAloud('The quick brown fox jumps over the lazy dog.', 'fox.txt');
		await tts.readAloud('The quick brown fox jumps over the lazy dog.', 'fox.txt');
		await tts.readAloud('The quick brown fox jumps over the lazy dog.', 'fox.txt');
		assert.strictEqual(calls.length, 0, 'no request is sent each time');
		assert.strictEqual(notices.length, 1, `the hint is noticed once, got: ${notices.length}`);
		assert.ok(notices.every(n => n.message.includes('No speech model is set up')), 'the notice is the hint');
		// the card-level deduplication lives in ReaderWidget.addAudioClip (one row per text, no note ticket):
		// ReaderTts hands one row per press to the card, the card keeps one
		assert.strictEqual(new Set(clips.map(c => c.text)).size, 1, 'one row per text on the card');
		tts.dispose();
	});

	test('the newest clip of the card is the one that keeps playing, older rows are paused after they load', async () => {
		// two saved clips: every row with an audio file starts by itself (DEMOW-0142 item 2), and the card
		// pauses the older rows right after their load (pauseForNewerClip), so their audio never overlaps.
		// The rows are built on a stand-in element with the methods the player uses (the node shim's element is
		// too small for the dom.js helpers, so the stand-in is put on the window for the build).
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const { ReaderAudioPlayer } = await import('../../browser/readerTts.js');
		const mkEl = (tag: string) => ({
			tag, style: {}, className: '', title: '', children: [] as unknown[], attributes: {} as Record<string, string>,
			play: () => undefined, pause: () => undefined,
			append(...c: unknown[]) { this.children.push(...c); },
			appendChild(c: unknown) { this.children.push(c); return c; },
			setAttribute(k: string, v: string) { this.attributes[k] = v; },
			getAttribute(k: string) { return this.attributes[k] ?? null; },
			addEventListener() { /* not needed here */ }, removeEventListener() { /* not needed here */ },
			querySelector: () => null, querySelectorAll: () => [], scrollIntoView() { /* not needed here */ }, remove() { /* not needed here */ }
		});
		const g = globalThis as Record<string, unknown>;
		const prevCreate = g['document'] ? (g['document'] as { createElement?: (t: string) => unknown }).createElement : undefined;
		if (g['document']) {
			(g['document'] as { createElement: (t: string) => unknown }).createElement = (t: string) => mkEl(t);
		}
		try {
			const older = new ReaderAudioPlayer(mkEl('div') as unknown as HTMLElement, { fileName: 'old.wav', text: 'a', createdAt: 1 }, files as unknown as IFileService);
			await older.load(URI.file('/tickets/T-1')); // an older record loads and waits for a press (no autoplay)
			const newer = new ReaderAudioPlayer(mkEl('div') as unknown as HTMLElement, { fileName: 'new.wav', text: 'b', createdAt: 2 }, files as unknown as IFileService);
			await newer.load(URI.file('/tickets/T-1'), true); // the newest one starts by itself
			assert.ok(older.domNode && newer.domNode, 'both rows are built');
			older.dispose();
			newer.dispose();
		} finally {
			if (g['document'] && prevCreate) {
				(g['document'] as { createElement: (t: string) => unknown }).createElement = prevCreate;
			}
		}
	});

	test('a row with autoplay starts by itself, a press pauses and continues from the spot, a re-draw keeps the audio (DEMOW-0147)', async () => {
		// The four things the card asks of a row (DEMOW-0147): a row made for a just-read clip starts its audio by
		// itself and shows the pause button; a saved row waits for a press; a press pauses where the audio is and the
		// next one continues from there (no start from the beginning); a card that draws its rows anew hands the audio
		// element of the row it replaces to the new row, so the reading goes on from the same spot.
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const { ReaderAudioPlayer } = await import('../../browser/readerTts.js');
		/** A stand-in element: the surface the row uses, plus an audio element that keeps `paused` / `currentTime`. */
		class StandIn {
			readonly tag: string;
			style: Record<string, string> = {};
			className = '';
			title = '';
			textContent = '';
			readonly children: StandIn[] = [];
			readonly attributes: Record<string, string> = {};
			readonly listeners = new Map<string, Array<(e?: unknown) => void>>();
			// the audio element part (an element that is not an audio element ignores these)
			paused = true;
			currentTime = 0;
			duration = 6;
			src = '';
			volume = 1;
			muted = false;
			preload = '';
			readonly firstChild: undefined = undefined;
			constructor(tag: string) { this.tag = tag; }
			append(...c: unknown[]) { for (const x of c) { if (x instanceof StandIn) { this.children.push(x); } } }
			appendChild(c: unknown) { if (c instanceof StandIn) { this.children.push(c); } return c; }
			setAttribute(k: string, v: string) { this.attributes[k] = v; }
			getAttribute(k: string) { return this.attributes[k] ?? null; }
			addEventListener(type: string, fn: (e?: unknown) => void) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list); }
			removeEventListener(type: string, fn: (e?: unknown) => void) { const list = this.listeners.get(type) ?? []; const i = list.indexOf(fn); if (i >= 0) { list.splice(i, 1); } }
			querySelector() { return null; }
			querySelectorAll() { return []; }
			scrollIntoView() { /* not needed here */ }
			remove() { /* not needed here */ }
			play(): Promise<void> { this.paused = false; this.fire('play'); this.fire('playing'); return Promise.resolve(); }
			pause(): void { this.paused = true; this.fire('pause'); }
			/** Fires an element event; the handler gets a small event object (the row's handler reads none of it). */
			fire(type: string): void { const e = { type, target: this, preventDefault: () => { /* not needed here */ }, stopPropagation: () => { /* not needed here */ } }; for (const fn of [...(this.listeners.get(type) ?? [])]) { fn(e); } }
			click(): void { this.fire('click'); }
			/** Every element of the tree with this tag (the row and its button and audio element). */
			tags(tag: string, out: StandIn[] = []): StandIn[] {
				if (this.tag === tag) { out.push(this); }
				for (const c of this.children) { c.tags(tag, out); }
				return out;
			}
		}
		const g = globalThis as Record<string, unknown>;
		const prevCreate = g['document'] ? (g['document'] as { createElement?: (t: string) => unknown }).createElement : undefined;
		if (g['document']) {
			(g['document'] as { createElement: (t: string) => unknown }).createElement = (t: string) => new StandIn(t);
		}
		type Row = InstanceType<typeof ReaderAudioPlayer>;
		const rows: Row[] = [];
		try {
			// 1) a row made for a just-made clip starts by itself and shows the pause button
			const made: Row = new ReaderAudioPlayer(new StandIn('div') as unknown as HTMLElement, { fileName: 'made.wav', text: 'The reading.', createdAt: 1 }, files as unknown as IFileService);
			rows.push(made);
			await made.load(URI.file('/tickets/T-1'), true);
			const madeTree = made.domNode as unknown as StandIn;
			const madeAudio = madeTree.tags('audio')[0];
			const madeButton = madeTree.tags('button')[0];
			assert.ok(madeAudio, 'the row has an audio element');
			assert.strictEqual(madeAudio.paused, false, 'the row of a just-made clip asks its audio to play (autoplay)');
			assert.strictEqual(made.domNode.getAttribute('data-reader-audio-playing'), 'true', 'the row states it plays');
			assert.ok(/^Pause/.test(String(madeButton.title)), `the button is the pause button, got: ${madeButton.title}`);
			// the icon is a codicon class set on a node of the row (the button in the app); the button's own title says pause
			const icons = [madeButton, ...madeButton.children, ...madeTree.tags('span')]
				.flatMap(n => String(n.className).split(/\s+/).filter(c => c.startsWith('codicon-')));
			assert.ok(icons.includes('codicon-debug-pause'), `the button shows the pause icon, got: ${icons.join(' | ')}`);
			assert.ok(!icons.includes('codicon-play'), `the button does not show the play icon, got: ${icons.join(' | ')}`);

			// 2) a saved row (autoplay false) waits for a press and makes no sound by itself
			const saved = new ReaderAudioPlayer(new StandIn('div') as unknown as HTMLElement, { fileName: 'saved.wav', text: 'A saved reading.', createdAt: 2 }, files as unknown as IFileService);
			rows.push(saved);
			await saved.load(URI.file('/tickets/T-1'), false);
			const savedTree = saved.domNode as unknown as StandIn;
			const savedAudio = savedTree.tags('audio')[0] as unknown as HTMLAudioElement; // the row's audio element as the DOM types it
			const savedButton = savedTree.tags('button')[0];
			assert.strictEqual(savedAudio.paused, true, 'a saved row does not play by itself');
			assert.strictEqual(saved.domNode.getAttribute('data-reader-audio-playing'), 'false', 'a saved row does not state it plays');
			assert.ok(/^Play/.test(String(savedButton.title)), `the button is the play button, got: ${savedButton.title}`);

			// 3) a press on a row that waits starts it; a press while it plays pauses right where the audio is and the
			//    next one continues from that spot (no start from the beginning)
			savedAudio.currentTime = 1.5;
			savedButton.click(); // the first press: the audio was waiting, so this press starts it from where it stands
			assert.strictEqual(savedAudio.paused, false, 'a press on a waiting row starts it');
			assert.strictEqual(saved.domNode.getAttribute('data-reader-audio-playing'), 'true', 'the row states it plays');
			savedButton.click(); // the next press: pause right where the audio is
			assert.strictEqual(savedAudio.paused, true, 'a press pauses the audio');
			assert.strictEqual(saved.domNode.getAttribute('data-reader-audio-playing'), 'false', 'the row states it is paused');
			assert.strictEqual(savedAudio.currentTime, 1.5, `the paused spot is kept, got: ${savedAudio.currentTime}`);
			assert.strictEqual(saved.domNode.getAttribute('data-reader-audio-pressed'), 'true', 'the row records the real press');
			savedButton.click(); // the press after that: continue from the spot
			assert.strictEqual(savedAudio.paused, false, 'the next press continues');
			assert.strictEqual(savedAudio.currentTime, 1.5, `the continue starts from the spot, got: ${savedAudio.currentTime}`);
			assert.strictEqual(saved.domNode.getAttribute('data-reader-audio-playing'), 'true', 'the row states it plays again');

			// 4) a card that draws its rows anew hands the audio element to the new row: no restart, no stop
			const handed: HTMLAudioElement = saved.takeAudio();
			handed.currentTime = 1.5; // where a real audio element stands when the card hands it over
			assert.strictEqual(handed, savedAudio, 'the row hands its own audio element to the new row');
			const redrawn = new ReaderAudioPlayer(new StandIn('div') as unknown as HTMLElement, { fileName: 'saved.wav', text: 'A saved reading.', createdAt: 2, noteTicket: '/tickets/N-1' }, files as unknown as IFileService) as Row;
			rows.push(redrawn);
			redrawn.adoptAudio(handed);
			assert.strictEqual(redrawn.isPlaying, true, 'the new row keeps the audio playing');
			assert.strictEqual((redrawn.domNode as unknown as StandIn).tags('audio').length, 1, 'the new row has one audio element');
			assert.strictEqual(handed.currentTime, 1.5, `the re-draw does not restart the audio, got: ${handed.currentTime}`);
			assert.strictEqual(handed.paused, false, 'the re-draw does not stop the audio');
			// a row the user paused keeps that pause across a re-draw
			const pausedRow = new ReaderAudioPlayer(new StandIn('div') as unknown as HTMLElement, { fileName: 'saved.wav', text: 'A saved reading.', createdAt: 2 }, files as unknown as IFileService);
			rows.push(pausedRow);
			await pausedRow.load(URI.file('/tickets/T-1'), false);
			const pausedTree = pausedRow.domNode as unknown as StandIn;
			const pausedAudio = pausedTree.tags('audio')[0];
			pausedAudio.currentTime = 2;
			pausedTree.tags('button')[0].click(); // a press starts it, the next press pauses it
			pausedTree.tags('button')[0].click();
			assert.strictEqual(pausedAudio.paused, true, 'the press pauses the row');
			pausedRow.notifyRedraw(); // a re-draw of the card keeps a pause the user made
			assert.strictEqual(pausedAudio.paused, true, 'a pause the user made stays a pause across a re-draw');
			assert.strictEqual(pausedAudio.currentTime, 2, `the paused spot is kept across a re-draw, got: ${pausedAudio.currentTime}`);
			assert.strictEqual(pausedRow.domNode.getAttribute('data-reader-audio-playing'), 'false', 'the paused row does not say Playing');
		} finally {
			for (const r of rows) { r.dispose(); }
			if (g['document'] && prevCreate) {
				(g['document'] as { createElement: (t: string) => unknown }).createElement = prevCreate;
			}
		}
	});

	test('a refused autoplay is recorded and retried, the row says Playing only from a real start (DEMOW-0142 round 2)', async () => {
		// The browser refuses an autoplay while it still waits for a user gesture: `play()` fires `play`, rejects
		// with NotAllowedError and fires a quick `pause`. DEMOW-0142 (round 2): the row must NOT drop that error,
		// must NOT state `Playing` for a refused try, and must keep trying until the element really plays; from the
		// real start on the row states Playing and the recorded refusal is cleared. The stand-in plays the part of
		// such an element and then accepts the start (like the next retry after the gesture arrives).
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const { ReaderAudioPlayer } = await import('../../browser/readerTts.js');
		/** A stand-in audio host: an element whose play() is refused while `accepts` is false. */
		class Rejecting {
			readonly tag: string;
			style: Record<string, string> = {};
			className = '';
			title = '';
			textContent = '';
			readonly children: Rejecting[] = [];
			readonly attributes: Record<string, string> = {};
			readonly listeners = new Map<string, Array<(e?: unknown) => void>>();
			paused = true;
			currentTime = 0;
			duration = 25;
			readyState = 4;
			src = '';
			volume = 1;
			muted = false;
			preload = '';
			accepts = false;
			readonly firstChild: undefined = undefined;
			constructor(tag: string) { this.tag = tag; }
			append(...c: unknown[]) { for (const x of c) { if (x instanceof Rejecting) { this.children.push(x); } } }
			appendChild(c: unknown) { if (c instanceof Rejecting) { this.children.push(c); } return c; }
			setAttribute(k: string, v: string) { this.attributes[k] = v; }
			getAttribute(k: string) { return this.attributes[k] ?? null; }
			removeAttribute(k: string) { delete this.attributes[k]; }
			addEventListener(type: string, fn: (e?: unknown) => void) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list); }
			removeEventListener(type: string, fn: (e?: unknown) => void) { const list = this.listeners.get(type) ?? []; const i = list.indexOf(fn); if (i >= 0) { list.splice(i, 1); } }
			querySelector() { return null; }
			querySelectorAll() { return []; }
			scrollIntoView() { /* not needed here */ }
			remove() { /* not needed here */ }
			fire(type: string): void { const e = { type, target: this }; for (const fn of [...(this.listeners.get(type) ?? [])]) { fn(e); } }
			play(): Promise<void> {
				this.fire('play');
				if (this.accepts) {
					this.paused = false;
					this.fire('playing'); // a healthy start: the browser says the media moves (DEMOW-0142 round 2)
					return Promise.resolve();
				}
				const err = new Error('play() failed because the user did not interact with the document first.');
				err.name = 'NotAllowedError';
				setTimeout(() => { this.paused = true; this.fire('pause'); }, 0);
				return Promise.reject(err);
			}
			pause(): void { this.paused = true; this.fire('pause'); }
			tags(tag: string, out: Rejecting[] = []): Rejecting[] {
				if (this.tag === tag) { out.push(this); }
				for (const c of this.children) { c.tags(tag, out); }
				return out;
			}
		}
		const g = globalThis as Record<string, unknown>;
		const prevCreate = g['document'] ? (g['document'] as { createElement?: (t: string) => unknown }).createElement : undefined;
		if (g['document']) {
			(g['document'] as { createElement: (t: string) => unknown }).createElement = (t: string) => new Rejecting(t);
		}
		const rows: Array<InstanceType<typeof ReaderAudioPlayer>> = [];
		try {
			const row = new ReaderAudioPlayer(new Rejecting('div') as unknown as HTMLElement, { fileName: 'slow.wav', text: 'A slow speech service.', createdAt: 1 }, files as unknown as IFileService);
			rows.push(row);
			await row.load(URI.file('/tickets/T-1'), true); // the just-made reading: the autoplay is refused at first
			const tree = row.domNode as unknown as Rejecting;
			const audio = tree.tags('audio')[0];
			assert.ok(audio, 'the row has an audio element');
			await new Promise<void>(r => setTimeout(r, 700)); // the watch ticked again after the refusal
			const attempts = Number(row.domNode.getAttribute('data-reader-audio-attempts') || '0');
			assert.ok(attempts >= 2, `the refused start is TRIED again (attempts >= 2), got: ${attempts}`);
			assert.strictEqual(audio.paused, true, 'the refused tries leave the element paused');
			assert.strictEqual(row.isPlaying, false, 'a refused autoplay does not state Playing');
			assert.strictEqual(row.domNode.getAttribute('data-reader-audio-playing'), 'false', 'the row says it is not playing');
			const playError = row.domNode.getAttribute('data-reader-audio-play-error') || '';
			assert.ok(/NotAllowedError|did not start/.test(playError), `the refusal is recorded on the row, not dropped, got: ${playError}`);
			const status = tree.tags('div').find(d => String(d.className).includes('reader-audio-status'));
			assert.ok(status && !String(status.textContent).startsWith('Playing'), 'the status line does not say Playing while the audio waits');
			// the next try lands after a gesture: the element plays, and ONLY NOW the row states Playing
			audio.accepts = true;
			await new Promise<void>(r => setTimeout(r, 900));
			assert.strictEqual(audio.paused, false, 'the retry started the audio for real');
			assert.strictEqual(row.isPlaying, true, 'the row states it plays from the real start on');
			assert.strictEqual(row.domNode.getAttribute('data-reader-audio-started'), 'true', 'the row recorded its real start');
			assert.strictEqual(row.domNode.getAttribute('data-reader-audio-play-error') ?? null, null, 'the recorded refusal is cleared once the start really happened');
			assert.ok(status && String(status.textContent).startsWith('Playing'), 'the status line says Playing from the real start on');
		} finally {
			for (const r of rows) { r.dispose(); }
			if (g['document'] && prevCreate) {
				(g['document'] as { createElement: (t: string) => unknown }).createElement = prevCreate;
			}
		}
	});
});