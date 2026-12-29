/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { stringHash } from '../../../base/common/hash.js';
import { IMcpServerVariable, McpServerVariableType } from '../../mcp/common/mcpPlatformTypes.js';
import { localize } from '../../../nls.js';
import { IMcpServerSpec } from './anyagentMcpTypes.js';

/** Shown in place of anything secret. */
export const MASK = '••••';

/** Names of settings that are about a key without holding one. */
const NOT_A_SECRET_NAME = /(max|limit|count|budget|num)[-_]?tokens?|tokens?[-_]?(max|limit|count|budget)|max_\w*tokens|[-_](path|file|dir|name|id|url|uri|type)$/i;
const SECRET_NAME = /authorization|cookie|token|secret|passwo?r?d|passphrase|api[-_]?key|access[-_]?key|private[-_]?key|credential|signature|bearer/i;
const SECRET_NAME_WORD = /(^|[-_.])(key|pat|auth|pwd|pass|jwt|sig)$/i;

/** Key formats of well-known providers: enough to recognise them in the middle of a text. */
const KNOWN_KEY_SHAPE = /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_[A-Za-z0-9_]{16,}|\bglpat-[A-Za-z0-9_-]{12,}|\bxox[abeprs]-[A-Za-z0-9-]{10,}|\bA(?:KIA|SIA)[A-Z0-9]{12,}|\bAIza[A-Za-z0-9_-]{20,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_.-]{8,}|\bnpm_[A-Za-z0-9]{20,}|\bhf_[A-Za-z0-9]{16,}/;
const AUTH_SCHEME = /\b(Bearer|Basic|Token|ApiKey)\s+([^\s"',;<>]+)/i;

/** `${env:NAME}`, `${NAME}`, `${input:id}`: a reference, not a value. */
const REFERENCE = /\$\{[^}]*\}/g;

export function isSecretName(name: string): boolean {
	return !NOT_A_SECRET_NAME.test(name) && (SECRET_NAME.test(name) || SECRET_NAME_WORD.test(name));
}

/** Only references (and the word before them, like `Bearer`), so there is nothing to hide. */
function isReferenceOnly(value: string): boolean {
	return value.replace(REFERENCE, '').replace(/^\s*(bearer|basic|token|apikey)\b/i, '').trim() === '';
}

/** A long run of letters and digits mixed, as keys are. Paths, addresses and package names are not. */
function isLongRandom(value: string): boolean {
	return value.length >= 32 && /^[A-Za-z0-9+_=~-]+$/.test(value) && /[A-Za-z]/.test(value) && (value.match(/\d/g)?.length ?? 0) >= 4;
}

export function isSecretValue(value: string): boolean {
	return !isReferenceOnly(value) && (KNOWN_KEY_SHAPE.test(value) || AUTH_SCHEME.test(value) || isLongRandom(value));
}

function isSecretPair(name: string, value: string): boolean {
	return !isReferenceOnly(value) && (isSecretName(name) || isSecretValue(value));
}

export interface IMcpSecret {
	/** The id of the input that stands for the value in the saved file. */
	readonly inputId: string;
	/** What the value is, for the question and the messages: never the value. */
	readonly label: string;
	readonly value: string;
}

export interface IMcpSecretsResult {
	/** The same server with every secret replaced by `${input:...}`. Safe to save and to show. */
	readonly spec: IMcpServerSpec;
	readonly secrets: readonly IMcpSecret[];
	readonly inputs: readonly IMcpServerVariable[];
}

function idPart(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'value';
}

/**
 * The part of an input id that belongs to the place a value is sent to. A key that was saved for one server is so
 * never used for another one that is added later with the same name.
 */
export function destinationId(spec: Pick<IMcpServerSpec, 'url' | 'command' | 'args'>): string {
	const place = spec.url ? /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(spec.url)?.[0].toLowerCase() ?? spec.url : [spec.command, ...(spec.args ?? []).filter(a => !a.startsWith('-') && !isSecretValue(a)).slice(0, 1)].join(' ');
	return (stringHash(place, 0) >>> 0).toString(36);
}

/** Takes every secret out of a server definition. What is left holds placeholders only. */
export function takeOutSecrets(spec: IMcpServerSpec): IMcpSecretsResult {
	const secrets: IMcpSecret[] = [];
	const inputs: IMcpServerVariable[] = [...spec.inputs ?? []];
	const used = new Set(inputs.map(i => i.id));

	const replace = (what: string, value: string): string => {
		const base = `mcp-${idPart(spec.name)}-${idPart(what)}-${destinationId(spec)}`;
		let inputId = base;
		for (let n = 2; used.has(inputId); n++) {
			inputId = `${base}-${n}`;
		}
		used.add(inputId);
		const label = localize('anyagentMcp.secretLabel', "{0} for the MCP server {1}", what, spec.name);
		secrets.push({ inputId, label, value });
		inputs.push({ id: inputId, type: McpServerVariableType.PROMPT, description: label, password: true });
		return `\${input:${inputId}}`;
	};

	const record = (values: Readonly<Record<string, string>> | undefined) => values && Object.fromEntries(Object.entries(values).map(([name, value]) => {
		return [name, isSecretPair(name, value) ? replace(name, value) : value];
	}));

	return {
		spec: {
			...spec,
			env: record(spec.env),
			headers: record(spec.headers),
			args: spec.args && takeOutOfArgs(spec.args, replace),
			url: spec.url && takeOutOfUrl(spec.url, replace),
		},
		secrets,
		inputs,
	};
}

function takeOutOfArgs(args: readonly string[], replace: (what: string, value: string) => string): string[] {
	const result: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const previous = i > 0 ? args[i - 1] : '';
		const header = /^([A-Za-z0-9-]+):\s*(.+)$/.exec(arg);
		const pair = /^(-{0,2}[A-Za-z][\w.-]*)=(.+)$/s.exec(arg);
		if (/^https?:\/\//i.test(arg)) {
			result.push(takeOutOfUrl(arg, replace));
		} else if (header && isSecretPair(header[1], header[2])) {
			result.push(`${header[1]}: ${replace(header[1], header[2])}`);
		} else if (pair && isSecretPair(pair[1].replace(/^-+/, ''), pair[2])) {
			result.push(`${pair[1]}=${replace(pair[1].replace(/^-+/, ''), pair[2])}`);
		} else if (/^--?[A-Za-z]/.test(previous) && !previous.includes('=') && !arg.startsWith('-') && isSecretName(previous.replace(/^-+/, '')) && !isReferenceOnly(arg)) {
			result.push(replace(previous.replace(/^-+/, ''), arg));
		} else if (isSecretValue(arg)) {
			result.push(replace(localize('anyagentMcp.argument', "argument {0}", i + 1), arg));
		} else {
			result.push(arg);
		}
	}
	return result;
}

