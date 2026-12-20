/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { explainAiAgentError } from '../../common/aiAgentConfig.js';
import {
	AccessRefusalTracker, accessRefusalError, accessRefusalSentence, AI_AGENT_ACCESS_REFUSAL_LIMIT, AI_AGENT_CALLS_AFTER_REFUSAL_LIMIT, CARD_FOLDERS_WHERE, CARD_PERMISSIONS_WHERE,
	CARD_REFUSAL_ADVICE, CENTRAL_REFUSAL_ADVICE, IAccessRefusal, parseAccessRefusal, permissionRefusal, refusalResultFor
} from '../../common/aiAgentAccessRefusal.js';
import { ICodingToolContext, IPathRefusal, resolveAllowedPath } from '../../common/codingTools.js';

/*
 * CI-190 (ANYAG-0841): a call refused for access (a path outside the allowed folders, no folders, a permission not
 * ticked) says what is missing, where to add it and to stop; the AI Agent card ends the run when refusals repeat.
 */
suite('CI-190 access refusals', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const exists = new Set(['/proj', '/proj/a.txt', '/proj/.env', '/data', '/data/in', '/data/in/x.csv']);
	const realpath = async (p: string) => exists.has(p) ? p : undefined;
	const card: ICodingToolContext = { allowedFolders: ['/proj'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: CARD_FOLDERS_WHERE, whereToAddPermission: () => CARD_PERMISSIONS_WHERE, refusalAdvice: CARD_REFUSAL_ADVICE };

	test('path guard: outside / no folders are access refusals naming the folder to add; secrets are not', async () => {
		const outside = await resolveAllowedPath(posix, card, '/data/in/x.csv', realpath) as IPathRefusal;
		assert.deepStrictEqual(outside.refusal, { kind: 'folder', missing: '/data/in', whereToAdd: CARD_FOLDERS_WHERE, error: outside.error });
		const folder = await resolveAllowedPath(posix, card, '/data/in', realpath, 'folder') as IPathRefusal;
		assert.strictEqual(folder.refusal?.missing, '/data/in', 'a folder argument names the folder itself');
		const none = await resolveAllowedPath(posix, { ...card, allowedFolders: [] }, '/data/in/x.csv', realpath) as IPathRefusal;
		assert.match(none.error, /has no folders it may use yet/);
		assert.strictEqual(none.refusal?.missing, '/data/in');
		const secret = await resolveAllowedPath(posix, card, '/proj/.env', realpath) as IPathRefusal;
		assert.match(secret.error, /holds secrets/);
		assert.strictEqual(secret.refusal, undefined, 'a secret file is never an access refusal');
	});

	test('the tool result: structured, round-trips, carries where to add it and what to do', () => {
		const r: IAccessRefusal = { kind: 'folder', missing: '/data/in', whereToAdd: CARD_FOLDERS_WHERE, error: 'Refused: "/data/in/x.csv" is outside ...' };
		const text = refusalResultFor(card, r, { allowed_folders: ['/proj'] });
		const o = JSON.parse(text);
		assert.strictEqual(o.success, false);
		assert.strictEqual(o.refused, 'access');
		assert.strictEqual(o.missing_folder, '/data/in');
		assert.strictEqual(o.where_to_add, CARD_FOLDERS_WHERE);
		assert.strictEqual(o.what_to_do, CARD_REFUSAL_ADVICE);
		assert.match(o.what_to_do, /report_goal_not_reached/);
		assert.match(o.what_to_do, /never add folders or permissions yourself/);
		assert.deepStrictEqual(o.allowed_folders, ['/proj']);
		assert.deepStrictEqual(parseAccessRefusal(text), r);
		// Agent Central: its own advice (ask the user), no report tool
		const central = JSON.parse(refusalResultFor({ whereToAdd: 'Settings > "Agent Central: Coding Folders"' }, r));
		assert.strictEqual(central.what_to_do, CENTRAL_REFUSAL_ADVICE);
		assert.doesNotMatch(central.what_to_do, /report_goal_not_reached/);
	});

	test('permission refusal: the place of the permission; other errors are not refusals', () => {
		const p = permissionRefusal(card, 'files.read', 'Read files', 'Not run: ...');
		assert.deepStrictEqual(p, { kind: 'permission', missing: 'files.read', label: 'Read files', whereToAdd: CARD_PERMISSIONS_WHERE, error: 'Not run: ...' });
		assert.deepStrictEqual(parseAccessRefusal(refusalResultFor(card, p)), p);
		assert.strictEqual(permissionRefusal({ whereToAdd: 'X' }, 'commands.run', undefined, 'e').whereToAdd, 'X');
		assert.strictEqual(parseAccessRefusal('{"success": false, "error": "Refused: holds secrets"}'), undefined);
		assert.strictEqual(parseAccessRefusal('{"success": true}'), undefined);
		assert.strictEqual(parseAccessRefusal('Not run: plain text'), undefined);
		assert.strictEqual(parseAccessRefusal('{"refused": "access", "oops"'), undefined);
	});

	test('the plain sentence: what is missing and where to add it (no repeats)', () => {
		const f = (missing: string): IAccessRefusal => ({ kind: 'folder', missing, whereToAdd: CARD_FOLDERS_WHERE, error: `Refused: ${missing}` });
		assert.strictEqual(accessRefusalSentence([f('/data/in'), f('/data/in')]), 'The AI Agent may not use the folder "/data/in": add it under "Folders the agent may use" in the AI Agent settings, then run the card again.');
		assert.strictEqual(accessRefusalSentence([f('/a'), f('/b')]), 'The AI Agent may not use the folders "/a" and "/b": add them under "Folders the agent may use" in the AI Agent settings, then run the card again.');
		const perm = permissionRefusal(card, 'commands.run', 'Run commands', 'Not run: commands');
		assert.strictEqual(accessRefusalSentence([perm]), 'The AI Agent does not have the permission "Run commands" (commands.run): tick it under "Tools the agent may use" in the AI Agent settings, then run the card again.');
		assert.match(accessRefusalSentence([f('/a'), perm]), /^The AI Agent may not use the folder "\/a": add it under .*, and it does not have the permission "Run commands" \(commands\.run\): tick it under .*, then run the card again\.$/);
		assert.strictEqual(accessRefusalSentence([]), '');
	});

	test('the run error: sentence first, the raw refusals (and the agent\'s reason) as the original error', () => {
		const rs: IAccessRefusal[] = [1, 2, 2].map(n => ({ kind: 'folder', missing: '/data', whereToAdd: CARD_FOLDERS_WHERE, error: `Refused: "/data/${n}.txt" is outside` }));
		const err = accessRefusalError(rs, 'I cannot read the file.');
		const shown = explainAiAgentError('error', err);
		assert.match(shown.sentence, /^The AI Agent may not use the folder "\/data"/);
		assert.strictEqual(shown.original, 'The agent said: I cannot read the file.\nRefused: "/data/1.txt" is outside\nRefused: "/data/2.txt" is outside');
	});

	test('counting: refusals in the 3rd step stop the run; calls of one step count as one', () => {
		assert.strictEqual(AI_AGENT_ACCESS_REFUSAL_LIMIT, 3);
		const t = new AccessRefusalTracker();
		const r: IAccessRefusal = { kind: 'folder', missing: '/x', whereToAdd: '', error: 'e' };
		assert.strictEqual(t.record(1, undefined), false, 'calls before any refusal never count');
		assert.strictEqual(t.record(2, r), false);
		assert.strictEqual(t.record(2, r), false, 'the same step: sent before the model read the refusal');
		assert.strictEqual(t.record(2, r), false);
		assert.strictEqual(t.record(3, r), false);
		assert.strictEqual(t.record(4, r), true);
		assert.strictEqual(t.refusals.length, 5);
		assert.strictEqual(t.refusedSteps, 3);
	});

	test('counting: going on after being told to stop also ends the run', () => {
		assert.strictEqual(AI_AGENT_CALLS_AFTER_REFUSAL_LIMIT, 3);
		const t = new AccessRefusalTracker();
		t.record(1, { kind: 'permission', missing: 'files.read', whereToAdd: '', error: 'e' });
		assert.strictEqual(t.record(1, undefined), false, 'other calls of the same step are not "after"');
		assert.strictEqual(t.record(2, undefined), false);
		assert.strictEqual(t.record(3, undefined), false);
		assert.strictEqual(t.record(3, undefined), true);
		assert.strictEqual(t.callsAfterRefusal, 3);
		const none = new AccessRefusalTracker();
		for (let i = 0; i < 20; i++) {
			assert.strictEqual(none.record(i, undefined), false, 'a run with no refusal never stops for this');
		}
	});
});
