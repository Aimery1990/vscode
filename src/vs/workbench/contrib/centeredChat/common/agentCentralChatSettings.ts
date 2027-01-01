/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isNonChatModelId } from '../../agentsManager/common/agentsManager.js';

/*
 * UI-201 (ANYAG-0959): two settings of each Agent Central chat that the computer and AnyAgent Web share:
 * - its model: the provider (a key in AI LLM Providers) and the model, the same list as the computer's model picker;
 *   kept with the chat (a chat goes on with the model it was given; a new chat starts with the one chosen last);
 * - its workspace: the workspace the chat is about (the "Workspace" chip). Unset on the computer: it follows the ticket
 *   in focus, as before; a chosen workspace (or None) is kept with the chat. Workspace permissions (CI-217), the memory
 *   routing (CI-222) and the AI's context follow it.
 * The website reads the choices with `chat.models` (and the managed workspaces with listWorkspaces), sets them with
 * `chat.settings` (a chat with messages) or sends them with the first `chat.send` of a new chat (UI-200 pattern).
 */

/** What a key of AI LLM Providers needs here. */
export interface IChatModelCredential {
	readonly id: string;
	readonly name: string;
	readonly providerId: string;
	readonly cachedModels?: readonly string[];
	readonly isEnabled?: boolean;
}

/**
 * The models of a key, as the computer's model picker lists them (its fetched list, else the provider's usual ones).
 * UI-273: without those that cannot chat (speech, images, embeddings): a chat with whisper-1 can only fail.
 */
export function modelsOfCredential(cred: IChatModelCredential): string[] {
	if (cred.cachedModels && cred.cachedModels.length > 0) {
		return cred.cachedModels.filter(m => !isNonChatModelId(m));
	}
	switch (cred.providerId) {
		case 'gemini': return ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'];
		case 'anthropic': return ['claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229'];
		case 'openai': return ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'o1', 'o3-mini'];
		default: return ['default-model'];
	}
}

/** A chat's model. */
export interface IChatModelChoice {
	readonly credentialId: string;
	readonly modelId: string;
}

/** The model list for the website. */
export interface IWebChatModels {
	readonly providers: readonly { readonly credential_id: string; readonly name: string; readonly provider: string; readonly models: readonly string[] }[];
	/** The model the chat uses now (its own, else the one a new chat starts with); undefined: no model is set up. */
	readonly current?: { readonly credential_id: string; readonly model_id: string };
}

export function webChatModels(creds: readonly IChatModelCredential[], current: IChatModelChoice | undefined): IWebChatModels {
	const enabled = creds.filter(c => c.isEnabled !== false);
	return {
		providers: enabled.map(c => ({ credential_id: c.id, name: c.name, provider: c.providerId, models: modelsOfCredential(c) })).filter(p => p.models.length > 0),
		...(current ? { current: { credential_id: current.credentialId, model_id: current.modelId } } : {})
	};
}

/**
 * A model chosen on the website: only an enabled key and one of its listed models. Undefined when nothing was sent;
 * one plain sentence when it is not in the list.
 */
export function parseWebModelChoice(raw: unknown, creds: readonly IChatModelCredential[]): { readonly ok: true; readonly choice?: IChatModelChoice } | { readonly ok: false; readonly error: string } {
	if (raw === undefined || raw === null) {
		return { ok: true };
	}
	const p = typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	const credentialId = typeof p.credential_id === 'string' ? p.credential_id : '';
	const modelId = typeof p.model_id === 'string' ? p.model_id.trim() : '';
	const cred = creds.find(c => c.id === credentialId && c.isEnabled !== false);
	if (!cred) {
		return { ok: false, error: 'This AI provider is not set up in AnyAgent on the computer any more.' };
	}
	if (!modelId || !modelsOfCredential(cred).includes(modelId)) {
		return { ok: false, error: `The model ${modelId || '(none)'} is not in the list of ${cred.name}.` };
	}
	return { ok: true, choice: { credentialId, modelId } };
}

/** The model of a chat that still exists among the keys (a deleted key or model: undefined, the default then). */
export function validChatModel(choice: IChatModelChoice | undefined, creds: readonly IChatModelCredential[]): IChatModelChoice | undefined {
	if (!choice) {
		return undefined;
	}
	const cred = creds.find(c => c.id === choice.credentialId && c.isEnabled !== false);
	return cred && modelsOfCredential(cred).includes(choice.modelId) ? choice : undefined;
}

