/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { clearJudgeMemory, IAiJudgeStore } from '../../common/aiJudgeCache.js';
import { parseTableCopyVerdict, TABLE_COPY_SYSTEM_PROMPT, tableCopyNote, tableCopyRequest } from '../../common/tableCopyCheck.js';
import { judgeTableCopy } from '../../browser/tableCopyRunner.js';
import { FakeLlmTransport, IRecordedRequest } from './fakeLlmTransport.js';

/*
 * CI-196 (ANYAG-0856): an AI Prompt card that only asks for a referenced table's rows as JSON gets them copied with no
 * model call; whether it asks only that is judged by meaning (one short call on a model not stronger than the card's),
 * cached by the prompt text in memory and in the account storage.
 */
suite('CI-196 AI Prompt table copy, judged by meaning', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cred: IAgentCredential = { id: 'c1', name: 'Aliyun', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['qwen3.8-max', 'qwen3.7-plus', 'qwen3.7-flash'] };
	const credentials = { getCredentials: async () => [cred], getDefaultModel: () => undefined, getApiKey: async () => 'k' } as unknown as IAgentCredentialService;
	const systemOf = (r: IRecordedRequest) => String((r.body.messages as { content: string }[])[0].content);
	const memoryStore = (): IAiJudgeStore & { all: Record<string, string> } => {
		const s = { all: {} as Record<string, string>, read: () => s.all, write: (a: Record<string, string>) => { s.all = a; } };
		return s;
	};

	test('verdict parsing, the request (table name and columns, no row data), the note', () => {
		assert.deepStrictEqual(parseTableCopyVerdict('{"copy": true, "reason": "only the rows"}'), { copy: true, reason: 'only the rows' });
		assert.deepStrictEqual(parseTableCopyVerdict('```json\n{"copy": false}\n```'), { copy: false, reason: '' });
		assert.strictEqual(parseTableCopyVerdict('{"copy": "yes"}'), '"copy" is not true or false');
		assert.match(parseTableCopyVerdict('sure') as string, /not valid JSON/);
		assert.strictEqual(tableCopyRequest('Turn {Orders} into a JSON array.', 'Orders', ['id', 'total']), '=== TABLE ===\nOrders (columns: id, total)\n\n=== PROMPT ===\nTurn {Orders} into a JSON array.\n\nDoes the prompt ask only for the rows unchanged as a JSON array? JSON only.');
		assert.match(TABLE_COPY_SYSTEM_PROMPT, /Judge by meaning, not by words/);
		assert.strictEqual(tableCopyNote('Orders', 120, 'qwen3.7-flash', 'It asks only for the rows.'), 'Rows copied exactly from Orders (120 rows, no model call): the prompt only asks for the rows as JSON. Checked by qwen3.7-flash: It asks only for the rows.');
	});

	test('judged on the cheaper model; cached by the prompt text (memory and the saved store); a failed check is no verdict', async () => {
		clearJudgeMemory();
		const store = memoryStore();
		const transport = new FakeLlmTransport(r => {
			assert.strictEqual(systemOf(r), TABLE_COPY_SYSTEM_PROMPT);
			const user = JSON.stringify(r.body.messages);
			return { text: user.includes('summarize') ? '{"copy": false, "reason": "It asks for a summary."}' : '{"copy": true, "reason": "Only the rows as JSON."}' };
		});
		const deps = { credentials, transport, store };
		const card = { prompt: 'Output every row of {Orders} as a JSON array.', table: 'Orders', columns: ['id'], credentialId: 'c1', providerId: 'custom-openai', modelId: 'qwen3.7-plus' };
		const a = await judgeTableCopy(deps, card);
		assert.deepStrictEqual(a, { copy: true, reason: 'Only the rows as JSON.', model: 'qwen3.7-flash', cached: false });
		assert.strictEqual(String(transport.requests[0].body.model), 'qwen3.7-flash', 'never the card model or a bigger one');
		assert.strictEqual((await judgeTableCopy(deps, card))?.cached, true);
		assert.strictEqual(transport.requests.length, 1, 'the same text is not asked again');
		assert.strictEqual(Object.keys(store.all).length, 1, 'the verdict is saved');
		clearJudgeMemory();
		assert.strictEqual((await judgeTableCopy(deps, card))?.cached, true, 'read back from the saved store after a restart');
		assert.strictEqual(transport.requests.length, 1);
		const no = await judgeTableCopy(deps, { ...card, prompt: 'Read {Orders} and summarize the totals per customer as JSON.' });
		assert.strictEqual(no?.copy, false);
		// a failed call: no verdict (the card then asks its model as usual)
		const failing = await judgeTableCopy({ credentials, transport: new FakeLlmTransport([{ status: 500, error: 'down' }]) }, { ...card, prompt: 'other' });
		assert.strictEqual(failing, undefined);
		clearJudgeMemory();
	});
});
