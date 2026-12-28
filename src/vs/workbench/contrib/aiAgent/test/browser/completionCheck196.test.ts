/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { failedCallsOfTrace, formatAiAgentStep } from '../../common/aiAgentOutput.js';
import { COMPLETION_CHECK, COMPLETION_CHECK_SYSTEM_PROMPT, completionCheckRequest, completionContinueMessage, falseClaimSentence, parseCompletionVerdict, runActivityList } from '../../common/completionCheck.js';
import { helperNotCheaperReason, IModelPickContext, modelSizeRank, pickModelForTask, routingNoOpReason } from '../../common/modelRouting.js';
import { clearPermissionHintCache, parsePermissionHint, PERMISSION_HINT_SYSTEM_PROMPT } from '../../common/permissionHint.js';
import { jsonResubmitMessage, runAiAgentCard, SUBMIT_FINAL_ANSWER_TOOL } from '../../browser/aiAgentCardRunner.js';
import { checkPermissionHint, untickedPermissions } from '../../browser/permissionHintRunner.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';
import { DEMOW_0116_GOAL, DEMOW_0116_RULES, DEMOW_0116_TOOLS } from './fixtures/demow0116Goal.js';

/*
 * CI-196 (ANYAG-0856): the final answer is judged BY MEANING (one short call: goal + rules, answer, what the run did);
 * not done: the agent goes on (at most 2 times, then a notice); a failing check is skipped; a JSON card that ends with
 * text is sent back to submit; the picked model is the ceiling (helpers only cheaper / smaller); the permission hint is
 * judged by meaning and cached.
 */
