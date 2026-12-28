/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IPath, posix } from '../../../../base/common/path.js';
import type { IPermissionRequest } from './permissionRequest.js';

/*
 * CI-284: whether a web request that sends data, and that nobody answers, may be sent once: only when it is an HTTP
 * Request card of the run's own workspace, setting for setting, and the file that holds this card was last written before
 * the run started. A card the AI made or changed in the run is in a newer file. What is not certain is not allowed.
 */

const RUN_COMPONENT = 'anyagent_run_component';

/** The files of a ticket folder's `.agents` that hold cards; the long values are in `fields/*.txt`. */
const CARD_FILES = ['template_snapshot.json', 'workflow_flowchart.json', 'sub_workflow.json', 'ticket.md'];
const SKIPPED = new Set(['node_modules', 'attachments', 'worklogs', 'fields', 'dist', 'build', 'out', 'target', 'venv', 'vendor', '__pycache__']);
const MAX_FOLDERS = 2000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

export interface IOwnApiHost {
	/** What is in a folder, links left out; [] when it cannot be read. `mtime`: when a file was last written (ms). */
	list(path: string): Promise<readonly { readonly name: string; readonly folder: boolean; readonly mtime: number; readonly size: number }[]>;
	/** The text of a file and when it was last written, or undefined. */
	text(path: string): Promise<{ readonly text: string; readonly mtime: number } | undefined>;
}

const str = (v: unknown) => typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v);

function pairs(v: unknown): string[][] {
	return (Array.isArray(v) ? v : []).filter(p => p && typeof p === 'object' && p.enabled !== false && p.key).map(p => [str(p.key), str(p.value)]);
}

/** What a card sends, as one text to compare; undefined when it has no address. */
export function apiRequestOf(config: Readonly<Record<string, unknown>>): string | undefined {
	const url = str(config.httpUrl).trim();
	if (!url) {
		return undefined;
	}
	const auth = str(config.httpAuthType).toLowerCase() || 'none';
	const body = str(config.httpBodyType).toLowerCase() || 'none';
	return JSON.stringify([
		str(config.httpMethod).trim().toUpperCase() || 'GET', url, pairs(config.httpParams), pairs(config.httpHeaders), auth,
		auth === 'bearer' ? [str(config.httpAuthToken)]
			: auth === 'api_key' ? [str(config.httpApiKeyName), str(config.httpApiKeyValue), str(config.httpApiKeyLocation).toLowerCase() || 'header']
				: auth === 'basic' ? [str(config.httpAuthUsername), str(config.httpAuthPassword)] : [],
		body, body === 'none' ? '' : str(config.httpBodyContent)
	]);
}

/** Every HTTP Request card in a parsed file. */
function* cardsIn(value: unknown, depth = 0): Iterable<Record<string, unknown>> {
	if (!value || typeof value !== 'object' || depth > 40) {
		return;
	}
	if (!Array.isArray(value) && typeof (value as Record<string, unknown>).httpUrl === 'string') {
		yield value as Record<string, unknown>;
	}
	for (const v of Object.values(value)) {
		yield* cardsIn(v, depth + 1);
	}
}

function parsed(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** Whether the text of a card file holds this request. */
export function holdsApiRequest(name: string, text: string, wanted: string): boolean {
	if (!text.includes('httpUrl')) {
		return false;
	}
	// ticket.md: a short value is on the line of its field
	const values = name === 'ticket.md' ? text.split('\n').map(l => /^\s*- \*\*.+?\*\*:\s*(\{.*\})\s*$/.exec(l)?.[1]).filter(v => v !== undefined).map(parsed) : [parsed(text)];
	return values.some(v => [...cardsIn(v)].some(c => apiRequestOf(c) === wanted));
}

/** The request a call sends, when it goes where the card's own settings say: `inputs` may fill the body only. */
export function apiCallOf(r: Pick<IPermissionRequest, 'kind' | 'missing' | 'tool' | 'args'>): string | undefined {
	if (r.kind !== 'permission' || r.missing !== 'web.request' || r.tool !== RUN_COMPONENT) {
		return undefined;
	}
	const args = parsed(r.args) as { type?: unknown; config?: unknown; inputs?: unknown } | undefined;
	const config = args?.config as Record<string, unknown> | undefined;
	if (!config || typeof config !== 'object' || Array.isArray(config) || str(args!.type).trim().toLowerCase() !== 'http_request') {
		return undefined;
	}
	const inputs = JSON.stringify(args!.inputs ?? {});
	if (inputs !== '{}') {
		const fixed = JSON.stringify([config.httpUrl, config.httpParams, config.httpHeaders, config.httpAuthToken, config.httpApiKeyName, config.httpApiKeyValue, config.httpAuthUsername, config.httpAuthPassword]);
		if (/\{/.test(fixed.replace(/\{\{credential:[^{}]*\}\}/g, '').replace(/\{"(?:key|value|enabled|id)":/g, '')) || inputs.includes('{{')) {
			return undefined;
		}
	}
	return apiRequestOf(config);
}

export class OwnApiCheck {
	/** `folder`: the folder of the run's own workspace. `started`: when the run (or the chat) started. */
	constructor(private readonly host: IOwnApiHost, private readonly folder: () => string | undefined | Promise<string | undefined>, private readonly started = Date.now(), private readonly path: IPath = posix) { }

	/** Whether this request sends what a card of the own workspace, older than the run, sends. */
	async allows(r: Pick<IPermissionRequest, 'kind' | 'missing' | 'tool' | 'args'>): Promise<boolean> {
		const wanted = apiCallOf(r);
		try {
			const folder = wanted && await this.folder();
			return !!folder && await this.find(folder, wanted);
		} catch {
			return false;
		}
	}

	private async find(root: string, wanted: string): Promise<boolean> {
		const open = [root];
		for (let looked = 0; open.length && looked < MAX_FOLDERS; looked++) {
			const folder = open.shift()!;
			for (const e of await this.host.list(folder)) {
				if (!e.folder) {
					continue;
				}
				const at = this.path.join(folder, e.name);
				if (e.name === '.agents') {
					if (await this.inTicket(at, wanted)) {
						return true;
					}
				} else if (!e.name.startsWith('.') && !SKIPPED.has(e.name)) {
					open.push(at);
				}
			}
		}
		return false;
	}

	private async inTicket(agents: string, wanted: string): Promise<boolean> {
		const here = await this.host.list(agents);
		const files = here.filter(e => !e.folder && CARD_FILES.includes(e.name)).map(e => ({ ...e, at: this.path.join(agents, e.name) }));
		if (here.some(e => e.folder && e.name === 'fields')) {
			const fields = this.path.join(agents, 'fields');
			files.push(...(await this.host.list(fields)).filter(e => !e.folder && e.name.endsWith('.txt')).map(e => ({ ...e, at: this.path.join(fields, e.name) })));
		}
		for (const f of files) {
			if (f.mtime < this.started && f.size <= MAX_FILE_BYTES) {
				const now = await this.host.text(f.at);
				if (now && now.mtime < this.started && holdsApiRequest(f.name, now.text, wanted)) {
					return true;
				}
			}
		}
		return false;
	}
}
