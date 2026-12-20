/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IReferenceAnswer, IReferenceQuery } from '../../../../../platform/projectMap/common/projectReferences.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { createCentralReferenceCheck } from '../../common/agentCentralReferenceCheck.js';
import { progressRowCopyTexts } from '../../common/agentCentralWebChat.js';
import { withoutCheckLines } from '../../common/agentCentralCompletionCheck.js';

/*
 * CI-205 (ANYAG-0881): Agent Central runs the AI Agent card's reference check (CI-201) on its final answers: wrong paths
 * and names go back to the AI (at most twice), each check is a step row, and answers with no references into the folders
 * get no check at all.
 */

/** A tiny project map: these files and names exist in /p. */
const FILES = ['src/real/realThing.ts', 'src/real/other.ts'];
const NAMES = new Map([['realThing', 'src/real/realThing.ts:3'], ['loadOther', 'src/real/other.ts:7']]);

function fakeLookUp(calls: IReferenceQuery[]) {
	return async (q: IReferenceQuery): Promise<IReferenceAnswer[]> => {
		calls.push(q);
		return [{
			folder: '/p',
			paths: q.paths.map(q1 => ({ ...q1, ...answerOf(q1) })),
			names: q.names.map(n => NAMES.has(n) ? { name: n, state: 'found' as const, where: NAMES.get(n) } : { name: n, state: 'missing' as const, suggestion: 'realThing (src/real/realThing.ts:3)' })
		}];
	};
}

function answerOf(p: { path: string }) {
	if (p.path.startsWith('/') && !p.path.startsWith('/p/')) {
		return { state: 'unchecked' as const };
	}
	const hit = FILES.find(f => f === p.path || f.endsWith(`/${p.path}`) || `/p/${f}` === p.path);
	if (hit) {
		return { state: 'found' as const, match: hit };
	}
	return p.path.includes('src/') ? { state: 'missing' as const, suggestion: 'src/real/realThing.ts' } : { state: 'unchecked' as const };
}

function setup(ignore: string[] = []) {
	const calls: IReferenceQuery[] = [];
	const rows: { label: string; full: string }[] = [];
	let shown = '';
	const check = createCentralReferenceCheck({
		lookUp: fakeLookUp(calls),
		folders: () => ['/p'],
		ignore,
		onRow: (label, full) => rows.push({ label, full }),
		onToken: t => { shown += t; },
		now: () => 0
	});
	return { check, calls, rows, shown: () => shown };
}

