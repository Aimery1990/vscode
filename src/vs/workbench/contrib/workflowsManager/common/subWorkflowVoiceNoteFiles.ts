/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import {
	audioMimeForFileName,
	decodeAudioDataUrl,
	encodeAudioDataUrl,
	forEachVoiceNoteClip,
	isVoiceNoteAudioRelPath,
	IVoiceNoteAudioPlan,
	SUB_WORKFLOW_VOICE_NOTES_REL_DIR
} from './subWorkflowVoiceNotes.js';

/**
 * IO side of the Voice Note recordings of a Sub-Workflow ticket (CI-89): writes the recording files a save needs,
 * removes the ones no clip references any more, and loads them back into clips for the canvas. Paths are relative to
 * the ticket folder; only paths inside `.agents/voice_notes/` are ever touched.
 */

function joinRel(folderUri: URI, relPath: string): URI {
	return URI.joinPath(folderUri, ...relPath.split('/'));
}

async function sizeOf(fileService: IFileService, uri: URI): Promise<number | undefined> {
	try {
		const stat = await fileService.stat(uri);
		return stat.isFile ? stat.size : undefined;
	} catch {
		return undefined;
	}
}

export interface IVoiceNoteFilesResult {
	written: string[];
	copied: string[];
	removed: string[];
	/** Copies whose source file was missing (the clip keeps its reference; nothing to play). */
	missing: string[];
}

/**
 * Makes the files match `plan`: writes each recording (skipped when the file already has that size: a clip's audio
 * never changes once recorded), copies moved references, then, when `removeOrphans`, deletes every file under
 * `.agents/voice_notes/` that no clip references (a deleted clip or node) and the folders left empty. Deleted files go
 * to the trash when the file system supports it.
 */
export async function applyVoiceNoteAudioPlan(fileService: IFileService, folderUri: URI, plan: IVoiceNoteAudioPlan, removeOrphans: boolean): Promise<IVoiceNoteFilesResult> {
	const result: IVoiceNoteFilesResult = { written: [], copied: [], removed: [], missing: [] };
	for (const write of plan.writes) {
		if (!isVoiceNoteAudioRelPath(write.relPath)) {
			continue;
		}
		const target = joinRel(folderUri, write.relPath);
		if (await sizeOf(fileService, target) === write.bytes) {
			continue;
		}
		const bytes = decodeAudioDataUrl(write.dataUrl);
		if (!bytes) {
			continue;
		}
		await fileService.writeFile(target, bytes);
		result.written.push(write.relPath);
	}
	for (const copy of plan.copies) {
		if (!isVoiceNoteAudioRelPath(copy.fromRelPath) || !isVoiceNoteAudioRelPath(copy.toRelPath)) {
			continue;
		}
		const from = joinRel(folderUri, copy.fromRelPath);
		const to = joinRel(folderUri, copy.toRelPath);
		const fromSize = await sizeOf(fileService, from);
		if (fromSize === undefined) {
			if (await sizeOf(fileService, to) === undefined) {
				result.missing.push(copy.fromRelPath);
			}
			continue;
		}
		if (await sizeOf(fileService, to) === fromSize) {
			continue;
		}
		await fileService.copy(from, to, true);
		result.copied.push(copy.toRelPath);
	}
	if (removeOrphans) {
		result.removed.push(...await removeOrphanVoiceNoteFiles(fileService, folderUri, plan.referenced));
	}
	return result;
}

/** Deletes the files under `.agents/voice_notes/` that are not in `referenced`, and the folders left empty. */
export async function removeOrphanVoiceNoteFiles(fileService: IFileService, folderUri: URI, referenced: readonly string[]): Promise<string[]> {
	const root = joinRel(folderUri, SUB_WORKFLOW_VOICE_NOTES_REL_DIR);
	let rootStat;
	try {
		rootStat = await fileService.resolve(root);
	} catch {
		return [];
	}
	const keep = new Set(referenced);
	const removed: string[] = [];
	const del = async (uri: URI, recursive: boolean) => {
		try {
			await fileService.del(uri, { recursive, useTrash: true });
		} catch {
			await fileService.del(uri, { recursive, useTrash: false });
		}
	};
	for (const nodeDir of rootStat.children || []) {
		const nodeRel = `${SUB_WORKFLOW_VOICE_NOTES_REL_DIR}/${nodeDir.name}`;
		if (!nodeDir.isDirectory) {
			if (!keep.has(nodeRel)) {
				await del(nodeDir.resource, false);
				removed.push(nodeRel);
			}
			continue;
		}
		let nodeStat;
		try {
			nodeStat = await fileService.resolve(nodeDir.resource);
		} catch {
			continue;
		}
		let kept = 0;
		for (const file of nodeStat.children || []) {
			const rel = `${nodeRel}/${file.name}`;
			if (keep.has(rel)) {
				kept++;
				continue;
			}
			await del(file.resource, true);
			removed.push(rel);
		}
		if (kept === 0) {
			await del(nodeDir.resource, true);
		}
	}
	return removed;
}

/** Reads one recording file as a data URL; `undefined` when it is missing or unsafe. */
export async function readVoiceNoteAudioDataUrl(fileService: IFileService, folderUri: URI, relPath: string, mimeType?: string): Promise<string | undefined> {
	if (!isVoiceNoteAudioRelPath(relPath)) {
		return undefined;
	}
	try {
		const content = await fileService.readFile(joinRel(folderUri, relPath));
		return encodeAudioDataUrl(content.value, mimeType || audioMimeForFileName(relPath));
	} catch {
		return undefined;
	}
}

/**
 * Loads the recordings referenced by the clips of `nodes` into the clips (`audioDataUrl`, in place; the reference is
 * kept so the next save knows the file). Clips that already have their audio are left alone. Returns how many clips got
 * their audio and which references had no file.
 */
export async function hydrateVoiceNoteAudio(fileService: IFileService, folderUri: URI, nodes: readonly unknown[] | undefined): Promise<{ loaded: number; missing: string[] }> {
	const clips: unknown[] = [];
	forEachVoiceNoteClip(nodes, clip => clips.push(clip));
	return hydrateVoiceClipList(fileService, folderUri, clips);
}

/** {@link hydrateVoiceNoteAudio} for a plain list of clips (a ticket's Voice Note component, CI-92). */
export async function hydrateVoiceClipList(fileService: IFileService, folderUri: URI, clips: readonly unknown[] | undefined): Promise<{ loaded: number; missing: string[] }> {
	let loaded = 0;
	const missing: string[] = [];
	for (const raw of Array.isArray(clips) ? clips : []) {
		if (!raw || typeof raw !== 'object') {
			continue;
		}
		const clip = raw as { audioDataUrl?: string; audioFile?: string; mimeType?: string };
		if (clip.audioDataUrl || !isVoiceNoteAudioRelPath(clip.audioFile)) {
			continue;
		}
		const dataUrl = await readVoiceNoteAudioDataUrl(fileService, folderUri, clip.audioFile, clip.mimeType);
		if (dataUrl) {
			clip.audioDataUrl = dataUrl;
			loaded++;
		} else {
			missing.push(clip.audioFile);
		}
	}
	return { loaded, missing };
}
