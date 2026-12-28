/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { ICredentialPickerHandle } from './shellComponentView.js';
import { durationText } from '../../workspacesExplorer/common/durationText.js';

/*
 * UI-71: the HTTP Request editor of a ticket card (method, URL, Send; Params / Headers / Auth / Body / Response).
 * The ticket value keeps the request settings under the template names (httpUrl, httpMethod, ...); they win over the
 * template / Freestyle structure at run time. Secret settings get the credential picker right away (CI-34 / CI-107).
 */

export type HttpRequestConfig = Pick<ICustomField, 'httpUrl' | 'httpMethod' | 'httpParams' | 'httpHeaders' | 'httpAuthType' | 'httpAuthToken' | 'httpApiKeyName' |
	'httpApiKeyValue' | 'httpApiKeyLocation' | 'httpAuthUsername' | 'httpAuthPassword' | 'httpBodyType' | 'httpBodyContent' | 'httpTimeoutMs'>;

export interface IHttpResponseView {
	readonly status: number;
	readonly statusText?: string;
	readonly durationMs?: number;
	readonly body?: string;
	readonly error?: string;
	readonly at?: string;
}

export interface IHttpRequestEditorOptions {
	/** Attaches the credential picker to a secret / login input (`container`: where it goes). */
	readonly attachCredentialPicker?: (input: HTMLInputElement, container: HTMLElement, label: string, secret: boolean) => ICredentialPickerHandle | void;
	/** UI-73: the one "Manage Credentials" link of the section (shown at the right end of the tab row). */
	readonly manageCredentialsLink?: () => HTMLElement;
	/** "Send": runs the request with the current settings. */
	readonly onSend?: () => void;
	readonly readOnly?: boolean;
}

