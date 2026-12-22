/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { CountTokensCallback, ILanguageModelToolsService, IToolData, IToolImpl, IToolInvocation, IToolResult, ToolDataSource, ToolProgress } from '../../chat/common/tools/languageModelToolsService.js';
import { isMemoryOff, workspaceIdsOf } from '../common/agentMemoryLocation.js';
import {
	closeMemoryNames, IAgentMemoryService, IMemoryCallContext, IMemoryRecord, MEMORY_LIST_TOOL_ID, MEMORY_OFF_MESSAGE, MEMORY_READ_TOOL_ID, MEMORY_TYPES,
	MEMORY_WRITE_TOOL_ID, normalizeMemoryName, parseChatSource
} from '../common/agentMemory.js';

/*
 * CI-161: the three long-term memory tools of Agent Central (ANYAG-0705 list, ANYAG-0706 read, ANYAG-0707 write).
 * CI-189 / CI-197: an AI Agent card gets list, read and the chat search with "Read memory" (ticked by default) and
 * write with "Change memory".
 * CI-222 (ANYAG-0944): scopes "chat" (where the chat's memory goes: its own folder, its workspace or a folder the user
 * picked; the default in a chat), "shared" (the account's Shared memory; "user" is the old word) and "workspace" (the
 * workspace_id given, else the chat's linked workspace; never a workspace picked by itself). Private memories are only
 * counted; reading them asks the user (identity check) through Agent Central.
 */

function ok(data: unknown, message: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }], toolResultMessage: message };
}

function fail(error: string, extra: Record<string, unknown> = {}): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error, ...extra }, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

const WORKSPACE_ID_PARAM: IJSONSchema = { type: 'string', description: 'The workspace the memory is about: code (e.g. DEMO), name or folder; several: "A, B". Omitted: the workspace linked to the chat.' };
const SCOPE_WORDS = '"chat" (this chat\'s memory), "shared" (the user\'s lasting preferences) or "workspace"';

function summary(m: IMemoryRecord, scope: string) {
	const chat = parseChatSource(m.source);
	return { scope, name: m.name, description: m.description, type: m.type, updated: m.updated, source: m.source, ...(chat ? { source_chat_session_id: chat.sessionId } : {}) };
}

/** CI-222: the scope words the AI may use ("user" is the old word for "shared"). */
function scopeArg(raw: unknown): string | undefined {
	const s = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
	return s === 'user' ? 'shared' : s || undefined;
}

// -------------------------------------------------------------
// anyagent_memory_list (ANYAG-0705)
// -------------------------------------------------------------
export class MemoryListTool implements IToolImpl {
	constructor(private readonly memory: IAgentMemoryService) { }

	getToolData(): IToolData {
		return {
			id: MEMORY_LIST_TOOL_ID,
			toolReferenceName: 'memoryList',
			displayName: localize('memory.tool.list.displayName', "List Memories"),
			userDescription: localize('memory.tool.list.userDescription', "List the long-term memories of Agent Central"),
			modelDescription: 'List long-term memories (name, description, type, updated, source) and each folder. Private memories are only counted.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.book,
			inputSchema: {
				type: 'object',
				properties: {
					scope: { type: 'string', enum: ['chat', 'shared', 'workspace', 'all'], description: `${SCOPE_WORDS}, or "all" (default).` },
					workspace_id: WORKSPACE_ID_PARAM
				}
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			if (!this.memory.isEnabled()) {
				return ok({ success: true, memory_off: true, message: MEMORY_OFF_MESSAGE, memories: [] }, 'Memory is off.');
			}
			const p = invocation.parameters ?? {};
			const ctx = this.memory.callContext(invocation.callId);
			const ref = ctx?.ref;
			const wanted = scopeArg(p.scope) ?? 'all';
			if (!['all', 'chat', 'shared', 'workspace'].includes(wanted)) {
				return fail(`Unknown scope "${String(p.scope)}". Use ${SCOPE_WORDS} or "all".`);
			}
			const workspaceId = p.workspace_id ? String(p.workspace_id) : undefined;
			// CI-222: "all" = this chat's base memory, Shared, and each workspace of the chat (connected ones)
			const places = [...new Set([...(workspaceId ? [workspaceId] : []), ...(ref?.workspace ? [ref.workspace] : []), ...(ref?.settings?.places ?? []).filter(x => !x.disconnected).map(x => x.workspace)])];
			const scopes: { scope: string; id?: string }[] = wanted === 'all' ? [...(ref ? [{ scope: 'chat' }] : []), { scope: 'shared' }, ...places.map(id => ({ scope: 'workspace', id }))] : [{ scope: wanted, id: workspaceId }];
			const memories: ReturnType<typeof summary>[] = [];
			const folders: Record<string, string> = {};
			const notes: string[] = [];
			const seen = new Set<string>();
			let privateCount = 0;
			for (const { scope, id } of scopes) {
				const s = await this.memory.storeFor(scope, id, ref);
				if (!s.ok) {
					if (wanted !== 'all') {
						return fail(s.error);
					}
					notes.push(s.error);
					continue;
				}
				if (seen.has(s.store.folder.fsPath)) {
					continue; // the chat's memory is this workspace's memory
				}
				seen.add(s.store.folder.fsPath);
				folders[scope === 'workspace' ? s.label : scope] = `${s.label}: ${s.store.folder.fsPath}`;
				if (s.workspace) {
					ctx?.notePlace?.((s.workspace.code || s.workspace.name).toUpperCase());
				}
				const all = (await s.store.list()).filter(m => !isMemoryOff(ref?.settings, s.store.folder.fsPath, m.name));
				const hidden = all.filter(m => m.private).length;
				privateCount += hidden;
				if (hidden) {
					notes.push(`${s.label}: ${hidden} private ${hidden === 1 ? 'memory' : 'memories'} (names not shown; ${MEMORY_READ_TOOL_ID} with private true asks the user).`);
				}
				memories.push(...all.filter(m => !m.private).map(m => summary(m, scope)));
			}
			return ok({ success: true, count: memories.length, ...(privateCount ? { private_count: privateCount } : {}), folders, memories, ...(notes.length ? { notes } : {}) }, `Found ${memories.length} memor${memories.length === 1 ? 'y' : 'ies'}.`);
		} catch (err) {
			return fail(`Failed to list memories: ${(err as Error)?.message || err}`);
		}
	}
}

// -------------------------------------------------------------
// anyagent_memory_read (ANYAG-0706)
// -------------------------------------------------------------
export class MemoryReadTool implements IToolImpl {
	constructor(private readonly memory: IAgentMemoryService) { }

