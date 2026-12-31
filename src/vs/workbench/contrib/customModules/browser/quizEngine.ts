/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IAgentCredentialService, SPEECH_MODEL_SETTING_PLACE } from '../../agentsManager/common/agentsManager.js';
import { IVoiceModelService } from '../../voiceModels/common/voiceModel.js';
import { decodeAudioTo16kMono } from '../../voiceModels/browser/subtitleExtractor.js';
import { encodeWav16 } from '../../voiceModels/common/wavAudio.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import {
	batchChunks, buildGeneratePrompt, buildOpenScorePrompt, buildRegeneratePrompt, buildRetryPrompt, checkQuestionSource, chunkMaterial, distributeCounts, formatSeconds,
	IQuizChunk, IQuizConfig, IQuizMaterialDoc, IQuizParsedQuestion, IQuizQuestion, isSafeMediaFile, mediaKindOfFile, parseGeneratedQuestions,
	parseOpenScore, pickRegenerateChunks, QUIZ_GENERATE_SYSTEM, QUIZ_MEDIA_DIR, QUIZ_QUESTION_TYPES, QUIZ_SCORE_SYSTEM, QuizMediaKind, quizMediaFiles
} from '../common/quizComponent.js';
import { Inflate, readDocxText, readPdf } from '../common/quizDocuments.js';

/*
 * Quiz component (CI-220), the parts that need services: the material list (files of the ticket, other cards), reading
 * a material (PDF / DOCX / text files, audio and video transcribed with the user's voice model in 30 s parts), the
 * media files of the questions, the AI calls (make questions, score a written answer) and TTS clips. Used by the ticket
 * card, the template designer and the ticket run.
 */

export const ASR_RATE = 16000;
const SEGMENT_SECONDS = 30;

/** Another card of the same ticket, as material. */
export interface IQuizOtherCard {
	readonly label: string;
	readonly type: string;
	/** The ticket's card value (text, or JSON text). */
	readonly value: string;
	/** Settings of the card from the template / Freestyle structure (e.g. the TTS text). */
	readonly field?: Readonly<Record<string, unknown>>;
}

export interface IQuizEnv {
	readonly fileService: IFileService;
	readonly credentialService?: IAgentCredentialService;
	readonly voiceModelService?: IVoiceModelService;
	/** The ticket folder (undefined in the template designer). */
	readonly ticketFolder?: URI;
	/** Where media file names are resolved: <ticket>/attachments, or the template's media folder. */
	readonly mediaRoot?: URI;
	/** Template media folders a ticket copies missing media from (workspace copy first, then global). */
	readonly templateMediaRoots?: readonly URI[];
	readonly otherCards?: readonly IQuizOtherCard[];
	/** The Save dialog of the Download button (CI-225). */
	readonly fileDialogService?: IFileDialogService;
}

export type QuizMaterialKind = 'pdf' | 'docx' | 'text' | 'audio' | 'video' | 'image' | 'card';

export interface IQuizMaterialItem {
	/** Visible id: "text" (pasted), "file:<name under attachments>" or "card:<card title>". */
	readonly id: string;
	readonly name: string;
	readonly kind: QuizMaterialKind;
	/** One plain line: what it is and how it is read. */
	readonly detail: string;
}

export const PASTED_MATERIAL_ID = 'text';
export const PASTED_MATERIAL_NAME = 'Pasted text';

// ---------------------------------------------------------------------------------------------
// Decompression (DecompressionStream of the browser)
// ---------------------------------------------------------------------------------------------

async function decompress(data: Uint8Array, format: 'deflate' | 'deflate-raw'): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream(format));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const inflateZlib: Inflate = data => decompress(data, 'deflate');
export const inflateRaw: Inflate = data => decompress(data, 'deflate-raw');

// ---------------------------------------------------------------------------------------------
// Files and media
// ---------------------------------------------------------------------------------------------

function attachmentsOf(env: IQuizEnv): URI | undefined {
	return env.ticketFolder ? URI.joinPath(env.ticketFolder, 'attachments') : undefined;
}

function joinRel(root: URI, rel: string): URI {
	return URI.joinPath(root, ...rel.split('/'));
}

