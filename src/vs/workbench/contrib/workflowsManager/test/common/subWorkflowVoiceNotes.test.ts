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
import { ISubWorkflowDefinition } from '../../common/workflowExecutionModel.js';
import { parseSubWorkflowDefinition, serializeSubWorkflowDefinition, stripHeavyMediaFromSubWorkflow } from '../../common/subWorkflowTicket.js';
import {
	audioExtensionForMime,
	base64ByteLength,
	collectVoiceNoteAudioRefs,
	encodeAudioDataUrl,
	externalizeVoiceNoteAudio,
	isVoiceNoteAudioRelPath,
	parseAudioDataUrl,
	voiceNoteAudioRelPath,
	voiceNoteClipHasAudio
} from '../../common/subWorkflowVoiceNotes.js';
import { applyVoiceNoteAudioPlan, hydrateVoiceNoteAudio } from '../../common/subWorkflowVoiceNoteFiles.js';

interface IClip { id: string; audioDataUrl?: string; audioFile?: string; audioBytes?: number; mimeType?: string; durationSeconds?: number; transcript?: string; createdAt: number }

function bytes(seed: number, length: number): VSBuffer {
	const arr = new Uint8Array(length);
	for (let i = 0; i < length; i++) {
		arr[i] = (seed * 31 + i * 7) & 0xff;
	}
	return VSBuffer.wrap(arr);
}

function clip(id: string, seed: number, transcript: string, mime = 'audio/webm;codecs=opus'): IClip {
	return { id, audioDataUrl: encodeAudioDataUrl(bytes(seed, 1000 + seed), mime), mimeType: mime, durationSeconds: seed, transcript, createdAt: 1 };
}

function voiceNode(nodeId: string, clips: IClip[]): Record<string, unknown> {
	return { id: nodeId, label: nodeId, pipeline: [{ id: `s_${nodeId}`, component: { id: `c_${nodeId}`, type: 'voice_note', label: 'Voice Note', voiceClips: clips } }] };
}

function def(nodes: unknown[]): ISubWorkflowDefinition {
	return { id: 'WS-0002', name: 'Sub', nodeIds: nodes.map(n => (n as { id: string }).id), nodes, links: [], inputs: [], outputs: [], createdAt: 1, updatedAt: 1 };
}

function clipsOf(nodes: unknown[], nodeId: string): IClip[] {
	const node = nodes.find(n => (n as { id: string }).id === nodeId) as { pipeline: Array<{ component: { voiceClips: IClip[] } }> };
	return node.pipeline[0].component.voiceClips;
}

