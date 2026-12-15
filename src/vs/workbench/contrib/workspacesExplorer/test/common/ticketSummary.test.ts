/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	automaticSummaryAllowed, buildTicketSummaryForAi, canStartAutomaticSummary, buildTicketSummaryPrompt, entriesAfter, entryTextForSummary, isClosingStatusCategory, normalizeSummaryBody, parseTicketSummary,
	serializeTicketSummary, summaryTrigger, TICKET_SUMMARY_ENTRY_MAX_CHARS, TICKET_SUMMARY_SECTIONS, worklogFileKey
} from '../../common/ticketSummary.js';

/*
 * CI-163 (ANYAG-0704): the ticket summary rules: the file, which entries are new, when a summary is made, the
 * incremental model input (old summary + only the new entries), the model answer clean-up, what an AI reading the
 * ticket gets.
 */
suite('CI-163 ticket summary (common)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const file = (n: number) => `Ticket_DEMO-0001_20261214_10${String(n).padStart(2, '0')}00_001.log`;
	const entry = (n: number, text = `entry ${n} text`) => ({ file: file(n), header: `2026-12-14 10:${String(n).padStart(2, '0')}:00 · Entry ${n}`, text });
	const BODY = '## Goal\nShip it.\n## Current state\nIn progress.\n## Key decisions\n- None\n## Open items\n- None\n## Recent changes\n- Started.';

	test('the file: front matter (ticket, covers_until, updated) and the sections; parse gives the full text for Copy', () => {
		const text = serializeTicketSummary({ ticket: 'DEMO-0001', coversUntil: file(3), updated: '2026-12-14 10:05:00', body: BODY });
		assert.ok(text.startsWith(`---\nticket: DEMO-0001\ncovers_until: ${file(3)}\nupdated: 2026-12-14 10:05:00\n---\n## Goal\n`));
		const parsed = parseTicketSummary(text)!;
		assert.deepStrictEqual({ ticket: parsed.ticket, coversUntil: parsed.coversUntil, updated: parsed.updated, body: parsed.body }, { ticket: 'DEMO-0001', coversUntil: file(3), updated: '2026-12-14 10:05:00', body: BODY });
		assert.strictEqual(parsed.text, text);
		assert.strictEqual(parseTicketSummary(''), undefined);
		assert.strictEqual(parseTicketSummary(undefined), undefined);
		assert.strictEqual(parseTicketSummary('just text')!.body, 'just text');
	});

	test('entries after covers_until, by time stamp and part number, in any input order', () => {
		const all = [entry(5), entry(1), entry(3), entry(2), entry(4)];
		assert.deepStrictEqual(entriesAfter(all, file(3)).map(e => e.file), [file(4), file(5)]);
		assert.deepStrictEqual(entriesAfter(all, undefined).map(e => e.file), [1, 2, 3, 4, 5].map(file));
		assert.deepStrictEqual(entriesAfter(all, file(5)), []);
		assert.ok(worklogFileKey('Ticket_X_20261214_100000_002.log') > worklogFileKey('Ticket_X_20261214_100000_001.log'));
	});

	test('when a summary is made: 10+ new entries; a closing status with anything new; a request always', () => {
		assert.strictEqual(summaryTrigger({ newEntries: 9 }), undefined);
		assert.strictEqual(summaryTrigger({ newEntries: 10 }), 'new-entries');
		assert.strictEqual(summaryTrigger({ newEntries: 12 }), 'new-entries');
		assert.strictEqual(summaryTrigger({ closedNow: true, newEntries: 1 }), 'closed');
		assert.strictEqual(summaryTrigger({ closedNow: true, newEntries: 0 }), undefined);
		assert.strictEqual(summaryTrigger({ requested: 'manual', newEntries: 0 }), 'manual');
		assert.strictEqual(summaryTrigger({ requested: 'ai', newEntries: 3 }), 'ai');
		assert.ok(isClosingStatusCategory('Done'));
		assert.ok(isClosingStatusCategory('Removed'));
		assert.ok(!isClosingStatusCategory('In Progress'));
		assert.ok(!isClosingStatusCategory('Archived'));
		assert.ok(!isClosingStatusCategory(undefined));
	});

	test('automatic summaries: only the user and the AI start them; at most N per hour', () => {
		assert.ok(canStartAutomaticSummary('User') && canStartAutomaticSummary('AI Agent') && canStartAutomaticSummary('ai agent'));
		assert.ok(!canStartAutomaticSummary('Workflow') && !canStartAutomaticSummary('Workflow Execution') && !canStartAutomaticSummary('System') && !canStartAutomaticSummary(undefined) && !canStartAutomaticSummary('Unknown'));
		const now = 10_000_000;
		assert.deepStrictEqual(automaticSummaryAllowed([now - 3700000, now - 10, now - 20], now, 2), { allowed: false, recent: [now - 10, now - 20] });
		assert.strictEqual(automaticSummaryAllowed([now - 3700000, now - 10], now, 2).allowed, true);
	});

	test('incremental input: the old summary plus only the new entries (oldest first); the change records block is left out', () => {
		const old = parseTicketSummary(serializeTicketSummary({ ticket: 'DEMO-0001', coversUntil: file(3), updated: 'x', body: `${BODY}\nOLD-SUMMARY-MARK` }))!;
		const newer = entriesAfter([entry(1, 'OLD-ENTRY-1'), entry(2, 'OLD-ENTRY-2'), entry(3, 'OLD-ENTRY-3'), entry(4, 'NEW-ENTRY-4\n### Change Records\n```json\n{"secret": 1}\n```'), entry(5, 'NEW-ENTRY-5')], old.coversUntil);
		const p = buildTicketSummaryPrompt({ ticketId: 'DEMO-0001', title: 'Demo', status: 'In Progress', oldSummary: old, newEntries: newer });
		assert.ok(p.user.includes('OLD-SUMMARY-MARK'));
		assert.ok(p.user.includes(`covers the work log up to ${file(3)}`));
		assert.ok(p.user.includes('NEW-ENTRY-4') && p.user.includes('NEW-ENTRY-5'));
		assert.ok(!p.user.includes('OLD-ENTRY-1') && !p.user.includes('OLD-ENTRY-2') && !p.user.includes('OLD-ENTRY-3'));
		assert.ok(!p.user.includes('Change Records') && !p.user.includes('"secret"'));
		assert.ok(p.user.indexOf('NEW-ENTRY-4') < p.user.indexOf('NEW-ENTRY-5'), 'oldest first');
		assert.ok(p.user.includes(`--- ${file(4)} ·`), 'each entry names its file (the source of a decision)');
		assert.strictEqual(p.usedEntries, 2);
		for (const s of TICKET_SUMMARY_SECTIONS) {
			assert.ok(p.system.includes(`## ${s}`), s);
		}
		const first = buildTicketSummaryPrompt({ ticketId: 'DEMO-0001', newEntries: [entry(1)] });
		assert.ok(first.user.includes('(none: this is the first summary)'));
	});

	test('a long entry is cut; too many entries keep the newest', () => {
		assert.ok(entryTextForSummary('x'.repeat(TICKET_SUMMARY_ENTRY_MAX_CHARS + 500)).endsWith('... [cut]'));
		const many = Array.from({ length: 40 }, (_, i) => entry(i + 1, `E${i + 1}-${'y'.repeat(1900)}`));
		const p = buildTicketSummaryPrompt({ ticketId: 'DEMO-0001', newEntries: many });
		assert.ok(p.usedEntries < 40 && p.usedEntries > 0);
		assert.ok(p.user.includes('E40-') && !p.user.includes('E1-'));
		assert.ok(/the \d+ oldest are left out/.test(p.user));
	});

	test('the model answer: code fence and front matter removed, missing sections added, text before the first section dropped', () => {
		const n = normalizeSummaryBody('Here is the summary:\n```markdown\n## Goal\nG\n## Current state\nC\n```');
		assert.ok(n.startsWith('## Goal\nG'));
		for (const s of TICKET_SUMMARY_SECTIONS) {
			assert.ok(new RegExp(`^## ${s}$`, 'm').test(n), s);
		}
		assert.ok(!n.includes('```') && !n.includes('Here is'));
		assert.ok(normalizeSummaryBody(`---\nticket: X\n---\n${BODY}`).startsWith('## Goal'));
	});

	test('what an AI reading the ticket gets: the summary and the entries after it; none yet', () => {
		const s = parseTicketSummary(serializeTicketSummary({ ticket: 'DEMO-0001', coversUntil: file(3), updated: '2026-12-14 10:05:00', body: BODY }))!;
		const forAi = buildTicketSummaryForAi(s, [entry(4), entry(5)]);
		assert.strictEqual(forAi.summary, BODY);
		assert.strictEqual(forAi.covers_until, file(3));
		assert.strictEqual(forAi.entries_after_summary, 2);
		assert.deepStrictEqual(forAi.entries_after_summary_shown.map(e => e.file), [file(4), file(5)]);
		assert.ok(/refresh_summary: true/.test(forAi.note));
		const none = buildTicketSummaryForAi(undefined, Array.from({ length: 25 }, (_, i) => entry(i + 1)));
		assert.strictEqual(none.summary, null);
		assert.strictEqual(none.entries_after_summary_shown.length, 20);
		assert.strictEqual(none.entries_after_summary, 25);
		assert.ok(/5 older entries are not shown/.test(none.note));
		assert.strictEqual(buildTicketSummaryForAi(undefined, [entry(24), entry(25)], 25).entries_after_summary, 25);
	});
});
