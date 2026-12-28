/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { secretEnvNamesToRemove } from '../../../../../platform/git/common/secretEnv.js';
import { AI_AGENT_TOOL_RESULT_LIMIT, aiAgentAllowedFolders, aiAgentConfigProblems, effectiveAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { fileChangeItem, setFileChange } from '../../common/aiAgentChanges.js';
import { allowedToolIds, DEFAULT_AI_AGENT_PERMISSIONS, normalizePermissions, permissionsOfTool, summarizePermissions } from '../../common/aiAgentToolGroups.js';
import { checkAiAgentToolCall } from '../../common/aiAgentGuard.js';
import {
	applyExactEdit, CODING_TOOL_IDS, codingToolsFor, commandNamesSecretFile, commandTimeoutSec, formatCommandResult, headTail, ICodingToolContext, isLikelySecretPath, numberedLines,
	resolveAllowedPath, unifiedDiff
} from '../../common/codingTools.js';
import { compactOlderToolResults, IShrinkableText, prepareToolResultForModel, shrinkToFit } from '../../common/toolResultFit.js';
import { AGENT_CENTRAL_TOOLS } from '../../../centeredChat/common/agentCentralTools.js';

/*
 * CI-188: the file and command tools of the AI Agent card and Agent Central: path guard, edit matching, output
 * shortening, environment stripping, limits, permissions, the file diff and the shortening of older tool results.
 */
suite('CI-188 coding tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// a tiny file system: real paths, with a link /proj/link -> /outside and /proj/lnk2 -> /proj/sub
	const exists = new Set(['/proj', '/proj/src', '/proj/src/a.ts', '/proj/.env', '/outside', '/outside/x.txt', '/proj/sub', '/other']);
	const links: Record<string, string> = { '/proj/link': '/outside', '/proj/lnk2': '/proj/sub' };
	const realpath = async (p: string): Promise<string | undefined> => {
		for (const [from, to] of Object.entries(links)) {
			if (p === from || p.startsWith(`${from}/`)) {
				const r = to + p.slice(from.length);
				return exists.has(r) ? r : undefined;
			}
		}
		return exists.has(p) ? p : undefined;
	};
	const ctx: ICodingToolContext = { allowedFolders: ['/proj'], protectedFolders: ['/proj/.agents-private'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'the card' };
	const guard = (raw: string) => resolveAllowedPath(posix, ctx, raw, realpath);

	test('path guard: inside, relative, outside, .., symlink escape, new files, secrets', async () => {
		assert.deepStrictEqual(await guard('/proj/src/a.ts'), { real: '/proj/src/a.ts', folder: '/proj' });
		assert.deepStrictEqual(await guard('src/a.ts'), { real: '/proj/src/a.ts', folder: '/proj' });
		assert.deepStrictEqual(await guard('src/new/b.ts'), { real: '/proj/src/new/b.ts', folder: '/proj' });
		assert.match((await guard('/outside/x.txt') as { error: string }).error, /outside the folders this AI Agent may use \("\/proj"\)/);
		assert.match((await guard('/proj/../outside/x.txt') as { error: string }).error, /outside the folders/);
		assert.match((await guard('../outside/x.txt') as { error: string }).error, /outside the folders/);
		assert.match((await guard('/proj/link/x.txt') as { error: string }).error, /outside the folders/, 'a link out of the folder');
		assert.match((await guard('/proj/link/new.txt') as { error: string }).error, /outside the folders/, 'a new file behind a link');
		assert.deepStrictEqual(await guard('/proj/lnk2'), { real: '/proj/sub', folder: '/proj' });
		assert.match((await guard('/proj/.env') as { error: string }).error, /holds secrets/);
		assert.match((await guard('/proj/.agents-private/x') as { error: string }).error, /AnyAgent's own data/);
		assert.match((await guard('') as { error: string }).error, /No path/);
		assert.match((await resolveAllowedPath(posix, { ...ctx, allowedFolders: [] }, '/proj/a', realpath) as { error: string }).error, /has no folders it may use yet/);
	});

	test('likely-secret files', () => {
		for (const p of ['/a/.env', '/a/.env.local', '/a/server.pem', '/a/tls.key', '/home/u/.ssh/config', '/home/u/.ssh/id_rsa', '/a/id_ed25519.pub', '/home/u/.anyagent/accounts/x.json', '/home/u/.aws/credentials', '/home/u/.netrc', '/Users/u/Library/Keychains/login.keychain-db']) {
			assert.ok(isLikelySecretPath(p), p);
		}
		for (const p of ['/a/env.ts', '/a/src/key.ts', '/a/keys.json', '/a/README.md', '/a/.envrc.md']) {
			assert.ok(!isLikelySecretPath(p), p);
		}
		assert.strictEqual(commandNamesSecretFile('cat .env'), '.env');
		assert.strictEqual(commandNamesSecretFile('cp ~/.ssh/id_rsa /tmp/x'), '~/.ssh/id_rsa');
		assert.strictEqual(commandNamesSecretFile('npm test -- --grep key'), undefined);
		assert.strictEqual(commandNamesSecretFile('python -m pytest -q'), undefined);
	});

	test('edit_file matching: exact and unique, else the number of matches', () => {
		assert.deepStrictEqual(applyExactEdit('a b a', 'b', 'c', false), { content: 'a c a', replaced: 1 });
		assert.deepStrictEqual(applyExactEdit('a b a', 'a', 'x', false), { error: 'old_text occurs 2 times in the file. Add more lines around it so it is unique, or set replace_all to true to replace all 2.', matches: 2 });
		assert.deepStrictEqual(applyExactEdit('a b a', 'a', 'x', true), { content: 'x b x', replaced: 2 });
		const missing = applyExactEdit('foo\n', 'bar', 'x', false) as { error: string; matches: number };
		assert.strictEqual(missing.matches, 0);
		assert.match(missing.error, /0 matches/);
		assert.match((applyExactEdit('  x = 1\n', 'x = 1\n  ', 'y', false) as { error: string }).error, /not found/);
		assert.match((applyExactEdit('abc', '', 'x', false) as { error: string }).error, /empty/);
		assert.match((applyExactEdit('abc', 'b', 'b', false) as { error: string }).error, /same/);
		// a $ in new_text is taken as it is (no replace patterns)
		assert.deepStrictEqual(applyExactEdit('a', 'a', '$&$1', false), { content: '$&$1', replaced: 1 });
	});

	test('CI-295: a text that is not in the file: the answer says where it was meant to be and which lines are not the same', () => {
		const said = (content: string, old: string) => (applyExactEdit(content, old, 'x', false) as { error: string }).error;
		const all = Array.from({ length: 36 }, (_, i) => i % 5 ? `\t\tawait step(${i}, 'name ${i}');` : '\t});');
		const file = ['// one', '// two', ...all, '// end'].join('\n');
		const wrong = all.map((l, i) => i === 32 ? l.replace('step(32', 'stepAfterRestart(32') : l);
		assert.strictEqual(said(file, wrong.join('\n')), `old_text was not found in the file (0 matches). The nearest place is line 3 to 38. 1 of 36 lines are not the same there:
Line 35 of the file: "\\t\\tawait step(32, 'name 32');"
You wrote:           "\\t\\tawait stepAfterRestart(32, 'name 32');"
If that is the place, take these lines as the file has them, or give only the few lines you change.`);
		// (one tab too many: seen, because the lines stand in quotes)
		assert.match(said('\tawait rec(1, () => {\n\t\tstop();\n', '\t\tawait rec(1, () => {\n\t\tstop();'), /line 1 to 2\. 1 of 2 lines are.*\nLine 1 of the file: "\\tawait rec\(1, \(\) => \{"\nYou wrote: {10}"\\t\\tawait/);
		// one long line with a name left out: found by its words, shown where it begins to differ
		const names = (n: number) => Array.from({ length: 40 }, (_, i) => `aLongName${i}`).filter((_, i) => i !== n).join(', ');
		const one = said(`import x from 'x';\nimport { ${names(-1)} } from './y.js';\n`, `import { ${names(30)} } from './y.js';`);
		assert.match(one, /nearest place is line 2\. 1 of 1 line is not the same there:\nLine 2 of the file: \.\.\. ".*aLongName30, aLongName31/);
		assert.ok(one.length < 800, one);
		// at most three lines are named
		assert.strictEqual(said(file, all.map((l, i) => i > 28 ? `${l} // mine` : l).join('\n')).match(/You wrote/g)?.length, 3);
		// nothing like it in the file: as before
		assert.match(said(file, 'class Other extends Thing {'), /\(0 matches\)\. Read the file again and copy the text exactly\.$/);
	});

	test('read: numbered lines, ranges and the note for the rest', () => {
		const r = numberedLines('one\ntwo\nthree\n', 2, 3);
		assert.strictEqual(r.text, '2: two\n3: three');
		assert.strictEqual(r.total, 3);
		const big = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join('\n');
		const n = numberedLines(big);
		assert.strictEqual(n.from, 1);
		assert.ok(n.to < 3000);
		assert.match(n.note!, new RegExp(`Read the rest with start_line ${n.to + 1}`));
	});

	test('AI-07 read: a page is never longer than what a card gives the model, so it gets every line it is told of', () => {
		const rows = (n: number, value: string) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `${i}`, k: 'v', n: value })), undefined, '\t');
		for (const text of [rows(900, 'a"b'), rows(40, '"\t\\'.repeat(200)), `${'\t'.repeat(15_000)}\nlast`, `${'"'.repeat(50_000)}\n${'x'.repeat(50_000)}\nlast`, '\u0001'.repeat(16_000)]) {
			const all = text.split('\n');
			let from = 1;
			for (let pages = 0; from <= all.length; pages++) {
				assert.ok(pages < all.length + 1, 'it gets on');
				const n = numberedLines(text, from);
				const result = JSON.stringify({ success: true, path: `/p/${'folder/'.repeat(30)}d.json`, lines: `${n.from}-${n.to} of ${n.total}`, content: n.text, note: n.note }, undefined, 2);
				assert.strictEqual(prepareToolResultForModel(result, AI_AGENT_TOOL_RESULT_LIMIT).text, result, `${result.length} characters`);
				const whole = all.slice(n.from - 1, n.to).map((l, i) => `${n.from + i}: ${l}`).join('\n');
				assert.deepStrictEqual([n.from, n.to >= n.from, !!n.cut], [from, true, n.text !== whole]);
				from = n.to + 1;
			}
		}
	});

	test('command output: head and tail with the size; timeouts', () => {
		const long = `START${'x'.repeat(50000)}END`;
		const h = headTail(long, 1000);
		assert.ok(h.text.startsWith('START') && h.text.endsWith('END'));
		assert.match(h.text, /characters left out here/);
		const r = formatCommandResult({ exitCode: 1, stdout: long, stderr: 'boom', durationMs: 5, timedOut: false, stdoutBytes: long.length, stderrBytes: 4 }, 'npm test', '/proj', 120);
		assert.strictEqual(r.success, false);
		assert.strictEqual(r.exit_code, 1);
		assert.match(String(r.status), /exit code 1/);
		assert.ok(String(r.stdout).endsWith('END'));
		assert.match(String(r.output_size), /stdout 50008 bytes/);
		assert.match(String(formatCommandResult({ exitCode: 124, stdout: '', stderr: '', durationMs: 5, timedOut: true }, 'sleep 9', '/p', 2).status), /time limit of 2 s/);
		assert.strictEqual(commandTimeoutSec(undefined), 120);
		assert.strictEqual(commandTimeoutSec(99999), 1800);
		assert.strictEqual(commandTimeoutSec('30'), 30);
	});

	test('environment: secret-looking names are removed unless listed', () => {
		const env = { PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'k', GITHUB_TOKEN: 't', NPM_TOKEN: 'n', DB_PASSWORD: 'p', LANG: 'en', KEY: 'x', MONKEY: 'ok' };
		assert.deepStrictEqual(secretEnvNamesToRemove(env).sort(), ['DB_PASSWORD', 'GITHUB_TOKEN', 'KEY', 'NPM_TOKEN', 'OPENAI_API_KEY']);
		assert.deepStrictEqual(secretEnvNamesToRemove(env, ['npm_token']).sort(), ['DB_PASSWORD', 'GITHUB_TOKEN', 'KEY', 'OPENAI_API_KEY']);
	});

	test('limits (CI-191): the user\'s numbers are used as typed, with any permissions; only minimums and time up to 24 h', () => {
		const normal = effectiveAiAgentConfig(pickAiAgentConfig({ agentMaxSteps: 499, agentTimeLimitSec: 9000 }), {});
		assert.deepStrictEqual([normal.agentMaxSteps, normal.agentTimeLimitSec], [499, 9000]);
		const coding = effectiveAiAgentConfig(pickAiAgentConfig({ agentTools: ['files.read', 'commands.run'], agentMaxSteps: 499, agentTimeLimitSec: 9000 }), {});
		assert.deepStrictEqual([coding.agentMaxSteps, coding.agentTimeLimitSec], [499, 9000]);
		const capped = effectiveAiAgentConfig(pickAiAgentConfig({ agentTools: ['files.read'], agentMaxSteps: 9999, agentTimeLimitSec: 99999 }), {});
		assert.deepStrictEqual([capped.agentMaxSteps, capped.agentTimeLimitSec], [9999, 86400]);
		assert.deepStrictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ agentMaxSteps: 0.2, agentMaxTokens: 50, agentTimeLimitSec: 3 }), {}).agentMaxTokens, 10000);
		// defaults: no step limit, 1200 s
		assert.deepStrictEqual([coding.agentMaxSteps, effectiveAiAgentConfig(pickAiAgentConfig({ agentTools: ['files.read'] }), {}).agentMaxSteps], [499, undefined]);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: 300, agentMaxTokens: 90000000 }), []);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: 300, agentTimeLimitSec: 14400, agentTools: ['commands.run'] }), []);
		assert.match(aiAgentConfigProblems({ agentMaxTokens: 500 })[0], /must be 0 \(no limit\) or at least 10000/);
		assert.match(aiAgentConfigProblems({ agentTimeLimitSec: 90000 })[0], /must be 0 \(no limit\) or a number from 10 to 86400/);
	});

	test('permissions: new IDs, old cards keep their defaults, tools per permission', () => {
		assert.deepStrictEqual(normalizePermissions(['files.read', 'commands.run', 'tickets.read', 'nope']), ['tickets.read', 'files.read', 'commands.run']);
		assert.deepStrictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'x' }), {}).agentTools, [...DEFAULT_AI_AGENT_PERMISSIONS]);
		// CI-202: Read files is a default; changing files and commands are not
		assert.ok(DEFAULT_AI_AGENT_PERMISSIONS.includes('files.read') && !DEFAULT_AI_AGENT_PERMISSIONS.some(p => (p.startsWith('files.') && p !== 'files.read') || p.startsWith('commands.')));
		assert.deepStrictEqual(aiAgentConfigProblems({ agentTools: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'] }), []);
		// CI-193: "Read files" also gives anyagent_explore (the look-up helper on the Fast model); CI-192: and the project map tools
		assert.deepStrictEqual([...allowedToolIds(['files.read'])].sort(), ['anyagent_explore', 'anyagent_file_outline', 'anyagent_find_symbol', 'anyagent_list_files', 'anyagent_look_at_image', 'anyagent_project_map', 'anyagent_read_file', 'anyagent_search_files']);
		assert.deepStrictEqual(permissionsOfTool('anyagent_write_file').map(p => p.id), ['files.create', 'files.change']);
		assert.deepStrictEqual(codingToolsFor(['commands.run']), ['anyagent_run_command']);
		assert.match(summarizePermissions(['tickets.read', 'files.read', 'files.change', 'commands.run']), /Files: read, change · Commands: run/);
		// every coding tool is in Agent Central's list and in a permission
		for (const id of CODING_TOOL_IDS) {
			assert.ok(AGENT_CENTRAL_TOOLS.some(t => t.id === id), id);
			assert.ok(permissionsOfTool(id).length > 0, id);
		}
	});

	test('the card guard: not ticked is refused; ticked coding tools are left to the path guard', async () => {
		const g = { permissions: ['tickets.read'] as never, scope: 'children' as const, cardLabel: 'A', workspaceFolder: '/ws', workspaceCode: 'WS', chainTicketIds: [], resolveTicketFolder: async () => undefined };
		assert.match((await checkAiAgentToolCall(g, 'anyagent_read_file', { path: '/elsewhere/a' }))!, /"Read files" is not ticked/);
		assert.strictEqual(await checkAiAgentToolCall({ ...g, permissions: ['files.read'] as never }, 'anyagent_read_file', { path: '/elsewhere/a' }), undefined);
	});

	test('allowed folders: the workspace folder unless turned off, plus the added ones', () => {
		const c = (o: object) => effectiveAiAgentConfig(pickAiAgentConfig(o), {});
		assert.deepStrictEqual(aiAgentAllowedFolders(c({}), '/ws'), ['/ws']);
		assert.deepStrictEqual(aiAgentAllowedFolders(c({ agentFolders: ['/code/app/', '/ws'] }), '/ws'), ['/ws', '/code/app']);
		assert.deepStrictEqual(aiAgentAllowedFolders(c({ agentFolders: ['/code/app'], agentUseWorkspaceFolder: false }), '/ws'), ['/code/app']);
	});

	test('file changes: diff, kinds, created then deleted is no change', () => {
		const d = unifiedDiff('src/a.py', 'a\nb\nc\n', 'a\nB\nc\nd\n');
		assert.strictEqual(d.added, 2);
		assert.strictEqual(d.removed, 1);
		assert.match(d.diff, /^--- a\/src\/a\.py\n\+\+\+ b\/src\/a\.py\n@@ -1,3 \+1,4 @@\n a\n-b\n\+B\n c\n\+d$/);
		const created = fileChangeItem('/p/n.py', undefined, 'x\n', 'anyagent_write_file', unifiedDiff('n.py', undefined, 'x\n'));
		assert.strictEqual(created!.kind, 'file_created');
		assert.strictEqual(created!.title, 'n.py');
		assert.strictEqual(fileChangeItem('/p/src/a.py', 'a', 'b', 'anyagent_edit_file', unifiedDiff('src/a.py', 'a', 'b'), 'src/a.py')!.title, 'src/a.py');
		assert.match(created!.diff!, /--- \/dev\/null/);
		let list = setFileChange([], '/p/n.py', created);
		list = setFileChange(list, '/p/n.py', fileChangeItem('/p/n.py', undefined, undefined, 'anyagent_delete_file', unifiedDiff('n.py', undefined, undefined)));
		assert.deepStrictEqual(list, []);
		assert.strictEqual(fileChangeItem('/p/a', 'x', undefined, 'anyagent_delete_file', unifiedDiff('a', 'x', undefined))!.kind, 'file_deleted');
	});

	test('older long tool results are shortened, the newest stay full', () => {
		const texts = ['A'.repeat(5000), 'B'.repeat(5000), 'C'.repeat(100), 'D'.repeat(5000)];
		const parts: IShrinkableText[] = texts.map((_, i) => ({ kind: 'tool_result', get: () => texts[i], set: t => { texts[i] = t; } }));
		assert.strictEqual(compactOlderToolResults(parts, { keepRecent: 2, maxChars: 1000 }), 2);
		assert.ok(texts[0].startsWith('A'.repeat(1000)) && /This older tool result was shortened/.test(texts[0]));
		assert.strictEqual(texts[3], 'D'.repeat(5000));
		assert.strictEqual(texts[2], 'C'.repeat(100));
		// idempotent; and a request far under the limit is otherwise untouched
		assert.strictEqual(compactOlderToolResults(parts, { keepRecent: 2, maxChars: 1000 }), 0);
		const r = shrinkToFit(parts, 0, 1000000, { keepRecent: 2, maxChars: 1000 });
		assert.strictEqual(r.toolResultsShortened, 0);
	});
});