	getToolData(): IToolData {
		return {
			id: MEMORY_READ_TOOL_ID,
			toolReferenceName: 'memoryRead',
			displayName: localize('memory.tool.read.displayName', "Read Memory"),
			userDescription: localize('memory.tool.read.userDescription', "Read the full text of one long-term memory"),
			modelDescription: 'Read one memory in full by name. Private memories: private true + a reason; the user must allow it, then you get their full text.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.book,
			inputSchema: {
				type: 'object',
				properties: {
					name: { type: 'string', description: 'The memory\'s name (its file name without .md). Not needed with private true.' },
					scope: { type: 'string', enum: ['chat', 'shared', 'workspace'], description: `${SCOPE_WORDS}. Omitted: chat, then workspace, then shared.` },
					workspace_id: WORKSPACE_ID_PARAM,
					private: { type: 'boolean', description: 'Ask the user to open the private memories of the scope (default chat).' },
					reason: { type: 'string', description: 'With private: why the request needs them (shown to the user).' }
				}
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			if (!this.memory.isEnabled()) {
				return ok({ success: true, memory_off: true, message: MEMORY_OFF_MESSAGE }, 'Memory is off.');
			}
			const p = invocation.parameters ?? {};
			const ctx = this.memory.callContext(invocation.callId);
			const ref = ctx?.ref;
			const workspaceId = p.workspace_id ? String(p.workspace_id) : undefined;
			const given = scopeArg(p.scope);
			if (given && !['chat', 'shared', 'workspace'].includes(given)) {
				return fail(`Unknown scope "${String(p.scope)}". Use ${SCOPE_WORDS}.`);
			}
			const name = normalizeMemoryName(p.name);
			if (p.private === true) {
				return this.readPrivate(given ?? (ref ? 'chat' : 'shared'), workspaceId, name, String(p.reason ?? '').trim(), ctx);
			}
			if (!name) {
				return fail('Give the memory\'s name (see the index in the system prompt or anyagent_memory_list).');
			}
			const scopes = given ? [given] : [...(ref ? ['chat'] : []), ...(workspaceId || ref?.workspace ? ['workspace'] : []), 'shared'];
			const allNames: string[] = [];
			const where: string[] = [];
			for (const scope of scopes) {
				const s = await this.memory.storeFor(scope, workspaceId, ref);
				if (!s.ok) {
					if (scopes.length === 1) {
						return fail(s.error);
					}
					continue;
				}
				where.push(s.label);
				const found = await s.store.read(name);
				// CI-222: a memory the user disconnected from this chat is not there for it
				const m = found && isMemoryOff(ref?.settings, s.store.folder.fsPath, found.name) ? undefined : found;
				if (s.workspace) {
					ctx?.notePlace?.((s.workspace.code || s.workspace.name).toUpperCase());
				}
				if (m?.private) {
					return fail(`"${name}" is a private memory. Call ${MEMORY_READ_TOOL_ID} with private true and a reason; the user must allow it.`, { private: true });
				}
				if (m) {
					const chat = parseChatSource(m.source);
					return ok({ success: true, memory: { ...m, scope, where: s.label, ...(chat ? { source_chat_session_id: chat.sessionId } : {}) } }, `Read memory "${m.name}" (${s.label}).`);
				}
				allNames.push(...(await s.store.list()).filter(x => !x.private && !isMemoryOff(ref?.settings, s.store.folder.fsPath, x.name)).map(x => x.name));
			}
			const close = closeMemoryNames(name, [...new Set(allNames)]);
			return fail(`No memory named "${name}" in ${where.join(', ') || 'any memory'}.${close.length ? ` Close names: ${close.join(', ')}.` : ' There is no memory with a similar name.'}`, { close_names: close });
		} catch (err) {
			return fail(`Failed to read the memory: ${(err as Error)?.message || err}`);
		}
	}

	/** CI-222: the private memories of a scope, after the user allowed it (identity check; once or for this chat). */
	private async readPrivate(scope: string, workspaceId: string | undefined, name: string, reason: string, ctx: IMemoryCallContext | undefined): Promise<IToolResult> {
		const s = await this.memory.storeFor(scope, workspaceId, ctx?.ref);
		if (!s.ok) {
			return fail(s.error);
		}
		const all = (await s.store.list()).filter(m => m.private && (!name || m.name === name) && !isMemoryOff(ctx?.ref?.settings, s.store.folder.fsPath, m.name));
		if (!all.length) {
			return fail(name ? `There is no private memory named "${name}" in ${s.label}.` : `There are no private memories in ${s.label}.`);
		}
		if (!reason) {
			return fail('Give a reason (why this request needs the private memories); the user sees it.');
		}
		const allowed = ctx?.ref?.settings?.privateAllowed || (ctx?.askPrivate ? await ctx.askPrivate(s.label, all.length, reason) : false);
		if (!allowed) {
			return fail(ctx?.askPrivate ? 'The user did not allow reading the private memories. Go on without them.' : 'Private memories can only be opened by the user in an Agent Central chat. Go on without them.', { private_denied: true });
		}
		return ok({ success: true, where: s.label, memories: all.map(m => ({ name: m.name, description: m.description, type: m.type, updated: m.updated, body: m.body, private: true })) }, `Read ${all.length} private memor${all.length === 1 ? 'y' : 'ies'} (${s.label}), allowed by the user.`);
	}
}

// -------------------------------------------------------------
// anyagent_memory_write (ANYAG-0707)
// -------------------------------------------------------------
export class MemoryWriteTool implements IToolImpl {
	constructor(private readonly memory: IAgentMemoryService) { }

