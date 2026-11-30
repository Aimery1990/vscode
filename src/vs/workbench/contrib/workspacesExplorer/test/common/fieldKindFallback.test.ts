/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { decideAttachment, decideMultiline, decideSwitch, guessComponentTypeFromName, listSubFieldKind, looksLikeAttachmentValue } from '../../common/fieldKindFallback.js';

suite('fieldKindFallback (UI-58)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('attachment: the declared type decides; name / shape only without a type', () => {
		assert.deepStrictEqual(decideAttachment('text', 'Attachment notes', 'see the PDF'), { yes: false, guessed: false });
		assert.deepStrictEqual(decideAttachment('dynamic_list', 'Contacts', '[{"name":"Ann"}]'), { yes: false, guessed: false });
		assert.deepStrictEqual(decideAttachment('attachment', 'Files', '[]'), { yes: true, guessed: false });
		assert.deepStrictEqual(decideAttachment(undefined, 'Attachment notes', ''), { yes: true, guessed: true });
		assert.deepStrictEqual(decideAttachment(undefined, 'Files', '[{"name":"a.pdf"}]'), { yes: true, guessed: true });
		assert.deepStrictEqual(decideAttachment(undefined, 'Notes', 'plain'), { yes: false, guessed: false });
	});

	test('looksLikeAttachmentValue: strings, arrays, objects', () => {
		assert.strictEqual(looksLikeAttachmentValue('{"name":"x"}'), true);
		assert.strictEqual(looksLikeAttachmentValue([{ name: 'x' }]), true);
		assert.strictEqual(looksLikeAttachmentValue({ name: 'x' }), true);
		assert.strictEqual(looksLikeAttachmentValue([]), false);
		assert.strictEqual(looksLikeAttachmentValue('[1,2]'), false);
		assert.strictEqual(looksLikeAttachmentValue(undefined), false);
	});

	test('switch: type switch / boolean; "flag" in the name only without type info', () => {
		assert.deepStrictEqual(decideSwitch('text', true, 'Red flags'), { yes: false, guessed: false });
		assert.deepStrictEqual(decideSwitch('switch', true, 'Enabled'), { yes: true, guessed: false });
		assert.deepStrictEqual(decideSwitch('boolean', false, 'x'), { yes: true, guessed: false });
		assert.deepStrictEqual(decideSwitch('text', false, 'Feature Flag'), { yes: true, guessed: true });
		assert.deepStrictEqual(decideSwitch('text', false, 'Name'), { yes: false, guessed: false });
	});

	test('multiline: textarea type or a value that needs it; name hint only without type info', () => {
		assert.deepStrictEqual(decideMultiline('text', true, 'Project', 'AnyAgent'), { yes: false, guessed: false });
		assert.deepStrictEqual(decideMultiline('text', true, 'Working Experience Summary', 'short'), { yes: false, guessed: false });
		assert.deepStrictEqual(decideMultiline('textarea', true, 'Name', ''), { yes: true, guessed: false });
		assert.deepStrictEqual(decideMultiline('text', true, 'Name', 'a\nb'), { yes: true, guessed: false });
		assert.deepStrictEqual(decideMultiline('text', true, 'Name', 'x'.repeat(81)), { yes: true, guessed: false });
		assert.deepStrictEqual(decideMultiline('text', false, 'Target Project Name', 'AnyAgent'), { yes: true, guessed: true });
		assert.deepStrictEqual(decideMultiline('text', false, 'Name', 'AnyAgent'), { yes: false, guessed: false });
		assert.deepStrictEqual(decideMultiline('text', false, 'Notes', { a: 1 }), { yes: false, guessed: false });
	});

	test('list sub-field: the declared item field type wins; guessed otherwise', () => {
		assert.deepStrictEqual(listSubFieldKind('text', 'Update date', 'soon'), { kind: 'text', guessed: false });
		assert.deepStrictEqual(listSubFieldKind('date_range', 'Period', '2020 ~ 2024'), { kind: 'date_range', guessed: false });
		assert.deepStrictEqual(listSubFieldKind(undefined, 'Period', 'four years'), { kind: 'date_range', guessed: true });
		assert.deepStrictEqual(listSubFieldKind(undefined, 'When', '2024-01-02'), { kind: 'date_range', guessed: true });
		assert.deepStrictEqual(listSubFieldKind(undefined, 'Role', 'Engineer'), { kind: 'text', guessed: true });
		assert.deepStrictEqual(listSubFieldKind(undefined, 'Role', 'x'.repeat(81)), { kind: 'textarea', guessed: true });
	});

	test('guessComponentTypeFromName: the runtime last resort keeps its old mapping', () => {
		assert.strictEqual(guessComponentTypeFromName('Browser 1', ''), 'browser');
		assert.strictEqual(guessComponentTypeFromName('Link', 'https://example.com'), 'browser');
		assert.strictEqual(guessComponentTypeFromName('Run script', ''), 'python');
		assert.strictEqual(guessComponentTypeFromName('AI Prompt 1', ''), 'prompt');
		assert.strictEqual(guessComponentTypeFromName('Final Result', ''), 'output');
		assert.strictEqual(guessComponentTypeFromName('Notes', 'x'), 'text');
	});
});
