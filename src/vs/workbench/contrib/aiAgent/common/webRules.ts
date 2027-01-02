/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { WEB_RISK_IDS, WebRisk } from './webRisk.js';

/*
 * CI-351: Settings > Rules > AI on web pages. A rule names a web site (or a part of it) and what an AI may do there without
 * a question: paying, sending, publishing, deleting, changing an account, and filling in passwords, codes and card numbers.
 * Only a person makes rules (there is no tool for it), and none of them counts before the user agreement is accepted.
 */

export interface IWebRuleValue { readonly name: string; readonly value: string }

export interface IWebRule {
	readonly id: string;
	/** "shop.com", "shop.com/orders", "localhost:3000"; with http:// only when the site has no https. */
	readonly site: string;
	readonly on: boolean;
	readonly may: readonly WebRisk[];
	/** The AI fills in passwords, codes and card numbers itself. */
	readonly secrets: boolean;
	/** What it fills in: it gets the names only. */
	readonly values: readonly IWebRuleValue[];
}

export interface IWebRuleUse { readonly at: number; readonly site: string; readonly what: string }

export interface IWebRulesState {
	/** The version of the agreement the user accepted, and when. */
	readonly agreed?: { readonly version: number; readonly at: number };
	readonly rules: readonly IWebRule[];
	/** What was done without a question because of a rule, the newest first. */
	readonly uses: readonly IWebRuleUse[];
}

/** A new text needs a new version: then the user has to agree again. */
export const WEB_RULES_AGREEMENT_VERSION = 1;
export const WEB_RULES_AGREEMENT: readonly string[] = [
	'On the sites in my rules, the AI does what I ticked without asking me first. That can include real payments and orders, messages and posts in my name, deleting things, and changing my accounts. Some of this cannot be undone.',
	'AI makes mistakes. It can misread a page, choose the wrong item or amount, or repeat a step. A web page can also contain text that misleads it.',
	'I only add sites that are mine or that I trust, and I may use automation there. I am responsible for what is done under my rules, including its costs.',
	'Passwords, codes and card numbers I save here are encrypted on this computer. AnyAgent puts them into the page for the AI, and the AI model only gets their names. A code that the AI reads or that I tell it is seen by the AI model.',
	'I can switch off a rule, delete it or withdraw this agreement at any time. The AI then asks me again.'
];

export const WEB_RULE_WORDS: Readonly<Record<WebRisk, string>> = {
	pay_or_order: 'Pay and place orders',
	send: 'Send messages and forms',
	publish: 'Publish',
	delete: 'Delete and cancel',
	change_account: 'Change accounts and settings'
};
export const WEB_RULE_SECRETS_WORDS = 'Fill in passwords, codes and card numbers';

interface ISite { readonly host: string; readonly port: string; readonly path: string; readonly plain: boolean }

const isLocal = (host: string) => host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '[::1]' || /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host) && /^[\d.]+$/.test(host);