suite('CI-196 completion check, JSON resubmit, model ceiling, permission hint', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ALIYUN = ['qwen3.8-max', 'qwen3.7-flash', 'qwen3.7-plus', 'qwen-turbo'];
	const DOC = '/proj/docs/design_reader_component.md';
	const cred: IAgentCredential = { id: 'c1', name: 'Aliyun', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ALIYUN };
	const systemOf = (r: IRecordedRequest) => String((r.body.messages as { content: string }[])[0].content);
	const isCheck = (r: IRecordedRequest) => systemOf(r) === COMPLETION_CHECK_SYSTEM_PROMPT;
	const verdict = (done: boolean, missing = '', reason = 'ok'): ScriptedReply => ({ text: JSON.stringify({ done, missing, reason }), usage: { input: 300, output: 20 } });

	/** The agent's replies and the check's replies are scripted apart (the check is recognised by its system prompt). */
	function scripted(agent: ScriptedReply[], checks: ScriptedReply[]) {
		let a = 0;
		let c = 0;
		return (r: IRecordedRequest): ScriptedReply => isCheck(r) ? (checks[c++] ?? verdict(true)) : (agent[a++] ?? { text: 'Done.' });
	}

	async function run(replies: (r: IRecordedRequest, i: number) => ScriptedReply, config: IAiAgentConfig = {}, opts: { check?: boolean; goal?: string; rules?: string; priceOf?: (m: string) => number | undefined; invoke?: () => IToolResult } = {}) {
		const transport = new FakeLlmTransport(replies);
		const written: string[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'qwen3.8-max', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport,
			checkCompletion: opts.check ?? true,
			...(opts.priceOf ? { priceOf: opts.priceOf } : {}),
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {} } } }),
				invokeTool: async (): Promise<IToolResult> => opts.invoke?.() ?? ({ content: [{ kind: 'text', value: '{"success": true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: ['files.read', 'files.create', 'files.change'], who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId: string, args: Record<string, unknown>) => {
					if (toolId === 'anyagent_write_file') {
						written.push(String(args.path));
						return { text: JSON.stringify({ success: true, path: args.path }), isError: false, file: { path: String(args.path), after: String(args.content) } };
					}
					return { text: '{"success": true, "items": []}', isError: false };
				}
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools: [...DEMOW_0116_TOOLS], agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'qwen3.8-max', ...config }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/DEMOW-0116#agent-${Math.random()}`,
			ticket: { id: 'DEMOW-0116', title: 'Reader', path: '/DEMOW-0116', folder: '/ws/DEMOW-0116' },
			workspace: { folder: '/ws', code: 'DEMOW' },
			goal: opts.goal ?? DEMOW_0116_GOAL,
			instructions: opts.rules ?? DEMOW_0116_RULES,
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None
		});
		return { record, transport, written, checks: transport.requests.filter(isCheck) };
	}

	test('verdict parsing: strict JSON {done, missing, reason}; a fence is fine; anything else is an error text', () => {
		assert.deepStrictEqual(parseCompletionVerdict('{"done": true, "missing": "", "reason": "Phase 1 is written."}'), { done: true, missing: '', reason: 'Phase 1 is written.' });
		assert.deepStrictEqual(parseCompletionVerdict('```json\n{"done": false, "missing": "notes.md not written"}\n```'), { done: false, missing: 'notes.md not written', reason: '' });
		assert.match(parseCompletionVerdict('Yes, it is done.') as string, /not valid JSON/);
		assert.strictEqual(parseCompletionVerdict('{"done": "yes"}'), '"done" is not true or false');
		assert.strictEqual(parseCompletionVerdict('[1]'), 'the reply is not a JSON object');
		// the request: goal, rules, what the run did, the answer
		const req = completionCheckRequest({ goal: 'G', rules: 'R', answer: 'A', did: runActivityList([{ kind: 'file_created', id: '/p/a.md', title: 'a.md', open: 'file', target: '/p/a.md', tool: 'anyagent_write_file' }, { kind: 'command', id: 'command-1', title: 'npm test', open: 'command', target: '/p', tool: 'anyagent_run_command', exitCode: 1 }], ['anyagent_write_file', 'anyagent_run_command']) });
		assert.strictEqual(req, '=== GOAL ===\nG\n\n=== RULES ===\nR\n\n=== WHAT THE RUN DID ===\n1. Created file a.md\n2. Ran command: npm test (exit code 1)\n3. Tools called: anyagent_write_file, anyagent_run_command\n\n=== FINAL ANSWER ===\nA\n\nIs the task done now? JSON only.');
		// UI-186 added the untrue-claim line (false_claim)
		assert.ok(COMPLETION_CHECK_SYSTEM_PROMPT.length < 1100, 'the check prompt stays short');
		assert.match(COMPLETION_CHECK_SYSTEM_PROMPT, /Judge by meaning, not by words/);
	});

	test('UI-186: a failed change call is in "what the run did"; an answer claiming it gets the check\'s false_claim as a notice and is sent back to correct it', async () => {
		const failing = (): IToolResult => ({ content: [{ kind: 'text', value: '{"success": false, "error": "a card titled AI Agent 2 already exists"}' }], toolResultError: 'a card titled AI Agent 2 already exists' });
		const claim = 'The second AI Agent card was added to DEMOW-0116';
		const { record, checks } = await run(scripted([
			{ tools: [{ name: 'anyagent_edit_components', args: { ticket_id: 'DEMOW-0116', operations: [] } }], usage: { input: 1000, output: 50 } },
			{ text: 'The second AI Agent card was added to DEMOW-0116 with all its settings.', usage: { input: 1200, output: 30 } },
			{ text: 'Correction: adding the card failed (a card with that title already exists); nothing was changed.', usage: { input: 1200, output: 30 } }
		], [
			{ text: JSON.stringify({ done: true, missing: '', reason: 'card added', false_claim: claim }), usage: { input: 300, output: 20 } },
			verdict(true, '', 'the answer says plainly that nothing changed')
		]), {}, { invoke: failing, goal: 'Summarize what I did lately.', rules: '' });
		assert.strictEqual(checks.length, 2);
		const sent = String((checks[0].body.messages as { content: string }[])[1].content);
		assert.match(sent, /FAILED \(nothing changed\): anyagent_edit_components: /);
		const warning = falseClaimSentence(claim);
		assert.strictEqual(warning, 'The answer says "The second AI Agent card was added to DEMOW-0116", but no change for it succeeded in this run, so it was not done.');
		assert.ok(record.notices.includes(warning), JSON.stringify(record.notices));
		assert.strictEqual(record.output, 'Correction: adding the card failed (a card with that title already exists); nothing was changed.');
	});

	test('UI-186: false_claim is parsed and never counts as done; the chat retry message does not redo the change', () => {
		assert.deepStrictEqual(parseCompletionVerdict('{"done": true, "missing": "", "reason": "r", "false_claim": "The card was added"}'), { done: false, missing: '', reason: 'r', falseClaim: 'The card was added' });
		assert.deepStrictEqual(parseCompletionVerdict('{"done": true, "missing": "", "reason": "r", "false_claim": ""}'), { done: true, missing: '', reason: 'r' });
		assert.match(COMPLETION_CHECK_SYSTEM_PROMPT, /"false_claim"/);
		assert.match(COMPLETION_CHECK_SYSTEM_PROMPT, /does not show that change succeeding, copy that sentence of the answer word for word into "false_claim"/);
		const m = completionContinueMessage({ done: false, missing: '', reason: '', falseClaim: 'The card was added' }, true);
		assert.match(m, /^Your answer says "The card was added", but what this answer really did shows that change did not succeed\. Correct your final answer: say plainly what was done and what was not\. Do not try the change again unless the user's latest message asks for it\.$/);
		assert.deepStrictEqual(failedCallsOfTrace([
			{ step: 1, kind: 'tool', tool: 'anyagent_edit_components', text: '{"success": false, "error": "exists"}', isError: true },
			{ step: 1, kind: 'tool', tool: 'anyagent_get_ticket_data', text: '{}' },
			{ step: 2, kind: 'blocked', tool: 'anyagent_delete_ticket', text: 'Not run: not allowed' },
			{ step: 2, kind: 'tool', tool: 'anyagent_read_file', isError: true, text: 'x', sub: { tool: 'anyagent_explore', model: 'm', step: 1 } }
		]), ['anyagent_edit_components: {"success": false, "error": "exists"}', 'anyagent_delete_ticket: Not run: not allowed']);
		assert.match(runActivityList([], ['anyagent_edit_components'], ['anyagent_edit_components: exists']), /^1\. Tools called: anyagent_edit_components\n2\. FAILED \(nothing changed\): anyagent_edit_components: exists$/);
	});

	test('DEMOW-0116 phase 1 written + answered: the check (on the cheaper model) says done: Succeeded, the check is a step and in the usage', async () => {
		const { record, checks, written } = await run(scripted([
			{ tools: [{ name: 'anyagent_write_file', args: { path: DOC, content: '# Reader\n' } }], usage: { input: 1000, output: 50 } },
			{ text: 'Phase 1 done: the design is in docs/design_reader_component.md. Waiting for your confirmation.', usage: { input: 1200, output: 30 } }
		], [verdict(true, '', 'Phase 1 design written; phase 2 waits for confirmation.')]));
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.deepStrictEqual(written, [DOC]);
		assert.strictEqual(checks.length, 1);
		assert.strictEqual(String(checks[0].body.model), 'qwen3.7-flash', 'the check runs on the cheaper model of the key');
		const sent = String((checks[0].body.messages as { content: string }[])[1].content);
		assert.match(sent, /=== WHAT THE RUN DID ===\n1\. Created file docs\/design_reader_component\.md/);
		assert.match(sent, /=== FINAL ANSWER ===\nPhase 1 done/);
		const step = record.trace.find(t => t.sub?.tool === COMPLETION_CHECK)!;
		assert.deepStrictEqual(step.sub, { tool: COMPLETION_CHECK, model: 'qwen3.7-flash', step: 1 });
		assert.match(step.text!, /^Done\. Phase 1 design written/);
		assert.match(formatAiAgentStep(step), /^Step 2 · Completion check 1 \(qwen3\.7-flash\)[^\n]*\nSent to the check:\n=== GOAL ===/);
		assert.deepStrictEqual(record.usage.byModel?.['qwen3.7-flash'], { input: 300, output: 20 });
		assert.strictEqual(record.notices.length, 0);
	});

	test('not done: the agent is told what is missing, goes on and finishes; at most 2 times back to work, then a notice', async () => {
		const fixed = await run(scripted([
			{ text: 'Phase 1 done.' },
			{ tools: [{ name: 'anyagent_write_file', args: { path: '/proj/notes.md', content: 'notes' } }] },
			{ text: 'Phase 1 done, notes.md written.' }
		], [verdict(false, 'notes.md not written', 'The rules ask for notes.md.'), verdict(true)]), {}, { goal: 'Write notes.md with the plan, then stop.', rules: '' });
		assert.strictEqual(fixed.record.stopReason, 'done', fixed.record.error);
		assert.deepStrictEqual(fixed.written, ['/proj/notes.md']);
		assert.strictEqual(fixed.checks.length, 2);
		const told = JSON.stringify(fixed.transport.requests.filter(r => !isCheck(r))[1].body.messages);
		assert.match(told, /Not done yet\. A check of your answer against the goal found this missing: notes\.md not written \(The rules ask for notes\.md\.\)/);
		assert.strictEqual(fixed.record.output, 'Phase 1 done, notes.md written.');
		// the answer that was sent back stays in the steps
		assert.ok(fixed.record.trace.some(t => t.kind === 'text' && !t.sub && t.text === 'Phase 1 done.'));
		// never done in the check's eyes: 3 checks, 2 times back to work, then the answer is accepted with a notice
		const stubborn = await run(scripted([{ text: 'A' }, { text: 'B' }, { text: 'C' }, { text: 'D' }], [verdict(false, 'tests not run'), verdict(false, 'tests not run'), verdict(false, 'tests still not run')]), {}, { goal: 'Run the tests.', rules: '' });
		assert.strictEqual(stubborn.record.stopReason, 'done', stubborn.record.error);
		assert.strictEqual(stubborn.checks.length, 3);
		assert.strictEqual(stubborn.record.output, 'C');
		assert.deepStrictEqual(stubborn.record.notices, ['The check thinks this may be missing: tests still not run']);
		assert.strictEqual(stubborn.record.error, undefined, 'a notice, not a failure');
		// no step left for more work: accepted with the notice at once
		const limited = await run(scripted([{ text: 'A' }], [verdict(false, 'x missing')]), { agentMaxSteps: 1 }, { goal: 'Do x.', rules: '' });
		assert.strictEqual(limited.record.stopReason, 'done');
		assert.deepStrictEqual(limited.record.notices, ['The check thinks this may be missing: x missing']);
	});

	test('a check that fails (HTTP error, not JSON) is skipped with a notice; the run never fails because of it', async () => {
		for (const bad of [{ status: 500, error: 'server down' } as ScriptedReply, { text: 'I think it is done.' } as ScriptedReply]) {
			const { record } = await run(scripted([{ text: 'Answer.' }], [bad]), {}, { goal: 'Answer.', rules: '' });
			assert.strictEqual(record.stopReason, 'done', record.error);
			assert.strictEqual(record.output, 'Answer.');
			assert.strictEqual(record.notices.length, 1);
			assert.match(record.notices[0], /^The completion check was skipped \(it did not work this time\)\.\n\nOriginal error: /);
			assert.ok(record.trace.some(t => t.sub?.tool === COMPLETION_CHECK && t.isError));
		}
		// off (unit tests of other features, or a host without it): no check call at all
		const off = await run(scripted([{ text: 'Answer.' }], []), {}, { check: false, goal: 'Answer.', rules: '' });
		assert.strictEqual(off.checks.length, 0);
	});

	test('JSON card that ends with text: sent back to submit (schema in the message), then a valid answer', async () => {
		const schema = '{"type":"object","properties":{"open":{"type":"number"}},"required":["open"]}';
		const { record, transport, checks } = await run(scripted([
			{ text: 'There are 3 open tickets.' },
			{ tools: [{ name: SUBMIT_FINAL_ANSWER_TOOL, args: { answer: { open: 3 } } }] }
		], [verdict(true)]), { agentAnswerFormat: 'json', agentAnswerSchema: schema }, { goal: 'Count the open tickets.', rules: '' });
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.deepStrictEqual(record.output, { open: 3 });
		const told = JSON.stringify(transport.requests.filter(r => !isCheck(r))[1].body.messages);
		assert.ok(told.includes('Your answer was not accepted: The answer is not valid JSON') && told.includes('. Give the final answer by calling submit_final_answer with') && told.includes('matching this JSON Schema'), told.slice(-500));
		assert.match(jsonResubmitMessage('x', schema), /calling submit_final_answer with \{"answer": <your JSON answer>\} matching this JSON Schema:\n\{"type":"object"/);
		assert.strictEqual(checks.length, 1, 'the submitted answer is checked too');
		// a submitted answer the check finds incomplete: back to work, then submitted again
		const again = await run(scripted([
			{ tools: [{ name: SUBMIT_FINAL_ANSWER_TOOL, args: { answer: { open: 0 } } }] },
			{ tools: [{ name: 'anyagent_read_file', args: { path: '/proj/x' } }] },
			{ tools: [{ name: SUBMIT_FINAL_ANSWER_TOOL, args: { answer: { open: 3 } } }] }
		], [verdict(false, 'the tickets were not read'), verdict(true)]), { agentAnswerFormat: 'json', agentAnswerSchema: schema }, { goal: 'Count the open tickets.', rules: '' });
		assert.strictEqual(again.record.stopReason, 'done', again.record.error);
		assert.deepStrictEqual(again.record.output, { open: 3 });
		const submitIdx = again.record.trace.findIndex(t => t.tool === SUBMIT_FINAL_ANSWER_TOOL);
		assert.match(again.record.trace[submitIdx].text!, /The answer's format is right, but the work is not done\. Not done yet/);
		assert.strictEqual(again.record.trace[submitIdx + 1].sub?.tool, COMPLETION_CHECK, 'the check follows its submit call');
		// only a hard limit stops it: then the plain sentence says what was wrong
		const never = await run(() => ({ text: 'just prose' }), { agentAnswerFormat: 'json', agentAnswerSchema: schema, agentMaxSteps: 3 }, { goal: 'Count.', rules: '' });
		assert.strictEqual(never.record.stopReason, 'max_steps');
		assert.match(never.record.error!, /the answer is still not valid \(The answer is not valid JSON/);
	});

	test('the picked model is the ceiling: helpers only cheaper (prices) or smaller (names), never stronger', () => {
		const ctx = (selectedModel: string, fast: string | undefined, priceOf?: (m: string) => number | undefined): IModelPickContext => ({ auto: true, selectedModel, tiers: { fast, strong: 'qwen3.8-max' }, models: ALIYUN, ...(priceOf ? { priceOf } : {}) });
		// picked plus: helper flash; the main work stays plus
		assert.strictEqual(pickModelForTask('agent.check', ctx('qwen3.7-plus', 'qwen3.7-flash')).model, 'qwen3.7-flash');
		assert.strictEqual(pickModelForTask('agent.main', ctx('qwen3.7-plus', 'qwen3.7-flash')).model, 'qwen3.7-plus');
		// picked flash: nothing smaller, so no routing
		assert.match(routingNoOpReason(ctx('qwen-flash', 'qwen3.7-flash'))!, /already the smallest kind/);
		assert.strictEqual(pickModelForTask('agent.explore', ctx('qwen-flash', 'qwen3.7-flash')).model, 'qwen-flash');
		// a Fast model set to a bigger one is never used under a smaller picked model
		assert.strictEqual(pickModelForTask('agent.check', ctx('qwen3.7-plus', 'qwen3.8-max')).model, 'qwen3.7-plus');
		// prices known: they decide (cheaper input price only)
		const prices: Record<string, number> = { 'qwen3.7-plus': 0.4, 'qwen3.7-flash': 0.05, 'qwen-turbo': 0.6 };
		assert.strictEqual(pickModelForTask('agent.notes', ctx('qwen3.7-plus', 'qwen3.7-flash', m => prices[m])).model, 'qwen3.7-flash');
		assert.strictEqual(pickModelForTask('agent.notes', ctx('qwen3.7-plus', 'qwen-turbo', m => prices[m])).model, 'qwen3.7-plus', 'a "small" name that costs more is not used');
		assert.match(helperNotCheaperReason('qwen-turbo', 'qwen3.7-plus', m => prices[m])!, /not cheaper than the selected model \(qwen3\.7-plus\) by the estimated prices/);
		// one price unknown: the names decide
		assert.strictEqual(helperNotCheaperReason('qwen3.7-flash', 'qwen3.7-plus', m => m === 'qwen3.7-plus' ? 0.4 : undefined), undefined);
		assert.deepStrictEqual(['qwen3.7-flash', 'gpt-5', 'qwen3.7-plus', 'gemini-3-pro', 'qwen3.8-max'].map(modelSizeRank), [1, 3, 3, 4, 5]);
	});

	test('permission hint: judged by meaning on the cheaper model, only unticked permissions count, cached by the text', async () => {
		clearPermissionHintCache();
		const unticked = untickedPermissions(['tickets.read', 'files.read']);
		assert.ok(unticked.includes('tickets.create') && !unticked.includes('tickets.read'));
		assert.deepStrictEqual(parsePermissionHint('{"needs": [{"permission": "tickets.create", "because": "create the ticket"}, {"permission": "tickets.read"}, {"permission": "nope"}], "reason": "r"}', unticked), { needs: [{ permission: 'tickets.create', because: 'create the ticket' }], reason: 'r' });
		assert.match(parsePermissionHint('maybe', unticked) as string, /not valid JSON/);
		const transport = new FakeLlmTransport(r => {
			assert.strictEqual(systemOf(r), PERMISSION_HINT_SYSTEM_PROMPT);
			return { text: '{"needs": [], "reason": "The goal only describes a Make ticket menu item; phase 1 writes a design doc."}' };
		});
		const deps = { credentials: { getCredentials: async () => [cred], getDefaultModel: () => undefined, getApiKey: async () => 'k' } as unknown as IAgentCredentialService, transport };
		const card = { goal: DEMOW_0116_GOAL, rules: DEMOW_0116_RULES, tools: ['tickets.read', 'files.read', 'files.create'], credentialId: 'c1', providerId: 'custom-openai', modelId: 'qwen3.7-plus', auto: true };
		const h1 = await checkPermissionHint(deps, card);
		assert.deepStrictEqual(h1, { needs: [], reason: 'The goal only describes a Make ticket menu item; phase 1 writes a design doc.', model: 'qwen3.7-flash' });
		assert.strictEqual(String(transport.requests[0].body.model), 'qwen3.7-flash');
		await checkPermissionHint(deps, card);
		assert.strictEqual(transport.requests.length, 1, 'the same text is not asked again');
		await checkPermissionHint(deps, { ...card, goal: `${card.goal}\nAlso create a ticket for each bug.` });
		assert.strictEqual(transport.requests.length, 2, 'a changed goal is asked again');
		// a failing check gives no hint and never throws
		const failing = { ...deps, transport: new FakeLlmTransport([{ status: 500, error: 'down' }]) };
		assert.strictEqual(await checkPermissionHint(failing, { ...card, goal: 'other goal' }), undefined);
		// AI-37: the run it belongs to is stopped: nobody waits for it at the server
		const stop = new CancellationTokenSource();
		let ended = false;
		const silent = { ...deps, transport: { request: (_o: unknown, token: CancellationToken) => new Promise<never>((_, reject) => { const l = token.onCancellationRequested(() => { l.dispose(); ended = true; reject(new Error('Canceled')); }); }) } };
		const asked = checkPermissionHint(silent, { ...card, goal: 'one more goal' }, stop.token);
		await timeout(5);
		stop.cancel();
		assert.deepStrictEqual([await asked, ended], [undefined, true]);
		stop.dispose();
		clearPermissionHintCache();
	});
});
