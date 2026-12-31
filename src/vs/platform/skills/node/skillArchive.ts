/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createWriteStream, promises as fs } from 'fs';
import { pipeline, type Readable } from 'stream';
import { promisify } from 'util';
import type { Entry, ZipFile } from 'yauzl';
import { basename, dirname, join } from '../../../base/common/path.js';
import { isSafeSkillPath, isSkillScript, ISkillFile, SKILL_LIMITS } from '../common/skills.js';

/*
 * CI-210: unpacks the skills of a zip, or copies those of a folder, into a new folder. Only plain files are written: no
 * links, no git data, no path that leaves the folder, never over a file that is there, and not more than SKILL_LIMITS.
 */

export interface IUnpackedSkill {
	/** Its folder in the source, with '/'; '' is all of it. */
	readonly path: string;
	readonly folder: string;
	readonly text: string;
	readonly openai?: string;
	readonly license?: string;
	readonly files: readonly ISkillFile[];
}

export interface IUnpacked {
	readonly skills: readonly IUnpackedSkill[];
	readonly leftOut: readonly string[];
	readonly license?: string;
}

/** One file or link of a source. */
interface IItem {
	readonly path: string;
	readonly size: number;
	readonly link?: boolean;
	readonly executable: boolean;
	open(): Promise<Readable>;
}

const isSkillFile = (path: string) => /^skill\.md$/i.test(basename(path));
const inFolder = (path: string, folder: string) => !folder || path.startsWith(`${folder}/`);
const folderOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const LICENSE_FILE = /^(?:licen[cs]e|copying)(?:[.-][\w.-]+)?$/i;
/** As much of a licence as names it. */
const LICENSE_START = 2000;
const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** The folders with a SKILL.md, without those inside another skill (the whole source can be a skill beside others). */
export function skillFoldersIn(paths: readonly string[]): string[] {
	const all = [...new Set(paths.filter(isSkillFile).map(folderOf))].sort((a, b) => a < b ? -1 : 1);
	return all.filter(f => !all.some(o => o && o !== f && f.startsWith(`${o}/`)));
}

async function take(items: readonly IItem[], within: string, target: string): Promise<IUnpacked> {
	const leftOut: string[] = [];
	const skills: IUnpackedSkill[] = [];
	const files = items.filter(i => !i.link && !i.path.split('/').some(s => s.toLowerCase() === '.git'));
	let total = 0;
	let number = 0;
	for (const path of skillFoldersIn(files.filter(i => inFolder(i.path, within)).map(i => i.path))) {
		const name = path || 'The skill';
		const own = files.filter(i => inFolder(i.path, path));
		const bytes = own.reduce((sum, i) => sum + i.size, 0);
		const text = own.find(i => isSkillFile(i.path) && folderOf(i.path) === path)!;
		if (own.length > SKILL_LIMITS.skillFiles || bytes > SKILL_LIMITS.skillBytes) {
			leftOut.push(`${name} was left out: it has ${own.length} files with ${megabytes(bytes)}. A skill can have ${SKILL_LIMITS.skillFiles} files with ${megabytes(SKILL_LIMITS.skillBytes)}.`);
			continue;
		}
		if (text.size > SKILL_LIMITS.skillText) {
			leftOut.push(`${name} was left out: its SKILL.md is larger than ${megabytes(SKILL_LIMITS.skillText)}.`);
			continue;
		}
		total += bytes;
		if (total > SKILL_LIMITS.unpacked) {
			throw new Error(`These skills are larger than ${megabytes(SKILL_LIMITS.unpacked)} together. Use the address of one skill folder.`);
		}
		const folder = join(target, String(++number));
		await fs.mkdir(folder, { recursive: true });
		const written: ISkillFile[] = [];
		const names = new Set<string>();
		let twice: string | undefined;
		for (const item of own) {
			// (SKILL.md is written with this name, also when the source spells it otherwise)
			const at = item === text ? 'SKILL.md' : path ? item.path.slice(path.length + 1) : item.path;
			// (names that differ only in upper and lower case, or in how an accent is written, are one file on a Mac)
			const key = at.normalize('NFC').toLowerCase();
			if (names.has(key)) {
				twice = at;
				break;
			}
			names.add(key);
			const file = join(folder, at);
			await fs.mkdir(dirname(file), { recursive: true });
			await promisify(pipeline)(await item.open(), createWriteStream(file, { flags: 'wx', mode: item.executable ? 0o755 : 0o644 }));
			written.push({ path: at, size: item.size, ...(isSkillScript(at, item.executable) ? { script: true } : {}) });
		}
		if (twice) {
			await fs.rm(folder, { recursive: true, force: true });
			leftOut.push(`${name} was left out: it has two files with the name ${twice}.`);
			continue;
		}
		const links = items.filter(i => i.link && inFolder(i.path, path)).length;
		if (links) {
			leftOut.push(`${name}: ${links === 1 ? '1 link to another place was' : `${links} links to other places were`} left out.`);
		}
		const openai = written.find(f => /^agents\/openai\.ya?ml$/.test(f.path) && f.size <= SKILL_LIMITS.skillText);
		const license = written.find(f => LICENSE_FILE.test(f.path) && f.size <= SKILL_LIMITS.skillText);
		skills.push({
			path, folder, files: written.sort((a, b) => a.path < b.path ? -1 : 1),
			text: await fs.readFile(join(folder, 'SKILL.md'), 'utf8'),
			...(openai ? { openai: await fs.readFile(join(folder, openai.path), 'utf8') } : {}),
			...(license ? { license: (await fs.readFile(join(folder, license.path), 'utf8')).slice(0, LICENSE_START) } : {})
		});
	}
	const license = files.find(f => LICENSE_FILE.test(f.path) && f.size <= SKILL_LIMITS.skillText);
	return { skills, leftOut, ...(license ? { license: await beginningOf(license) } : {}) };
}

