/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ExistingWorkspaceAddDecision } from '../../common/workspaceAddExisting.js';
import { describeWorkspaceRequestPass, describeWorkspaceRequestRecord, isPendingWorkspaceRequestFile, IWorkspaceRequestAddOutcome, IWorkspaceRequestRecord, parseWorkspaceRequest, processWorkspaceRequestInbox, toWorkspaceRequestOutcome, validateWorkspaceRequestPath, WORKSPACE_REQUEST_MAX_BYTES } from '../../common/workspaceRequests.js';

suite('workspaceRequests (CI-113)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('validateWorkspaceRequestPath', () => {
		test('absolute local paths are accepted, trailing separators removed', () => {
			assert.deepStrictEqual(validateWorkspaceRequestPath('/Users/me/Documents/Stock-Research/', false), { ok: true, path: '/Users/me/Documents/Stock-Research' });
			assert.deepStrictEqual(validateWorkspaceRequestPath('  /a b/c  ', false), { ok: true, path: '/a b/c' });
			assert.deepStrictEqual(validateWorkspaceRequestPath('C:\\Work\\WS\\', true), { ok: true, path: 'C:\\Work\\WS' });
			assert.deepStrictEqual(validateWorkspaceRequestPath('C:\\', true), { ok: true, path: 'C:\\' });
		});

		test('relative, ~, URL, network, dot segments, control characters and non-strings are refused', () => {
			const refused = (v: unknown, win = false) => !validateWorkspaceRequestPath(v, win).ok;
			assert.ok(refused('relative/folder'));
			assert.ok(refused('~/Documents/WS'));
			assert.ok(refused('file:///Users/me/WS'));
			assert.ok(refused('https://example.com/x'));
			assert.ok(refused('//server/share'));
			assert.ok(refused('\\\\server\\share', true));
			assert.ok(refused('/Users/me/../other'));
			assert.ok(refused('/Users/./me'));
			assert.ok(refused('/Users/me\nrm -rf'));
			assert.ok(refused('/Users/me', true), 'a POSIX path is not absolute on Windows');
			assert.ok(refused(''));
			assert.ok(refused(42));
			assert.ok(refused(undefined));
		});
	});

	suite('parseWorkspaceRequest', () => {
		test('a valid add request (action case-insensitive, requestedBy cleaned)', () => {
			const r = parseWorkspaceRequest(JSON.stringify({ action: 'Add', path: '/ws/A', requestedBy: '  AI\tAgent ', at: '2026-12-02T21:00:00Z' }), false);
			assert.deepStrictEqual(r, { ok: true, request: { action: 'add', path: '/ws/A', requestedBy: 'AI Agent', at: '2026-12-02T21:00:00Z' } });
		});

		test('requestedBy and at are optional; a long requestedBy is shortened', () => {
			const r = parseWorkspaceRequest('{"action":"add","path":"/ws/A"}', false);
			assert.deepStrictEqual(r, { ok: true, request: { action: 'add', path: '/ws/A', requestedBy: undefined, at: undefined } });
			const long = parseWorkspaceRequest(JSON.stringify({ action: 'add', path: '/ws/A', requestedBy: 'x'.repeat(500) }), false);
			assert.ok(long.ok && long.request.requestedBy!.length === 80);
		});

		test('not JSON / not an object / no action / unknown action / bad path give a clear error and keep the readable fields', () => {
			const notJson = parseWorkspaceRequest('{"action": "add", "path": ', false);
			assert.ok(!notJson.ok && notJson.notJson && /not valid JSON/.test(notJson.error));
			const arr = parseWorkspaceRequest('[1,2]', false);
			assert.ok(!arr.ok && /one JSON object/.test(arr.error));
			const noAction = parseWorkspaceRequest('{"path":"/ws/A"}', false);
			assert.ok(!noAction.ok && /no "action"/.test(noAction.error) && noAction.fields.path === '/ws/A');
			const remove = parseWorkspaceRequest('{"action":"remove","path":"/ws/A","requestedBy":"bot"}', false);
			assert.ok(!remove.ok && /Unknown action "remove"\. Only "add" is supported/.test(remove.error));
			assert.deepStrictEqual(!remove.ok && remove.fields, { action: 'remove', path: '/ws/A', requestedBy: 'bot', at: undefined });
			const rel = parseWorkspaceRequest('{"action":"add","path":"ws/A"}', false);
			assert.ok(!rel.ok && /not an absolute path/.test(rel.error));
		});
	});

	test('isPendingWorkspaceRequestFile: *.json only, not hidden, not .tmp', () => {
		assert.ok(isPendingWorkspaceRequestFile('20261202-210000-ab12.json'));
		assert.ok(isPendingWorkspaceRequestFile('X.JSON'));
		assert.ok(!isPendingWorkspaceRequestFile('x.json.tmp'));
		assert.ok(!isPendingWorkspaceRequestFile('.x.json'));
		assert.ok(!isPendingWorkspaceRequestFile('processed'));
	});

	test('toWorkspaceRequestOutcome and the notification text', () => {
		const ws = { path: '/ws/L', name: 'L', code: 'L' };
		assert.deepStrictEqual(toWorkspaceRequestOutcome({ kind: 'add', readded: false }), { status: 'ok', outcome: 'added' });
		assert.deepStrictEqual(toWorkspaceRequestOutcome({ kind: 'add', readded: true }), { status: 'ok', outcome: 'addedBack' });
		assert.deepStrictEqual(toWorkspaceRequestOutcome({ kind: 'alreadyListed', workspace: ws }), { status: 'ok', outcome: 'alreadyListed' });
		assert.deepStrictEqual(toWorkspaceRequestOutcome({ kind: 'codeClash', workspace: ws, code: 'L' }), { status: 'error', outcome: 'codeClash' });
		assert.deepStrictEqual(toWorkspaceRequestOutcome({ kind: 'notWorkspace' }), { status: 'error', outcome: 'notWorkspace' });
		const base = { file: 'a.json', account: 'me@x.com', processedAt: 'now', message: 'm' };
		const added: IWorkspaceRequestRecord = { ...base, status: 'ok', outcome: 'added', requestedBy: 'AI Agent', workspace: { name: 'Stock Research', path: '/x' } };
		assert.deepStrictEqual(describeWorkspaceRequestRecord(added), { severity: 'info', message: 'Workspace \'Stock Research\' was added (requested by AI Agent).' });
		assert.strictEqual(describeWorkspaceRequestRecord({ ...added, requestedBy: undefined }).message, 'Workspace \'Stock Research\' was added.');
		assert.deepStrictEqual(describeWorkspaceRequestRecord({ ...base, status: 'error', outcome: 'codeClash', message: 'its code is used' }), { severity: 'warning', message: 'A workspace request was not applied: its code is used' });
	});

	test('describeWorkspaceRequestPass: one notification each for a few requests, one summary for many', () => {
		const base = { account: 'me', processedAt: 'now', message: 'm' };
		const ok = (i: number): IWorkspaceRequestRecord => ({ ...base, file: `${i}.json`, status: 'ok', outcome: 'added', workspace: { name: `W${i}`, path: `/w${i}` } });
		const bad = (i: number): IWorkspaceRequestRecord => ({ ...base, file: `b${i}.json`, status: 'error', outcome: 'notWorkspace', message: `reason ${i}.` });
		const few = describeWorkspaceRequestPass([ok(1), bad(1)], '/inbox/processed');
		assert.deepStrictEqual(few.map(n => [n.severity, n.message]), [['info', 'Workspace \'W1\' was added.'], ['warning', 'A workspace request was not applied: reason 1.']]);
		const many = describeWorkspaceRequestPass([ok(1), ok(2), bad(1), bad(2)], '/inbox/processed');
		assert.strictEqual(many.length, 1);
		assert.strictEqual(many[0].severity, 'warning');
		assert.strictEqual(many[0].message, '4 workspace requests were handled: 2 applied (\'W1\', \'W2\'), 2 not applied. First reason: reason 1. All results are in /inbox/processed.');
		assert.strictEqual(describeWorkspaceRequestPass([ok(1), ok(2), ok(3), ok(4)], '/p')[0].severity, 'info');
	});

	suite('processWorkspaceRequestInbox', () => {
		const disposables = new DisposableStore();
		let fileService: FileService;
		const inbox = URI.file('/home/.anyagent/workspace_requests');
		const processed = (name: string) => URI.joinPath(inbox, 'processed', name);
		const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
		const readJson = async (uri: URI) => JSON.parse((await fileService.readFile(uri)).value.toString());
		let added: string[];
		const decisions = new Map<string, IWorkspaceRequestAddOutcome>();
		const later = () => new Date(Date.now() + 60000);
		const deps = (now: () => Date = later) => ({
			fileService, inbox, isWindows: false, account: 'me@x.com', now,
			add: async (folder: URI): Promise<IWorkspaceRequestAddOutcome> => {
				added.push(folder.path);
				const d = decisions.get(folder.path);
				if (!d) {
					throw new Error('boom');
				}
				return d;
			}
		});
		const decide = (path: string, decision: ExistingWorkspaceAddDecision, extra: Partial<IWorkspaceRequestAddOutcome> = {}) =>
			decisions.set(path, { decision, message: `msg ${decision.kind}`, workspacePath: path, ...extra });

		setup(async () => {
			fileService = disposables.add(new FileService(new NullLogService()));
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
			added = [];
			decisions.clear();
			for (const p of ['/ws/A', '/ws/B', '/ws/Clash', '/ws/Plain']) {
				await fileService.createFolder(URI.file(p));
			}
			await write(URI.file('/ws/file.txt'), 'x');
		});
		teardown(() => disposables.clear());

		test('no inbox folder: nothing happens', async () => {
			const r = await processWorkspaceRequestInbox({ ...deps(), inbox: URI.file('/nowhere') });
			assert.deepStrictEqual(r, { records: [], deferred: [], stuck: [] });
		});

		test('valid, already listed, clash and not-a-workspace requests: records written to processed/, requests removed, oldest first', async () => {
			decide('/ws/A', { kind: 'add', readded: false }, { name: 'Stock A', code: 'STA' });
			decide('/ws/B', { kind: 'alreadyListed', workspace: { path: '/ws/B', name: 'B' } }, { name: 'B', code: 'BB' });
			decide('/ws/Clash', { kind: 'codeClash', workspace: { path: '/ws/L', name: 'L', code: 'STA' }, code: 'STA' }, { workspacePath: '/ws/L' });
			decide('/ws/Plain', { kind: 'notWorkspace' }, { workspacePath: undefined, suggestionPath: '/ws/Plain/Inner' });
			await write(URI.joinPath(inbox, '2-b.json'), '{"action":"add","path":"/ws/B"}');
			await write(URI.joinPath(inbox, '1-a.json'), '{"action":"add","path":"/ws/A","requestedBy":"AI Agent","at":"t0"}');
			await write(URI.joinPath(inbox, '3-clash.json'), '{"action":"add","path":"/ws/Clash"}');
			await write(URI.joinPath(inbox, '4-plain.json'), '{"action":"add","path":"/ws/Plain"}');
			await write(URI.joinPath(inbox, 'partial.json.tmp'), '{"act');

			const r = await processWorkspaceRequestInbox(deps());
			assert.deepStrictEqual(added, ['/ws/A', '/ws/B', '/ws/Clash', '/ws/Plain']);
			assert.deepStrictEqual(r.records.map(x => [x.file, x.status, x.outcome]), [
				['1-a.json', 'ok', 'added'], ['2-b.json', 'ok', 'alreadyListed'], ['3-clash.json', 'error', 'codeClash'], ['4-plain.json', 'error', 'notWorkspace']
			]);
			const a = await readJson(processed('1-a.json'));
			assert.strictEqual(a.status, 'ok');
			assert.strictEqual(a.message, 'msg add');
			assert.deepStrictEqual(a.workspace, { name: 'Stock A', code: 'STA', path: '/ws/A' });
			assert.strictEqual(a.requestedBy, 'AI Agent');
			assert.strictEqual(a.at, 't0');
			assert.strictEqual(a.account, 'me@x.com');
			const clash = await readJson(processed('3-clash.json'));
			assert.strictEqual(clash.workspace, undefined);
			assert.strictEqual(clash.conflictsWith, '/ws/L');
			assert.strictEqual((await readJson(processed('4-plain.json'))).suggestion, '/ws/Plain/Inner');
			for (const n of ['1-a.json', '2-b.json', '3-clash.json', '4-plain.json']) {
				assert.ok(!await fileService.exists(URI.joinPath(inbox, n)), `${n} removed from the inbox`);
			}
			assert.ok(await fileService.exists(URI.joinPath(inbox, 'partial.json.tmp')), 'a .tmp file is left alone');
			// a second pass finds nothing
			assert.strictEqual((await processWorkspaceRequestInbox(deps())).records.length, 0);
		});

		test('invalid requests are recorded with their error and never reach the add step', async () => {
			await write(URI.joinPath(inbox, 'bad-json.json'), 'not json at all');
			await write(URI.joinPath(inbox, 'unknown.json'), '{"action":"delete","path":"/ws/A"}');
			await write(URI.joinPath(inbox, 'relative.json'), '{"action":"add","path":"ws/A"}');
			await write(URI.joinPath(inbox, 'missing.json'), '{"action":"add","path":"/ws/Missing"}');
			await write(URI.joinPath(inbox, 'file.json'), '{"action":"add","path":"/ws/file.txt"}');
			await write(URI.joinPath(inbox, 'huge.json'), JSON.stringify({ action: 'add', path: '/ws/A', pad: 'x'.repeat(WORKSPACE_REQUEST_MAX_BYTES) }));
			const r = await processWorkspaceRequestInbox(deps());
			assert.deepStrictEqual(added, []);
			const byFile = Object.fromEntries(r.records.map(x => [x.file, x]));
			assert.strictEqual(byFile['bad-json.json'].outcome, 'invalidRequest');
			assert.strictEqual(byFile['bad-json.json'].raw, 'not json at all');
			assert.match(byFile['unknown.json'].message, /Unknown action "delete"/);
			assert.strictEqual(byFile['unknown.json'].action, 'delete');
			assert.match(byFile['relative.json'].message, /not an absolute path/);
			assert.strictEqual(byFile['missing.json'].outcome, 'folderNotFound');
			assert.match(byFile['missing.json'].message, /does not exist/);
			assert.match(byFile['file.json'].message, /is a file, not a folder/);
			assert.match(byFile['huge.json'].message, /too large/);
			assert.ok(r.records.every(x => x.status === 'error'));
			assert.strictEqual((await fileService.resolve(URI.joinPath(inbox, 'processed'))).children?.length, 6);
		});

		test('a failing add is recorded as failed', async () => {
			await write(URI.joinPath(inbox, 'x.json'), '{"action":"add","path":"/ws/A"}');
			const r = await processWorkspaceRequestInbox(deps());
			assert.strictEqual(r.records[0].outcome, 'failed');
			assert.match(r.records[0].message, /could not be added: boom/);
		});

		test('a request still being written (not JSON, just changed) is deferred, then handled once settled', async () => {
			await write(URI.joinPath(inbox, 'young.json'), '{"action": "add", "pa');
			const first = await processWorkspaceRequestInbox(deps(() => new Date()));
			assert.deepStrictEqual(first.deferred, ['young.json']);
			assert.strictEqual(first.records.length, 0);
			assert.ok(await fileService.exists(URI.joinPath(inbox, 'young.json')));
			const second = await processWorkspaceRequestInbox(deps());
			assert.strictEqual(second.records[0].outcome, 'invalidRequest');
		});

		test('skipped names are left alone', async () => {
			await write(URI.joinPath(inbox, 'stuck.json'), '{"action":"add","path":"/ws/A"}');
			const r = await processWorkspaceRequestInbox({ ...deps(), skip: new Set(['stuck.json']) });
			assert.strictEqual(r.records.length, 0);
			assert.deepStrictEqual(added, []);
		});
	});
});
