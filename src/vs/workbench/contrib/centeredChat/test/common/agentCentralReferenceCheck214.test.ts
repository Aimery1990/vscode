/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IReferenceAnswer, IReferenceQuery } from '../../../../../platform/projectMap/common/projectReferences.js';
import { extractReferences, SeenInToolResults } from '../../../aiAgent/common/referenceCheck.js';
import { AgentCentralClaimGuard } from '../../common/agentCentralClaimGuard.js';
import { centralReferenceGoesOnLine, createCentralReferenceCheck } from '../../common/agentCentralReferenceCheck.js';

/*
 * CI-214 (ANYAG-0920): the reference check (CI-201 / CI-205) only checks what the answer presents as code: well-known
 * folder and config names and document file names are not code names, and a name or path this run's tool results showed
 * is real. A sent-back answer is replaced by the corrected one (not the first answer plus a second summary).
 */

const FILES = ['src/real/realThing.ts'];

function lookUp(calls: IReferenceQuery[]) {
	return async (q: IReferenceQuery): Promise<IReferenceAnswer[]> => {
		calls.push(q);
		return [{
			folder: '/p',
			paths: q.paths.map(p => FILES.some(f => f === p.path || f.endsWith(`/${p.path}`)) ? { ...p, state: 'found' as const, match: p.path } : { ...p, state: 'missing' as const }),
			names: q.names.map(n => n === 'realThing' ? { name: n, state: 'found' as const, where: 'src/real/realThing.ts:3' } : { name: n, state: 'missing' as const })
		}];
	};
}

function names(text: string, seen?: SeenInToolResults): string[] {
	return extractReferences([{ name: 'your answer', text }], seen ? { seen } : {}).map(r => r.text);
}

