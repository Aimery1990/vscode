/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentCentralStallGuard, isStalledAnswer, STALLED_ANSWER_NUDGE } from '../../common/agentCentralStallGuard.js';

suite('CI-173 stalled answers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a reply that only announces the next step, or is almost empty, is stalled', () => {
		// allow-any-unicode-next-line
		assert.ok(isStalledAnswer('我来为你设计一个完整的 V 模型开发流程的 Workflow。这个流程会在 CI173-Space 下创建一个 Workflow'));
		// allow-any-unicode-next-line
		assert.ok(isStalledAnswer('阶段\t文档\n客户\t客户需求清单\n\n现在继续创建剩余模板...'));
		// allow-any-unicode-next-line
		assert.ok(isStalledAnswer('我来'));
		assert.ok(isStalledAnswer(''));
		assert.ok(isStalledAnswer('The templates are ready.\nNow I will build the canvas with all nodes.'));
	});

	test('a finished answer or a question is not stalled', () => {
		// allow-any-unicode-next-line
		assert.ok(!isStalledAnswer('流程已经搭好：9 个步骤。\n\nWhat I added that you didn\'t mention\n1. 一个 Inputs 卡片'));
		// allow-any-unicode-next-line
		assert.ok(!isStalledAnswer('需要我现在运行这个工作流来演示吗？'));
		assert.ok(!isStalledAnswer('Should I also create the test templates?'));
		assert.ok(!isStalledAnswer('The workflow has 9 steps and runs end to end.'));
	});

	test('the guard sends a stalled reply back once per answer', () => {
		const g = new AgentCentralStallGuard();
		// allow-any-unicode-next-line
		assert.strictEqual(g.onAnswer('我来'), STALLED_ANSWER_NUDGE);
		assert.ok(g.wasNudged);
		// allow-any-unicode-next-line
		assert.strictEqual(g.onAnswer('我来'), undefined);
		assert.strictEqual(new AgentCentralStallGuard().onAnswer('All done: the flow has 5 steps.'), undefined);
	});
});
