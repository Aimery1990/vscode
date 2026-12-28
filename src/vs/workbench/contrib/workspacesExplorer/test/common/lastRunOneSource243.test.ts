/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { restoreCardRunMarks } from '../../common/cardRunMarks.js';
import { detectTicketFailure, formatTicketLastRunRecord, ITicketLastRunCard, ITicketLastRunRecord, lastRunCardFromStep, lastRunTicketOutcome, mergeCardRunIntoLastRun, parseTicketLastRunRecord, ticketLastRunRecordFromSteps } from '../../common/ticketFailure.js';
import { describeRunRecordOutcome, describeRunRecordTicketResult, groupRunHistory, ITicketRunRecord } from '../../../workflowsManager/common/ticketRunHistory.js';

/**
 * CI-243 (ANYAG-1003): the ticket's last result is one record, `last_run.json`, also after a run of one card alone;
 * the tree dot (detectTicketFailure), the card colours (restoreCardRunMarks) and the Records view (ticketOutcome)
 * all read it.
 */
suite('CI-243 one last result per ticket', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const at1 = new Date('2026-12-23T10:00:00.000Z');
	const at2 = '2026-12-23T10:05:00.000Z';
	const fullRun = () => ticketLastRunRecordFromSteps([
		{ status: 'success', fieldId: 'f1', fieldLabel: 'Fetch', fieldType: 'shell', durationMs: 10 },
		{ status: 'failed', fieldId: 'f2', fieldLabel: 'Build', fieldType: 'shell', durationMs: 20, error: 'exit 2' }
	], at1, false, { by: 'User' });
	const card = (label: string, status: ITicketLastRunCard['status'], extra: Partial<ITicketLastRunCard> = {}): ITicketLastRunCard => ({ label, status, at: at2, ...extra });

	test('the failed card run alone and fixed: the ticket passes (tree dot off), its card is green, Records says passes', () => {
		const merged = mergeCardRunIntoLastRun(fullRun(), lastRunCardFromStep({ status: 'success', fieldId: 'f2', fieldLabel: 'Build', fieldType: 'shell', durationMs: 5 }, at2), { by: 'User' })!;
		assert.strictEqual(merged.status, 'Completed');
		assert.strictEqual(merged.onlyCard, 'Build');
		assert.strictEqual(merged.at, at2);
		assert.deepStrictEqual(merged.cards!.map(c => [c.label, c.status]), [['Fetch', 'success'], ['Build', 'success']]);
		assert.strictEqual(detectTicketFailure({ removed: false, lastRun: merged }), undefined, 'tree: no red dot');
		assert.deepStrictEqual(lastRunTicketOutcome(merged), { ticketOutcome: 'succeeded' });
		assert.deepStrictEqual(parseTicketLastRunRecord(formatTicketLastRunRecord(merged)), merged, 'round trip');
	});

	test('another card run alone while one still fails: the ticket still fails at that card (all three views say so)', () => {
		const merged = mergeCardRunIntoLastRun(fullRun(), card('Fetch', 'success'), { by: 'AI Agent', name: 'Helper' })!;
		assert.strictEqual(merged.status, 'Failed');
		assert.strictEqual(merged.failedStep, 'Build');
		assert.strictEqual(merged.error, 'exit 2');
		assert.strictEqual(merged.runByName, 'Helper');
		assert.ok(detectTicketFailure({ removed: false, lastRun: merged }));
		const rec: ITicketRunRecord = { id: 'r', kind: 'card', onlyCard: 'Fetch', ticketPath: 'file:///ws/T', ticketId: 'T', startedAt: at2, endedAt: at2, outcome: 'succeeded', ...lastRunTicketOutcome(merged) };
		assert.strictEqual(describeRunRecordOutcome(rec), 'Card "Fetch" succeeded');
		assert.strictEqual(describeRunRecordTicketResult(rec), 'Ticket still fails at "Build"');
		assert.strictEqual(groupRunHistory([rec], { filter: 'failed' }).recent.length, 1, 'the Failed filter goes by the ticket\'s last result');
		const passing = { ...rec, ticketOutcome: 'succeeded' as const };
		assert.strictEqual(describeRunRecordTicketResult(passing), undefined, 'nothing extra when the run and the ticket agree');
		assert.strictEqual(groupRunHistory([passing], { filter: 'failed' }).recent.length, 0);
	});

	test('a card failing alone makes the ticket fail; a stopped card leaves the record; no record yet: the card is the record', () => {
		const ok: ITicketLastRunRecord = { status: 'Completed', at: at1.toISOString(), cards: [card('A', 'success'), card('B', 'success')] };
		const failed = mergeCardRunIntoLastRun(ok, card('B', 'failed', { error: 'boom' }))!;
		assert.deepStrictEqual([failed.status, failed.failedStep, failed.error], ['Failed', 'B', 'boom']);
		assert.strictEqual(mergeCardRunIntoLastRun(ok, undefined), ok);
		const first = mergeCardRunIntoLastRun(undefined, card('A', 'success'))!;
		assert.deepStrictEqual([first.status, first.cards!.length], ['Completed', 1]);
		// ignored / skipped cards are not failures
		assert.strictEqual(mergeCardRunIntoLastRun(ok, card('B', 'ignored', { error: 'x' }))!.status, 'Completed');
	});

	test('a record from before CI-243 (no card list) keeps its failure unless that card was fixed', () => {
		const legacy: ITicketLastRunRecord = { status: 'Failed', at: at1.toISOString(), failedStep: 'Build', error: 'exit 2' };
		assert.strictEqual(mergeCardRunIntoLastRun(legacy, card('Build', 'success'))!.status, 'Completed');
		const other = mergeCardRunIntoLastRun(legacy, card('Fetch', 'success'))!;
		assert.deepStrictEqual([other.status, other.failedStep], ['Failed', 'Build']);
		// a dismissed mark is a new run's business: the merged record has no dismissal
		assert.strictEqual(mergeCardRunIntoLastRun({ ...legacy, dismissedAt: at2 }, card('Build', 'success'))!.dismissedAt, undefined);
	});

	test('card colours: each card\'s own result time decides against a newer saved card value', () => {
		const steps = [{ fieldLabel: 'Shell', at: Date.parse(at2) }];
		const cards = [{ label: 'Shell', type: 'shell', value: { shellLastResult: { ok: false, executedAt: '2026-12-23T10:04:00.000Z' } } }];
		// the ticket run was at 10:00, the card ran alone at 10:05 (in the record); a saved value from 10:04 is older
		assert.ok(restoreCardRunMarks(cards, { at: at1.getTime(), steps })[0].step, 'the record\'s card result wins');
		const newer = [{ label: 'Shell', type: 'shell', value: { shellLastResult: { ok: false, executedAt: '2026-12-23T10:09:00.000Z' } } }];
		assert.ok(restoreCardRunMarks(newer, { at: at1.getTime(), steps })[0].saved, 'a newer saved value still wins');
	});
});