suite('CI-214 reference check: only real code references', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('well-known folder / config names and document file names are not code names', () => {
		assert.deepStrictEqual(names('Skip `node_modules` and `__pycache__`; see `devDependencies` and `compilerOptions`.'), []);
		assert.deepStrictEqual(names('Design in `design_reader_component.md`, data in `run_log.csv`, config `my_app.yaml`.'), []);
		// still code: a code file name and a code name
		assert.deepStrictEqual(names('Edit `readerView.ts` and call `renderReaderView()`.'), ['readerView.ts', 'renderReaderView()']);
	});

	test('a name or path the run\'s tool results showed is verified (JSON results, folder listings, ticket values)', () => {
		const seen = new SeenInToolResults();
		seen.add(JSON.stringify({ ticket: 'DEMOW-0116', cards: [{ settings: { agentFolders: ['/w/reader_src'], maxSteps: 40 } }], note: 'line one\nworkLogEntry: x' }));
		seen.add('reader_src/\n  docs/design_reader_component.md\n  src/customModules/browser/readerComponentView.ts\n');
		const answer = 'Card settings: `agentFolders`, `maxSteps`, `workLogEntry`, folder `reader_src`.\nFile src/customModules/browser/readerComponentView.ts and `customModules/browser/readerComponentView.ts`.';
		assert.deepStrictEqual(names(answer, seen), []);
		// without the results the same answer has references to check
		assert.deepStrictEqual(names(answer), ['agentFolders', 'maxSteps', 'workLogEntry', 'reader_src', 'src/customModules/browser/readerComponentView.ts', 'customModules/browser/readerComponentView.ts']);
	});

	test('a failed result and what the call itself asked for prove nothing: made-up names and paths are still checked', () => {
		const seen = new SeenInToolResults();
		seen.add('{"success":false,"error":"No such file: src/vs/foo/doesNotExist.ts"}', true);
		seen.add('No symbol named makeUpThing was found.', false, { name: 'makeUpThing' });
		seen.add('Read src/vs/foo/doesNotExist.ts: not found', false, { path: 'src/vs/foo/doesNotExist.ts' });
		assert.deepStrictEqual(names('See src/vs/foo/doesNotExist.ts and `makeUpThing()`.', seen), ['src/vs/foo/doesNotExist.ts', 'makeUpThing()']);
	});

	test('Agent Central: names only from tool results give no check; a made-up path is still sent back', async () => {
		const calls: IReferenceQuery[] = [];
		const rows: string[] = [];
		let shown = '';
		const seen = new SeenInToolResults();
		seen.add('{"agentFolders":["/w/reader_src"],"fields":{"stepWhy":"x"}}');
		const check = createCentralReferenceCheck({ lookUp: lookUp(calls), folders: () => ['/p'], ignore: [], seen, onRow: l => rows.push(l), onToken: t => { shown += t; }, now: () => 0 });
		assert.strictEqual(await check('Set `agentFolders`, skip `node_modules`, field `stepWhy`.', { stepsLeft: 5 }, CancellationToken.None), undefined);
		assert.strictEqual(calls.length, 0, 'nothing looked up');
		assert.deepStrictEqual(rows, []);
		const r = await check('The view is in src/vs/foo/doesNotExist.ts next to `agentFolders`.', { stepsLeft: 5 }, CancellationToken.None);
		assert.ok(r?.retry);
		assert.match(r!.retry!, /`src\/vs\/foo\/doesNotExist\.ts` - no such file/);
		assert.doesNotMatch(r!.retry!, /agentFolders/);
		assert.match(r!.retry!, /give your whole final answer again: it replaces the earlier one/);
		assert.deepStrictEqual(rows, ['Reference check 1: 1 not found, sent back']);
		assert.match(shown, /this code reference was not found in the project: `src\/vs\/foo\/doesNotExist\.ts`/);
	});

	test('AI-39 Agent Central: the look-up of a name knows which files were changed here; without a name it does not have to', async () => {
		const calls: IReferenceQuery[] = [];
		const seen = new SeenInToolResults();
		['/tmp/work/report.py', '/p/src/a.ts', '/tmp/work/report.py'].forEach(p => seen.changed.add(p));
		const check = createCentralReferenceCheck({ lookUp: lookUp(calls), folders: () => ['/p', '/tmp'], ignore: [], seen, onRow: () => { }, onToken: () => { }, now: () => 0 });
		await check('I wrote `make_week_report`.', { stepsLeft: 5 }, CancellationToken.None);
		await check('It is in src/vs/foo/doesNotExist.ts.', { stepsLeft: 5 }, CancellationToken.None);
		assert.deepStrictEqual(calls, [
			{ paths: [], names: ['make_week_report'], changed: ['/tmp/work/report.py', '/p/src/a.ts'] },
			{ paths: [{ path: 'src/vs/foo/doesNotExist.ts' }], names: [] }
		]);
	});

	test('a sent-back answer is replaced by the corrected one: one answer, not the first plus a second summary', () => {
		const guard = new AgentCentralClaimGuard();
		guard.recordCall('anyagent_read_file', 'ok');
		const narration = 'Reading the ticket.\n\n';
		const first = 'Summary: the view is in src/vs/foo/doesNotExist.ts.';
		const line = `\n\n${centralReferenceGoesOnLine({ findings: [], checked: 1, missing: [{ ref: { kind: 'path', text: 'src/vs/foo/doesNotExist.ts', path: 'src/vs/foo/doesNotExist.ts', source: 'your answer', sourceLine: 1 }, places: [], state: 'missing', problem: 'no such file' }], unchecked: 0, sources: [] })}\n\n`;
		guard.replaceSentBack(first + line);
		const second = 'Summary: the view is in src/real/realThing.ts.';
		assert.strictEqual(guard.finishAnswer(narration + first + line + second), narration + second);
		// a sent-back answer with nothing after it (e.g. the run stopped) stays
		const g2 = new AgentCentralClaimGuard();
		g2.replaceSentBack(first + line);
		assert.strictEqual(g2.finishAnswer(first + line), first + line);
		// two rounds: both replaced by the last answer
		const g3 = new AgentCentralClaimGuard();
		g3.replaceSentBack(first + line);
		const again = 'Summary again: src/vs/foo/doesNotExist2.ts.';
		g3.replaceSentBack(again + line);
		assert.strictEqual(g3.finishAnswer(first + line + again + line + second), second);
	});
});