suite('Sub-Workflow Voice Note recordings (CI-89)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const folder = URI.from({ scheme: Schemas.inMemory, path: '/ws/WF-0001/WS-0002' });

	setup(() => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const listVoiceFiles = async (): Promise<string[]> => {
		const root = URI.joinPath(folder, '.agents', 'voice_notes');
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

	/** What the execution service does on a canvas save: externalize, write the files, write the definition, drop orphans. */
	const save = async (d: ISubWorkflowDefinition): Promise<string> => {
		const copy: ISubWorkflowDefinition = JSON.parse(JSON.stringify(d));
		const plan = externalizeVoiceNoteAudio(copy.nodes);
		await applyVoiceNoteAudioPlan(fileService, folder, plan, true);
		const text = serializeSubWorkflowDefinition(copy);
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'sub_workflow.json'), VSBuffer.fromString(text));
		return text;
	};
	/** What the canvas does on open: read the definition, then load the recording files into the clips. */
	const load = async (): Promise<ISubWorkflowDefinition> => {
		const text = (await fileService.readFile(URI.joinPath(folder, '.agents', 'sub_workflow.json'))).value.toString();
		const parsed = parseSubWorkflowDefinition(text)!;
		await hydrateVoiceNoteAudio(fileService, folder, parsed.nodes);
		return parsed;
	};

	test('paths, mime and data URL helpers', () => {
		assert.strictEqual(voiceNoteAudioRelPath('node_1', 'vclip_2', 'audio/webm;codecs=opus'), '.agents/voice_notes/node_1/vclip_2.webm');
		assert.strictEqual(voiceNoteAudioRelPath('a/../b', 'c d', 'audio/mpeg'), '.agents/voice_notes/a_b/c_d.mp3');
		assert.strictEqual(audioExtensionForMime('audio/ogg;codecs=opus'), 'ogg');
		assert.strictEqual(audioExtensionForMime(undefined), 'webm');
		assert.ok(isVoiceNoteAudioRelPath('.agents/voice_notes/n/c.webm'));
		assert.ok(!isVoiceNoteAudioRelPath('.agents/voice_notes/../ticket.md'));
		assert.ok(!isVoiceNoteAudioRelPath('.agents/sub_workflow.json'));
		assert.ok(!isVoiceNoteAudioRelPath('/etc/passwd'));
		const url = encodeAudioDataUrl(bytes(3, 1003), 'audio/webm;codecs=opus');
		assert.deepStrictEqual(parseAudioDataUrl(url)?.mime, 'audio/webm;codecs=opus');
		assert.strictEqual(base64ByteLength(parseAudioDataUrl(url)!.base64), 1003);
		assert.ok(voiceNoteClipHasAudio({ audioFile: '.agents/voice_notes/n/c.webm' }));
		assert.ok(!voiceNoteClipHasAudio({ audioDataUrl: '' }));
	});

	test('externalize: audio becomes a file reference, transcript and duration stay, input is not modified when copied', () => {
		const nodes = [voiceNode('n1', [clip('v1', 1, 'hello'), clip('v2', 2, 'world')]), { id: 'n2', pipeline: [{ component: { type: 'python' } }] }];
		const copy = JSON.parse(JSON.stringify(nodes));
		const plan = externalizeVoiceNoteAudio(copy);
		assert.deepStrictEqual(plan.writes.map(w => [w.relPath, w.bytes]), [['.agents/voice_notes/n1/v1.webm', 1001], ['.agents/voice_notes/n1/v2.webm', 1002]]);
		const clips = clipsOf(copy, 'n1');
		assert.strictEqual(clips[0].audioDataUrl, undefined);
		assert.strictEqual(clips[0].audioFile, '.agents/voice_notes/n1/v1.webm');
		assert.strictEqual(clips[0].audioBytes, 1001);
		assert.strictEqual(clips[0].transcript, 'hello');
		assert.strictEqual(clips[0].durationSeconds, 1);
		assert.ok(clipsOf(nodes, 'n1')[0].audioDataUrl, 'the original stays untouched');
		assert.deepStrictEqual(collectVoiceNoteAudioRefs(copy), ['.agents/voice_notes/n1/v1.webm', '.agents/voice_notes/n1/v2.webm']);
	});

	test('save / load round trip keeps the recordings (bytes, mime, transcript) and sub_workflow.json stays small', async () => {
		const original = def([voiceNode('n1', [clip('v1', 1, 'first'), clip('v2', 2, 'second', 'audio/webm')]), voiceNode('n2', [clip('v3', 3, '第三')])]);
		const text = await save(original);
		assert.ok(!text.includes('base64'), 'no inline audio in sub_workflow.json');
		assert.ok(text.includes('"audioFile": ".agents/voice_notes/n1/v1.webm"'));
		assert.deepStrictEqual(await listVoiceFiles(), ['n1/v1.webm', 'n1/v2.webm', 'n2/v3.webm']);
		const loaded = await load();
		for (const [nodeId, idx] of [['n1', 0], ['n1', 1], ['n2', 0]] as const) {
			const before = clipsOf(original.nodes, nodeId)[idx];
			const after = clipsOf(loaded.nodes, nodeId)[idx];
			assert.strictEqual(after.audioDataUrl, before.audioDataUrl, `${nodeId}#${idx} audio`);
			assert.strictEqual(after.transcript, before.transcript);
			assert.strictEqual(after.durationSeconds, before.durationSeconds);
		}
		// Saving the loaded canvas again writes the same definition and no file
		const res = await applyVoiceNoteAudioPlan(fileService, folder, externalizeVoiceNoteAudio(JSON.parse(JSON.stringify(loaded.nodes))), true);
		assert.deepStrictEqual(res, { written: [], copied: [], removed: [], missing: [] });
		assert.strictEqual(await save(loaded), text);
	});

	test('transcript edit, new recording, deleting a clip and deleting a node', async () => {
		await save(def([voiceNode('n1', [clip('v1', 1, 'a'), clip('v2', 2, 'b')]), voiceNode('n2', [clip('v3', 3, 'c')])]));
		const canvas = await load();
		clipsOf(canvas.nodes, 'n1')[0].transcript = 'edited';
		clipsOf(canvas.nodes, 'n1').splice(1, 1);
		clipsOf(canvas.nodes, 'n1').push(clip('v9', 9, 'new one'));
		canvas.nodes = canvas.nodes.filter(n => (n as { id: string }).id !== 'n2');
		await save(canvas);
		assert.deepStrictEqual(await listVoiceFiles(), ['n1/v1.webm', 'n1/v9.webm']);
		const reloaded = await load();
		assert.deepStrictEqual(clipsOf(reloaded.nodes, 'n1').map(c => [c.id, c.transcript, !!c.audioDataUrl]), [['v1', 'edited', true], ['v9', 'new one', true]]);
		assert.strictEqual(clipsOf(reloaded.nodes, 'n1')[1].audioDataUrl, clip('v9', 9, '').audioDataUrl);
	});

	test('a duplicated node gets its own copy of the file, also when its clips were not loaded', async () => {
		await save(def([voiceNode('n1', [clip('v1', 1, 'a')])]));
		const text = (await fileService.readFile(URI.joinPath(folder, '.agents', 'sub_workflow.json'))).value.toString();
		const notLoaded = parseSubWorkflowDefinition(text)!;
		const dup = JSON.parse(JSON.stringify(notLoaded.nodes[0]));
		dup.id = 'n1copy';
		notLoaded.nodes.push(dup);
		await save(notLoaded);
		assert.deepStrictEqual(await listVoiceFiles(), ['n1/v1.webm', 'n1copy/v1.webm']);
		const loaded = await load();
		assert.strictEqual(clipsOf(loaded.nodes, 'n1copy')[0].audioFile, '.agents/voice_notes/n1copy/v1.webm');
		assert.strictEqual(clipsOf(loaded.nodes, 'n1copy')[0].audioDataUrl, clipsOf(loaded.nodes, 'n1')[0].audioDataUrl);
		// Deleting the original keeps the copy
		loaded.nodes = loaded.nodes.filter(n => (n as { id: string }).id !== 'n1');
		await save(loaded);
		assert.deepStrictEqual(await listVoiceFiles(), ['n1copy/v1.webm']);
	});

	test('a missing file is reported and the clip keeps its reference; files outside voice_notes are never touched', async () => {
		await save(def([voiceNode('n1', [clip('v1', 1, 'a')])]));
		await fileService.del(URI.joinPath(folder, '.agents', 'voice_notes', 'n1', 'v1.webm'));
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString('# t'));
		const loaded = await load();
		const c = clipsOf(loaded.nodes, 'n1')[0];
		assert.strictEqual(c.audioDataUrl, undefined);
		assert.strictEqual(c.audioFile, '.agents/voice_notes/n1/v1.webm');
		assert.ok(voiceNoteClipHasAudio(c));
		const missing = await hydrateVoiceNoteAudio(fileService, folder, loaded.nodes);
		assert.deepStrictEqual(missing.missing, ['.agents/voice_notes/n1/v1.webm']);
		const text = await save(loaded);
		assert.ok(text.includes('"audioFile": ".agents/voice_notes/n1/v1.webm"'));
		assert.ok(await fileService.exists(URI.joinPath(folder, '.agents', 'ticket.md')));
		// A reference outside voice_notes (hand-edited) is dropped, never read
		const evil = def([voiceNode('n1', [{ id: 'v1', audioFile: '.agents/ticket.md', createdAt: 1 }])]);
		const plan = externalizeVoiceNoteAudio(evil.nodes);
		assert.deepStrictEqual(plan.referenced, []);
		assert.strictEqual(clipsOf(evil.nodes, 'n1')[0].audioFile, undefined);
	});

	test('a legacy (profile storage) definition still drops the audio; serialize keeps file references', () => {
		const withFile = def([voiceNode('n1', [{ id: 'v1', audioFile: '.agents/voice_notes/n1/v1.webm', audioBytes: 5, transcript: 't', createdAt: 1 }, clip('v2', 2, 'x')])]);
		const { cleaned, changed } = stripHeavyMediaFromSubWorkflow(withFile);
		assert.ok(changed);
		assert.strictEqual(clipsOf(cleaned.nodes, 'n1')[1].audioDataUrl, undefined);
		const text = serializeSubWorkflowDefinition(withFile);
		assert.ok(text.includes('.agents/voice_notes/n1/v1.webm'));
		assert.ok(!text.includes('base64'));
	});
});