	getToolData(): IToolData {
		return {
			id: MEMORY_WRITE_TOOL_ID,
			toolReferenceName: 'memoryWrite',
			displayName: localize('memory.tool.write.displayName', "Write Memory"),
			userDescription: localize('memory.tool.write.userDescription', "Add, update or delete a long-term memory"),
			modelDescription: 'Add, update or delete one memory (one .md file; the folder\'s MEMORY.md is rebuilt). Secrets are refused. Tell the user what you saved and where.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.book,
			inputSchema: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['add', 'update', 'delete'], description: 'add (an existing name is updated), update or delete.' },
					scope: { type: 'string', enum: ['chat', 'shared', 'workspace'], description: `${SCOPE_WORDS}. Default in a chat: workspace_id given -> those workspaces, else chat.` },
					name: { type: 'string', description: 'Short, e.g. "reply-in-english".' },
					description: { type: 'string', description: 'One line for the index.' },
					type: { type: 'string', enum: [...MEMORY_TYPES], description: 'Default fact.' },
					body: { type: 'string', description: 'The memory text.' },
					source: { type: 'string', description: 'Where it came from (set by itself in a chat).' },
					workspace_id: WORKSPACE_ID_PARAM
				},
				required: ['action', 'name']
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			if (!this.memory.isEnabled()) {
				return fail(`Not saved. ${MEMORY_OFF_MESSAGE}`, { memory_off: true });
			}
			const p = invocation.parameters ?? {};
			const action = String(p.action ?? '').trim().toLowerCase();
			if (action !== 'add' && action !== 'update' && action !== 'delete') {
				return fail(`Unknown action "${String(p.action ?? '')}". Use add, update or delete.`);
			}
			const ctx = this.memory.callContext(invocation.callId);
			const ref = ctx?.ref;
			const given = scopeArg(p.scope);
			if (given && !['chat', 'shared', 'workspace'].includes(given)) {
				return fail(`Unknown scope "${String(p.scope ?? '')}". Use ${SCOPE_WORDS}.`);
			}
			// CI-222: where it goes, from explicit facts only: the workspace_id(s) of the call (one file in each), the scope;
			// the chat's linked workspace for scope "workspace" without an id; else the chat's base memory
			const ids = given === 'shared' ? [] : workspaceIdsOf(p.workspace_id);
			const targets: { scope: string; workspaceId?: string }[] = ids.length ? ids.map(id => ({ scope: 'workspace', workspaceId: id }))
				: given ? [{ scope: given }] : ref ? [{ scope: 'chat' }] : [];
			if (!targets.length) {
				return fail(`Give the scope: ${SCOPE_WORDS}.`);
			}
			const str = (v: unknown) => v === undefined || v === null ? undefined : String(v);
			const chat = ctx?.chat ?? this.memory.chatSourceForCall(invocation.callId);
			const req = { action: action as 'add' | 'update' | 'delete', name: String(p.name ?? ''), description: str(p.description), type: str(p.type), body: str(p.body), source: str(p.source) };
			const written: { scope: string; where: string; file: string; done: string; index_file: string; note?: string }[] = [];
			const notes: string[] = [];
			let last: Extract<Awaited<ReturnType<IAgentMemoryService['writeIn']>>, { ok: true }> | undefined;
			for (const t of targets) {
				let s = await this.memory.storeFor(t.scope, t.workspaceId, ref);
				if (!s.ok && ref && action !== 'delete' && t.scope !== 'chat') {
					// a memory is always stored: a workspace that is unknown, not linked or disconnected -> this chat's base memory
					notes.push(`${s.error} Saved to this chat's base memory instead.`);
					s = await this.memory.storeFor('chat', undefined, ref);
				}
				if (!s.ok) {
					if (targets.length === 1) {
						return fail(s.error);
					}
					notes.push(s.error);
					continue;
				}
				if (written.some(w => w.file.startsWith(`${s.store.folder.fsPath}/`))) {
					continue; // two names of the same place
				}
				const result = await this.memory.writeIn(s.store, req, chat);
				if (!result.ok) {
					if (targets.length === 1) {
						return fail(result.error, result.closeNames ? { close_names: result.closeNames } : {});
					}
					notes.push(`${s.label}: ${result.error}`);
					continue;
				}
				last = result;
				const m = result.memory;
				if (s.workspace) {
					ctx?.notePlace?.((s.workspace.code || s.workspace.name).toUpperCase());
				}
				// CI-162: Agent Central shows "Memory updated: <name>" with Undo under the answer (the old file is kept for Undo)
				this.memory.noteChangeForCall(invocation.callId, {
					scope: m.scope, folder: dirname(URI.file(m.file)).fsPath, name: m.name, done: result.done, before: result.before, after: result.after, at: Date.now(),
					label: s.label, workspaceId: s.workspace?.code
				});
				written.push({ scope: m.scope === 'user' ? 'shared' : m.scope === 'folder' ? 'chat' : m.scope, where: s.label, file: m.file, done: result.done, index_file: result.indexFile, ...(result.note ? { note: result.note } : {}) });
			}
			if (!last) {
				return fail(notes.join(' ') || 'Nothing was saved.');
			}
			const m = last.memory;
			const verb = last.done === 'deleted' ? 'Deleted' : last.done === 'added' ? 'Saved' : 'Updated';
			const message = `${verb} memory "${m.name}" ${last.done === 'deleted' ? 'from' : 'in'} ${written.map(w => `${w.where} (${w.file})`).join(' and ')}.`;
			return ok({
				success: true,
				done: last.done,
				scope: written[0].scope,
				where: written.map(w => w.where).join(', '),
				name: m.name,
				file: written[0].file,
				...(written.length > 1 ? { files: written.map(w => w.file) } : {}),
				index_file: last.indexFile,
				memory: last.done === 'deleted' ? { name: m.name, description: m.description } : { name: m.name, description: m.description, type: m.type, created: m.created, updated: m.updated, source: m.source, body: m.body },
				message,
				...(last.note ? { note: last.note } : {}),
				...(notes.length ? { notes } : {})
			}, message);
		} catch (err) {
			return fail(`Failed to write the memory: ${(err as Error)?.message || err}`);
		}
	}
}

class AgentMemoryToolsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentMemoryTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IAgentMemoryService memory: IAgentMemoryService,
	) {
		super();
		for (const tool of [new MemoryListTool(memory), new MemoryReadTool(memory), new MemoryWriteTool(memory)]) {
			this._register(toolsService.registerTool(tool.getToolData(), tool));
		}
	}
}

registerWorkbenchContribution2(AgentMemoryToolsContribution.ID, AgentMemoryToolsContribution, WorkbenchPhase.Eventually);
