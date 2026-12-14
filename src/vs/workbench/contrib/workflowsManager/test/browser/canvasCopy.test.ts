/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { copyFullTextToClipboard } from '../../browser/canvasCopy.js';

/*
 * UI-125 (ANYAG-0664): the canvas copy buttons put the FULL text on the system clipboard (IClipboardService) and say
 * "copied" only when the clipboard really holds it; a failure says so, with the raw error.
 */

function fakes(opts: { writeThrows?: string; readThrows?: boolean; readOverride?: string } = {}) {
	let clip = 'BEFORE';
	const notes: { kind: string; msg: string }[] = [];
	const clipboard = {
		writeText: async (t: string) => { if (opts.writeThrows) { throw new Error(opts.writeThrows); } clip = t; },
		readText: async () => { if (opts.readThrows) { throw new Error('read blocked'); } return opts.readOverride ?? clip; }
	};
	const notification = {
		status: (m: unknown) => { notes.push({ kind: 'status', msg: String(m) }); return { dispose() { } }; },
		warn: (m: unknown) => { notes.push({ kind: 'warn', msg: String(m) }); },
		error: (m: unknown) => { notes.push({ kind: 'error', msg: String(m) }); }
	};
	return { clipboard, notification, notes, clip: () => clip };
}

suite('UI-125 canvas copy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LONG = 'x'.repeat(40000) + '\nEND_MARKER';

	test('copies the full text and reports success with the length', async () => {
		const f = fakes();
		const ok = await copyFullTextToClipboard(f.clipboard, f.notification as never, LONG, 'last runtime value');
		assert.strictEqual(ok, true);
		assert.strictEqual(f.clip(), LONG);
		assert.deepStrictEqual(f.notes.map(n => n.kind), ['status']);
		assert.ok(/Copied the last runtime value \(40.?011 characters\)/.test(f.notes[0].msg), f.notes[0].msg);
	});

	test('a failed write reports the raw error and never success', async () => {
		const f = fakes({ writeThrows: 'native clipboard busy' });
		const ok = await copyFullTextToClipboard(f.clipboard, f.notification as never, LONG, 'last runtime value');
		assert.strictEqual(ok, false);
		assert.strictEqual(f.clip(), 'BEFORE');
		assert.deepStrictEqual(f.notes.map(n => n.kind), ['error']);
		assert.ok(f.notes[0].msg.includes('Could not copy the last runtime value') && f.notes[0].msg.includes('native clipboard busy'));
	});

	test('a clipboard that does not hold the text afterwards is a failure', async () => {
		const f = fakes({ readOverride: '' });
		const ok = await copyFullTextToClipboard(f.clipboard, f.notification as never, LONG, 'value');
		assert.strictEqual(ok, false);
		assert.deepStrictEqual(f.notes.map(n => n.kind), ['error']);
		assert.ok(/expected 40011 characters, found 0/.test(f.notes[0].msg), f.notes[0].msg);
	});

	test('read-back not allowed (web): the successful write counts', async () => {
		const f = fakes({ readThrows: true });
		assert.strictEqual(await copyFullTextToClipboard(f.clipboard, f.notification as never, 'abc', 'value'), true);
		assert.strictEqual(f.clip(), 'abc');
	});

	test('CRLF vs LF read-back is the same text', async () => {
		const f = fakes({ readOverride: 'a\r\nb' });
		assert.strictEqual(await copyFullTextToClipboard(f.clipboard, f.notification as never, 'a\nb', 'value'), true);
	});

	test('empty text: a warning, nothing written', async () => {
		const f = fakes();
		assert.strictEqual(await copyFullTextToClipboard(f.clipboard, f.notification as never, '', 'value'), false);
		assert.strictEqual(f.clip(), 'BEFORE');
		assert.deepStrictEqual(f.notes.map(n => n.kind), ['warn']);
	});
});
