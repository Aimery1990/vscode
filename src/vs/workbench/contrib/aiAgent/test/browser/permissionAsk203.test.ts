/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { CARD_FOLDERS_WHERE, CARD_PERMISSIONS_WHERE, CARD_REFUSAL_ADVICE, parseAccessRefusal, refusalResultFor } from '../../common/aiAgentAccessRefusal.js';
import { checkAiAgentToolCall, effectiveGuardScope, guardGrantsNeeded, IAiAgentGuardContext } from '../../common/aiAgentGuard.js';
import { grantAiAgentPermissions } from '../../common/aiAgentNeeds.js';
import { AiAgentPermissionId } from '../../common/aiAgentToolGroups.js';
import { ICodingToolContext, IPathRefusal, resolveAllowedPath } from '../../common/codingTools.js';
import { attachmentPathsOf, shortRequestSentence, buildOnceRequest, buildShellConfirmRequest, IPermissionAnswer, IPermissionRequest, IShellConfirmAsk, runAskingPermission, buildPermissionRequest } from '../../common/permissionRequest.js';
import { CAN_ASK_USER, canAskUser, issueToolApproval, runAskingToolApproval, takeToolApproval, toolApprovalNeededResult, USER_APPROVAL_PARAM, withoutToolApproval } from '../../common/toolApproval.js';
import { guardGrantRequest, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { renderPermissionRequest } from '../../browser/permissionRequests.js';
import { userAskedToDelete } from '../../../centeredChat/common/agentCentralDeleteAsk.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-203 (ANYAG-0879) / CI-204 (ANYAG-0880): no dead ends left: a card in a workflow node works on the whole workspace;
 * another workspace, a run someone else started, a locked canvas, high-risk card permissions, an AI-written Shell script
 * and a ticket the AI deletes on its own all ask the user and the same call goes on; files to attach come only from the
 * allowed folders (outside: ask, Allow once / add the folder / Don't allow).
 */
suite('CI-203 / CI-204 ask and go on (no dead ends)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const guard = (o: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read'] as AiAgentPermissionId[], scope: 'children', cardLabel: 'Agent',
		workspaceCode: 'SYN', workspaceFolder: '/ws', chainTicketIds: [], resolveTicketFolder: async ref => `/ws/${ref.split('/').pop()}`, ...o
	});

	test('B3: in a workflow node (no ticket) the card works on the whole workspace, whatever scope it names', async () => {
		assert.strictEqual(effectiveGuardScope({ scope: 'children', ticketFolder: undefined }), 'workspace');
		assert.strictEqual(effectiveGuardScope({ scope: 'ticket', ticketFolder: '/ws/SYN-0001' }), 'ticket');
		for (const scope of ['ticket', 'children'] as const) {
			assert.strictEqual(await checkAiAgentToolCall(guard({ scope }), 'anyagent_create_ticket', { parent_ticket: '/' }), undefined, `node create (${scope})`);
			assert.strictEqual(await checkAiAgentToolCall(guard({ scope }), 'anyagent_run_ticket', { ticket_id: 'SYN-0002' }), undefined, `node run (${scope})`);
		}
		// beyond the workspace it still refuses (and asks, below)
		assert.match(String(await checkAiAgentToolCall(guard(), 'anyagent_create_ticket', { parent_ticket: '/', workspace_id: 'OTHER' })), /may only change tickets of its own workspace/);
		// on a ticket the scope stays as set
		assert.match(String(await checkAiAgentToolCall(guard({ scope: 'ticket', ticketId: 'SYN-0001', ticketFolder: '/ws/SYN-0001' }), 'anyagent_create_ticket', { parent_ticket: '/' })), /outside this AI Agent's change scope/);
	});

	test('B4: the grants a refused call needs: another workspace, a run it did not start, a permission plus another workspace; never for itself', async () => {
		assert.deepStrictEqual(await guardGrantsNeeded(guard(), 'anyagent_create_ticket', { parent_ticket: '/', workspace_id: 'OTHER' }), [{ kind: 'otherWorkspace' }]);
		assert.deepStrictEqual(await guardGrantsNeeded(guard(), 'anyagent_get_ticket_data', { ticket_id: 'OTHER-0001' }), [{ kind: 'permission', permission: 'workspaces.read' }], 'reading another workspace: the permission (it has Always allow)');
		assert.deepStrictEqual(await guardGrantsNeeded(guard(), 'anyagent_resume_workflow_step', { run_id: 'run-x' }), [{ kind: 'otherRun' }]);
		assert.deepStrictEqual(await guardGrantsNeeded(guard(), 'anyagent_update_ticket', { ticket_id: 'SYN-0003', workspace_id: 'OTHER', updates: { '/Title': 'x' } }), [{ kind: 'permission', permission: 'tickets.change' }, { kind: 'otherWorkspace' }]);
		assert.deepStrictEqual(await guardGrantsNeeded(guard({ ticketId: 'SYN-0001', ticketFolder: '/ws/SYN-0001', scope: 'ticket' }), 'anyagent_run_ticket', { ticket_id: 'SYN-0002' }), [{ kind: 'scope' }]);
		assert.strictEqual(await guardGrantsNeeded(guard({ ticketId: 'SYN-0001', ticketFolder: '/ws/SYN-0001' }), 'anyagent_run_ticket', { ticket_id: 'SYN-0001' }), undefined, 'running its own ticket is never asked');
	});

	test('B4: the request of each grant: one call only (no Always) for another workspace and another\'s run', () => {
		const o = { id: 'g', key: 'k', who: 'AI Agent "Agent"', tool: 'anyagent_create_ticket', args: { workspace_id: 'OTHER' }, error: 'Not run: x', workspace: 'SYN-0000' };
		const ws = guardGrantRequest({ kind: 'otherWorkspace' }, o);
		assert.deepStrictEqual([ws.kind, ws.alwaysLabel], ['once', '']);
		assert.match(ws.sentence, /another workspace, not the one this card works in \(SYN\)/);
		const run = guardGrantRequest({ kind: 'otherRun' }, { ...o, tool: 'anyagent_stop_workflow', args: { run_id: 'run-9' } });
		assert.strictEqual(run.action, 'Stop the workflow run run-9');
		const scope = guardGrantRequest({ kind: 'scope' }, o);
		assert.strictEqual(scope.alwaysLabel, 'Always allow: whole workspace');
	});

	test('the request view: a one-call request has no Always button; a Confirm request has the whole script in Details', () => {
		const host = document.createElement('div');
		const once = buildOnceRequest({ id: 'o1', key: 'k', asker: 'central', who: 'Agent Central', tool: 'anyagent_delete_ticket', args: { ticket_id: 'SYN-0004' }, action: 'Delete the ticket SYN-0004', why: 'You did not ask to delete it in your message, so it needs your OK.', needs: 'your OK to delete this ticket' });
		const got: IPermissionAnswer[] = [];
		const box = renderPermissionRequest(host, once, a => got.push(a));
		assert.deepStrictEqual(Array.from(box.querySelectorAll<HTMLButtonElement>('.anyagent-permission-request-buttons button')).map(b => b.textContent), ['Allow once', 'Don\'t allow']);
		assert.match(box.textContent ?? '', /Agent Central asks for your permission[\s\S]*SYN-0004[\s\S]*You did not ask to delete it/);
		const shell: IShellConfirmAsk = { shell: 'bash', script: 'echo hello > out.txt\n# END-MARKER', cardLabel: 'Build', where: 'ticket \'Report\'' };
		const confirm = buildShellConfirmRequest({ id: 'c1', key: 'k', asker: 'card', who: 'AI Agent "R"', tool: 'anyagent_run_ticket', shell });
		const box2 = renderPermissionRequest(host, confirm, a => got.push(a));
		const buttons = Array.from(box2.querySelectorAll<HTMLButtonElement>('.anyagent-permission-request-buttons button'));
		assert.deepStrictEqual(buttons.map(b => b.textContent), ['Confirm and run', 'Don\'t run']);
		const details = box2.getElementsByTagName('details')[0];
		assert.ok(!details.open, 'UI-210: folded; the plain words come first');
		assert.match(details.textContent ?? '', /[Ss]cript[\s\S]*echo hello > out\.txt\n# END-MARKER/);
		buttons[0].click();
		assert.deepStrictEqual(got, [{ answer: 'once' }]);
	});

	test('D3 / D5: a tool approval is a one-time code only the host makes; a code the model writes approves nothing', async () => {
		assert.strictEqual(canAskUser({}), false);
		assert.strictEqual(canAskUser({ [USER_APPROVAL_PARAM]: CAN_ASK_USER }), true);
		assert.strictEqual(takeToolApproval({ [USER_APPROVAL_PARAM]: 'allow' }, 'unlock_canvas'), undefined, 'a made-up value');
		const code = issueToolApproval('unlock_canvas', 'allow');
		assert.strictEqual(takeToolApproval({ [USER_APPROVAL_PARAM]: code }, 'card_permissions'), undefined, 'another kind');
		assert.strictEqual(takeToolApproval({ [USER_APPROVAL_PARAM]: code }, 'unlock_canvas'), 'allow');
		assert.strictEqual(takeToolApproval({ [USER_APPROVAL_PARAM]: code }, 'unlock_canvas'), undefined, 'used up');
		assert.deepStrictEqual(withoutToolApproval({ a: 1, [USER_APPROVAL_PARAM]: 'x' }), { a: 1 });
		// the host: ask, then the same call with the answer
		const calls: Record<string, unknown>[] = [];
		const tool = async (p: Record<string, unknown>) => {
			calls.push(p);
			const a = takeToolApproval(p, 'unlock_canvas');
			if (!a && canAskUser(p)) {
				return { text: JSON.stringify(toolApprovalNeededResult({ kind: 'unlock_canvas', action: 'Unlock the canvas of W-1 and change it', why: 'Workflow W-1 is locked.', needs: 'your OK to unlock the canvas', allowLabel: 'Unlock canvas' })), isError: true };
			}
			return a === 'deny' ? { text: '{"success": false, "error": "Not run: the user did not allow unlocking"}', isError: true } : { text: '{"success": true}', isError: false };
		};
		const asked: string[] = [];
		const ok = await runAskingToolApproval({ args: { ticket_id: 'W-1', [USER_APPROVAL_PARAM]: 'forged' }, run: tool, ask: async n => { asked.push(n.allowLabel); return 'allow'; } });
		assert.deepStrictEqual([ok.isError, asked, calls.length, calls[0][USER_APPROVAL_PARAM]], [false, ['Unlock canvas'], 2, CAN_ASK_USER]);
		const no = await runAskingToolApproval({ args: { ticket_id: 'W-1' }, run: tool, ask: async () => 'deny' });
		assert.match(no.text, /did not allow unlocking/);
		const stopped = await runAskingToolApproval({ args: { ticket_id: 'W-1' }, run: tool, ask: async () => 'cancelled' });
		assert.match(stopped.text, /stopped while it waited for the user's OK/);
	});

	test('D5: high-risk permissions the user allowed in a request are ticked (the AI\'s and the ones the text needs)', () => {
		const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets', agentTools: ['tickets.read', 'tickets.delete'] };
		const no = grantAiAgentPermissions({ ...card }, { inWorkflowNode: true, before: ['tickets.read'] });
		assert.deepStrictEqual(no.notGranted.map(n => n.permission), ['tickets.delete']);
		const c2 = { ...card };
		const yes = grantAiAgentPermissions(c2, { inWorkflowNode: true, before: ['tickets.read'], approvedByUser: true });
		assert.deepStrictEqual([yes.notGranted.length, (c2.agentTools as string[]).includes('tickets.delete')], [0, true]);
		assert.match(yes.granted.find(g => g.permission === 'tickets.delete')!.because, /you allowed it in the permission request/);
	});

	test('D4: Agent Central deletes without asking only when the user\'s message asks to delete', () => {
		for (const t of ['Delete SYN-0004', 'please remove the draft ticket', '[Action: "Move Ticket to OS Trash"]', '\u628a\u8fd9\u4e2a\u7968\u5220\u6389', 'clean up the old tickets']) {
			assert.ok(userAskedToDelete(t), t);
		}
		for (const t of ['Summarize SYN-0004', 'Rename the ticket', '', undefined]) {
			assert.ok(!userAskedToDelete(t), String(t));
		}
	});

	test('the notification sentence is short: file and folder names only, the full paths stay in Details', () => {
		const r = buildPermissionRequest({ id: 'n', key: 'k', asker: 'card', who: 'AI Agent "Node Reader"', refusal: { kind: 'folder', missing: '/private/var/folders/89/T/c203-x/outsidenode', whereToAdd: 'x', error: 'e' }, tool: 'anyagent_read_file', args: { path: '/private/var/folders/89/T/c203-x/outsidenode/n.md' } });
		assert.strictEqual(shortRequestSentence(r), 'AI Agent "Node Reader" wants to read n.md in folder outsidenode (outside its folders).');
		const p = buildPermissionRequest({ id: 'p', key: 'k', asker: 'card', who: 'AI Agent "A"', refusal: { kind: 'permission', missing: 'commands.run', label: 'Run commands', whereToAdd: 'x', error: 'e' }, tool: 'anyagent_run_command', args: { command: 'npm test' } });
		assert.strictEqual(shortRequestSentence(p), 'AI Agent "A" wants to run the command: npm test (needs "Run commands").');
	});

	test('CI-204: the attachment paths of a call', () => {
		assert.deepStrictEqual(attachmentPathsOf('anyagent_create_ticket', { attachments: ['/a/cv.pdf', ' ~/b.txt ', 3] }), ['/a/cv.pdf', '~/b.txt']);
		assert.deepStrictEqual(attachmentPathsOf('anyagent_manage_attachments', { action: 'add', source_path: '/x/y.pdf' }), ['/x/y.pdf']);
		assert.deepStrictEqual(attachmentPathsOf('anyagent_manage_attachments', { action: 'remove', file_name: 'y.pdf' }), []);
		assert.deepStrictEqual(attachmentPathsOf('anyagent_update_ticket', { attachments: ['/a'] }), []);
	});

	// ---- the AI Agent card with the fake model: request, answer, the same call goes on ----
	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }),
		getApiKey: async (id: string) => `key-of-${id}`
	} as unknown as IAgentCredentialService;
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { workspace_id: {}, parent_ticket: {}, title: {}, ticket_id: {}, attachments: {}, operations: {} } } });
	const files = new Set(['/ws', '/ws/a.txt', '/elsewhere', '/elsewhere/cv.pdf', '/elsewhere/.env']);

	interface ICardRun {
		readonly answer: IPermissionAnswer['answer'];
		readonly replies: ScriptedReply[];
		readonly config?: IAiAgentConfig;
		readonly invoke?: (toolId: string, params: Record<string, unknown>) => IToolResult;
		readonly runTicket?: (params: Record<string, unknown>, askShell?: (s: IShellConfirmAsk) => Promise<IPermissionAnswer>) => Promise<IToolResult>;
		readonly ticket?: boolean;
	}

	async function card(o: ICardRun) {
		const transport = new FakeLlmTransport(o.replies);
		let context: ICodingToolContext = { allowedFolders: ['/ws'], permissions: ['tickets.read'], who: 'this AI Agent', whereToAdd: CARD_FOLDERS_WHERE, whereToAddPermission: () => CARD_PERMISSIONS_WHERE, refusalAdvice: CARD_REFUSAL_ADVICE };
		const asked: IPermissionRequest[] = [];
		const grants: IPermissionRequest[] = [];
		const invoked: { toolId: string; params: Record<string, unknown> }[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials, transport,
			tools: {
				getTool: id => toolData(id),
				invokeTool: async (inv): Promise<IToolResult> => {
					invoked.push({ toolId: inv.toolId, params: inv.parameters });
					return o.invoke?.(inv.toolId, inv.parameters) ?? { content: [{ kind: 'text', value: '{"success": true, "ticket_id": "SYN-0009"}' }] };
				}
			},
			invokeWithCallChain: o.runTicket ? (toolId, params, _t, askShell) => toolId === 'anyagent_run_ticket' ? o.runTicket!(params, askShell) : undefined : undefined,
			coding: {
				get context() { return context; },
				run: async () => ({ text: '{"success": true}', isError: false }),
				checkAttachments: async (toolId, args, ctx) => {
					for (const p of attachmentPathsOf(toolId, args)) {
						const g = await resolveAllowedPath(posix, ctx, p, async x => files.has(x) ? x : undefined);
						const refused = g as IPathRefusal;
						if (typeof refused.error === 'string') {
							return { text: refused.refusal ? refusalResultFor(ctx, refused.refusal, { allowed_folders: ctx.allowedFolders }) : JSON.stringify({ success: false, error: refused.error }), isError: true };
						}
					}
					return undefined;
				}
			},
			askPermission: async r => { asked.push(r); return { answer: o.answer }; },
			persistGrant: r => { grants.push(r); if (r.kind === 'folder') { context = { ...context, allowedFolders: [...context.allowedFolders, r.missing] }; } },
			resolveTicketFolder: async ref => `/ws/${ref.split('/').pop()}`
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentTools: ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read'], agentScope: 'workspace', ...o.config }),
			cardLabel: 'Agent', cardKey: `workflow:run#n#agent-${Math.random()}`, workspace: { folder: '/ws', code: 'SYN' },
			...(o.ticket ? { ticket: { id: 'SYN-0001', folder: '/ws/SYN-0001' } } : {}),
			goal: 'Do the task.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None
		});
		return { record, transport, asked, grants, invoked };
	}
	const call = (name: string, args: Record<string, unknown>) => ({ tools: [{ name, args }] });
	const lastToolResult = (t: FakeLlmTransport) => (t.requests[t.requests.length - 1].body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => m.content).pop()!;

	test('B4 card: creating a ticket in another workspace asks; Allow once runs the same call; Don\'t allow goes on', async () => {
		const create = call('anyagent_create_ticket', { workspace_id: 'OTHER', parent_ticket: '/', title: 'X' });
		const once = await card({ answer: 'once', replies: [create, { text: 'Created.' }] });
		assert.deepStrictEqual([once.record.stopReason, once.asked.map(r => r.kind), once.invoked.length, once.invoked[0]?.params.workspace_id], ['done', ['once'], 1, 'OTHER']);
		assert.strictEqual(JSON.parse(lastToolResult(once.transport)).success, true);
		const deny = await card({ answer: 'deny', replies: [create, { text: 'I could not create it: the user said no.' }] });
		assert.deepStrictEqual([deny.record.stopReason, deny.invoked.length, !!deny.record.goalNotReached], ['done', 0, false]);
		assert.strictEqual(JSON.parse(lastToolResult(deny.transport)).user_answer, 'not allowed');
	});

	test('B3 card: in a workflow node a card that names "this ticket and its children" still creates tickets without asking', async () => {
		const r = await card({ answer: 'deny', config: { agentScope: 'children' }, replies: [call('anyagent_create_ticket', { parent_ticket: '/', title: 'Spec' }), { text: 'Created SYN-0009.' }] });
		assert.deepStrictEqual([r.record.stopReason, r.asked.length, r.invoked.length], ['done', 0, 1]);
	});

	test('CI-204 card: a file outside the folders asks (add the file\'s folder); Allow once copies it; secret files are refused', async () => {
		const attach = call('anyagent_create_ticket', { parent_ticket: '/', title: 'CV', attachments: ['/elsewhere/cv.pdf'] });
		const once = await card({ answer: 'once', replies: [attach, { text: 'Done.' }] });
		assert.deepStrictEqual([once.record.stopReason, once.asked.map(r => [r.kind, r.missing, r.alwaysLabel]), once.invoked.length, once.grants.length], ['done', [['folder', '/elsewhere', 'Always allow looking at files in /elsewhere']], 1, 0]);
		const always = await card({ answer: 'always', replies: [attach, attach, { text: 'Done.' }] });
		assert.deepStrictEqual([always.asked.length, always.grants.map(g => g.missing), always.invoked.length], [1, ['/elsewhere'], 2], 'the folder is kept for the rest of the run');
		const deny = await card({ answer: 'deny', replies: [attach, { text: 'Not attached.' }] });
		assert.deepStrictEqual([deny.record.stopReason, deny.invoked.length], ['done', 0]);
		assert.strictEqual(JSON.parse(lastToolResult(deny.transport)).user_answer, 'not allowed');
		const secret = await card({ answer: 'once', replies: [call('anyagent_manage_attachments', { ticket_id: 'SYN-0002', action: 'add', source_path: '/ws/.env' }), { text: 'Refused.' }], config: { agentTools: ['tickets.read', 'tickets.change'] } });
		assert.deepStrictEqual([secret.asked.length, secret.invoked.length], [0, 0]);
		assert.match(JSON.parse(lastToolResult(secret.transport)).error, /holds secrets/);
		const inside = await card({ answer: 'deny', replies: [call('anyagent_create_ticket', { parent_ticket: '/', title: 'A', attachments: ['/ws/a.txt'] }), { text: 'ok' }] });
		assert.deepStrictEqual([inside.asked.length, inside.invoked.length], [0, 1], 'inside the folders: no request');
	});

	test('D3 card: a tool that needs the user\'s OK (locked canvas) asks; on Allow the same call runs again with the answer', async () => {
		const tool = (_id: string, p: Record<string, unknown>): IToolResult => {
			const a = takeToolApproval(p, 'unlock_canvas');
			const text = !a && canAskUser(p) ? JSON.stringify(toolApprovalNeededResult({ kind: 'unlock_canvas', action: 'Unlock the canvas of SYN-0005 and change it', why: 'Workflow SYN-0005 is locked.', needs: 'your OK to unlock the canvas', allowLabel: 'Unlock canvas' })) : a === 'deny' ? '{"success": false, "error": "Not run: the user did not allow unlocking", "user_answer": "not allowed"}' : '{"success": true, "done": ["add_node"]}';
			return { content: [{ kind: 'text', value: text }], ...(text.includes('"success": false') || text.includes('"success":false') ? { toolResultError: 'x' } : {}) };
		};
		const edit = call('anyagent_edit_workflow', { ticket_id: 'SYN-0005', operations: [{ op: 'add_node', title: 'A' }] });
		const ok = await card({ answer: 'once', invoke: tool, replies: [edit, { text: 'Built.' }], config: { agentTools: ['tickets.read', 'tickets.change'] } });
		assert.deepStrictEqual([ok.record.stopReason, ok.asked.map(r => r.onceLabel), ok.invoked.length], ['done', ['Unlock canvas'], 2]);
		assert.strictEqual(JSON.parse(lastToolResult(ok.transport)).success, true);
		const no = await card({ answer: 'deny', invoke: tool, replies: [edit, { text: 'Left it locked.' }], config: { agentTools: ['tickets.read', 'tickets.change'] } });
		assert.deepStrictEqual([no.record.stopReason, no.invoked.length], ['done', 2]);
		assert.strictEqual(JSON.parse(lastToolResult(no.transport)).user_answer, 'not allowed');
	});

	test('B5 card: running a ticket whose Shell script needs a person\'s Confirm shows the script; Confirm runs the step', async () => {
		const shell: IShellConfirmAsk = { shell: 'bash', script: 'echo built', cardLabel: 'Build', where: 'ticket \'SYN-0002\'' };
		const runTicket = async (_p: Record<string, unknown>, askShell?: (s: IShellConfirmAsk) => Promise<IPermissionAnswer>): Promise<IToolResult> => {
			const a = askShell ? await askShell(shell) : { answer: 'deny' as const };
			const text = a.answer === 'once' ? '{"success": true, "status": "success", "output": "built"}' : '{"success": false, "error": "Not run: the user did not confirm the Shell script"}';
			return { content: [{ kind: 'text', value: text }] };
		};
		const run = call('anyagent_run_ticket', { ticket_id: 'SYN-0002' });
		const ok = await card({ answer: 'once', runTicket, replies: [run, { text: 'Ran it.' }] });
		assert.deepStrictEqual([ok.record.stopReason, ok.asked.map(r => [r.kind, r.args])], ['done', [['confirm', 'echo built']]]);
		assert.strictEqual(JSON.parse(lastToolResult(ok.transport)).success, true);
		const no = await card({ answer: 'deny', runTicket, replies: [run, { text: 'The script was not confirmed.' }] });
		assert.strictEqual(no.record.stopReason, 'done');
		assert.match(JSON.parse(lastToolResult(no.transport)).error, /did not confirm/);
	});

	test('CI-204: the allowed folders are read anew for every check (a folder added meanwhile counts)', async () => {
		let folders = ['/ws'];
		const asked: IPermissionRequest[] = [];
		const result = await runAskingPermission({
			tool: 'anyagent_create_ticket', args: { attachments: ['/elsewhere/cv.pdf'] },
			context: () => ({ allowedFolders: folders, permissions: [], who: 'Agent Central', whereToAdd: 'x' }) as ICodingToolContext,
			run: async ctx => {
				const g = await resolveAllowedPath(posix, ctx, '/elsewhere/cv.pdf', async x => files.has(x) ? x : undefined) as IPathRefusal;
				return typeof g.error === 'string' && g.refusal ? { text: refusalResultFor(ctx, g.refusal), isError: true } : { text: '{"success": true}', isError: false };
			},
			parse: parseAccessRefusal,
			request: async refusal => buildPermissionRequest({ id: 'a', key: 'k', asker: 'central', who: 'Agent Central', refusal, tool: 'anyagent_create_ticket', args: {} }),
			ask: async r => { asked.push(r); folders = ['/ws', '/elsewhere']; return { answer: 'deny' }; },
			persist: async () => { }
		});
		assert.strictEqual(asked.length, 1);
		assert.strictEqual(JSON.parse(result.text).user_answer, 'not allowed');
		// the user added the folder in Settings: the next call passes without a request
		const again = await runAskingPermission({
			tool: 'anyagent_create_ticket', args: {},
			context: () => ({ allowedFolders: folders, permissions: [], who: 'Agent Central', whereToAdd: 'x' }) as ICodingToolContext,
			run: async ctx => ((await resolveAllowedPath(posix, ctx, '/elsewhere/cv.pdf', async x => files.has(x) ? x : undefined)) as IPathRefusal).error ? { text: '{"success": false}', isError: true } : { text: '{"success": true}', isError: false },
			parse: parseAccessRefusal, request: async () => undefined, ask: async () => ({ answer: 'deny' }), persist: async () => { }
		});
		assert.strictEqual(again.isError, false);
	});
});
