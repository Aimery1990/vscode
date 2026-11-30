/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { readFreestyleSchema, writeFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { appendRemovedValues, createTemplateSnapshot, hashTemplateFields, readRemovedValues, readTemplateSnapshot, writeTemplateSnapshot } from '../../../customModules/common/templateSnapshot.js';
import { encodeAudioDataUrl } from '../../../workflowsManager/common/subWorkflowVoiceNotes.js';
import { hydrateVoiceClipList } from '../../../workflowsManager/common/subWorkflowVoiceNoteFiles.js';
import { ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { formatTicketFieldReference, LONG_TEXT_MIN_BYTES } from '../../common/ticketFieldStore.js';
import { collectVoiceRefsInText, inlineVoiceAudioForCopy, parseVoiceValueText, stripInlineVoiceAudioFromValueText, ticketVoiceOwnerKey } from '../../common/ticketVoiceNotes.js';
import { writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { readTicketFileResolved, sha256Hex } from '../../browser/ticketFieldFiles.js';

interface IClip { id: string; audioDataUrl?: string; audioFile?: string; audioBytes?: number; mimeType?: string; durationSeconds?: number; transcript?: string; createdAt: number }

function audio(seed: number, length = 900): string {
	const arr = new Uint8Array(length);
	for (let i = 0; i < length; i++) {
		arr[i] = (seed * 17 + i * 5) & 0xff;
	}
	return encodeAudioDataUrl(VSBuffer.wrap(arr), 'audio/webm;codecs=opus');
}
const clip = (id: string, seed: number, transcript: string): IClip => ({ id, audioDataUrl: audio(seed, 900 + seed), mimeType: 'audio/webm;codecs=opus', durationSeconds: seed, transcript, createdAt: 1 });
const voiceValue = (clips: IClip[]) => JSON.stringify({ voiceClips: clips, voiceTranscript: clips.map(c => c.transcript).join('\n\n'), voiceAutoTranscribe: true, voicePlaybackRate: 1 });

function ticketMd(voice: string, status = 'Todo'): string {
	return `# T-1\n\n## Overview\n\n- **Workspace ID**: WS-0000\n- **Ticket ID**: WS-0001\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Voice Memo**: ${voice}\n  - **Notes**: hello\n\n- **Status**: ${status}\n- **Priority**: Medium\n`;
}

suite('Ticket Voice Note recordings as files (CI-92)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0001' });
	const agents = URI.joinPath(ticket, '.agents');
	const ticketUri = URI.joinPath(agents, 'ticket.md');

	setup(() => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const raw = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
	const voiceFiles = async (): Promise<string[]> => {
		const root = URI.joinPath(agents, 'voice_notes');
		if (!await fileService.exists(root)) {
			return [];
		}
		const out: string[] = [];
		for (const dir of (await fileService.resolve(root)).children || []) {
			for (const f of (await fileService.resolve(dir.resource)).children || []) {
				out.push(`${dir.name}/${f.name}`);
			}
		}
		return out.sort();
	};
	const storedClips = async (): Promise<IClip[]> => {
		const text = await readTicketFileResolved(fileService, ticketUri);
		return parseVoiceValueText(text.match(/- \*\*Voice Memo\*\*: (.*)/)![1])!.voiceClips as IClip[];
	};

	test('owner key and reference scan (also escaped JSON)', () => {
		assert.strictEqual(ticketVoiceOwnerKey('Voice Memo'), 'voice_memo');
		assert.strictEqual(ticketVoiceOwnerKey('Description'), 'custom_description');
		const ref = '.agents/voice_notes/voice_memo/v1.webm';
		assert.deepStrictEqual(collectVoiceRefsInText(JSON.stringify({ value: JSON.stringify({ voiceClips: [{ audioFile: ref }] }) })), [ref]);
		assert.deepStrictEqual(collectVoiceRefsInText(`{"audioFile": "${ref}"}`), [ref]);
		assert.deepStrictEqual(collectVoiceRefsInText('{"audioFile": ".agents/ticket.md"}'), []);
	});

	test('ticket.md: a Voice Note value is written as file references; round trip keeps the audio and transcripts', async () => {
		const clips = [clip('v1', 1, 'first'), clip('v2', 2, '第二段')];
		await writeTicketFile(fileService, ticketUri, ticketMd(voiceValue(clips)), 'User');
		const stored = await raw(ticketUri);
		assert.ok(!stored.includes('base64'), 'no inline audio in ticket.md');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/v1.webm', 'voice_memo/v2.webm']);
		const refs = await storedClips();
		assert.deepStrictEqual(refs.map(c => [c.audioFile, c.audioBytes, c.transcript, c.durationSeconds]), [
			['.agents/voice_notes/voice_memo/v1.webm', 901, 'first', 1], ['.agents/voice_notes/voice_memo/v2.webm', 902, '第二段', 2]]);
		await hydrateVoiceClipList(fileService, ticket, refs);
		assert.deepStrictEqual(refs.map(c => c.audioDataUrl), clips.map(c => c.audioDataUrl));
	});

	test('status change, transcript edit, new recording, deleting a clip (its file goes)', async () => {
		await writeTicketFile(fileService, ticketUri, ticketMd(voiceValue([clip('v1', 1, 'a'), clip('v2', 2, 'b')])), 'User');
		await writeTicketFile(fileService, ticketUri, (await raw(ticketUri)).replace('Todo', 'Done'), 'User');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/v1.webm', 'voice_memo/v2.webm']);
		const refs = await storedClips();
		refs[0].transcript = 'edited';
		refs.splice(1, 1);
		refs.push(clip('v3', 3, 'new'));
		await writeTicketFile(fileService, ticketUri, ticketMd(voiceValue(refs), 'Done'), 'User');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/v1.webm', 'voice_memo/v3.webm']);
		const after = await storedClips();
		assert.deepStrictEqual(after.map(c => [c.id, c.transcript]), [['v1', 'edited'], ['v3', 'new']]);
		await hydrateVoiceClipList(fileService, ticket, after);
		assert.strictEqual(after[1].audioDataUrl, clip('v3', 3, '').audioDataUrl);
	});

	test('an old ticket with inline audio (also as an @file field value) reads as before and is moved to files on its next save', async () => {
		const big = [clip('v1', 1, 'x'.repeat(LONG_TEXT_MIN_BYTES)), clip('v2', 2, 'y')];
		const legacy = voiceValue(big);
		// written raw, like an old version did: inline in ticket.md
		await fileService.writeFile(ticketUri, VSBuffer.fromString(ticketMd(legacy)));
		assert.strictEqual(await readTicketFileResolved(fileService, ticketUri), ticketMd(legacy));
		await writeTicketFile(fileService, ticketUri, (await readTicketFileResolved(fileService, ticketUri)).replace('Todo', 'Doing'), 'User');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/v1.webm', 'voice_memo/v2.webm']);
		const text = await readTicketFileResolved(fileService, ticketUri);
		assert.ok(!text.includes('base64') && text.includes('- **Status**: Doing'));
		// the long transcript keeps the value in .agents/fields (CI-90), with references only
		const fieldFile = URI.joinPath(agents, 'fields', 'voice_memo.txt');
		assert.ok(await fileService.exists(fieldFile) && !(await raw(fieldFile)).includes('base64'));
	});

	test('an old @file field value with inline audio resolves as before; the next save moves the audio to files', async () => {
		const legacy = voiceValue([clip('v1', 1, 'a'), clip('v2', 2, 'b')]);
		await fileService.writeFile(URI.joinPath(agents, 'fields', 'voice_memo.txt'), VSBuffer.fromString(legacy));
		const ref = formatTicketFieldReference({ fieldKey: 'voice_memo', sha256: await sha256Hex(legacy), chars: legacy.length });
		await fileService.writeFile(ticketUri, VSBuffer.fromString(ticketMd(ref)));
		assert.strictEqual(await readTicketFileResolved(fileService, ticketUri), ticketMd(legacy));
		await writeTicketFile(fileService, ticketUri, (await raw(ticketUri)).replace('Todo', 'Doing'), 'User');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/v1.webm', 'voice_memo/v2.webm']);
		const resolved = await readTicketFileResolved(fileService, ticketUri);
		assert.ok(!resolved.includes('base64') && resolved.includes('- **Status**: Doing'));
		const clips = await storedClips();
		await hydrateVoiceClipList(fileService, ticket, clips);
		assert.deepStrictEqual(clips.map(c => c.audioDataUrl), [clip('v1', 1, '').audioDataUrl, clip('v2', 2, '').audioDataUrl]);
	});

	test('GET_TICKET view strips inline audio; copy JSON carries it inline and pasting stores it in the target ticket', async () => {
		const clips = [clip('v1', 1, 'a')];
		const stripped = parseVoiceValueText(stripInlineVoiceAudioFromValueText(voiceValue(clips)))!.voiceClips as Array<IClip & { audioInline?: boolean }>;
		assert.deepStrictEqual([stripped[0].audioDataUrl, stripped[0].audioBytes, stripped[0].audioInline, stripped[0].transcript], [undefined, 901, true, 'a']);
		await writeTicketFile(fileService, ticketUri, ticketMd(voiceValue(clips)), 'User');
		const payload: Record<string, unknown> = { fields: { 'Voice Memo': (await readTicketFileResolved(fileService, ticketUri)).match(/- \*\*Voice Memo\*\*: (.*)/)![1] } };
		await inlineVoiceAudioForCopy(fileService, ticket, payload);
		const copied = parseVoiceValueText((payload.fields as Record<string, string>)['Voice Memo'])!.voiceClips as IClip[];
		assert.strictEqual(copied[0].audioDataUrl, clips[0].audioDataUrl);
		const target = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0002' });
		await writeTicketFile(fileService, URI.joinPath(target, '.agents', 'ticket.md'), ticketMd(JSON.stringify({ voiceClips: copied })), 'User');
		assert.ok(await fileService.exists(URI.joinPath(target, '.agents', 'voice_notes', 'voice_memo', 'v1.webm')));
		assert.ok(!(await raw(URI.joinPath(target, '.agents', 'ticket.md'))).includes('base64'));
	});

	test('Freestyle structure: recordings are files; deleting a clip in the structure removes its file', async () => {
		const voiceField = { id: 'voice_memo', label: 'Voice Memo', type: 'voice_note', voiceClips: [clip('d1', 4, 'default one'), clip('d2', 5, 'default two')] } as unknown as ICustomField;
		const mod: ICustomModule = { id: 'freestyle', name: 'Freestyle', fields: [{ id: 'title', label: 'Title', type: 'text' }, voiceField] } as ICustomModule;
		await writeFreestyleSchema(fileService, ticket, mod);
		assert.ok(!(await raw(URI.joinPath(agents, 'freestyle_schema.json'))).includes('base64'));
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/d1.webm', 'voice_memo/d2.webm']);
		const read = (await readFreestyleSchema(fileService, ticket))!;
		const clips = read.fields!.find(f => f.type === 'voice_note')!.voiceClips! as IClip[];
		await hydrateVoiceClipList(fileService, ticket, clips);
		assert.strictEqual(clips[1].audioDataUrl, (voiceField.voiceClips![1] as IClip).audioDataUrl);
		clips.splice(0, 1);
		await writeFreestyleSchema(fileService, ticket, read);
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/d2.webm']);
	});

	test('template snapshot: files, same hash as the inline template; an archived value keeps its files when ticket.md drops it', async () => {
		const template = { id: 'memo_tpl', name: 'Memo', fields: [{ id: 'voice_memo', label: 'Voice Memo', type: 'voice_note', voiceClips: [clip('t1', 6, 'template clip')] }] };
		const snapshot = createTemplateSnapshot(template as unknown as ICustomModule, 'created');
		await writeTemplateSnapshot(fileService, ticket, snapshot);
		const read = (await readTemplateSnapshot(fileService, ticket))!;
		assert.ok(!JSON.stringify(read).includes('base64'));
		assert.strictEqual(hashTemplateFields(read.fields), snapshot.hash, 'file references hash like the inline template');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/t1.webm']);
		// the ticket's value has its own clip; the component is removed by a template update: archived first, then dropped
		await writeTicketFile(fileService, ticketUri, ticketMd(voiceValue([clip('v9', 9, 'mine')])), 'User');
		const value = (await readTicketFileResolved(fileService, ticketUri)).match(/- \*\*Voice Memo\*\*: (.*)/)![1];
		await appendRemovedValues(fileService, ticket, [{ label: 'Voice Memo', id: 'voice_memo', type: 'voice_note', value, removedAt: 'now' }]);
		await writeTicketFile(fileService, ticketUri, (await raw(ticketUri)).replace(/ {2}- \*\*Voice Memo\*\*: .*\n/, ''), 'User');
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/t1.webm', 'voice_memo/v9.webm']);
		const archived = await readRemovedValues(fileService, ticket);
		assert.ok(archived[0].value.includes('.agents/voice_notes/voice_memo/v9.webm'));
	});

	test('an archived value with inline audio is stored with file references', async () => {
		await appendRemovedValues(fileService, ticket, [{ label: 'Voice Memo', value: voiceValue([clip('a1', 7, 'old')]), removedAt: 'now' }]);
		assert.ok(!(await raw(URI.joinPath(agents, 'removed_values.json'))).includes('base64'));
		assert.deepStrictEqual(await voiceFiles(), ['voice_memo/a1.webm']);
	});
});