async function beginningOf(item: IItem): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of await item.open()) {
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString('utf8').slice(0, LICENSE_START);
}

/** The skills of a zip of GitHub (its one top folder is taken off) below `within`. */
export async function unpackSkills(zipFile: string, within: string, target: string): Promise<IUnpacked> {
	const { open } = await import('yauzl');
	const zip = await new Promise<ZipFile>((done, failed) => open(zipFile, { lazyEntries: true, autoClose: false }, (err, z) => err || !z ? failed(new Error(`The download is damaged. Original error: ${err?.message}`)) : done(z)));
	try {
		const items: IItem[] = [];
		await new Promise<void>((done, failed) => {
			// (it also refuses names that lead out of the folder)
			zip.once('error', err => failed(new Error(`Nothing was added: this download is damaged or holds a path that leads out of its folder. Original error: ${err.message}`)));
			zip.once('end', done);
			zip.on('entry', (entry: Entry) => {
				const path = entry.fileName.replace(/^[^/]*\//, '');
				if (path && !path.endsWith('/')) {
					if (!isSafeSkillPath(path)) {
						failed(new Error(`Nothing was added: this download holds a path that leads out of its folder: ${entry.fileName}`));
						return;
					}
					const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
					const type = mode & 0o170000;
					items.push({
						path, size: entry.uncompressedSize, link: type !== 0 && type !== 0o100000, executable: (mode & 0o111) !== 0,
						open: () => new Promise((opened, wrong) => zip.openReadStream(entry, (err, stream) => err || !stream ? wrong(err ?? new Error(path)) : opened(stream)))
					});
				}
				zip.readEntry();
			});
			zip.readEntry();
		});
		return await take(items, within, target);
	} finally {
		zip.close();
	}
}

/** Folders of a computer that hold no skills and can be very large. */
const NOT_LOOKED_IN = new Set(['.git', 'node_modules']);
const MAX_DEPTH = 12;
const MAX_ITEMS = 20_000;

/** The skills in a folder of this computer. Links in it are not followed. */
export async function copySkills(source: string, target: string): Promise<IUnpacked> {
	const { createReadStream } = await import('fs');
	const root = await fs.realpath(source);
	const items: IItem[] = [];
	const walk = async (dir: string, at: string, depth: number): Promise<void> => {
		for (const e of await fs.readdir(dir, { withFileTypes: true })) {
			const full = join(dir, e.name);
			const path = at ? `${at}/${e.name}` : e.name;
			if (items.length > MAX_ITEMS) {
				throw new Error(`This folder holds more than ${MAX_ITEMS} files. Choose the folder of the skill.`);
			}
			if (e.isDirectory()) {
				if (!NOT_LOOKED_IN.has(e.name) && depth < MAX_DEPTH) {
					await walk(full, path, depth + 1);
				}
			} else if (e.isSymbolicLink()) {
				items.push({ path, size: 0, link: true, executable: false, open: async () => createReadStream(full) });
			} else if (e.isFile()) {
				const s = await fs.stat(full);
				items.push({ path, size: s.size, executable: (s.mode & 0o111) !== 0, open: async () => createReadStream(full) });
			}
		}
	};
	await walk(root, '', 0);
	return take(items, '', target);
}
