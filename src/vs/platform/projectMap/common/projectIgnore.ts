/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-192 (ANYAG-0848): which files the project map leaves out. The rules of .gitignore files (every folder may have
 * one; a later rule wins; "!" takes a file back in; a rule ending in "/" is for folders only; a rule with a "/" inside
 * is taken from the folder of its .gitignore), plus the folders and files that are never worth mapping (dependencies,
 * build output, caches, binary files).
 */

export interface IIgnoreRule {
	readonly re: RegExp;
	readonly negate: boolean;
	readonly dirOnly: boolean;
}

function globToRegex(glob: string): string {
	let out = '';
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === '*') {
			if (glob[i + 1] === '*') {
				// "**/" = any folders (or none); "**" elsewhere = anything
				if (glob[i + 2] === '/') {
					out += '(?:.*/)?';
					i += 2;
				} else {
					out += '.*';
					i++;
				}
			} else {
				out += '[^/]*';
			}
		} else if (c === '?') {
			out += '[^/]';
		} else if (c === '[') {
			const end = glob.indexOf(']', i + 1);
			if (end > i) {
				const body = glob.slice(i + 1, end).replace(/\\/g, '\\\\');
				out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
				i = end;
			} else {
				out += '\\[';
			}
		} else if (c === '\\' && i + 1 < glob.length) {
			out += glob[++i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
		} else {
			out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		}
	}
	return out;
}

/** The rules of one .gitignore text (paths are matched relative to the folder of that file, with "/" separators). */
export function parseIgnoreFile(text: string): IIgnoreRule[] {
	const rules: IIgnoreRule[] = [];
	for (const raw of text.split(/\r?\n/)) {
		let line = raw.replace(/(?<!\\)\s+$/, '');
		if (!line || line.startsWith('#')) {
			continue;
		}
		let negate = false;
		if (line.startsWith('!')) {
			negate = true;
			line = line.slice(1);
		}
		let dirOnly = false;
		if (line.endsWith('/')) {
			dirOnly = true;
			line = line.replace(/\/+$/, '');
		}
		if (!line) {
			continue;
		}
		const anchored = line.includes('/');
		line = line.replace(/^\//, '');
		try {
			rules.push({ re: new RegExp(`^${anchored ? '' : '(?:.*/)?'}${globToRegex(line)}$`), negate, dirOnly });
		} catch {
			// a rule that cannot be read is left out
		}
	}
	return rules;
}

/** The rules of the .gitignore files above an entry: `base` is the folder of each file relative to the project ('' = the project folder). */
export interface IIgnoreLayer {
	readonly base: string;
	readonly rules: readonly IIgnoreRule[];
}

/** True when the .gitignore files leave `rel` (path relative to the project folder) out. */
export function isIgnored(layers: readonly IIgnoreLayer[], rel: string, isDir: boolean): boolean {
	let ignored = false;
	for (const layer of layers) {
		if (layer.base && !rel.startsWith(`${layer.base}/`)) {
			continue;
		}
		const sub = layer.base ? rel.slice(layer.base.length + 1) : rel;
		for (const rule of layer.rules) {
			if ((!rule.dirOnly || isDir) && rule.re.test(sub)) {
				ignored = !rule.negate;
			}
		}
	}
	return ignored;
}

/** UI-181 (ANYAG-0896): the hidden folder at a folder's root that holds its index (`<folder>/.anyagent/index/`); never indexed. */
export const FOLDER_INDEX_DIR = '.anyagent';

/** Folders never mapped: version control, dependencies, build output, caches. */
export const NEVER_MAPPED_FOLDERS: ReadonlySet<string> = new Set([
	'.git', '.hg', '.svn', 'node_modules', 'bower_components', 'out', 'dist', '.build', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache',
	'.gradle', '.idea', '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache', '.terraform', 'Pods', 'DerivedData', '.dart_tool', '.nyc_output'
]);

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set((
	'png jpg jpeg gif bmp ico icns webp tif tiff psd svgz heic avif pdf zip gz tgz bz2 xz 7z rar tar jar war ear class dex apk ipa dmg iso exe dll so dylib a o obj lib node wasm pyc pyo ' +
	'ttf otf woff woff2 eot mp3 mp4 m4a m4v mov avi mkv webm wav flac ogg opus bin dat db sqlite sqlite3 mdb pdb idx pack doc docx xls xlsx ppt pptx key numbers pages asar snap vsix nupkg ' +
	'pkl npy npz onnx pt safetensors parquet arrow DS_Store'
).split(' ').map(e => e.toLowerCase()));

/** True when a file name says it is a binary file (its content is not read). */
export function isBinaryName(name: string): boolean {
	const dot = name.lastIndexOf('.');
	return name === '.DS_Store' || (dot >= 0 && BINARY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase()));
}

/** True when a file name says it is generated (lock files, minified bundles, source maps): listed, but no outline. */
export function isGeneratedName(name: string): boolean {
	return /(?:^package-lock\.json$|^yarn\.lock$|^pnpm-lock\.yaml$|^Cargo\.lock$|^poetry\.lock$|^Pipfile\.lock$|^composer\.lock$|^Gemfile\.lock$|^go\.sum$|\.min\.(?:js|css)$|\.map$|\.snap$|\.bundle\.js$|\.generated\.\w+$|\.g\.(?:cs|dart)$|\.pb\.(?:go|cc|h)$|_pb2\.py$)/.test(name);
}