function takeOutOfUrl(url: string, replace: (what: string, value: string) => string): string {
	const [, base, query, hash] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(url) ?? [undefined, url, undefined, undefined];
	const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(base)?.[0] ?? '';
	const path = base.slice(origin.length).split('/').map(part => isSecretValue(part) ? replace('address key', part) : part).join('/');
	const search = query?.slice(1).split('&').map(part => {
		const at = part.indexOf('=');
		const name = at < 0 ? part : part.slice(0, at);
		const value = at < 0 ? '' : part.slice(at + 1);
		return value && isSecretPair(name, value) ? `${name}=${replace(name, value)}` : part;
	}).join('&');
	return origin + path + (search ? `?${search}` : '') + (hash ?? '');
}

/**
 * Hides everything that looks like a key in a text that is shown or logged (errors, addresses, command lines).
 * `known`: values that are certainly secret and are hidden wherever they appear.
 */
export function maskSecrets(text: string, known: readonly string[] = []): string {
	let result = text;
	for (const value of known) {
		if (value.length >= 4) {
			result = result.split(value).join(MASK);
		}
	}
	return result
		.replace(new RegExp(AUTH_SCHEME.source, 'gi'), (all, scheme: string, value: string) => /^\$\{/.test(value) || !/[\d._=-]|.{16,}/.test(value) ? all : `${scheme} ${MASK}`)
		.replace(new RegExp(KNOWN_KEY_SHAPE.source, 'g'), MASK)
		.replace(/(https?:\/\/)[^\s/@"']+@/gi, `$1${MASK}@`)
		.replace(/(["']?)([A-Za-z][\w.-]*)\1(\s*(?:=|:(?!\/\/))\s*)(["']?)([^\s"'&,;}]+)\4/g, (all, quote: string, name: string, equals: string, valueQuote: string, value: string) => {
			if (value.startsWith('${') || value.startsWith(MASK) || /^(bearer|basic|token|apikey)$/i.test(value) || !isSecretName(name)) {
				return all;
			}
			// Prose such as `Authorization: missing` stays readable.
			return /[:]/.test(equals) && !quote && !valueQuote && !/\d/.test(value) && value.length < 16 ? all : `${quote}${name}${quote}${equals}${valueQuote}${MASK}${valueQuote}`;
		})
		.replace(/[A-Za-z0-9+_=~-]{32,}/g, value => isLongRandom(value) && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value) ? MASK : value);
}
