/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { CountTokensCallback, ILanguageModelToolsService, IToolData, IToolImpl, IToolInvocation, IToolResult, ToolDataSource, ToolProgress } from '../../chat/common/tools/languageModelToolsService.js';
import { AGENT_CENTRAL_SESSIONS_STORAGE_KEY, parseSavedSessions } from '../common/agentCentralSessions.js';
import { CHAT_SEARCH_DEFAULT_LIMIT, CHAT_SEARCH_MAX_LIMIT, IChatHistoryLike, searchChatHistory } from '../common/agentChatHistorySearch.js';
import { CHAT_HISTORY_SEARCH_TOOL_ID, IAgentMemoryService, MEMORY_OFF_MESSAGE } from '../common/agentMemory.js';
import { accountStorageKey, deriveAccountKey, getCurrentAnyAgentAccountKey } from '../../customModules/common/anyagentAccountData.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { decideAgentCentralAccess } from '../common/agentCentralSignIn.js';

/*
 * CI-162 (ANYAG-0708): anyagent_search_chat_history. Reads the saved Agent Central chats (the same storage the chat
 * History list reads); never changes them. The chat that asks is left out (Agent Central tells the memory service which
 * chat a call comes from). Like the memory tools it is off while the user has turned off "Use memory".
 */

function ok(data: unknown, message: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }], toolResultMessage: message };
}

function fail(error: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error }, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

export class ChatHistorySearchTool implements IToolImpl {
	constructor(
		private readonly memory: IAgentMemoryService,
		private readonly readChats: () => IChatHistoryLike[]
	) { }

	getToolData(): IToolData {
		return {
			id: CHAT_HISTORY_SEARCH_TOOL_ID,
			toolReferenceName: 'searchChatHistory',
			displayName: localize('chatHistorySearch.displayName', "Search Chat History"),
			userDescription: localize('chatHistorySearch.userDescription', "Search the earlier Agent Central chats by keywords"),
			modelDescription: `Search the user's earlier Agent Central chats (saved on this computer) by keywords, e.g. when the user says "last time", "as we discussed" or "the chat about ...". Read only. query: keywords (any case; "quoted words" stay one keyword; little words like "the" are skipped). A chat matches when ALL keywords are in its name or its messages; when no chat has all of them, the chats with SOME of them are returned and match is "some". The current chat is left out. Returns per hit: chat_title, chat_id, date (YYYY-MM-DD HH:mm of its last message), messages (count), matched (the keywords found) and snippets (up to 3 short pieces around the matches, "User: ..." / "AI: ..."). Newest chats first. limit: how many chats (default ${CHAT_SEARCH_DEFAULT_LIMIT}, at most ${CHAT_SEARCH_MAX_LIMIT}). Nothing found: an empty list (not an error). When the user turned off "Use memory", nothing is searched and the result says memory is off.`,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.history,
			inputSchema: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'Keywords to look for, e.g. "invoice workflow" or "teal colour".' },
					limit: { type: 'number', description: `How many chats to return (1 to ${CHAT_SEARCH_MAX_LIMIT}, default ${CHAT_SEARCH_DEFAULT_LIMIT}).` }
				},
				required: ['query']
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			if (!this.memory.isEnabled()) {
				return ok({ success: true, memory_off: true, message: MEMORY_OFF_MESSAGE, results: [] }, 'Memory is off.');
			}
			const p = invocation.parameters ?? {};
			const query = typeof p.query === 'string' ? p.query.trim() : '';
			if (!query) {
				return fail('Give the keywords to look for (query).');
			}
			if (p.limit !== undefined && p.limit !== null && p.limit !== '' && !(Number(p.limit) >= 1)) {
				return fail(`limit must be a number from 1 to ${CHAT_SEARCH_MAX_LIMIT}.`);
			}
			const current = this.memory.chatSourceForCall(invocation.callId)?.sessionId;
			const r = searchChatHistory(this.readChats(), query, { excludeId: current, limit: p.limit === undefined || p.limit === null || p.limit === '' ? undefined : Number(p.limit) });
			const message = r.results.length
				? `Found ${r.results.length} chat${r.results.length === 1 ? '' : 's'}${r.match === 'some' ? ' with some of the keywords' : ''}.`
				: `No earlier chat has ${r.keywords.length > 1 ? 'these keywords' : 'this keyword'}.`;
			return ok({ success: true, ...r, ...(current ? { left_out_current_chat: current } : {}), message }, message);
		} catch (err) {
			return fail(`Failed to search the chats: ${(err as Error)?.message || err}`);
		}
	}
}

class ChatHistorySearchToolContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentChatHistorySearchTool';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IAgentMemoryService memory: IAgentMemoryService,
		@IStorageService storageService: IStorageService,
		@IAnyAgentIdentityService identityService: IAnyAgentIdentityService,
	) {
		super();
		// UI-182: no chat is read before the account is confirmed (the window's account key is the last window's until then)
		const allowed = () => {
			const state = identityService.identityState;
			return decideAgentCentralAccess(state, state === 'signedIn' ? deriveAccountKey(identityService.identity?.email) : undefined, getCurrentAnyAgentAccountKey(storageService)) === 'allowed';
		};
		const tool = new ChatHistorySearchTool(memory, () => allowed() ? parseSavedSessions<IChatHistoryLike>(storageService.get(accountStorageKey(AGENT_CENTRAL_SESSIONS_STORAGE_KEY, storageService), StorageScope.PROFILE, '[]')) : []);
		this._register(toolsService.registerTool(tool.getToolData(), tool));
	}
}

registerWorkbenchContribution2(ChatHistorySearchToolContribution.ID, ChatHistorySearchToolContribution, WorkbenchPhase.Eventually);
