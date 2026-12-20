/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_TOOLS, worksOnAllowedFolders } from '../../common/agentToolRegistry.js';
import { checkAiAgentToolCall, IAiAgentGuardContext } from '../../common/aiAgentGuard.js';
import { CODING_TOOL_IDS, ICodingToolContext, resolveAllowedPath } from '../../common/codingTools.js';
import { COMPONENT_TOOL_DEFS } from '../../common/componentTools.js';
import { EXPLORE_TOOL } from '../../common/exploreTool.js';
import { FILE_OUTLINE_TOOL, FIND_SYMBOL_TOOL, PROJECT_MAP_TOOL, PROJECT_MAP_TOOL_DEFS, SAVE_PROJECT_NOTE_TOOL } from '../../common/projectMapTools.js';

/*
 * CI-200 (ANYAG-0869): the project map tools (and every other tool that works on "Folders the agent may use") are
 * checked only against the allowed folders, never against the card's "own workspace only" rule. The real case: a card
 * in DEMOW with the allowed folders /repos/reader and /jobs/any_agent_202607 (outside the DEMOW folder), "Use other
 * workspaces" off: anyagent_read_file worked, anyagent_file_outline on the same folders was refused as "another workspace".
 */
suite('CI-200 map tools use the allowed folders', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const reader = '/repos/reader';
	const jobs = '/jobs/any_agent_202607';
	const file = `${reader}/src/vs/workbench/contrib/centeredChat/common/agentFocusContext.ts`;
	const doc = `${jobs}/docs/design_ai_agent_component.md`;
	const g = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'templates.read', 'files.read', 'memory.read', 'memory.change'], scope: 'ticket', cardLabel: 'AI Agent', ticketId: 'DEMOW-0050', ticketFolder: '/spaces/DEMOW/DEMOW-0050',
		workspaceFolder: '/spaces/DEMOW', workspaceCode: 'DEMOW', chainTicketIds: [], resolveTicketFolder: async () => undefined, ...over
	});
	// the folder guard the tools run (codingToolsService / projectMapService): the ticket's workspace folder plus the two added ones
	const exists = new Set(['/spaces/DEMOW', reader, `${reader}/src`, file, jobs, doc, '/secret', '/secret/x.ts']);
	const realpath = async (p: string) => exists.has(p) ? p : undefined;
	const coding: ICodingToolContext = { allowedFolders: ['/spaces/DEMOW', reader, jobs], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'the card' };
	const folderGuard = (raw: string, what?: string) => resolveAllowedPath(posix, coding, raw, realpath, what);

	test('the real case: map tools on files of allowed folders outside the workspace are not refused by the workspace rule', async () => {
		assert.strictEqual(await checkAiAgentToolCall(g(), FILE_OUTLINE_TOOL, { path: file }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(g(), FILE_OUTLINE_TOOL, { path: doc }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(g(), FIND_SYMBOL_TOOL, { name: 'agentFocusContext', folder: reader }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(g(), PROJECT_MAP_TOOL, { folder: jobs, path: 'docs' }), undefined);
		// a change tool with scope "this ticket only": a project note is a memory, not a ticket change
		assert.strictEqual(await checkAiAgentToolCall(g(), SAVE_PROJECT_NOTE_TOOL, { folder: reader, title: 'a', text: 'b' }), undefined);
		// and then the tools' own folder guard lets them in (the same check as anyagent_read_file)
		assert.deepStrictEqual(await folderGuard(file), { real: file, folder: reader });
		assert.deepStrictEqual(await folderGuard(doc), { real: doc, folder: jobs });
	});

	test('outside every allowed folder: refused by the folder guard with the read_file message', async () => {
		assert.strictEqual(await checkAiAgentToolCall(g(), FILE_OUTLINE_TOOL, { path: '/secret/x.ts' }), undefined, 'left to the folder guard');
		const refused = await folderGuard('/secret/x.ts') as { error: string };
		assert.match(refused.error, /outside the folders this AI Agent may use \("\/spaces\/DEMOW", "\/repos\/reader", "\/jobs\/any_agent_202607"\)/);
		const viaReadFile = await checkAiAgentToolCall(g(), 'anyagent_read_file', { path: '/secret/x.ts' });
		assert.strictEqual(viaReadFile, undefined, 'read_file goes the same way');
		// without "Read files" the map tools are not given at all
		assert.match((await checkAiAgentToolCall(g({ permissions: ['tickets.read'] }), FILE_OUTLINE_TOOL, { path: file }))!, /"Read files" is not ticked/);
	});

	test('ticket and workflow tools with a path of another workspace are still refused by the workspace rule', async () => {
		assert.match((await checkAiAgentToolCall(g(), 'GET_TICKETS', { path: '/spaces/AIMER' }))!, /works only in its own workspace \(DEMOW\).*the folder '\/spaces\/AIMER'/);
		assert.match((await checkAiAgentToolCall(g(), 'GET_TICKETS', { path: reader }))!, /another workspace/, 'an allowed code folder is no ticket folder');
		assert.match((await checkAiAgentToolCall(g(), 'anyagent_get_workflow_state', { workflow_uri: '/spaces/AIMER/AIMER-0001' }))!, /another workspace/);
		// CI-200 audit: CREATE_TICKETS with "Whole workspace" took any absolute target_path
		const creator = g({ permissions: ['tickets.read', 'tickets.create'], scope: 'workspace' });
		assert.match((await checkAiAgentToolCall(creator, 'CREATE_TICKETS', { target_path: '/spaces/AIMER/X' }))!, /only change tickets of its own workspace \(DEMOW\), not '\/spaces\/AIMER\/X'/);
		assert.match((await checkAiAgentToolCall(creator, 'CREATE_TICKETS', { target_path: `${reader}/X` }))!, /only change tickets of its own workspace/);
		assert.strictEqual(await checkAiAgentToolCall(creator, 'CREATE_TICKETS', { target_path: '/spaces/DEMOW/DEMOW-0001' }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(creator, 'CREATE_TICKETS', { target_path: 'DEMOW-0001' }), undefined);
		assert.match((await checkAiAgentToolCall(g(), 'anyagent_get_ticket_data', { ticket_id: 'ANYAG-0012' }))!, /the ticket 'ANYAG-0012'/);
	});

	test('one predicate from the tool list: files, commands, map, look-up helper and components; no ticket tool', () => {
		const expected = new Set([...CODING_TOOL_IDS, ...PROJECT_MAP_TOOL_DEFS.map(t => t.id), ...COMPONENT_TOOL_DEFS.map(t => t.id), EXPLORE_TOOL]);
		for (const t of AGENT_TOOLS) {
			assert.strictEqual(worksOnAllowedFolders(t.id), expected.has(t.id), t.id);
		}
		assert.strictEqual(worksOnAllowedFolders('GET_TICKETS'), false);
		assert.strictEqual(worksOnAllowedFolders('not_a_tool'), false);
	});

	test('map tool texts name the CI-199 places, not the removed .agents/projects', () => {
		for (const t of PROJECT_MAP_TOOL_DEFS) {
			assert.ok(!t.description.includes('.agents/projects'), t.id);
		}
		assert.match(PROJECT_MAP_TOOL_DEFS.find(t => t.id === PROJECT_MAP_TOOL)!.description, /\.agents\/cache\/code_map_<folder name>\.json/);
	});
});
