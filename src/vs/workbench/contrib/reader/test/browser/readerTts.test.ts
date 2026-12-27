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
 * Unit tests of the Reader "Read aloud" (B4, DEMOW-0123 / 0129 / 0131 / 0137) with fake services:
 * - a failed synthesis falls back to the browser voice and keeps the original error visible;
 * - without a speech model the browser voice reads the text and the user is told where to set a
 *   speech model; no audio file is written and no Note ticket is made (no fake beep);
 * - with a speech model the wav is written under attachments/reader-audio/ and a Note child ticket
 *   carrying the audio as a real attachment is made; a chat model is never tried for speech.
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
	/** DEMOW-0140: the speech model the user picked for Read aloud; pickSpeechModel reads this (getSpeechModel). */
	readonly speechModel?: { providerId: string; modelId: string; credentialId?: string } | undefined;
	readonly synthesis?: { success: boolean; audioBuffer?: Uint8Array; error?: string };
	/** The configured keys; a key may carry its own `speechModel` (the user's pick) that getSpeechModel reports. */
	readonly credentials?: Array<{ id: string; name: string; providerId: string; cachedModels?: string[]; isEnabled?: boolean; speechModel?: string }>;
}

interface ISynthesisCall { readonly text: string; readonly modelId?: string; readonly providerId?: string; readonly credentialId?: string; readonly voice?: string; readonly format?: string }

