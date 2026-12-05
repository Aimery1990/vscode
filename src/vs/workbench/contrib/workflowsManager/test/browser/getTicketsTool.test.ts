/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { GetTicketsTool, GetTicketsToolId } from '../../browser/tools/workflowTools.js';

suite('ANYAG-0362 GET_TICKETS: limit and field are not filters', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const calls: { query: unknown; field: unknown }[] = [];
		const runtime = {
			getTickets: async (_ws: string, query: unknown, field?: string) => { calls.push({ query, field }); return [{ ticketId: 'T-1' }]; }
		} as unknown as ITicketWorkflowRuntimeService;
		const tool = new GetTicketsTool(runtime);
		const invoke = (parameters: Record<string, unknown>) => tool.invoke({ callId: 'c', toolId: GetTicketsToolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		return { calls, tool, invoke };
	}

	test('only limit, only field, or both: an error and nothing is queried', async () => {
		const { calls, invoke } = setup();
		for (const parameters of [{ limit: 5 }, { field: 'Title' }, { limit: 5, field: 'Title' }, {}]) {
			const res = await invoke({ workspace_uri: '/ws', ...parameters });
			assert.match(String(res.toolResultError), /Give at least one filter \(ticket_type, status, title, or path\); limit and field alone are not filters/, JSON.stringify(parameters));
		}
		assert.strictEqual(calls.length, 0);
	});

	test('a real filter with limit and field runs the query with all of them', async () => {
		const { calls, invoke, tool } = setup();
		const res = await invoke({ workspace_uri: '/ws', status: 'Done', limit: 5, field: 'Title' });
		assert.strictEqual(res.toolResultError, undefined);
		// ANYAG-0376: the tool picks the field itself, so each value keeps its ticket's identity
		assert.deepStrictEqual(calls, [{ query: { status: 'Done', limit: 5 }, field: undefined }]);
		assert.match(tool.getToolData().modelDescription, /at least one filter is required, otherwise it is an error \(limit and field are not filters\)/);
	});
});
