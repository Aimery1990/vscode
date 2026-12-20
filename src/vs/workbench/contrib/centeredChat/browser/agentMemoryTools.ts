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
import {
	closeMemoryNames, IAgentMemoryService, IMemoryRecord, isMemoryScope, MEMORY_LIST_TOOL_ID, MEMORY_OFF_MESSAGE, MEMORY_READ_TOOL_ID, MEMORY_TYPES,
	MEMORY_WRITE_TOOL_ID, MemoryScope, normalizeMemoryName, parseChatSource
} from '../common/agentMemory.js';

/*
 * CI-161: the three long-term memory tools of Agent Central (ANYAG-0705 list, ANYAG-0706 read, ANYAG-0707 write).
 * CI-189 / CI-197: an AI Agent card gets list, read and the chat search with "Read memory" (ticked by default) and
 * write with "Change memory".
 */

function ok(data: unknown, message: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }], toolResultMessage: message };
}

function fail(error: string, extra: Record<string, unknown> = {}): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error, ...extra }, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

const WORKSPACE_ID_PARAM: IJSONSchema = { type: 'string', description: 'Only for scope "workspace": the workspace code (e.g. DEMO), root ticket ID (DEMO-0000), name or folder path. Omitted: the current workspace (the one the system prompt names under Workspace memory).' };