async function listFilesUnder(fileService: IFileService, root: URI, prefix = ''): Promise<string[]> {
	const out: string[] = [];
	try {
		const stat = await fileService.resolve(root);
		for (const child of stat.children ?? []) {
			if (child.name.startsWith('.')) {
				continue;
			}
			const rel = prefix ? `${prefix}/${child.name}` : child.name;
			if (child.isDirectory) {
				out.push(...await listFilesUnder(fileService, child.resource, rel));
			} else {
				out.push(rel);
			}
		}
	} catch {
		// no folder
	}
	return out;
}

/** The bytes of a media file of the questions; a ticket copies a file it lacks from its template's media folder first. */
export async function readQuizMedia(env: IQuizEnv, file: string): Promise<Uint8Array | undefined> {
	if (!env.mediaRoot || !isSafeMediaFile(file)) {
		return undefined;
	}
	const target = joinRel(env.mediaRoot, file);
	try {
		return (await env.fileService.readFile(target)).value.buffer;
	} catch {
		// not here: from the template
	}
	for (const root of env.templateMediaRoots ?? []) {
		try {
			const bytes = (await env.fileService.readFile(joinRel(root, file))).value;
			await writeMediaFile(env, file, bytes.buffer);
			return bytes.buffer;
		} catch {
			// next
		}
	}
	return undefined;
}

/** Copies the media the questions use and the ticket lacks from the template (returns the files copied). */
export async function copyMissingTemplateMedia(env: IQuizEnv, questions: readonly IQuizQuestion[] | undefined): Promise<string[]> {
	const copied: string[] = [];
	if (!env.mediaRoot || !env.templateMediaRoots?.length) {
		return copied;
	}
	for (const file of quizMediaFiles(questions)) {
		if (!isSafeMediaFile(file) || await env.fileService.exists(joinRel(env.mediaRoot, file))) {
			continue;
		}
		for (const root of env.templateMediaRoots) {
			try {
				const bytes = (await env.fileService.readFile(joinRel(root, file))).value;
				await writeMediaFile(env, file, bytes.buffer);
				copied.push(file);
				break;
			} catch {
				// next
			}
		}
	}
	return copied;
}

async function writeMediaFile(env: IQuizEnv, file: string, bytes: Uint8Array): Promise<void> {
	if (!env.mediaRoot) {
		throw new Error('This card has no folder for media files yet.');
	}
	const target = joinRel(env.mediaRoot, file);
	const write = () => env.fileService.writeFile(target, VSBuffer.wrap(bytes)).then(() => undefined);
	if (env.ticketFolder) {
		await withTicketAttachmentChange(env.fileService, env.ticketFolder, 'User', write);
	} else {
		await write();
	}
}

function safeBaseName(name: string): string {
	const dot = name.lastIndexOf('.');
	const ext = dot > 0 ? name.slice(dot).toLowerCase().replace(/[^.a-z0-9]/g, '') : '';
	const base = (dot > 0 ? name.slice(0, dot) : name).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'media';
	return `${base}${ext}`;
}

/** Saves a media file under quiz/ (a name in use gets "-2", "-3" ...) and returns its name relative to the media root. */
export async function saveQuizMedia(env: IQuizEnv, name: string, bytes: Uint8Array): Promise<string> {
	if (!env.mediaRoot) {
		throw new Error('This card has no folder for media files yet.');
	}
	const clean = safeBaseName(name);
	const dot = clean.lastIndexOf('.');
	const base = dot > 0 ? clean.slice(0, dot) : clean;
	const ext = dot > 0 ? clean.slice(dot) : '';
	let rel = `${QUIZ_MEDIA_DIR}/${clean}`;
	for (let n = 2; await env.fileService.exists(joinRel(env.mediaRoot, rel)); n++) {
		rel = `${QUIZ_MEDIA_DIR}/${base}-${n}${ext}`;
	}
	await writeMediaFile(env, rel, bytes);
	return rel;
}

/** What "Add files" of the Material offers in the file dialog (the kinds {@link listQuizMaterials} lists). */
export const QUIZ_MATERIAL_ACCEPT = '.pdf,.docx,.md,.markdown,.txt,.text,.csv,image/*,audio/*,video/*';

/**
 * Adds a file from the computer as material (CI-317): a copy in the ticket's attachments, under its own name (a name
 * in use gets "-2", "-3" ...; the same file again is not copied twice). Returns the material id.
 */