export interface IHttpRequestEditor {
	/** `focus`: switch to the Response tab (after Send / while sending). */
	showResponse(response: IHttpResponseView | undefined, running?: boolean, focus?: boolean): void;
	setSending(sending: boolean): void;
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const INPUT = 'box-sizing: border-box; height: 28px; padding: 4px 8px; font-size: 12px; font-family: inherit; border-radius: 4px; border: 1px solid var(--vscode-input-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-input-background); color: var(--vscode-input-foreground);';
const MONO = 'font-family: var(--vscode-editor-font-family, monospace);';
const BTN = 'cursor: pointer; font-size: 11px; padding: 3px 10px; border-radius: 4px; border: 1px solid var(--vscode-button-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.15)); color: var(--vscode-button-secondaryForeground, inherit); white-space: nowrap;';
/** Header / parameter names whose value is a secret (plain text there shows the warning). */
const SECRET_NAME = /authorization|token|api[-_]?key|apikey|secret|password|passwd|cookie|session/i;

type Tab = 'params' | 'headers' | 'auth' | 'body' | 'response';

export function renderHttpRequestEditor(parent: HTMLElement, initial: HttpRequestConfig, onChange: (config: HttpRequestConfig) => void, options: IHttpRequestEditorOptions = {}): IHttpRequestEditor {
	const config: HttpRequestConfig = {
		...initial,
		httpParams: (initial.httpParams ?? []).map(p => ({ ...p })),
		httpHeaders: (initial.httpHeaders ?? []).map(h => ({ ...h }))
	};
	const emit = () => onChange({ ...config, httpParams: config.httpParams?.map(p => ({ ...p })), httpHeaders: config.httpHeaders?.map(h => ({ ...h })) });
	const root = append(parent, $('div.http-request-editor', { style: 'display: flex; flex-direction: column; gap: 8px;' }));

	// Method + URL + Send
	const top = append(root, $('div.http-request-top', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
	const method = append(top, $('select.http-method-select', { style: `${INPUT} width: auto; font-weight: 700;`, 'aria-label': 'HTTP method' })) as HTMLSelectElement;
	for (const m of METHODS) {
		const o = append(method, $('option', { value: m })) as HTMLOptionElement;
		o.textContent = m;
	}
	method.value = (config.httpMethod || 'GET').toUpperCase();
	const url = append(top, $('input.http-url-input', { type: 'text', spellcheck: 'false', placeholder: 'https://api.example.com/items?q={query}', 'aria-label': 'Request URL', style: `${INPUT} ${MONO} flex: 1 1 220px; min-width: 0;` })) as HTMLInputElement;
	url.value = config.httpUrl || '';
	// UI-80: the primary button of the shared component card style (componentCardStyles.ts)
	const send = append(top, $('button.http-send-btn.acc-btn.acc-btn-primary', { type: 'button', title: 'Send this request now', 'aria-label': 'Send request', style: 'min-width: 0;' }, 'Send')) as HTMLButtonElement;
	method.disabled = url.readOnly = !!options.readOnly;
	method.onchange = () => {
		config.httpMethod = method.value;
		if (['POST', 'PUT', 'PATCH'].includes(method.value) && (!config.httpBodyType || config.httpBodyType === 'none')) {
			config.httpBodyType = 'json';
		}
		emit();
		renderTabs();
	};
	url.oninput = () => { config.httpUrl = url.value; emit(); };
	send.onclick = e => { e.preventDefault(); e.stopPropagation(); options.onSend?.(); };
	if (!options.onSend) {
		send.style.display = 'none';
	}

	// Tabs
	let active: Tab = config.httpAuthType && config.httpAuthType !== 'none' ? 'auth' : 'params';
	const tabsRow = append(root, $('div.http-tabs', { style: 'display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); padding-bottom: 3px;' }));
	const panel = append(root, $('div.http-tab-panel', { style: 'display: flex; flex-direction: column; gap: 6px;' }));
	let lastResponse: IHttpResponseView | undefined;
	let running = false;

	const tabLabel = (t: Tab): string => {
		switch (t) {
			case 'params': return `Params (${(config.httpParams ?? []).filter(p => p.enabled !== false && p.key).length})`;
			case 'headers': return `Headers (${(config.httpHeaders ?? []).filter(h => h.enabled !== false && h.key).length})`;
			case 'auth': return `Auth: ${(config.httpAuthType || 'none').toUpperCase()}`;
			case 'body': return `Body: ${(config.httpBodyType || 'none').toUpperCase()}`;
			case 'response': return lastResponse?.status ? `Response (${lastResponse.status})` : 'Response';
		}
	};
	function renderTabs(): void {
		clearNode(tabsRow);
		for (const t of ['params', 'headers', 'auth', 'body', 'response'] as Tab[]) {
			const on = t === active;
			const b = append(tabsRow, $('button.http-tab-btn', { type: 'button', 'data-tab': t, style: `display: inline-flex; align-items: center; gap: 4px; cursor: pointer; padding: 3px 10px; font-size: 11px; border-radius: 4px; border: 1px solid ${on ? 'rgba(6, 182, 212, 0.5)' : 'transparent'}; background: ${on ? 'rgba(6, 182, 212, 0.14)' : 'transparent'}; color: inherit; font-weight: ${on ? 700 : 500};` },
				...(t === 'auth' ? [$('span.codicon.codicon-lock', { style: 'font-size: 11px;' })] : []), tabLabel(t))) as HTMLButtonElement;
			b.onclick = e => { e.preventDefault(); e.stopPropagation(); active = t; renderTabs(); renderPanel(); };
		}
		if (options.manageCredentialsLink && !options.readOnly) {
			tabsRow.appendChild(options.manageCredentialsLink());
		}
	}

	const keyValueRows = (list: NonNullable<HttpRequestConfig['httpHeaders']>, what: 'header' | 'parameter') => {
		const rows = append(panel, $('div', { style: 'display: flex; flex-direction: column; gap: 5px;' }));
		if (!list.length) {
			append(rows, $('div', { style: 'font-size: 11px; opacity: 0.6; font-style: italic;' }, `No ${what}s.`));
		}
		list.forEach((item, idx) => {
			const row = append(rows, $(`div.http-${what}-row`, { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
			const on = append(row, $('input', { type: 'checkbox', title: `Send this ${what}` })) as HTMLInputElement;
			on.checked = item.enabled !== false;
			on.onchange = () => { item.enabled = on.checked; emit(); renderTabs(); };
			const k = append(row, $('input', { type: 'text', spellcheck: 'false', placeholder: what === 'header' ? 'Header name' : 'Parameter name', 'aria-label': `${what} name`, style: `${INPUT} ${MONO} flex: 1 1 110px; min-width: 0; font-size: 11px;` })) as HTMLInputElement;
			k.value = item.key || '';
			// UI-87: the tab count follows the typed name at once (a row counts once it has a name)
			k.oninput = () => { item.key = k.value; emit(); renderTabs(); };
			const vHost = append(row, $('div', { style: 'flex: 2 1 180px; min-width: 0; display: flex;' }));
			const v = append(vHost, $('input', { type: 'text', spellcheck: 'false', placeholder: 'value, {variable} or a credential', 'aria-label': `${what} value`, style: `${INPUT} ${MONO} width: 100%; min-width: 0; font-size: 11px;` })) as HTMLInputElement;
			v.value = item.value || '';
			v.oninput = () => { item.value = v.value; emit(); };
			options.attachCredentialPicker?.(v, row, `${what === 'header' ? 'Header' : 'Parameter'} ${item.key || idx + 1}`, SECRET_NAME.test(item.key || ''));
			const del = append(row, $('button', { type: 'button', title: `Remove ${what}`, style: BTN }, 'Remove')) as HTMLButtonElement;
			del.onclick = e => { e.preventDefault(); e.stopPropagation(); list.splice(idx, 1); emit(); renderTabs(); renderPanel(); };
		});
		if (!options.readOnly) {
			const add = append(panel, $('button', { type: 'button', style: `${BTN} align-self: flex-start;` }, `+ Add ${what}`)) as HTMLButtonElement;
			add.onclick = e => { e.preventDefault(); e.stopPropagation(); list.push({ id: `${what[0]}_${Date.now()}`, key: '', value: '', enabled: true }); emit(); renderTabs(); renderPanel(); };
		}
	};

	const labeledSecret = (label: string, value: string | undefined, secret: boolean, set: (v: string) => void, placeholder: string) => {
		const row = append(panel, $('div.http-auth-row', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
		append(row, $('span', { style: 'font-size: 11px; opacity: 0.8; min-width: 80px;' }, label));
		const host = append(row, $('div', { style: 'flex: 1 1 200px; min-width: 0; display: flex;' }));
		const input = append(host, $('input', { type: 'text', spellcheck: 'false', placeholder, 'aria-label': label, style: `${INPUT} ${MONO} width: 100%; min-width: 0; font-size: 11px;` })) as HTMLInputElement;
		input.value = value || '';
		input.oninput = () => { set(input.value); emit(); };
		options.attachCredentialPicker?.(input, row, label, secret);
	};

	function renderPanel(): void {
		clearNode(panel);
		if (active === 'params') {
			config.httpParams ??= [];
			keyValueRows(config.httpParams, 'parameter');
		} else if (active === 'headers') {
			config.httpHeaders ??= [];
			keyValueRows(config.httpHeaders, 'header');
		} else if (active === 'auth') {
			const typeRow = append(panel, $('div', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
			append(typeRow, $('span', { style: 'font-size: 11px; opacity: 0.8; min-width: 80px;' }, 'Auth type'));
			const type = append(typeRow, $('select.http-auth-type', { style: `${INPUT} width: auto;`, 'aria-label': 'Auth type' })) as HTMLSelectElement;
			for (const [id, text] of [['none', 'No Auth'], ['bearer', 'Bearer Token'], ['api_key', 'API Key (header / query)'], ['basic', 'Basic Auth (username + password)']]) {
				const o = append(type, $('option', { value: id })) as HTMLOptionElement;
				o.textContent = text;
			}
			type.value = config.httpAuthType || 'none';
			type.disabled = !!options.readOnly;
			type.onchange = () => { config.httpAuthType = type.value; emit(); renderTabs(); renderPanel(); };
			const at = config.httpAuthType || 'none';
			if (at === 'none') {
				append(panel, $('div.http-auth-hint', { style: 'font-size: 11px; opacity: 0.7;' }, 'Choose an auth type to use a credential from Settings → Credentials (token, API key, or username + password).'));
			} else if (at === 'bearer') {
				labeledSecret('Bearer token', config.httpAuthToken, true, v => { config.httpAuthToken = v; }, 'token, {variable} or a credential');
			} else if (at === 'api_key') {
				const nameRow = append(panel, $('div', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
				append(nameRow, $('span', { style: 'font-size: 11px; opacity: 0.8; min-width: 80px;' }, 'Key name'));
				const keyName = append(nameRow, $('input', { type: 'text', spellcheck: 'false', placeholder: 'X-API-Key', style: `${INPUT} ${MONO} flex: 1 1 120px; font-size: 11px;` })) as HTMLInputElement;
				keyName.value = config.httpApiKeyName || 'X-API-Key';
				keyName.oninput = () => { config.httpApiKeyName = keyName.value; emit(); };
				const loc = append(nameRow, $('select', { style: `${INPUT} width: auto; font-size: 11px;` })) as HTMLSelectElement;
				for (const [id, text] of [['header', 'Header'], ['query', 'Query parameter']]) {
					const o = append(loc, $('option', { value: id })) as HTMLOptionElement;
					o.textContent = text;
				}
				loc.value = config.httpApiKeyLocation === 'query' ? 'query' : 'header';
				loc.onchange = () => { config.httpApiKeyLocation = loc.value === 'query' ? 'query' : 'header'; emit(); };
				labeledSecret('API key value', config.httpApiKeyValue, true, v => { config.httpApiKeyValue = v; }, 'key, {variable} or a credential');
			} else if (at === 'basic') {
				labeledSecret('Basic auth username', config.httpAuthUsername, false, v => { config.httpAuthUsername = v; }, 'user, {variable} or a credential');
				labeledSecret('Basic auth password', config.httpAuthPassword, true, v => { config.httpAuthPassword = v; }, 'password, {variable} or a credential');
			}
		} else if (active === 'body') {
			const typeRow = append(panel, $('div', { style: 'display: flex; gap: 6px; align-items: center;' }));
			append(typeRow, $('span', { style: 'font-size: 11px; opacity: 0.8;' }, 'Body type'));
			const bt = append(typeRow, $('select', { style: `${INPUT} width: auto; font-size: 11px;`, 'aria-label': 'Body type' })) as HTMLSelectElement;
			for (const [id, text] of [['none', 'none'], ['json', 'JSON'], ['raw', 'Raw / Text'], ['x-www-form-urlencoded', 'Form (x-www-form-urlencoded)']]) {
				const o = append(bt, $('option', { value: id })) as HTMLOptionElement;
				o.textContent = text;
			}
			bt.value = config.httpBodyType || 'none';
			bt.onchange = () => { config.httpBodyType = bt.value; emit(); renderTabs(); renderPanel(); };
			if ((config.httpBodyType || 'none') !== 'none') {
				const body = append(panel, $('textarea', { rows: '5', spellcheck: 'false', 'aria-label': 'Request body', style: `${INPUT} ${MONO} width: 100%; resize: vertical; font-size: 11px;` })) as HTMLTextAreaElement;
				body.value = config.httpBodyContent || '';
				body.oninput = () => { config.httpBodyContent = body.value; emit(); };
			}
		} else {
			const box = append(panel, $('div.http-response', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
			if (running) {
				append(box, $('div', { style: 'font-size: 11px; opacity: 0.75;' }, 'Sending...'));
			} else if (!lastResponse) {
				append(box, $('div', { style: 'font-size: 11px; opacity: 0.6; font-style: italic;' }, 'Not sent yet. Click Send, or run the ticket.'));
			} else {
				const ok = lastResponse.status >= 200 && lastResponse.status < 300;
				append(box, $('div', { style: `font-size: 11px; font-weight: 700; color: ${ok ? '#10b981' : '#ef4444'};` },
					`${lastResponse.status || 'Error'} ${lastResponse.statusText || ''}${lastResponse.durationMs !== undefined ? ` · ${durationText(lastResponse.durationMs)}` : ''}${lastResponse.at ? ` · ${lastResponse.at}` : ''}`));
				if (lastResponse.error) {
					append(box, $('div', { style: 'font-size: 11px; color: var(--vscode-errorForeground, #f87171); white-space: pre-wrap;' }, lastResponse.error));
				}
				append(box, $('pre.http-response-body', { style: `margin: 0; ${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-all; max-height: 220px; overflow: auto;` }, lastResponse.body ?? ''));
			}
		}
	}

	renderTabs();
	renderPanel();
	return {
		showResponse: (response, isRunning = false, focus = false) => {
			lastResponse = response;
			running = isRunning;
			if (focus || isRunning) {
				active = 'response';
			}
			renderTabs();
			renderPanel();
		},
		setSending: sending => {
			send.disabled = sending;
			send.style.opacity = sending ? '0.6' : '';
		}
	};
}