function makeCredentialService(options: ICredentialOptions, calls?: ISynthesisCall[]): IAgentCredentialService {
	// DEMOW-0140: getSpeechModel reports the user's speech model. It is the explicit `speechModel` option when given,
	// else the first enabled key that carries one in its own `speechModel` field (as the real service publishes it).
	const speechModel = options.speechModel ?? (() => {
		const cred = (options.credentials ?? []).find(c => c.isEnabled !== false && typeof c.speechModel === 'string' && c.speechModel.length > 0);
		return cred ? { providerId: cred.providerId, modelId: cred.speechModel!, credentialId: cred.id } : undefined;
	})();
	return {
		_serviceBrand: undefined,
		onDidChangeCredentials: undefined as never,
		onDidChangeDefaultModel: undefined as never,
		getCredentials: async () => (options.credentials ?? []).map(c => ({ ...c, createdAt: 0 })) as never,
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

	/** The fake speechSynthesis: every spoken text is recorded, so "the browser voice spoke it" is checkable. */
	function withFakeSpeechSynthesis(run: (spoken: string[]) => Promise<void>): Promise<void> {
		const spoken: string[] = [];
		// readerTts.ts reads mainWindow.speechSynthesis (base/browser/window.js exports `mainWindow = window`),
		// so the fake has to go on the window object the module sees. Under a browser test that is the real
		// window (a getter-only property, so defineProperty is used); under a bare `node --test` the shim puts
		// a plain window object on globalThis, so the same defineProperty works there. When even that fails
		// (a frozen window), the real voice is left in place and the test still runs.
		const fake = {
			speechSynthesis: {
				cancel: () => { /* stops the previous reading aloud */ },
				speak: (utterance: { text: string }) => { spoken.push(utterance.text); },
			},
			SpeechSynthesisUtterance: class {
				text: string;
				onstart?: () => void;
				onend?: () => void;
				onerror?: () => void;
				constructor(text: string) { this.text = text; }
			}
		};
		const targets: Array<Record<string, unknown>> = [];
		const g = globalThis as unknown as { window?: Record<string, unknown> };
		if (g.window && typeof g.window === 'object') {
			targets.push(g.window); // the window the module's mainWindow is (browser and node shim alike)
		}
		targets.push(globalThis as unknown as Record<string, unknown>); // and globalThis, when it is the window
		let installed = false;
		for (const target of targets) {
			try {
				Object.defineProperty(target, 'speechSynthesis', { value: fake.speechSynthesis, configurable: true, writable: true });
				Object.defineProperty(target, 'SpeechSynthesisUtterance', { value: fake.SpeechSynthesisUtterance, configurable: true, writable: true });
				installed = true;
			} catch {
				// this target keeps its real speechSynthesis; the reading aloud still happens
			}
		}
		return run(spoken).finally(() => {
			if (!installed) {
				return;
			}
			for (const target of targets) {
				try {
					delete target['speechSynthesis'];
					delete target['SpeechSynthesisUtterance'];
				} catch { /* the fake stays: nothing else in the suite reads it */ }
			}
		});
	}

	test('a failed speech generation falls back to the browser voice and keeps the original error', async () => {
		await withFakeSpeechSynthesis(async spoken => {
			const notices: INotice[] = [];
			const files = new FakeFileService();
			const notes: IConversionRecord[] = [];
			const clips: IReaderAudioClip[] = [];
			const calls: ISynthesisCall[] = [];
			const tts = new ReaderTts({
				ticketFolder: URI.file('/tickets/T-1'),
				credentialService: makeCredentialService({ speechModel: { providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' }, credentials: [{ id: 'c1', name: 'Speech key', providerId: 'openai', cachedModels: ['tts-1'] }], synthesis: { success: false, error: 'qwen endpoint said: quota exceeded' } }, calls),
				fileService: files as unknown as IFileService,
				notificationService: makeNotificationService(notices),
				conversionService: makeConversionService(notes),
				onClipSaved: clip => { clips.push(clip); },
			});
			const clip = await tts.readAloud('Some passage to read aloud.');
			// the speech model failed, so the browser voice reads it instead: a browser-voice clip comes back
			assert.ok(clip, 'a browser-voice clip is returned after the generation failed');
			assert.strictEqual(clip!.browserVoice, true, 'the clip is marked as a browser voice reading');
			assert.strictEqual(clip!.fileName, '', 'no audio file name: nothing is generated');
			assert.ok(clip!.fallbackReason, 'the clip carries why the browser voice was used');
			assert.ok(clip!.fallbackReason!.includes('quota exceeded'), `the original error is kept in the reason, got: ${clip!.fallbackReason}`);
			assert.deepStrictEqual(spoken, ['Some passage to read aloud.'], 'the browser voice speaks the selected text');
			assert.strictEqual(files.writes.length, 0, 'no audio file is written on the fallback path');
			assert.strictEqual(notes.length, 0, 'no note ticket is made on the fallback path');
			assert.strictEqual(calls.length, 1, 'the speech model was tried once');
			assert.strictEqual(notices.length, 1, 'exactly one notice');
			// one plain sentence first, then the original error (UI rule)
			const message = notices[0].message;
			assert.ok(message.startsWith('Could not generate audio with the speech model'), `starts with a plain sentence, got: ${message}`);
			assert.ok(message.includes('Original error:'), `carries the original error marker, got: ${message}`);
			assert.ok(message.includes('quota exceeded'), `includes the original error, got: ${message}`);
			tts.dispose();
		});
	});

	test('two keys with no speech model set send no request and the browser voice reads the text', async () => {
		await withFakeSpeechSynthesis(async spoken => {
			const notices: INotice[] = [];
			const files = new FakeFileService();
			const notes: IConversionRecord[] = [];
			const clips: IReaderAudioClip[] = [];
			const calls: ISynthesisCall[] = [];
			const tts = new ReaderTts({
				ticketFolder: URI.file('/tickets/T-1'),
				// DEMOW-0140 item 5: two keys, neither carries a speech model, so no AI service is asked at all
				credentialService: makeCredentialService({
					defaultModel: { providerId: 'openai', modelId: 'gpt-4o' },
					credentials: [
						{ id: 'c1', name: 'Chat key one', providerId: 'openai', cachedModels: ['gpt-4o'] },
						{ id: 'c2', name: 'Chat key two', providerId: 'gemini', cachedModels: ['gemini-2.5-pro'] }
					]
				}, calls),
				fileService: files as unknown as IFileService,
				notificationService: makeNotificationService(notices),
				conversionService: makeConversionService(notes),
				onClipSaved: clip => { clips.push(clip); },
			});
			const clip = await tts.readAloud('The quick brown fox jumps over the lazy dog.', 'fox.txt');
			assert.ok(clip, 'a browser-voice clip is returned');
			assert.strictEqual(clip!.browserVoice, true, 'the clip is marked as a browser voice reading');
			assert.strictEqual(clip!.fileName, '', 'no audio file name: nothing is generated');
			assert.strictEqual(calls.length, 0, `no AI service is asked when no speech model is set, calls: ${calls.length}`);
			assert.deepStrictEqual(spoken, ['The quick brown fox jumps over the lazy dog.'], 'the browser voice speaks the selected text');
			assert.strictEqual(files.writes.length, 0, 'no audio file is written (no fake tone)');
			assert.strictEqual(notes.length, 0, 'no note ticket is made without a speech model');
			assert.strictEqual(notices.length, 1, 'exactly one notice');
			// says what is missing and where to set a speech model (a path the user can follow, DEMOW-0137 item 3)
			assert.ok(notices[0].message.includes('No speech model is set up'), `says what is missing, got: ${notices[0].message}`);
			assert.ok(notices[0].message.includes('Settings > AI LLM Providers'), `says where to set it, got: ${notices[0].message}`);
			assert.ok(notices[0].message.includes('text-to-speech'), `names what to add, got: ${notices[0].message}`);
			tts.dispose();
		});
	});

	test('the speech model the user set is used for speech, whatever the chat Default Model is', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
		const notes: IConversionRecord[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			credentialService: makeCredentialService({
				// a chat model as the Default Model: reading aloud ignores it and uses the speech model the user set
				defaultModel: { providerId: 'openai', modelId: 'gpt-4o' },
				speechModel: { providerId: 'gemini', modelId: 'gemini-2.5-flash-preview-tts', credentialId: 'c1' },
				credentials: [{ id: 'c1', name: 'My Gemini key', providerId: 'gemini', cachedModels: ['gemini-2.5-pro', 'gemini-2.5-flash-preview-tts'] }],
				synthesis: { success: true, audioBuffer: files.audioBytes }
			}, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: () => { /* not needed here */ },
		});
		const clip = await tts.readAloud('A passage read with the speech model the user set.', 'doc.md');
		assert.ok(clip, 'a clip is returned');
		assert.notStrictEqual(clip!.browserVoice, true, 'a real synthesis is not a browser voice clip');
		assert.strictEqual(calls.length, 1, 'the speech model was tried exactly once');
		// the chat Default Model (gpt-4o) must NOT be the model used; the speech model the user set is
		assert.strictEqual(calls[0].modelId, 'gemini-2.5-flash-preview-tts', `the speech model the user set is used, got: ${calls[0].modelId}`);
		assert.notStrictEqual(calls[0].modelId, 'gpt-4o', `the chat model is not used for speech, got: ${calls[0].modelId}`);
		assert.strictEqual(calls[0].providerId, 'gemini', 'the speech model provider is used');
		assert.strictEqual(calls[0].credentialId, 'c1', 'the speech model credential is pinned');
		tts.dispose();
	});

	test('Read aloud with a speech model saves wav and makes a note with the audio attachment', async () => {
		const notices: INotice[] = [];
		const files = new FakeFileService();
		files.audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]); // "RIFF..." like a wav header
		const notes: IConversionRecord[] = [];
		const clips: IReaderAudioClip[] = [];
		const calls: ISynthesisCall[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			credentialService: makeCredentialService({ speechModel: { providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' }, credentials: [{ id: 'c1', name: 'Speech key', providerId: 'openai', cachedModels: ['tts-1'] }], synthesis: { success: true, audioBuffer: files.audioBytes } }, calls),
			fileService: files as unknown as IFileService,
			notificationService: makeNotificationService(notices),
			conversionService: makeConversionService(notes),
			onClipSaved: clip => { clips.push(clip); },
		});
		const clip = await tts.readAloud('A passage with a speech model set.', 'doc.md');
		assert.ok(clip, 'a clip is returned');
		assert.ok(clip!.fileName.endsWith('.wav'), 'the clip is a wav file');
		assert.notStrictEqual(clip!.browserVoice, true, 'a real synthesis is not a browser voice clip');
		assert.strictEqual(calls.length, 1, 'the speech model the user set was tried exactly once (DEMOW-0140)');
		assert.strictEqual(calls[0].modelId, 'tts-1', `the speech model the user set is used, got: ${calls[0].modelId}`);
		assert.strictEqual(clips.length, 1, 'the clip is stored on the card');
		// the wav is written under the ticket attachments/reader-audio/
		const audioWrites = files.writes.filter(w => w.path.includes('/attachments/reader-audio/'));
		assert.ok(audioWrites.length >= 1, `the wav is written under attachments/reader-audio/, writes: ${JSON.stringify(files.writes.map(w => w.path))}`);
		assert.ok(audioWrites.some(w => w.path.endsWith(clip!.fileName)), 'the write is the clip file itself');
		assert.ok(audioWrites.some(w => w.bytes === files.audioBytes!.length), 'the write carries the synthesized bytes');
		// a Note child ticket is made and carries the audio as a real attachment; wait for it
		// deterministically (no setTimeout guessing): the getter resolves when it is done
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

	test('an empty selection asks for text first', async () => {
		const notices: INotice[] = [];
		const tts = new ReaderTts({
			ticketFolder: URI.file('/tickets/T-1'),
			credentialService: makeCredentialService({ defaultModel: { providerId: 'openai', modelId: 'tts-1' } }),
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
});