export async function addQuizMaterialFile(env: IQuizEnv, name: string, bytes: Uint8Array): Promise<string> {
	const att = attachmentsOf(env);
	if (!att || !env.ticketFolder) {
		throw new Error('Files can be added on a ticket, not in a template.');
	}
	const clean = name.replace(/[/\\:*?"<>|\x00-\x1f]+/g, '-').replace(/^\.+/, '').trim() || 'file';
	if (!kindOfMaterialFile(clean)) {
		throw new Error(`"${name}" can not be used as material. Use a PDF, Word (.docx), text, image, audio or video file.`);
	}
	const dot = clean.lastIndexOf('.');
	const data = VSBuffer.wrap(bytes);
	let rel = clean;
	for (let n = 2; await env.fileService.exists(joinRel(att, rel)); n++) {
		const there = joinRel(att, rel);
		if ((await env.fileService.stat(there)).size === bytes.byteLength && (await env.fileService.readFile(there)).value.equals(data)) {
			return `file:${rel}`;
		}
		rel = `${clean.slice(0, dot)}-${n}${clean.slice(dot)}`;
	}
	await withTicketAttachmentChange(env.fileService, env.ticketFolder, 'User', () => env.fileService.writeFile(joinRel(att, rel), data).then(() => undefined));
	return `file:${rel}`;
}

export function mimeOf(file: string): string {
	const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
	const map: Record<string, string> = {
		png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
		mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus', flac: 'audio/flac',
		webm: 'video/webm', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', ogv: 'video/ogg'
	};
	return map[ext] ?? 'application/octet-stream';
}

// ---------------------------------------------------------------------------------------------
// Material list
// ---------------------------------------------------------------------------------------------

function kindOfMaterialFile(name: string): QuizMaterialKind | undefined {
	if (/\.pdf$/i.test(name)) { return 'pdf'; }
	if (/\.docx$/i.test(name)) { return 'docx'; }
	if (/\.(md|markdown|txt|text|csv)$/i.test(name)) { return 'text'; }
	const media = mediaKindOfFile(name, /\.(mp4|m4v|mov|mkv)$/i.test(name));
	return media;
}

const KIND_DETAIL: Readonly<Record<QuizMaterialKind, string>> = {
	pdf: 'PDF: text and images of each page',
	docx: 'Word document: its text',
	text: 'Text file',
	audio: 'Audio: transcribed with your voice model',
	video: 'Video: its sound transcribed with your voice model',
	image: 'Image: the AI can show it in a question',
	card: 'Card on this ticket'
};

function parseJsonRecord(text: string): Record<string, unknown> | undefined {
	const t = text.trim();
	if (!t.startsWith('{')) {
		return undefined;
	}
	try {
		const v = JSON.parse(t);
		return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
	} catch {
		return undefined;
	}
}

/** What another card gives as material: its text, or a media file (relative to attachments/ or absolute). */
export function cardMaterial(card: IQuizOtherCard): { text?: string; file?: string; kind: QuizMaterialKind } | undefined {
	const type = card.type.toLowerCase();
	const value = card.value ?? '';
	const rec = parseJsonRecord(value);
	if (type === 'quiz' || type === 'output' || type === 'parameters' || type === 'button_group' || type === 'schedule') {
		return undefined;
	}
	if (type === 'voice_note') {
		const t = typeof rec?.voiceTranscript === 'string' ? rec.voiceTranscript : '';
		return t.trim() ? { text: t, kind: 'card' } : undefined;
	}
	if (type === 'tts') {
		const t = [rec?.lastSynthesizedText, card.field?.ttsDisplayText, card.field?.defaultContent].find(x => typeof x === 'string' && x.trim());
		return typeof t === 'string' ? { text: t, kind: 'card' } : undefined;
	}
	if (type === 'media_player') {
		const p = typeof rec?.mediaFilePath === 'string' && rec.mediaFilePath ? rec.mediaFilePath : typeof card.field?.mediaFilePath === 'string' ? card.field.mediaFilePath : '';
		if (!p) {
			return undefined;
		}
		const kind = rec?.mediaKind === 'video' || card.field?.mediaKind === 'video' || /\.(mp4|m4v|mov|mkv)$/i.test(p) ? 'video' : 'audio';
		return { file: p, kind };
	}
	if (type === 'attachment') {
		return undefined; // its files are in attachments/ and listed as files
	}
	if (type === 'text' || type === 'textarea' || type === 'display' || type === 'prompt' || type === 'ai_agent' || type === 'python' || type === 'shell' || !rec) {
		const text = rec ? [rec.answer, rec.text, rec.output, rec.result].find(x => typeof x === 'string' && x.trim()) : value;
		return typeof text === 'string' && text.trim() && text.trim().length >= 20 ? { text, kind: 'card' } : undefined;
	}
	return undefined;
}

/** The material the admin can tick: pasted text, the ticket's files (not the quiz's own media), and other cards. */
export async function listQuizMaterials(env: IQuizEnv, config: IQuizConfig): Promise<IQuizMaterialItem[]> {
	const items: IQuizMaterialItem[] = [];
	if ((config.quizMaterialText ?? '').trim()) {
		items.push({ id: PASTED_MATERIAL_ID, name: PASTED_MATERIAL_NAME, kind: 'text', detail: `${config.quizMaterialText!.trim().length} characters pasted into this card` });
	}
	const att = attachmentsOf(env);
	if (att) {
		for (const rel of (await listFilesUnder(env.fileService, att)).sort()) {
			if (rel.startsWith(`${QUIZ_MEDIA_DIR}/`)) {
				continue;
			}
			const kind = kindOfMaterialFile(rel);
			if (kind) {
				items.push({ id: `file:${rel}`, name: rel, kind, detail: KIND_DETAIL[kind] });
			}
		}
	}
	for (const card of env.otherCards ?? []) {
		const m = cardMaterial(card);
		if (m) {
			items.push({ id: `card:${card.label}`, name: card.label, kind: m.kind === 'card' ? 'card' : m.kind, detail: m.file ? `${card.type === 'media_player' ? 'Player' : 'Card'} file ${m.file.split('/').pop()}: ${KIND_DETAIL[m.kind]}` : `${card.type} card: its text` });
		}
	}
	return items;
}

/** The ticked material: the saved ticks, or (none saved yet) everything. */
export function chosenMaterials(items: readonly IQuizMaterialItem[], config: IQuizConfig): IQuizMaterialItem[] {
	const ticked = config.quizMaterialSources;
	return ticked ? items.filter(i => ticked.includes(i.id)) : [...items];
}

// ---------------------------------------------------------------------------------------------
// Reading material
// ---------------------------------------------------------------------------------------------

export interface IQuizReadContext {
	readonly onProgress?: (text: string) => void;
	/** Cache of transcripts / texts by file and size (one session). */
	readonly cache?: Map<string, IQuizMaterialDoc>;
}

async function transcribeTimed(env: IQuizEnv, bytes: Uint8Array, name: string, ctx: IQuizReadContext): Promise<{ sections: { location: string; text: string }[]; duration: number }> {
	if (!env.voiceModelService) {
		throw new Error('No voice model service here.');
	}
	const copy = new Uint8Array(bytes);
	let pcm: Float32Array;
	try {
		pcm = await decodeAudioTo16kMono(copy.buffer);
	} catch (e) {
		throw new Error(`Could not read the sound of ${name}. Original error: ${(e as Error).message}`);
	}
	const duration = pcm.length / ASR_RATE;
	const sections: { location: string; text: string }[] = [];
	const parts = Math.max(1, Math.ceil(duration / SEGMENT_SECONDS));
	for (let i = 0; i < parts; i++) {
		const from = i * SEGMENT_SECONDS;
		const to = Math.min(duration, from + SEGMENT_SECONDS);
		ctx.onProgress?.(`Transcribing ${name} (${formatSeconds(from)}-${formatSeconds(to)})...`);
		const wav = encodeWav16(pcm.subarray(Math.floor(from * ASR_RATE), Math.floor(to * ASR_RATE)), ASR_RATE);
		const res = await env.voiceModelService.transcribeAudio(new Blob([wav as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }));
		if (res.error && !res.text) {
			throw new Error(`Could not transcribe ${name}. Original error: ${res.error}`);
		}
		if (res.text?.trim()) {
			sections.push({ location: `${formatSeconds(from)}-${formatSeconds(to)}`, text: res.text.trim() });
		}
	}
	return { sections, duration };
}

async function readFileUri(env: IQuizEnv, uri: URI): Promise<Uint8Array> {
	return (await env.fileService.readFile(uri)).value.buffer;
}

/**
 * Reads one material into named sections (pages, time ranges). PDF page images are saved under attachments/quiz/ and
 * listed as media the AI may use; audio / video files are media too.
 */
export async function readQuizMaterial(env: IQuizEnv, item: IQuizMaterialItem, config: IQuizConfig, ctx: IQuizReadContext = {}): Promise<IQuizMaterialDoc> {
	if (item.id === PASTED_MATERIAL_ID) {
		return { name: item.name, sections: splitSections(config.quizMaterialText ?? '') };
	}
	let uri: URI | undefined;
	let fileRel: string | undefined;
	let kind = item.kind;
	if (item.id.startsWith('file:')) {
		fileRel = item.id.slice(5);
		const att = attachmentsOf(env);
		uri = att ? joinRel(att, fileRel) : undefined;
	} else if (item.id.startsWith('card:')) {
		const card = (env.otherCards ?? []).find(c => c.label === item.id.slice(5));
		const m = card ? cardMaterial(card) : undefined;
		if (!m) {
			throw new Error(`The card "${item.name}" has nothing to read.`);
		}
		if (m.text !== undefined) {
			return { name: item.name, sections: splitSections(m.text) };
		}
		if (m.file) {
			kind = m.kind;
			if (m.file.startsWith('/')) {
				uri = URI.file(m.file);
			} else if (env.ticketFolder) {
				const rel = m.file.replace(/^\.\//, '');
				uri = joinRel(env.ticketFolder, rel);
				fileRel = rel.startsWith('attachments/') ? rel.slice('attachments/'.length) : undefined;
			}
		}
	}
	if (!uri) {
		throw new Error(`Could not find the file of ${item.name}.`);
	}
	const stat = await env.fileService.stat(uri);
	const cacheKey = `${uri.toString()}|${stat.size}|${stat.mtime}`;
	const cached = ctx.cache?.get(cacheKey);
	if (cached) {
		return cached;
	}
	ctx.onProgress?.(`Reading ${item.name}...`);
	const bytes = await readFileUri(env, uri);
	let doc: IQuizMaterialDoc;
	if (kind === 'pdf') {
		const pages = await readPdf(bytes, inflateZlib);
		const media: { file: string; kind: QuizMediaKind; note?: string }[] = [];
		const stem = item.name.replace(/^.*\//, '').replace(/\.pdf$/i, '');
		for (const p of pages) {
			for (let i = 0; i < p.images.length; i++) {
				const rel = `${QUIZ_MEDIA_DIR}/${safeBaseName(stem)}-p${p.page}-${i + 1}.${p.images[i].ext}`;
				if (env.mediaRoot && !(await env.fileService.exists(joinRel(env.mediaRoot, rel)))) {
					await writeMediaFile(env, rel, p.images[i].bytes);
				}
				media.push({ file: rel, kind: 'image', note: `image on page ${p.page} of ${item.name}${p.text ? `; the page says: ${p.text.slice(0, 160).replace(/\s+/g, ' ')}` : ''}` });
			}
		}
		if (!pages.some(p => p.text.trim())) {
			throw new Error(`No text could be read from ${item.name}. It may be a scanned PDF or use fonts this reader does not support.`);
		}
		doc = { name: item.name, sections: pages.map(p => ({ location: `page ${p.page}`, text: p.text })), media };
	} else if (kind === 'docx') {
		doc = { name: item.name, sections: splitSections(await readDocxText(bytes, inflateRaw)) };
	} else if (kind === 'audio' || kind === 'video') {
		const { sections, duration } = await transcribeTimed(env, bytes, item.name, ctx);
		const mediaFile = fileRel ?? item.name;
		doc = { name: item.name, sections, media: fileRel ? [{ file: mediaFile, kind, note: `${formatSeconds(duration)} long; the material sections give the time ranges (seconds) of what is said` }] : [] };
	} else if (kind === 'image') {
		doc = { name: item.name, sections: [], media: fileRel ? [{ file: fileRel, kind: 'image', note: 'an image attached to the ticket' }] : [] };
	} else {
		doc = { name: item.name, sections: splitSections(new TextDecoder('utf-8').decode(bytes)) };
	}
	ctx.cache?.set(cacheKey, doc);
	return doc;
}

/** Markdown / text cut at headings (each heading names a section), else one section. */
export function splitSections(text: string): { location: string; text: string }[] {
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	const out: { location: string; text: string }[] = [];
	let cur: string[] = [];
	let title = '';
	const flush = () => {
		const t = cur.join('\n').trim();
		if (t) {
			out.push({ location: title, text: t });
		}
		cur = [];
	};
	for (const l of lines) {
		const h = /^#{1,6}\s+(.+)$/.exec(l);
		if (h) {
			flush();
			title = `section "${h[1].trim().slice(0, 60)}"`;
		}
		cur.push(l);
	}
	flush();
	return out.length ? out : [{ location: '', text }];
}

// ---------------------------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------------------------

export interface IQuizModel {
	readonly providerId: string;
	readonly modelId: string;
	readonly credentialId?: string;
}

/** The card's model, else the user's Default Model. */
export function quizModelOf(env: IQuizEnv, config: IQuizConfig): IQuizModel | undefined {
	if (config.targetModel) {
		return { providerId: config.targetProvider ?? env.credentialService?.getDefaultModel()?.providerId ?? '', modelId: config.targetModel, credentialId: config.targetCredentialId };
	}
	const d = env.credentialService?.getDefaultModel();
	return d ? { providerId: d.providerId, modelId: d.modelId, credentialId: d.credentialId } : undefined;
}

async function callModel(env: IQuizEnv, model: IQuizModel, prompt: string, system: string): Promise<string> {
	if (!env.credentialService) {
		throw new Error('The AI credential service is not available.');
	}
	const res = await env.credentialService.executePrompt(model.modelId, prompt, system, model.providerId || undefined, model.credentialId);
	if (!res.success || !res.text) {
		throw new Error(`The model did not answer. Original error: ${res.error || 'empty answer'}`);
	}
	return res.text;
}

export interface IQuizGenerateResult {
	readonly questions: IQuizQuestion[];
	/** Problems in plain words (a batch that failed twice, unused questions). */
	readonly problems: string[];
	readonly model: IQuizModel;
	readonly calls: number;
	/** CI-229: the model's notes where it followed the card's "Instructions for the AI" over the settings (shown after making). */
	readonly notes: string[];
}

/** CI-298: the one message when the listening questions cannot be spoken because no Speech Model is set. */
export const QUIZ_NO_SPEECH_MODEL = `No Speech Model is set, so the listening questions have no audio. Pick one in ${SPEECH_MODEL_SETTING_PLACE}.`;

/** Makes a TTS clip for a listening question with the user's Speech Model; returns the audio part. */
export async function makeTtsClip(env: IQuizEnv, text: string, baseName: string): Promise<{ type: 'audio'; file: string; transcript: string }> {
	if (!env.credentialService) {
		throw new Error('The AI credential service is not available.');
	}
	const speech = env.credentialService.getSpeechModel();
	if (!speech) {
		throw new Error(QUIZ_NO_SPEECH_MODEL);
	}
	const res = await env.credentialService.synthesizeSpeech({ text, providerId: speech.providerId, credentialId: speech.credentialId, modelId: speech.modelId, voice: speech.voice, format: 'wav' });
	if (!res.success || !res.audioBuffer) {
		throw new Error(`Could not make the audio. Original error: ${res.error || 'no audio'}`);
	}
	const file = await saveQuizMedia(env, `${baseName}.${res.format || 'wav'}`, res.audioBuffer);
	return { type: 'audio', file, transcript: text };
}

/**
 * Makes questions from the material with the AI: one call per batch of chunks (strict JSON, one retry with the
 * problems), TTS clips for listening questions, a source check on each, ids unique against `existingIds`.
 */
export async function generateQuizQuestions(env: IQuizEnv, config: IQuizConfig, docs: readonly IQuizMaterialDoc[], existingIds: readonly string[], onProgress?: (text: string) => void): Promise<IQuizGenerateResult> {
	const model = quizModelOf(env, config);
	if (!model) {
		throw new Error('No model to use. Choose a model on the card, or set a Default Model in Settings.');
	}
	const counts = config.quizGenerate?.counts ?? {};
	if (!QUIZ_QUESTION_TYPES.some(t => (counts[t] ?? 0) > 0)) {
		throw new Error('Set how many questions of each type to make (at least one).');
	}
	const chunks: IQuizChunk[] = docs.flatMap(d => chunkMaterial(d));
	if (!chunks.length) {
		throw new Error('The chosen material has no text to make questions from.');
	}
	const media = docs.flatMap(d => d.media ?? []);
	const allowed = new Set(media.map(m => m.file));
	const batches = batchChunks(chunks);
	const shares = distributeCounts(counts, batches.map(b => b.reduce((s, c) => s + c.text.length, 0)));
	const materials = new Map(docs.map(d => [d.name, d.sections.map(s => s.text).join('\n\n')]));
	const problems: string[] = [];
	const out: IQuizQuestion[] = [];
	const ids = new Set(existingIds);
	const notes: string[] = [];
	let calls = 0;
	const at = new Date().toISOString();
	for (let b = 0; b < batches.length; b++) {
		const want = shares[b];
		if (!QUIZ_QUESTION_TYPES.some(t => (want[t] ?? 0) > 0)) {
			continue;
		}
		onProgress?.(`Asking ${model.modelId} for questions (${b + 1} of ${batches.length})...`);
		const prompt = buildGeneratePrompt(batches[b], want, config.quizGenerate ?? {}, media, config.quizInstructions);
		let answer = await callModel(env, model, prompt, QUIZ_GENERATE_SYSTEM);
		calls++;
		let parsed = parseGeneratedQuestions(answer, allowed);
		if (!parsed.ok) {
			onProgress?.(`The answer was not valid; asking ${model.modelId} once more...`);
			answer = await callModel(env, model, `${prompt}\n\nYOUR LAST ANSWER:\n${answer.slice(0, 6000)}\n\n${buildRetryPrompt(parsed.problems)}`, QUIZ_GENERATE_SYSTEM);
			calls++;
			const second = parseGeneratedQuestions(answer, allowed);
			if (!second.ok) {
				problems.push(...second.problems.map(p => `Batch ${b + 1}: ${p}`));
			}
			parsed = second.questions.length >= parsed.questions.length ? second : parsed;
		}
		if (parsed.note && !notes.includes(parsed.note)) {
			notes.push(parsed.note);
		}
		for (const pq of parsed.questions) {
			out.push(await finishGenerated(env, pq, model, at, ids, materials, problems, onProgress));
		}
	}
	if (!out.length) {
		throw new Error(`The model gave no usable questions. Original problems: ${problems.slice(0, 6).join('; ') || 'none listed'}`);
	}
	return { questions: out, problems, model, calls, notes };
}

async function finishGenerated(env: IQuizEnv, pq: IQuizParsedQuestion, model: IQuizModel, at: string, ids: Set<string>, materials: ReadonlyMap<string, string>, problems: string[], onProgress?: (text: string) => void): Promise<IQuizQuestion> {
	let id = pq.question.id && !ids.has(pq.question.id) ? pq.question.id : '';
	for (let n = ids.size + 1; !id || ids.has(id); n++) {
		id = `q${n}`;
	}
	ids.add(id);
	let q: IQuizQuestion = { ...pq.question, id, generatedBy: { provider: model.providerId, model: model.modelId, at } };
	if (pq.tts) {
		try {
			onProgress?.(`Making the listening audio of question ${id}...`);
			const clip = await makeTtsClip(env, pq.tts, `listening-${id}`);
			q = { ...q, stem: [clip, ...q.stem] };
		} catch (e) {
			const message = (e as Error).message;
			if (message !== QUIZ_NO_SPEECH_MODEL) {
				problems.push(`Question ${id}: ${message}`);
			} else if (!problems.includes(message)) {
				problems.push(message);
			}
		}
	}
	return { ...q, check: checkQuestionSource(q, materials) };
}

/**
 * CI-226: a new version of one question (same type, difficulty, language; same material part; not like `others`),
 * through the same model call, answer check, retry and source check as "Make questions". The new question keeps the
 * old id, points and play limit. `docs` may be empty (a question written by hand without material).
 */
export async function regenerateQuizQuestion(env: IQuizEnv, config: IQuizConfig, docs: readonly IQuizMaterialDoc[], old: IQuizQuestion, others: readonly IQuizQuestion[], note?: string, onProgress?: (text: string) => void): Promise<{ question: IQuizQuestion; problems: string[]; model: IQuizModel; calls: number; prompt: string; aiNote?: string }> {
	const model = quizModelOf(env, config);
	if (!model) {
		throw new Error('No model to use. Choose a model on the card, or set a Default Model in Settings.');
	}
	const batch = pickRegenerateChunks(docs.flatMap(d => chunkMaterial(d)), old.source);
	const usedNames = new Set(batch.map(c => c.material));
	const media = docs.filter(d => usedNames.has(d.name)).flatMap(d => d.media ?? []);
	const allowed = new Set(media.map(m => m.file));
	const materials = new Map(docs.map(d => [d.name, d.sections.map(x => x.text).join('\n\n')]));
	const prompt = buildRegeneratePrompt(old, others, config.quizGenerate ?? {}, batch, media, note, config.quizInstructions);
	const pick = (text: string) => {
		const parsed = parseGeneratedQuestions(text, allowed);
		const same = parsed.questions.find(x => x.question.type === old.type);
		const problems = [...parsed.problems];
		if (!same && parsed.questions.length) {
			problems.push(`The question must be of type "${old.type}".`);
		}
		return { same, problems, note: parsed.note };
	};
	onProgress?.(`Asking ${model.modelId} for a new question...`);
	let answer = await callModel(env, model, prompt, QUIZ_GENERATE_SYSTEM);
	let calls = 1;
	let got = pick(answer);
	if (!got.same) {
		onProgress?.(`The answer was not valid; asking ${model.modelId} once more...`);
		answer = await callModel(env, model, `${prompt}\n\nYOUR LAST ANSWER:\n${answer.slice(0, 6000)}\n\n${buildRetryPrompt(got.problems.length ? got.problems : ['No usable question.'])}`, QUIZ_GENERATE_SYSTEM);
		calls++;
		got = pick(answer);
	}
	if (!got.same) {
		throw new Error(`The model gave no usable question. Original error: ${got.problems.slice(0, 6).join('; ') || answer.slice(0, 400)}`);
	}
	const problems: string[] = [];
	const ids = new Set(others.map(q => q.id));
	const pq = { ...got.same, question: { ...got.same.question, id: old.id, ...(old.points !== undefined ? { points: old.points } : {}), ...(old.playLimit !== undefined && got.same.question.playLimit === undefined ? { playLimit: old.playLimit } : {}) } };
	let q = await finishGenerated(env, pq, model, new Date().toISOString(), ids, materials, problems, onProgress);
	if (!batch.length) {
		// no material: there is nothing to check a source against
		const { check: _check, source: _source, ...rest } = q;
		q = rest;
	}
	return { question: q, problems, model, calls, prompt, ...(got.note ? { aiNote: got.note } : {}) };
}

/** Scores a written answer against the key points with the AI. */
export async function scoreOpenAnswerWithAi(env: IQuizEnv, config: IQuizConfig, q: IQuizQuestion, answer: string): Promise<{ score: number; feedback: string; scoredBy: string }> {
	const model = quizModelOf(env, config);
	if (!model) {
		throw new Error('No model to use. Choose a model on the card, or set a Default Model in Settings.');
	}
	const max = q.points && q.points > 0 ? q.points : 1;
	let text = await callModel(env, model, buildOpenScorePrompt(q, answer), QUIZ_SCORE_SYSTEM);
	let res = parseOpenScore(text, max);
	if (!res) {
		text = await callModel(env, model, `${buildOpenScorePrompt(q, answer)}\n\nAnswer ONLY with {"score": <number>, "feedback": "..."}.`, QUIZ_SCORE_SYSTEM);
		res = parseOpenScore(text, max);
	}
	if (!res) {
		throw new Error(`The model's grade could not be read. Original answer: ${text.slice(0, 400)}`);
	}
	return { ...res, scoredBy: `${model.providerId ? `${model.providerId} / ` : ''}${model.modelId}` };
}

/** Reads all ticked material (errors per material are collected, not thrown). */
export async function readChosenMaterials(env: IQuizEnv, config: IQuizConfig, ctx: IQuizReadContext = {}): Promise<{ docs: IQuizMaterialDoc[]; errors: string[] }> {
	const items = chosenMaterials(await listQuizMaterials(env, config), config);
	const docs: IQuizMaterialDoc[] = [];
	const errors: string[] = [];
	for (const item of items) {
		try {
			docs.push(await readQuizMaterial(env, item, config, ctx));
		} catch (e) {
			errors.push(`${item.name}: ${(e as Error).message}`);
		}
	}
	return { docs, errors };
}