suite('CI-205 Agent Central reference check', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a wrong path and a wrong name: sent back once with both; the corrected answer passes with no further round', async () => {
		const s = setup();
		const bad = 'The loader is in `src/real/realThng.ts`; call `loadOthers()` from `realThing`.';
		const r1 = await s.check(bad, { stepsLeft: 5 }, CancellationToken.None);
		assert.ok(r1?.retry);
		assert.match(r1!.retry!, /^A check of the project map found code references/);
		assert.match(r1!.retry!, /1\. your answer line 1: `src\/real\/realThng\.ts` - no such file\. Did you mean src\/real\/realThing\.ts\?/);
		assert.match(r1!.retry!, /2\. your answer line 1: `loadOthers\(\)` - no code named loadOthers/);
		assert.strictEqual(s.rows.length, 1);
		assert.strictEqual(s.rows[0].label, 'Reference check 1 (no model): 3 checked, 2 not found (sent back)');
		assert.match(s.rows[0].full, /Checked:\nTexts: your answer\nFolders: \/p\n[\s\S]*Not found:\n1\. [\s\S]*Found:\n1\. `realThing`/);
		assert.match(s.shown(), /\*\(AnyAgent check: 2 code references were not found in the project: `src\/real\/realThng\.ts` \(did you mean src\/real\/realThing\.ts\?\), `loadOthers\(\)`.*The AI corrects them\.\)\*/);
		assert.strictEqual(withoutCheckLines(s.shown()).trim(), '', 'the history leaves the line out');

		const r2 = await s.check('The loader is in `src/real/realThing.ts`; call `loadOther()`.', { stepsLeft: 4 }, CancellationToken.None);
		assert.strictEqual(r2, undefined);
		assert.deepStrictEqual(s.rows.map(r => r.label), ['Reference check 1 (no model): 3 checked, 2 not found (sent back)', 'Reference check 2 (no model): 2 checked, all found']);
		assert.strictEqual(s.calls.length, 2);
	});

	test('a correct answer: one row "all found", no extra round, nothing added to the answer', async () => {
		const s = setup();
		const r = await s.check('See `src/real/other.ts:7` and `loadOther()`.', { stepsLeft: 5 }, CancellationToken.None);
		assert.strictEqual(r, undefined);
		assert.deepStrictEqual(s.rows.map(x => x.label), ['Reference check 1 (no model): 2 checked, all found']);
		assert.strictEqual(s.shown(), '');
	});

	test('no references, or only ones outside the folders: no look-up result shown, no row', async () => {
		const s = setup();
		assert.strictEqual(await s.check('Done. I created ticket DEMO-1 for you.', undefined, CancellationToken.None), undefined);
		assert.strictEqual(s.calls.length, 0, 'plain answers are not looked up');
		assert.strictEqual(await s.check('It is in `/elsewhere/lib/thing.ts`.', undefined, CancellationToken.None), undefined);
		assert.strictEqual(s.calls.length, 1);
		assert.strictEqual(s.rows.length, 0, 'nothing was checked: no row');
	});

	test('names from the user\'s message and tool names are not checked; new files are not checked', async () => {
		const s = setup(['anyagent_read_file', 'makeWidgetFast']);
		const r = await s.check('Use `anyagent_read_file`, then rename `makeWidgetFast`.\n\nNew files:\n- `src/real/brandNew.ts`', undefined, CancellationToken.None);
		assert.strictEqual(r, undefined);
		assert.strictEqual(s.calls.length, 0);
	});

	test('after 2 rounds, or with no steps left: the answer keeps a "not verified" line', async () => {
		const s = setup();
		const bad = 'Edit `src/real/missingFile.ts`.';
		assert.ok((await s.check(bad, { stepsLeft: 9 }, CancellationToken.None))?.retry);
		assert.ok((await s.check(bad, { stepsLeft: 8 }, CancellationToken.None))?.retry);
		assert.strictEqual(await s.check(bad, { stepsLeft: 7 }, CancellationToken.None), undefined);
		assert.strictEqual(s.rows[2].label, 'Reference check 3 (no model): 1 checked, 1 not found (not fixed, see the note)');
		assert.match(s.shown(), /\*\(AnyAgent check: not verified: this code reference was still not found in the project: `src\/real\/missingFile\.ts`/);

		const t = setup();
		assert.strictEqual(await t.check(bad, { stepsLeft: 0 }, CancellationToken.None), undefined);
		assert.match(t.shown(), /not verified/);
	});

	test('the step row: its Copy copies the whole text of the check (computer and AnyAgent Web)', () => {
		const p = new AgentCentralProgress(0, () => 100, 0);
		p.addReferenceRow('Reference check 1 (no model): 2 checked, all found', 'Reference check 1 (no model): 2 checked, all found\n\nChecked:\nFolders: /p\nEND-205', 3);
		const web = p.toWeb();
		assert.strictEqual(web.rows[0].label, 'Reference check 1 (no model): 2 checked, all found');
		assert.ok(web.rows[0].full_text?.endsWith('END-205'));
		assert.ok(progressRowCopyTexts(web, '', undefined)[0].endsWith('END-205'));
		// saved with the answer: the reopened chat's Copy still has the whole text
		p.finish('done');
		const back = AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(p.toRecord())))!;
		assert.ok(back.toWeb().rows[0].full_text?.endsWith('END-205'));
		assert.strictEqual(back.toWeb().rows[0].tool, undefined);
	});
});
