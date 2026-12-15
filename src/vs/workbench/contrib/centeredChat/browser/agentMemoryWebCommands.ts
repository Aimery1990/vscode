/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IAgentMemoryService, isMemoryScope, MemoryScope, parseChatSource } from '../common/agentMemory.js';
import {
	AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID, AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID, IWebMemoryGroup, IWebMemoryList, webFolderPath, webMemorySource
} from '../common/agentCentralWebChat.js';

/*
 * CI-162: the Memory list of AnyAgent Web goes through these internal commands (not in the Command Palette), like the
 * web chat. The website gets what the desktop Memory panel shows (User and the current workspace, the "Use memory"
 * switch) and may delete a memory; it never edits one. Folders are sent with the home folder as `~`.
 */

CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_MEMORY_LIST_COMMAND_ID, async (accessor): Promise<IWebMemoryList> => {
	const memory = accessor.get(IAgentMemoryService);
	const pathService = accessor.get(IPathService);
	const home = pathService.userHome({ preferLocal: true }).fsPath;
	const groups: IWebMemoryGroup[] = [];
	for (const scope of ['user', 'workspace'] as MemoryScope[]) {
		const s = await memory.store(scope);
		if (!s.ok) {
			groups.push({ scope, label: 'Workspace', memories: [], error: s.error });
			continue;
		}
		const label = scope === 'user' ? 'User' : `Workspace: ${s.workspace?.name ?? ''}${s.workspace?.code ? ` (${s.workspace.code})` : ''}`;
		try {
			const list = await s.store.list();
			const memories = [];
			for (const m of list) {
				// Copy on the web copies the whole file, like the desktop panel's Copy
				const fileText = await s.store.readRaw(m.name).catch(() => undefined);
				memories.push({ name: m.name, description: m.description, type: m.type, created: m.created, updated: m.updated, file_text: fileText ?? m.body, source: webMemorySource(m.source, parseChatSource), body: m.body });
			}
			groups.push({ scope, label, folder: webFolderPath(s.store.folder.fsPath, home), memories });
		} catch (err) {
			groups.push({ scope, label, folder: webFolderPath(s.store.folder.fsPath, home), memories: [], error: `Could not read the memories. Original error: ${(err as Error)?.message || err}` });
		}
	}
	return { enabled: memory.isEnabled(), groups };
});

CommandsRegistry.registerCommand(AGENT_CENTRAL_WEB_MEMORY_DELETE_COMMAND_ID, async (accessor, args?: { scope?: string; name?: string }): Promise<{ deleted: string; scope: MemoryScope }> => {
	const memory = accessor.get(IAgentMemoryService);
	const scope = args?.scope;
	if (!isMemoryScope(scope)) {
		throw new Error('scope must be "user" or "workspace".');
	}
	const r = await memory.write(scope, { action: 'delete', name: String(args?.name ?? '') });
	if (!r.ok) {
		throw new Error(r.error);
	}
	return { deleted: r.memory.name, scope };
});
