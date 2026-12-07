/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { addAttachmentEntries, attachmentFileNameOf, removeAttachmentEntry, uniqueAttachmentName } from '../../common/attachmentFieldEdit.js';
import { addDynamicListEntry, dynamicListSubFieldLabels, removeDynamicListEntry, renameDynamicListEntry } from '../../common/dynamicListEdit.js';
import { parseVoiceNoteValue, setVoiceNoteTranscript } from '../../common/voiceNoteEdit.js';

suite('Card values edited by hand (UI-100, ANYAG-0415)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Attachment: file names, unique names, add / remove entries', () => {
		assert.strictEqual(attachmentFileNameOf('/Users/me/cv.pdf'), 'cv.pdf');
		assert.strictEqual(attachmentFileNameOf('C:\\x\\a b.txt'), 'a b.txt');
		assert.strictEqual(attachmentFileNameOf('..'), undefined);
		const taken = new Set(['cv.pdf', 'cv (2).pdf']);
		assert.strictEqual(uniqueAttachmentName('cv.pdf', n => taken.has(n)), 'cv (3).pdf');
		assert.strictEqual(uniqueAttachmentName('notes', n => n === 'notes'), 'notes (2)');
		assert.strictEqual(uniqueAttachmentName('new.txt', n => taken.has(n)), 'new.txt');
		const list = addAttachmentEntries([{ name: 'a.txt', size: 1 }], [{ name: 'b.txt', size: 2 }, { name: 'a.txt', size: 3 }]);
		assert.deepStrictEqual(list, [{ name: 'a.txt', size: 3 }, { name: 'b.txt', size: 2 }]);
		assert.deepStrictEqual(removeAttachmentEntry(list, 'a.txt'), [{ name: 'b.txt', size: 2 }]);
	});

	test('Container: sub-field labels, add / rename / delete entries (indexes renumbered)', () => {
		const entries = [{ _index: 1, _title: 'Trip A', 'Item Name': 'Taxi' }, { _index: 2, _title: 'Trip B', 'Item Name': 'Hotel' }];
		assert.deepStrictEqual(dynamicListSubFieldLabels([{ id: 'n', label: 'Item Name' }, { id: 'amount' }], entries), ['Item Name', 'amount']);
		assert.deepStrictEqual(dynamicListSubFieldLabels(undefined, entries), ['Item Name']);
		const added = addDynamicListEntry(entries, ['Item Name', 'Amount']);
		assert.deepStrictEqual(added[2], { _title: 'Entry #3', 'Item Name': '', Amount: '' });
		assert.deepStrictEqual(removeDynamicListEntry(entries, 0), [{ _index: 1, _title: 'Trip B', 'Item Name': 'Hotel' }]);
		assert.deepStrictEqual(removeDynamicListEntry(entries, 9).length, 2);
		assert.strictEqual(renameDynamicListEntry(entries, 1, ' Trip C\n')[1]._title, 'Trip C');
		assert.strictEqual(renameDynamicListEntry(entries, 1, '')[1]._title, undefined);
	});

	test('Voice Note: a clip transcript is set and the combined transcript rebuilt; other keys are kept', () => {
		const raw = JSON.stringify({ voiceClips: [{ id: 'a', transcript: 'one' }, { id: 'b', transcript: 'two' }], voiceTranscript: 'one\n\ntwo', voiceAutoTranscribe: true });
		const next = setVoiceNoteTranscript(parseVoiceNoteValue(raw), [], 1, ' 2. fixed\r\n');
		assert.deepStrictEqual(next, { voiceClips: [{ id: 'a', transcript: 'one' }, { id: 'b', transcript: '2. fixed' }], voiceTranscript: 'one\n\n2. fixed', voiceAutoTranscribe: true });
		assert.deepStrictEqual(setVoiceNoteTranscript(parseVoiceNoteValue(''), [], -1, 'typed'), { voiceClips: [], voiceTranscript: 'typed' });
		assert.deepStrictEqual(parseVoiceNoteValue('not json'), {});
	});
});