function summary(m: IMemoryRecord) {
	const chat = parseChatSource(m.source);
	return { scope: m.scope, name: m.name, description: m.description, type: m.type, updated: m.updated, source: m.source, ...(chat ? { source_chat_session_id: chat.sessionId } : {}) };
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
			userDescription: localize('memory.tool.list.userDescription', "List the long-term memories of Agent Central (User and Workspace)"),
			modelDescription: 'List the long-term memories (short notes kept between conversations). scope "user" = the user\'s own preferences (every workspace), "workspace" = the current workspace\'s conventions and decisions (or the workspace named by workspace_id), "all" (default) = both. Returns for each memory: scope, name, description, type (preference, correction, decision, fact or project), updated (YYYY-MM-DD HH:mm:ss), source (where it came from), plus the folder of each scope. Read one memory\'s full text with anyagent_memory_read. When the user turned off "Use memory", nothing is listed and the result says memory is off.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.book,
			inputSchema: {
				type: 'object',
				properties: {
					scope: { type: 'string', enum: ['user', 'workspace', 'all'], description: 'Which memories: "user", "workspace" or "all" (default).' },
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
			const scopeArg = p.scope === undefined || p.scope === null || p.scope === '' ? 'all' : String(p.scope);
			if (scopeArg !== 'all' && !isMemoryScope(scopeArg)) {
				return fail(`Unknown scope "${scopeArg}". Use "user", "workspace" or "all".`);
			}
			const scopes: MemoryScope[] = scopeArg === 'all' ? ['user', 'workspace'] : [scopeArg];
			const memories: ReturnType<typeof summary>[] = [];
			const folders: Record<string, string> = {};
			const notes: string[] = [];
			for (const scope of scopes) {
				const s = await this.memory.store(scope, p.workspace_id ? String(p.workspace_id) : undefined);
				if (!s.ok) {
					if (scopeArg !== 'all') {
						return fail(s.error);
					}
					notes.push(s.error);
					continue;
				}
				folders[scope] = s.store.folder.fsPath;
				if (s.workspace) {
					folders.workspace_name = s.workspace.name;
					if (s.workspace.code) {
						folders.workspace_id = s.workspace.code;
					}
				}
				memories.push(...(await s.store.list()).map(summary));
			}
			return ok({ success: true, count: memories.length, folders, memories, ...(notes.length ? { notes } : {}) }, `Found ${memories.length} memor${memories.length === 1 ? 'y' : 'ies'}.`);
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
			modelDescription: 'Read one long-term memory in full: its text (body) and metadata (scope, name, description, type, created, updated, source, file). name = the memory\'s name from the index (e.g. "reply-in-english"; any case, spaces become "-"). scope "user" or "workspace"; omitted: Workspace memory is looked at first, then User memory. Not found: an error that says so and lists close names. When the user turned off "Use memory", nothing is read and the result says memory is off.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.book,
			inputSchema: {
				type: 'object',
				properties: {
					name: { type: 'string', description: 'The memory\'s name (its file name without .md).' },
					scope: { type: 'string', enum: ['user', 'workspace'], description: 'Where the memory is. Omitted: workspace first, then user.' },
					workspace_id: WORKSPACE_ID_PARAM
				},
				required: ['name']
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			if (!this.memory.isEnabled()) {
				return ok({ success: true, memory_off: true, message: MEMORY_OFF_MESSAGE }, 'Memory is off.');
			}
			const p = invocation.parameters ?? {};
			const name = normalizeMemoryName(p.name);
			if (!name) {
				return fail('Give the memory\'s name (see the index in the system prompt or anyagent_memory_list).');
			}
			if (p.scope !== undefined && p.scope !== null && p.scope !== '' && !isMemoryScope(p.scope)) {
				return fail(`Unknown scope "${String(p.scope)}". Use "user" or "workspace".`);
			}
			const scopes: MemoryScope[] = isMemoryScope(p.scope) ? [p.scope] : ['workspace', 'user'];
			const allNames: string[] = [];
			for (const scope of scopes) {
				const s = await this.memory.store(scope, p.workspace_id ? String(p.workspace_id) : undefined);
				if (!s.ok) {
					if (scopes.length === 1) {
						return fail(s.error);
					}
					continue;
				}
				const m = await s.store.read(name);
				if (m) {
					const chat = parseChatSource(m.source);
					return ok({ success: true, memory: { ...m, ...(chat ? { source_chat_session_id: chat.sessionId } : {}) } }, `Read ${m.scope} memory "${m.name}".`);
				}
				allNames.push(...(await s.store.list()).map(x => x.name));
			}
			const close = closeMemoryNames(name, [...new Set(allNames)]);
			const where = scopes.length === 1 ? `${scopes[0] === 'user' ? 'User' : 'Workspace'} memory` : 'Workspace or User memory';
			return fail(`No memory named "${name}" in ${where}.${close.length ? ` Close names: ${close.join(', ')}.` : ' There is no memory with a similar name.'}`, { close_names: close });
		} catch (err) {
			return fail(`Failed to read the memory: ${(err as Error)?.message || err}`);
		}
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
			modelDescription: 'Add, update or delete one long-term memory (a Markdown file <name>.md in the scope\'s folder; the scope\'s MEMORY.md index is rebuilt every time). action "add": a new memory; when a memory with the same name exists it is updated instead (no duplicate). action "update": change an existing memory (omitted fields keep their values). action "delete": remove it. scope "user" (the user\'s own preferences, every workspace) or "workspace" (this workspace\'s conventions and decisions). name: short, e.g. "reply-in-english" (lower case, spaces become "-"). description: one line for the index. type: preference, correction, decision, fact or project (what was learned about a code folder). body: the memory text (for a correction or decision add a "Why:" and a "How to apply:" line). source: where it came from; in an Agent Central chat the chat (title, date, session id) is recorded automatically. Refused (nothing written): text that looks like a password, API key or token, and any write while the user has turned off "Use memory". Returns what was written (or deleted) and where (file and index file). Tell the user what you saved or deleted and where.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.book,
			inputSchema: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['add', 'update', 'delete'], description: 'add, update or delete.' },
					scope: { type: 'string', enum: ['user', 'workspace'], description: 'user (the user\'s own preferences) or workspace (this workspace\'s conventions).' },
					name: { type: 'string', description: 'The memory\'s name, e.g. "reply-in-english".' },
					description: { type: 'string', description: 'One line for the index (add; optional for update).' },
					type: { type: 'string', enum: [...MEMORY_TYPES], description: 'preference, correction, decision, fact or project (what was learned about a code folder) (add; default fact).' },
					body: { type: 'string', description: 'The memory text (add; optional for update).' },
					source: { type: 'string', description: 'Where the memory came from (filled in automatically in an Agent Central chat).' },
					workspace_id: WORKSPACE_ID_PARAM
				},
				required: ['action', 'scope', 'name']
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
			if (!isMemoryScope(p.scope)) {
				return fail(`Unknown scope "${String(p.scope ?? '')}". Use "user" (the user's own preferences) or "workspace" (this workspace's conventions).`);
			}
			const str = (v: unknown) => v === undefined || v === null ? undefined : String(v);
			const chat = this.memory.chatSourceForCall(invocation.callId);
			const result = await this.memory.write(p.scope, {
				action,
				name: String(p.name ?? ''),
				description: str(p.description),
				type: str(p.type),
				body: str(p.body),
				source: str(p.source)
			}, p.workspace_id ? String(p.workspace_id) : undefined, chat);
			if (!result.ok) {
				return fail(result.error, result.closeNames ? { close_names: result.closeNames } : {});
			}
			const m = result.memory;
			// CI-162: Agent Central shows "Memory updated: <name>" with Undo under the answer (the old file is kept for Undo)
			this.memory.noteChangeForCall(invocation.callId, {
				scope: m.scope, folder: dirname(URI.file(m.file)).fsPath, name: m.name, done: result.done, before: result.before, after: result.after, at: Date.now(),
				workspaceId: m.scope === 'workspace' && p.workspace_id ? String(p.workspace_id) : undefined
			});
			const where = `${m.scope === 'user' ? 'User' : 'Workspace'} memory (${m.file})`;
			const message = result.done === 'deleted' ? `Deleted memory "${m.name}" from ${where}.` : `${result.done === 'added' ? 'Saved' : 'Updated'} memory "${m.name}" in ${where}.`;
			return ok({
				success: true,
				done: result.done,
				scope: m.scope,
				name: m.name,
				file: m.file,
				index_file: result.indexFile,
				memory: result.done === 'deleted' ? { name: m.name, description: m.description } : { name: m.name, description: m.description, type: m.type, created: m.created, updated: m.updated, source: m.source, body: m.body },
				message,
				...(result.note ? { note: result.note } : {})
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
