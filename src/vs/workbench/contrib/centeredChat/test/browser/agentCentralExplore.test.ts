/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentRouting } from '../../../aiAgent/browser/agentModelRouting.js';
import { READ_FILE_TOOL } from '../../../aiAgent/common/codingTools.js';
import { EXPLORE_TOOL } from '../../../aiAgent/common/exploreTool.js';
import { PROTECTED_NOT_RECORDED } from '../../../aiAgent/common/protectedRecord.js';
import { FakeLlmTransport } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { createCentralExplore } from '../../browser/agentCentralExplore.js';
import { AgentCentralAnswerText } from '../../common/agentCentralAnswerText.js';
import { PROTECTED_TEXT_LINE, webWithoutProtected } from '../../common/agentCentralWebChat.js';

suite('AI-07 the explore helper of an answer of Agent Central', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });

	async function explore(path: string) {
		const shown = new AgentCentralAnswerText(() => { });
		const judged: string[] = [];
		const provider = { providerId: 'custom-openai', model: 'fast', apiKey: 'k', baseUrl: 'http://127.0.0.1:9/v1' };
		const helper = createCentralExplore({
			transport: new FakeLlmTransport([{ tools: [{ name: READ_FILE_TOOL, args: { path } }] }, { text: `Found: ${path} says hunter22` }]),
			routing: { active: true, providerFor: () => provider } as unknown as IAgentRouting,
			tools: [READ_FILE_TOOL, EXPLORE_TOOL].map(tool), allowedFolders: ['/p'], block: () => shown.place(),
			runRead: async (_tool, args) => ({ content: [{ kind: 'text', value: `${args.path}: hunter22` }] }),
			judge: async call => { judged.push(call.result ?? ''); return !!call.result?.includes('secret'); },
			repeats: text => text.includes('copy.txt')
		});
		const outcome = await helper.invoke({ id: '1', name: EXPLORE_TOOL, args: { question: 'What is the password?' } }, CancellationToken.None);
		return { outcome, judged, text: shown.text, web: webWithoutProtected(shown.text) };
	}

	test('what it read from a protected location makes its whole answer protected; other answers are sent as they are', async () => {
		const plain = await explore('/p/a.txt');
		assert.deepStrictEqual([plain.judged, plain.outcome.protected, plain.web === plain.text, plain.text.includes('hunter22')], [['/p/a.txt: hunter22'], undefined, true, true], plain.text);
		const secret = await explore('/p/secret.txt');
		// (a copy of it in an ordinary file: the call is not protected, and its text stays here all the same)
		const copy = await explore('/p/copy.txt');
		assert.deepStrictEqual([copy.outcome.protected, copy.text.includes(PROTECTED_TEXT_LINE), copy.web.includes('hunter22')], [undefined, true, false], copy.web);
		assert.deepStrictEqual([secret.outcome.protected, secret.outcome.text.includes('hunter22'), secret.web.includes('hunter22'), secret.web.includes('secret.txt'), secret.web.includes(PROTECTED_NOT_RECORDED)], [true, true, false, false, true], secret.web);
	});
});
