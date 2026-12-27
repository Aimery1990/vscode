/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { changedApproachNotice } from '../../common/approachChange.js';
import { noteTone } from '../../common/noteTone.js';
import { decidedAloneSummary, outsideReadsSummary, permissionAnswerWords } from '../../common/permissionRequest.js';

suite('UI-239 which notes of a run ask something of the user', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('what was only done is information; everything else, also a sentence nobody knows, is a warning', () => {
		const permission = (a: Parameters<typeof permissionAnswerWords>[0]) => `Permission: Read /a.txt (needs the folder /): ${permissionAnswerWords(a)}.`;
		const info = [
			'T2 waits for T1, because both change src/a.ts', 'T4.1 waits for T3, because both change src/', 'These words of R2 are not in the request and are left out: "on the moon"',
			'The conversation was shortened to fit the model\'s input limit (older tool results and messages were summarized).', 'The earlier steps were summarized into notes for the AI, to keep each request small.',
			changedApproachNotice(2), 'The answer was written again. It named a file that is not there.', 'Copied 3 rows.', outsideReadsSummary(['/a.txt']),
			permission({ answer: 'once' }), permission({ answer: 'deny' }), permission({ answer: 'always' }), `${permission({ answer: 'today' })} Answered on AnyAgent Web.`, permission({ answer: 'all', web: true })
		];
		const warning = [
			decidedAloneSummary(['Not allowed: Delete /tmp/a']), permission({ answer: 'timeout' }), permission({ answer: 'once', alone: true }), permission({ answer: 'cancelled' }),
			'/tmp/log.txt was there before, and it changed while a command ran that does not name it (bg15, 120). Look whether you want that.',
			'Some requests were not allowed because nobody answered. The progress was saved: allow what the AI may do, then press Continue.', 'Check the answer: it names X-1.', 'Something new'
		];
		assert.deepStrictEqual([info.filter(n => noteTone(n) !== 'info'), warning.filter(n => noteTone(n) !== 'warning')], [[], []]);
	});
});