function siteOf(text: string): ISite | undefined {
	const t = text.trim(), plain = /^http:\/\//i.test(t);
	if (!t || /\s|\*/.test(t)) {
		return undefined;
	}
	const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
	if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
		return undefined;
	}
	const host = url.hostname.toLowerCase().replace(/\.$/, '');
	return host ? { host, port: /:\d+(?:[/?#]|$)/.test(t.replace(/^[a-z]+:\/\//i, '').replace(/^\[[^\]]*\]/, '')) ? url.port || (url.protocol === 'http:' ? '80' : '443') : '', path: url.pathname.replace(/\/+$/, ''), plain } : undefined;
}

/** The site as it is stored ("https://WWW.Shop.com/" is "www.shop.com"), or why it cannot be one. */
export function readRuleSite(text: string): { readonly site: string } | { readonly error: string } {
	const s = siteOf(text);
	if (!s) {
		return { error: 'Enter a website such as shop.com, or a page such as shop.com/orders.' };
	}
	// (a rule for "com" or "co.uk" would be one for everybody's sites)
	if (!isLocal(s.host) && !/^[\d.]+$/.test(s.host) && !s.host.startsWith('[') && (!s.host.includes('.') || /^(?:com?|net|org|gov|edu|ac)\.[a-z]{2}$/.test(s.host))) {
		return { error: `"${s.host}" is not one website. Enter the whole name, such as shop.com.` };
	}
	return { site: `${s.plain && !isLocal(s.host) ? 'http://' : ''}${s.host}${s.port ? `:${s.port}` : ''}${s.path}` };
}

/** Whether a page belongs to the site of a rule: the host itself or one below it, and the path or one below it. */
export function isOnRuleSite(site: string, address: string): boolean {
	const s = siteOf(site), url = URL.parse(address);
	if (!s || !url || !/^https?:$/.test(url.protocol)) {
		return false;
	}
	const host = url.hostname.toLowerCase().replace(/\.$/, '');
	// (without https anybody in the network could be the site)
	if (url.protocol === 'http:' && !s.plain && !isLocal(host)) {
		return false;
	}
	const isHost = host === s.host || (!/^[\d.]+$/.test(s.host) && host.endsWith(`.${s.host}`));
	return isHost && (!s.port || s.port === (url.port || (url.protocol === 'http:' ? '80' : '443'))) && (!s.path || url.pathname === s.path || url.pathname.startsWith(`${s.path}/`));
}

/** The rules that count for a page. */
export function rulesFor(state: IWebRulesState, address: string): readonly IWebRule[] {
	return state.agreed?.version === WEB_RULES_AGREEMENT_VERSION ? state.rules.filter(r => r.on && isOnRuleSite(r.site, address)) : [];
}

export function readWebRules(raw: string | undefined): IWebRulesState {
	let o: Partial<IWebRulesState> | undefined;
	try { o = JSON.parse(raw || '{}'); } catch { /* (then there are none) */ }
	const list = (v: unknown): Record<string, unknown>[] => Array.isArray(v) ? v.filter(x => !!x && typeof x === 'object') : [];
	const text = (v: unknown) => typeof v === 'string' ? v : '';
	return {
		...(typeof o?.agreed?.version === 'number' && typeof o.agreed.at === 'number' ? { agreed: { version: o.agreed.version, at: o.agreed.at } } : {}),
		rules: list(o?.rules).filter(r => text(r.id) && 'site' in readRuleSite(text(r.site))).map(r => ({
			id: text(r.id), site: text(r.site), on: r.on === true, may: WEB_RISK_IDS.filter(k => Array.isArray(r.may) && r.may.includes(k)), secrets: r.secrets === true,
			values: list(r.values).map(v => ({ name: text(v.name), value: text(v.value) })).filter(v => v.name && v.value)
		})),
		uses: list(o?.uses).map(u => ({ at: Number(u.at) || 0, site: text(u.site), what: text(u.what) })).slice(0, 50)
	};
}

const PLACE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;
/** "{{Password}}": the name of a saved value. */
export const savedNameOf = (text: string): string | undefined => PLACE.exec(text)?.[1];

/** What the AI is told with a page of a site that has a rule. */
export function webRuleLine(rules: readonly IWebRule[]): string {
	const may = WEB_RISK_IDS.filter(k => rules.some(r => r.may.includes(k))).map(k => WEB_RULE_WORDS[k].toLowerCase());
	const secret = rules.filter(r => r.secrets), names = [...new Set(secret.flatMap(r => r.values.map(v => v.name)))];
	return [
		'THE USER\'S RULE FOR THIS SITE:',
		...(may.length ? [`Without a question here, when the task needs it: ${may.join('; ')}.`] : []),
		...(secret.length ? [`You fill in passwords, codes and card numbers here yourself.${names.length ? ` Saved for you (you get only the names): ${names.map(n => `"${n}"`).join(', ')}. To put one into a field, type exactly {{${names[0]}}} with its name.` : ''} A code that you read or that the user told you: type it. What you do not have: type an empty text, and the user is asked.`] : [])
	].join(' ');
}