/** CI-240: the Default Model (Settings > AI LLM Providers), as far as the chat's model needs it. */
export interface IChatDefaultModel {
	readonly credentialId?: string;
	readonly providerId?: string;
	readonly modelId: string;
}

/**
 * CI-240 (ANYAG-1000): THE model of a chat, the one rule for the computer's picker, the computer's sending, the
 * website's chip and the website's sending (so the model a chat shows is the model it sends with):
 * 1. the chat's own model (kept with the chat), when its key and model still exist;
 * 2. else the model chosen last in the picker (the one a new chat starts with), when it still exists;
 * 3. else that key's Default Model or its first model, when the key still exists (UI-273: not when the chosen one was no
 *    chat model, e.g. whisper-1: nobody chose this key for a chat);
 * 4. else the Default Model (its key; the model, else the key's first model);
 * 5. else the first enabled key's first model; undefined when no key is set up.
 */
export function resolveChatModel(own: IChatModelChoice | undefined, creds: readonly IChatModelCredential[], lastPicked: IChatModelChoice | undefined, defaultModel: IChatDefaultModel | undefined): IChatModelChoice | undefined {
	const enabled = creds.filter(c => c.isEnabled !== false);
	const valid = validChatModel(own, enabled) ?? validChatModel(lastPicked, enabled);
	if (valid) {
		return valid;
	}
	const matchesDefault = (c: IChatModelCredential) => !!defaultModel && (defaultModel.credentialId ? c.id === defaultModel.credentialId : c.providerId === defaultModel.providerId);
	const firstOf = (c: IChatModelCredential): IChatModelChoice | undefined => {
		const models = modelsOfCredential(c);
		const model = matchesDefault(c) && models.includes(defaultModel!.modelId) ? defaultModel!.modelId : models[0];
		return model ? { credentialId: c.id, modelId: model } : undefined;
	};
	const picked = lastPicked && !isNonChatModelId(lastPicked.modelId) ? enabled.find(c => c.id === lastPicked.credentialId) : undefined;
	const cred = [picked, enabled.find(matchesDefault), ...enabled].find(c => c && modelsOfCredential(c).length > 0);
	return cred ? firstOf(cred) : undefined;
}

/** CI-240: the same model (key and model). */
export function sameChatModel(a: IChatModelChoice | undefined, b: IChatModelChoice | undefined): boolean {
	return !!a && !!b && a.credentialId === b.credentialId && a.modelId === b.modelId;
}

/** A workspace code ("DEMOW"; "DEMOW-0000" and "demow" too). */
export function workspaceCodeOf(id: string | undefined): string | undefined {
	const code = (id ?? '').trim().replace(/-\d+$/, '').toUpperCase();
	return /^[A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
}

/**
 * A workspace chosen on the website: a code, or '' for None. Undefined when nothing was sent; an error for anything else.
 */
export function parseWebWorkspaceChoice(raw: unknown): { readonly ok: true; readonly choice?: string } | { readonly ok: false; readonly error: string } {
	if (raw === undefined) {
		return { ok: true };
	}
	if (raw === null || raw === '') {
		return { ok: true, choice: '' };
	}
	const code = typeof raw === 'string' ? workspaceCodeOf(raw) : undefined;
	return code ? { ok: true, choice: code } : { ok: false, error: 'workspace must be a workspace code, or empty for None.' };
}

/**
 * The workspace a chat is about: its chosen one ('' = None), else what the computer follows (the ticket in focus, for
 * the chat on screen) via `followed`.
 */
export function chatWorkspace(choice: string | undefined, followed: () => string | undefined): string | undefined {
	return choice !== undefined ? (choice || undefined) : followed();
}

/** The lines the AI gets about the chat's workspace (none: nothing). */
export function chatWorkspacePromptBlock(code: string | undefined, name?: string): string {
	return code ? `=== THIS CHAT'S WORKSPACE ===\nThis chat is about the workspace ${code}${name ? ` (${name})` : ''}. Use it (workspace_id "${code}") when the user does not name another workspace.` : '';
}
