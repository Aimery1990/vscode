/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ALIYUN_PROVIDER_ID, getDefaultBaseUrl, isOpenAICompatibleProvider } from './agentsManager.js';

/*
 * CI-212 (ANYAG-0904): a key whose model runs on the user's own server (a rented GPU, a computer at home) costs nothing
 * per token, so AI Agent cards and Agent Central need no step or token limit with it (a time limit stays).
 *
 * Each key has the switch "Runs on my own server (no per-token cost)" (IAgentCredential.ownServer). A key the user never
 * set gets a default from its endpoint address only: this computer or the local network (localhost, 127.x, ::1, 10.x,
 * 172.16-31.x, 192.168.x, *.local) is on; anything else, and the known cloud providers, is off. Never from model or key
 * names. Once the user sets it, their choice wins. The settings page always shows the value in use.
 */

export const OWN_SERVER_LABEL = 'Runs on my own server (no per-token cost)';
export const OWN_SERVER_HELP = 'Tick this when the model runs on a server you pay for by the hour, not per token. Then AI Agent cards and Agent Central have no step or token limit with it; the time limit stays.';
/** Why the box is ticked or not when the user never set it. */
export const OWN_SERVER_DEFAULT_ON = 'Ticked because the address is this computer or your local network. You can change it.';
export const OWN_SERVER_DEFAULT_OFF = 'Not ticked because the address is not this computer or your local network. Tick it if the model runs on your own server.';
/** Shown instead of a $ figure for a model of such a key (the token counts stay). */
export const OWN_SERVER_COST_TEXT = 'own server, no token cost';
/** The Limits area of an AI Agent card: a step or token limit that is not set, with such a key. */
export const OWN_SERVER_NO_LIMIT_TEXT = 'No limit (own server)';

/** Providers that are always someone else's cloud (pay per token): the default is off. */
export const CLOUD_PROVIDER_IDS: readonly string[] = ['openai', 'anthropic', 'gemini', ALIYUN_PROVIDER_ID];

/** The fields of a key this rule reads (an IAgentCredential has them). */
export interface IOwnServerKey {
	readonly providerId: string;
	readonly customUrl?: string;
	readonly ownServer?: boolean;
}

/** The host of an endpoint address ('' when it cannot be read). Lower case, without [ ] around an IPv6 address. */
export function endpointHost(url: string | undefined): string {
	const raw = (url ?? '').trim();
	if (!raw) {
		return '';
	}
	try {
		const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
		return u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
	} catch {
		return '';
	}
}

/** Whether a host is this computer or the local network (the CI-212 default rule; addresses only, no names). */
export function isLocalHost(host: string): boolean {
	const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
	if (!h) {
		return false;
	}
	if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) {
		return true;
	}
	if (h === '::1' || h === '0:0:0:0:0:0:0:1') {
		return true;
	}
	// an IPv4 address mapped into IPv6 (::ffff:192.168.1.5, written by URL as ::ffff:c0a8:105)
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
	const v4 = hex ? [parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255, parseInt(hex[2], 16) >> 8, parseInt(hex[2], 16) & 255].join('.') : /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h)?.[1] ?? h;
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
	if (!m) {
		return false;
	}
	const [a, b] = [Number(m[1]), Number(m[2])];
	if ([a, b, Number(m[3]), Number(m[4])].some(n => n > 255)) {
		return false;
	}
	return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Whether an endpoint address is this computer or the local network. */
export function isLocalEndpoint(url: string | undefined): boolean {
	return isLocalHost(endpointHost(url));
}

/** The endpoint a key calls (its own address, else the provider's default; undefined: a fixed cloud endpoint). */
export function ownServerEndpointOf(key: IOwnServerKey): string | undefined {
	if (key.customUrl?.trim()) {
		return key.customUrl.trim();
	}
	return isOpenAICompatibleProvider(key.providerId) ? getDefaultBaseUrl(key.providerId) : undefined;
}

/** The value of the switch when the user never set it: on for an address on this computer or the local network. */
export function ownServerDefault(key: IOwnServerKey): boolean {
	if (CLOUD_PROVIDER_IDS.includes(key.providerId)) {
		return false;
	}
	return isLocalEndpoint(ownServerEndpointOf(key));
}

/** The value in use: the user's choice when set, else the default by address. */
export function isOwnServerKey(key: IOwnServerKey | undefined): boolean {
	if (!key) {
		return false;
	}
	return typeof key.ownServer === 'boolean' ? key.ownServer : ownServerDefault(key);
}

