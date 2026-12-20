/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { CAN_ASK_USER, issueToolApproval, USER_APPROVAL_PARAM } from '../../../aiAgent/common/toolApproval.js';
import { EditWorkflowTool, IWorkflowCanvasToolDeps } from '../../browser/tools/workflowCanvasTools.js';
import { createSubWorkflowCallChain, extendSubWorkflowCallChain, withShellConfirmAsker, withSubWorkflowCallParentRun } from '../../common/subWorkflowCallGraph.js';

/*
 * CI-203 (ANYAG-0879, D3 / D5): anyagent_edit_workflow called by an AI host that can ask the user: a locked canvas asks
 * "Unlock canvas" (on the OK it is unlocked and the same call changes it), high-risk AI Agent permissions ask before
 * anything is saved (OK: saved ticked; no: saved without them). Without such a host it does what it did before.
 */

type Json = Record<string, unknown>;

function ticketMd(id: string, type: string): string {
	return `# ${id}\n\n## Overview\n\n- **Workspace ID**: CIW-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: ${type}\n\n- **Status**: Todo\n`;
}

suite('CI-203 edit_workflow asks (unlock canvas, high-risk card permissions)', () => {
	const disposables = new DisposableStore();
	let fs: FileService;
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const folder = (id: string) => URI.joinPath(ws, id);
	const flowchart = (id: string) => URI.joinPath(folder(id), '.agents', 'workflow_flowchart.json');
	const write = (uri: URI, text: string) => fs.writeFile(uri, VSBuffer.fromString(text));
	const readJson = async (uri: URI) => JSON.parse((await fs.readFile(uri)).value.toString()) as Json;
	let deps: IWorkflowCanvasToolDeps;

	setup(async () => {
		fs = disposables.add(new FileService(new NullLogService()));
		disposables.add(fs.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		for (const id of ['CIW-0006', 'CIW-0007']) {
			await write(URI.joinPath(folder(id), '.agents', 'ticket.md'), ticketMd(id, 'workflow'));
		}
		await write(flowchart('CIW-0006'), JSON.stringify({ nodes: [{ id: 'start', type: 'circle', x: 0, y: 0, width: 64, height: 64, label: 'Start' }], links: [], locked: true, lockedBy: 'Tester', lockedAt: '2026-12-13T00:00:00Z' }));
		await write(flowchart('CIW-0007'), JSON.stringify({ nodes: [{ id: 'start', type: 'circle', x: 0, y: 0, width: 64, height: 64, label: 'Start' }, { id: 'n1', type: 'round-rect', x: 0, y: 120, width: 180, height: 80, label: 'Clean up' }], links: [{ id: 'l1', from: 'start', to: 'n1' }] }));
		deps = {
			fileService: fs,
			resolver: {
				findWorkspaceUri: async () => ws,
				resolveTicketPaths: async (_w, ref) => ({ folderUri: folder(ref), ticketId: ref, ticketType: 'workflow' })
			}
		};
	});

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const invoke = async (parameters: Json) => {
		const r: IToolResult = await new EditWorkflowTool(deps).invoke({ parameters } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		return { error: r.toolResultError, data: JSON.parse((r.content[0] as { value: string }).value) as Json };
	};
	const addNode = { ticket_id: 'CIW-0006', operations: [{ op: 'add_node', title: 'Fetch' }] };

	test('D3: a locked canvas asks "Unlock canvas"; on the OK it is unlocked and the same call changes it', async () => {
		const asked = await invoke({ ...addNode, [USER_APPROVAL_PARAM]: CAN_ASK_USER });
		const need = asked.data.needs_user_approval as Json;
		assert.deepStrictEqual([need.kind, need.allowLabel], ['unlock_canvas', 'Unlock canvas']);
		assert.match(String(need.why), /Workflow CIW-0006 is locked \(locked by Tester/);
		assert.strictEqual((await readJson(flowchart('CIW-0006'))).locked, true, 'nothing changed yet');
		const ok = await invoke({ ...addNode, [USER_APPROVAL_PARAM]: issueToolApproval('unlock_canvas', 'allow') });
		assert.strictEqual(ok.data.success, true);
		const after = await readJson(flowchart('CIW-0006'));
		assert.strictEqual(after.locked, undefined, 'unlocked');
		assert.ok((after.nodes as Json[]).some(n => n.label === 'Fetch'), 'and changed by the same call');
	});

	test('D3: Don\'t allow leaves it locked and tells the AI to go on; no host that can ask: the old refusal', async () => {
		const no = await invoke({ ...addNode, [USER_APPROVAL_PARAM]: issueToolApproval('unlock_canvas', 'deny') });
		assert.match(String(no.error), /the user did not allow unlocking workflow CIW-0006/);
		assert.strictEqual(no.data.user_answer, 'not allowed');
		const forged = await invoke({ ...addNode, [USER_APPROVAL_PARAM]: 'allow' });
		assert.match(String(forged.error), /Ask the user to unlock it with the Lock button/);
		assert.strictEqual((await readJson(flowchart('CIW-0006'))).locked, true);
	});

	test('D5: high-risk card permissions ask before saving; OK saves them ticked; no saves without them', async () => {
		const ops = { ticket_id: 'CIW-0007', operations: [{ op: 'add_card', node: 'n1', type: 'ai_agent', title: 'Cleaner', settings: { agentGoal: 'Delete the old draft tickets', agentTools: ['tickets.read', 'tickets.delete'] } }] };
		const asked = await invoke({ ...ops, [USER_APPROVAL_PARAM]: CAN_ASK_USER });
		const need = asked.data.needs_user_approval as Json;
		assert.deepStrictEqual([need.kind, need.allowLabel], ['card_permissions', 'Allow these permissions']);
		assert.match(String(need.why), /"Delete tickets" on card 'Cleaner'/);
		const card = async () => ((await readJson(flowchart('CIW-0007'))).nodes as Json[])[1].pipeline as Json[] | undefined;
		assert.strictEqual(await card(), undefined, 'nothing saved yet');
		const ok = await invoke({ ...ops, [USER_APPROVAL_PARAM]: issueToolApproval('card_permissions', 'allow') });
		assert.strictEqual(ok.data.success, true);
		assert.ok((((await card())![0].component as Json).agentTools as string[]).includes('tickets.delete'));
		const no = await invoke({ ...ops, operations: [{ op: 'update_card', node: 'n1', card: 'Cleaner', settings: { agentTools: ['tickets.read'] } }] });
		assert.strictEqual(no.data.success, true);
		const deny = await invoke({ ...ops, operations: [{ op: 'update_card', node: 'n1', card: 'Cleaner', settings: { agentTools: ['tickets.read', 'tickets.delete'] } }], [USER_APPROVAL_PARAM]: issueToolApproval('card_permissions', 'deny') });
		assert.strictEqual(deny.data.success, true);
		assert.match(String(deny.data.user_answer), /did not allow the high-risk permissions/);
		assert.ok(!(((await card())![0].component as Json).agentTools as string[]).includes('tickets.delete'));
	});

	test('B5 in workflows: the Confirm asker (and "may run commands") of the AI that starts a run stays on every chain made from it', async () => {
		const ask = async (_shell: unknown) => ({ answer: 'once' as const });
		const root = withShellConfirmAsker(createSubWorkflowCallChain(), ask);
		const deep = withSubWorkflowCallParentRun(extendSubWorkflowCallChain(extendSubWorkflowCallChain(root, { kind: 'workflow', key: 'w', label: 'W' }, 'run-1'), { kind: 'sub_workflow', key: 's', label: 'S' }), 'run-2');
		assert.strictEqual(deep.askShellConfirm, ask);
		assert.deepStrictEqual(await deep.askShellConfirm!({ shell: 'bash', script: 'echo', cardLabel: 'B', where: 'x' }), { answer: 'once' });
		assert.strictEqual(extendSubWorkflowCallChain(withShellConfirmAsker(createSubWorkflowCallChain(), undefined, true), { kind: 'workflow', key: 'w', label: 'W' }).aiApprovedShell, true);
		assert.strictEqual(extendSubWorkflowCallChain(createSubWorkflowCallChain(), { kind: 'workflow', key: 'w', label: 'W' }).askShellConfirm, undefined, 'a run a person started never asks');
	});
});
