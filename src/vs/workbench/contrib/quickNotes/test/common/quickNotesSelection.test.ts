/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyQuickNoteClick, deleteNotesLabel, deleteNotesQuestion, EMPTY_QUICK_NOTE_SELECTION, IQuickNoteSelection, notesToDelete, pruneQuickNoteSelection, selectAllQuickNotes } from '../../common/quickNotesSelection.js';

suite('UI-88 Quick Notes multi-select', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const order = ['a', 'b', 'c', 'd', 'e', 'f'];
	const ids = (s: IQuickNoteSelection) => order.filter(id => s.selected.has(id));
	const toggle = { toggle: true, range: false };
	const range = { toggle: false, range: true };
	const plain = { toggle: false, range: false };

	test('Cmd / Ctrl+click toggles cards and moves the anchor', () => {
		let s = applyQuickNoteClick(order, EMPTY_QUICK_NOTE_SELECTION, 'a', toggle);
		s = applyQuickNoteClick(order, s, 'c', toggle);
		s = applyQuickNoteClick(order, s, 'e', toggle);
		assert.deepStrictEqual(ids(s), ['a', 'c', 'e']);
		assert.strictEqual(s.anchor, 'e');
		s = applyQuickNoteClick(order, s, 'c', toggle);
		assert.deepStrictEqual(ids(s), ['a', 'e']);
	});

	test('Shift+click selects the range from the anchor (either direction), replacing the selection', () => {
		let s = applyQuickNoteClick(order, EMPTY_QUICK_NOTE_SELECTION, 'b', toggle);
		s = applyQuickNoteClick(order, s, 'd', range);
		assert.deepStrictEqual(ids(s), ['b', 'c', 'd']);
		s = applyQuickNoteClick(order, s, 'a', range);
		assert.deepStrictEqual(ids(s), ['a', 'b']);
		assert.strictEqual(s.anchor, 'b');
	});

	test('Cmd / Ctrl+Shift adds the range; without an anchor the edited card starts it', () => {
		let s = applyQuickNoteClick(order, EMPTY_QUICK_NOTE_SELECTION, 'f', toggle);
		s = applyQuickNoteClick(order, { selected: s.selected, anchor: 'a' }, 'b', { toggle: true, range: true });
		assert.deepStrictEqual(ids(s), ['a', 'b', 'f']);
		const fromFocus = applyQuickNoteClick(order, EMPTY_QUICK_NOTE_SELECTION, 'e', range, 'c');
		assert.deepStrictEqual(ids(fromFocus), ['c', 'd', 'e']);
	});

	test('a plain click clears; select all; prune removed notes', () => {
		const all = selectAllQuickNotes(order);
		assert.strictEqual(all.selected.size, 6);
		assert.strictEqual(applyQuickNoteClick(order, all, 'c', plain).selected.size, 0);
		const pruned = pruneQuickNoteSelection(['a', 'c'], all);
		assert.deepStrictEqual([...pruned.selected], ['a', 'c']);
		assert.strictEqual(pruneQuickNoteSelection(order, all), all);
	});

	test('delete targets: all selected when the card is selected, else only that card; labels', () => {
		const s: IQuickNoteSelection = { selected: new Set(['b', 'd', 'e']) };
		assert.deepStrictEqual(notesToDelete(order, s, 'd'), ['b', 'd', 'e']);
		assert.deepStrictEqual(notesToDelete(order, s, 'a'), ['a']);
		assert.deepStrictEqual(notesToDelete(order, s), ['b', 'd', 'e']);
		assert.strictEqual(deleteNotesLabel(1), 'Delete Note');
		assert.strictEqual(deleteNotesLabel(3), 'Delete 3 Notes');
		assert.strictEqual(deleteNotesQuestion(3), 'Delete 3 notes?');
	});
});
