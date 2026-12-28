/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';
import { IIntentStepEntry, IIntentTimeline } from '../../common/intentPlan.js';
import { webStepsOf } from '../../common/webSteps.js';

suite('UI-208: the steps for AnyAgent Web', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const step = (n: number, over: Partial<IIntentStepEntry> = {}): IIntentStepEntry => ({ k: 'step', item: n % 2 + 1, tool: 'read_file', step: n, no: n, act: `Read file ${n}`, state: 'ok', why: `because ${n}`, expect: 'the text', got: `${n} lines`, ...over });
	const timeline = (count: number, over: (n: number) => Partial<IIntentStepEntry> = () => ({})): IIntentTimeline => ({ v: 1, order: [1, 2], items: [{ n: 1, title: 'Read', doneWhen: '', state: 'active' }, { n: 2, title: 'Write', doneWhen: '', state: 'open' }], entries: Array.from({ length: count }, (_, i) => step(i + 1, over(i + 1))) });
	const same = (t: string) => t;

	test('rows come in number order, in parts; a later question gives only the new ones and the earlier ones with a mark', () => {
		const t = timeline(1100, n => n === 3 ? { state: 'failed', wrong: { fixedIn: 700 } } as Partial<IIntentStepEntry> : {});
		const first = webStepsOf(t, () => 'call', true, {}, same);
		assert.deepStrictEqual([first.total, first.running, first.rows?.length, first.rows?.[0].no, first.next], [1100, true, 500, 1, 500]);
		const last = webStepsOf(t, () => 'call', true, { from: 1098 }, same);
		assert.deepStrictEqual([last.rows?.map(r => [r.no, r.mark]), last.next], [[[3, 'fixed'], [1099, undefined], [1100, undefined]], undefined]);
	});

	test('one step is given whole; Copy gives every step whole, in parts that each fit one answer; secrets are masked', () => {
		const long = 'x'.repeat(400_000);
		const t = timeline(7);
		const text = (i: number) => `call ${i + 1} SECRET ${long}`;
		const safe = (s: string) => s.split('SECRET').join('***');
		const one = webStepsOf(t, text, false, { step: 4 }, safe);
		assert.strictEqual(one.text, `call 4 *** ${long}`);
		assert.ok(one.lines?.some(l => l.includes('because 4')));
		const parts: string[] = [];
		let from: number | undefined = 0;
		while (from !== undefined) {
			const part = webStepsOf(t, text, false, { full: true, from }, safe);
			assert.ok((part.text?.length ?? 0) < 2_000_000);
			parts.push(part.text ?? '');
			from = part.next;
		}
		const all = parts.join('\n\n');
		assert.ok(parts.length > 1 && !all.includes('SECRET'));
		assert.deepStrictEqual([...all.matchAll(/--- Step (\d+) /g)].map(m => Number(m[1])), [1, 2, 3, 4, 5, 6, 7]);
		assert.strictEqual(all.split(long).length, 8);
	});

	test('nothing to show is no error; agent.steps needs a chat answer or a card', () => {
		assert.deepStrictEqual(webStepsOf(undefined, () => undefined, false, {}, same), { total: 0, running: false });
		assert.deepStrictEqual(planAnyAgentWebRequest('agent.steps', { session_id: 's', message_id: 'm', from: 3 }), { kind: 'agentSteps', of: { sessionId: 's', messageId: 'm' }, request: { from: 3 } });
		assert.deepStrictEqual(planAnyAgentWebRequest('agent.steps', { workspace_id: 'W', ticket_id: 'T', card_id: 'c', step: 2 }), { kind: 'agentSteps', of: { workspaceId: 'W', ticketId: 'T', cardId: 'c' }, request: { step: 2 } });
		assert.strictEqual(planAnyAgentWebRequest('agent.steps', { session_id: 's' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('agent.steps', { session_id: 's', message_id: 'm', from: -1 }).kind, 'error');
	});
});
