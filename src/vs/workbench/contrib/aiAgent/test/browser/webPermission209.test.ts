/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { webAnsweredRequests } from '../../../centeredChat/common/webAnsweredRequests.js';
import { buildPermissionRequest, buildProtectedRequest, buildScopeRequest, buildWaitRequest, IPermissionRequest } from '../../common/permissionRequest.js';
import { registerLeftOut } from '../../common/leftOutCalls.js';
import { AgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { aiAgentLiveRuns } from '../../browser/aiAgentLiveRuns.js';
import { askCardPermission, permissionRequests } from '../../browser/permissionRequests.js';
import { RunLogProtection } from '../../browser/runLogProtection.js';
import { webPermissionAnswers } from '../../browser/webPermissionAnswers.js';

suite('UI-209: the requests of AI Agent cards answered from AnyAgent Web', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const CARD = '/w/T-1#agent';
	const NODE = 'workflow:run_1#n1#agent';
	const HOME = '/Users/u';

	teardown(() => {
		permissionRequests.all().forEach(r => permissionRequests.answer(r.id, { answer: 'cancelled' }));
	});

	const folderRequest = (id: string, key = CARD): IPermissionRequest => buildPermissionRequest({
		id, key, asker: 'card', who: 'AI Agent "Reader"', refusal: { kind: 'folder', missing: `${HOME}/notes`, whereToAdd: 'Permissions', error: 'refused' },
		tool: 'anyagent_read_file', args: { path: `${HOME}/notes/a.md`, key: 'api_key=abcdef123456' }, why: 'to read the notes'
	});
	const protectedRequest = (id: string, o: { waitMs?: number; why?: string } = {}): IPermissionRequest => buildProtectedRequest({
		id, key: CARD, asker: 'card', who: 'AI Agent "Reader"', tool: 'anyagent_read_file', args: { path: `${HOME}/p/.env` },
		hit: { entry: 'builtin:env', path: `${HOME}/p/.env`, project: `${HOME}/p`, access: 'read' }, neutralFolder: `${HOME}/p`, ...o
	});

	function permissionService(s: Pick<DisposableStore, 'add'>): AgentPermissionsService {
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, s.add(new FileService(new NullLogService())));
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, s.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: () => URI.file(HOME) } as unknown as IPathService);
		const identity = s.add(new Emitter<IAnyAgentIdentityChange>());
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		return s.add(inst.createInstance(AgentPermissionsService));
	}

	test('a folder request of a card: the computer\'s words and buttons, the whole call, a hidden value is said', () => {
		const r = folderRequest('f1');
		void permissionRequests.ask(r, CancellationToken.None);
		const w = webPermissionAnswers.state(CARD, HOME).permission!;
		assert.strictEqual(w.heading, 'Outside this project');
		assert.strictEqual(w.sentence, r.sentence.split(HOME).join('~'));
		assert.strictEqual(w.why, 'to read the notes');
		assert.deepStrictEqual(w.buttons.map(b => b.label), ['Allow once', 'Always allow: add folder ~/notes (read and change)', 'Don\'t allow']);
		assert.match(w.details!.text, /~\/notes\/a\.md/);
		assert.ok(!w.details!.text.includes('abcdef123456'));
		assert.strictEqual(w.masked, true);
		assert.ok(!/notes/.test(webPermissionAnswers.state(CARD, HOME, t => t.split('notes').join('[left out]')).permission!.details!.text), 'what the run got from a protected location is masked');
		assert.deepStrictEqual(webPermissionAnswers.state(NODE, HOME), {}, 'another card has nothing to answer');
	});

	test('the first answer wins; an answer reaches only the request it names', async () => {
		const first = permissionRequests.ask(folderRequest('a1'), CancellationToken.None);
		const other = permissionRequests.ask(folderRequest('a2', NODE), CancellationToken.None);
		assert.throws(() => webPermissionAnswers.answer(CARD, 'a2', 'once'), /not waiting any more/, 'the key of another card');
		assert.throws(() => webPermissionAnswers.answer(CARD, 'a1', 'run_now'), /no such button/);
		assert.deepStrictEqual(webPermissionAnswers.answer(CARD, 'a1', 'once'), { answered: true });
		assert.deepStrictEqual(await first, { answer: 'once' });
		assert.strictEqual(webAnsweredRequests.suffix('a1'), ' Answered on AnyAgent Web.');
		assert.throws(() => webPermissionAnswers.answer(CARD, 'a1', 'deny'), /Answered on AnyAgent Web\./);
		assert.ok(permissionRequests.isWaiting('a2'));
		permissionRequests.answer('a2', { answer: 'deny' });
		assert.deepStrictEqual(await other, { answer: 'deny' });
		assert.deepStrictEqual(webPermissionAnswers.state(NODE, HOME).permission_answered, { id: 'a2', by: 'your computer' });
		assert.throws(() => webPermissionAnswers.answer(NODE, 'a2', 'once'), /Answered on your computer\./);
		assert.strictEqual(webAnsweredRequests.suffix('a2'), '');
		assert.throws(() => webPermissionAnswers.answer(NODE, 'nope', 'once'), /not waiting any more/);
	});

	test('an answer on the web closes the computer\'s notification', async () => {
		let closed = 0;
		const onDidClose = store.add(new Emitter<void>());
		const notifications = { prompt: () => ({ onDidClose: onDidClose.event, close: () => { closed++; onDidClose.fire(); }, updateMessage: () => { }, updateActions: () => { } }) } as unknown as INotificationService;
		const asked = askCardPermission(notifications, folderRequest('n1'), CancellationToken.None, 5);
		await new Promise(r => setTimeout(r, 60));
		assert.strictEqual(closed, 0);
		webPermissionAnswers.answer(CARD, 'n1', 'always');
		assert.deepStrictEqual(await asked, { answer: 'always' });
		await Promise.resolve();
		assert.strictEqual(closed, 1);
	});

	test('the "whole workspace" request and a run that stops', async () => {
		const scope = permissionRequests.ask(buildScopeRequest({ id: 's1', key: CARD, who: 'AI Agent "Reader"', tool: 'anyagent_update_ticket', args: { ticket_id: 'X-1' }, error: 'outside' }), CancellationToken.None);
		assert.deepStrictEqual(webPermissionAnswers.state(CARD, HOME).permission!.buttons.map(b => b.action), ['once', 'always', 'deny']);
		webPermissionAnswers.answer(CARD, 's1', 'deny');
		assert.deepStrictEqual(await scope, { answer: 'deny' });
		const cts = store.add(new CancellationTokenSource());
		const stopped = permissionRequests.ask(folderRequest('s2'), cts.token);
		cts.cancel();
		assert.deepStrictEqual(await stopped, { answer: 'cancelled' });
		assert.throws(() => webPermissionAnswers.answer(CARD, 's2', 'once'));
	});

	test('a protected location: no path before the PIN, not even in the AI\'s reason; Pause; the PIN checked here; the grant', async () => {
		const svc = permissionService(store);
		assert.strictEqual(await svc.setPin('482913', '482913'), '');
		void permissionRequests.ask(protectedRequest('p1', { waitMs: 60_000, why: `I need ${HOME}/p/.env and then .env again` }), CancellationToken.None);
		const w = webPermissionAnswers.state(CARD, HOME).permission!;
		assert.ok(!/\.env|\/p\b/.test(JSON.stringify(w)), JSON.stringify(w));
		assert.strictEqual(w.why, 'I need the protected location and then the protected location again');
		assert.ok(w.countdown?.ms);
		assert.deepStrictEqual(webPermissionAnswers.answer(CARD, 'p1', 'pause'), { paused: true });
		assert.strictEqual(webPermissionAnswers.state(CARD, HOME).permission!.countdown?.ms, undefined);
		const target = { type: 'request' as const, id: 'p1' };
		assert.throws(() => webPermissionAnswers.answer(CARD, 'p1', 'once'), /no such button/);
		await assert.rejects(webPermissionAnswers.grant(CARD, target, { entries: ['builtin:env'], duration: 'always', scope: 'project' }), /Enter your PIN again first/);
		assert.deepStrictEqual(await webPermissionAnswers.access(CARD, target, undefined, false, HOME), { has_pin: true, locked: false });
		const wrong = await webPermissionAnswers.access(CARD, target, '000000', false, HOME);
		assert.match(wrong.message!, /^Wrong PIN\. 4 tries left/);
		assert.strictEqual(wrong.panel, undefined);
		await assert.rejects(webPermissionAnswers.access(NODE, target, '482913', false, HOME), /not waiting any more/, 'not with another card\'s key');
		assert.ok(permissionRequests.isWaiting('p1'));
	}).timeout(10_000);

	test('the right PIN gives the panel; its choice answers the request once; the 10 s card and the left-out call too', async () => {
		const svc = permissionService(store);
		assert.strictEqual(await svc.setPin('482913', '482913'), '');
		const entry = `${HOME}/p/Vault`;
		await svc.addEntry(entry);
		const id = svc.entries().find(e => !e.id.startsWith('builtin'))!.id;
		const target = { type: 'request' as const, id: 'w1' };
		const asked = permissionRequests.ask(buildWaitRequest({ id: 'w1', key: CARD, asker: 'card', who: 'AI Agent "Reader"', tool: 'anyagent_run_command', args: { command: 'grep x .' }, entries: [id], waitMs: 60_000 }), CancellationToken.None);
		assert.deepStrictEqual(webPermissionAnswers.state(CARD, HOME).permission!.buttons.map(b => b.label), ['Run now', 'Allow access…', 'Don\'t ask again in this run']);
		const panel = (await webPermissionAnswers.access(CARD, target, '482913', false, HOME)).panel!;
		assert.deepStrictEqual(panel.items.map(i => i.path), ['~/p/Vault']);
		await webPermissionAnswers.access(CARD, target, undefined, true, HOME);
		await assert.rejects(webPermissionAnswers.grant(CARD, target, { entries: [id], duration: 'once', scope: 'workspace' }), /Enter your PIN again first/, 'closed: the PIN is needed again');
		permissionRequests.answer('w1', { answer: 'once' });
		await asked;

		// the left-out call of a running card
		const run = aiAgentLiveRuns.start(CARD, 0, store.add(new CancellationTokenSource()));
		let rerun: readonly string[] = [];
		const key = registerLeftOut({ entries: [id], who: 'AI Agent "Reader"', project: `${HOME}/p`, rerun: async once => { rerun = once; return 'Ran again.'; } });
		run.leftOut = [key];
		assert.deepStrictEqual(webPermissionAnswers.state(CARD, HOME).left_out, [key]);
		assert.strictEqual(webPermissionAnswers.keyOf({ type: 'leftOut', id: key }), CARD);
		const left = { type: 'leftOut' as const, id: key };
		assert.strictEqual((await webPermissionAnswers.access(CARD, left, '482913', false, HOME)).panel!.items.length, 1);
		assert.deepStrictEqual(await webPermissionAnswers.grant(CARD, left, { entries: [id], duration: 'once', scope: 'project', level: 'read' }), { done: true, status: 'Ran again.' });
		assert.strictEqual(rerun.length, 1);
	}).timeout(10_000);

	test('AI-07: a card\'s request whose command names a protected location shows neither the command nor the path; every other request stays whole', async () => {
		const svc = permissionService(store);
		await svc.addEntry(`${HOME}/p/Vault`);
		const protection = new RunLogProtection({
			permissions: svc, fileService: store.add(new FileService(new NullLogService())), mayShowProtected: async () => false,
			context: () => ({ allowedFolders: [`${HOME}/p`], permissions: ['run_commands'], who: 'AI Agent "Reader"', whereToAdd: '' })
		});
		const run = aiAgentLiveRuns.start(CARD, 0, store.add(new CancellationTokenSource()));
		run.protection = protection;
		const ask = async (id: string, command: string) => {
			const asked = permissionRequests.ask(buildPermissionRequest({
				id, key: CARD, asker: 'card', who: 'AI Agent "Reader"', refusal: { kind: 'folder', missing: `${HOME}/notes`, whereToAdd: 'Permissions', error: 'refused' },
				tool: 'anyagent_run_command', args: { command, cwd: `${HOME}/p` }, why: 'to compare the two lists'
			}), CancellationToken.None);
			const shown = JSON.stringify((await webPermissionAnswers.stateOf(CARD, HOME, run.protection)).permission);
			const plain = JSON.stringify((await webPermissionAnswers.stateOf(CARD, HOME, undefined)).permission);
			permissionRequests.answer(id, { answer: 'cancelled' });
			await asked;
			return { shown, plain };
		};
		const named = await ask('n1', `diff ${HOME}/p/Vault/clients.txt ${HOME}/notes/clients.txt --secret-word`);
		assert.ok(named.plain.includes('--secret-word'), named.plain);
		assert.ok(!/Vault|clients|secret-word/.test(named.shown), named.shown);
		assert.ok(named.shown.includes('"id":"n1"') && named.shown.includes('"buttons"'), named.shown);
		const other = await ask('n2', `ls ${HOME}/notes`);
		assert.ok(other.shown.includes('ls ~/notes'), other.shown);
		assert.strictEqual(other.shown, other.plain);
		assert.strictEqual((await webPermissionAnswers.stateOf(NODE, HOME, run.protection)).permission, undefined);
	}).timeout(10_000);

	test('AI-07: what the website is not shown cannot be allowed for always there, and a high-risk command not at all', async () => {
		const svc = permissionService(store);
		await svc.addEntry(`${HOME}/p/Vault`);
		const run = aiAgentLiveRuns.start(CARD, 0, store.add(new CancellationTokenSource()));
		run.protection = new RunLogProtection({
			permissions: svc, fileService: store.add(new FileService(new NullLogService())), mayShowProtected: async () => false,
			context: () => ({ allowedFolders: [`${HOME}/p`], permissions: ['run_commands'], who: 'AI Agent "Reader"', whereToAdd: '' })
		});
		const folder = (id: string): IPermissionRequest => ({
			...buildPermissionRequest({
				id, key: CARD, asker: 'card', who: 'AI Agent "Reader"', refusal: { kind: 'folder', missing: `${HOME}/notes`, whereToAdd: 'Permissions', error: 'refused' },
				tool: 'anyagent_run_command', args: { command: `rm -r ${HOME}/p/Vault`, cwd: `${HOME}/p` }
			}), alwaysLabel: 'Always allow'
		});
		const waiting = permissionRequests.ask(folder('w1'), CancellationToken.None);
		const buttons = async () => (await webPermissionAnswers.stateOf(CARD, HOME, run.protection)).permission!.buttons.map(b => b.action);
		assert.deepStrictEqual(await buttons(), ['once', 'deny']);
		assert.throws(() => webPermissionAnswers.answer(CARD, 'w1', 'always'), /no such button/);
		assert.deepStrictEqual(webPermissionAnswers.answer(CARD, 'w1', 'once'), { answered: true });
		assert.strictEqual((await waiting).answer, 'once');

		const risk = permissionRequests.ask({ ...folder('w2'), kind: 'risk' }, CancellationToken.None);
		assert.deepStrictEqual(await buttons(), ['deny']);
		assert.throws(() => webPermissionAnswers.answer(CARD, 'w2', 'once'), /no such button/);
		assert.deepStrictEqual(webPermissionAnswers.answer(CARD, 'w2', 'deny'), { answered: true });
		assert.strictEqual((await risk).answer, 'deny');
	}).timeout(10_000);

	test('AI-07: an answer that has not looked at its folders yet (Quick never does) can be read from the website', async () => {
		const svc = permissionService(store);
		await svc.addEntry(`${HOME}/p/Vault`);
		const protection = new RunLogProtection({
			permissions: svc, fileService: store.add(new FileService(new NullLogService())), mayShowProtected: async () => false, context: () => undefined
		});
		const mask = await protection.masker();
		assert.strictEqual(mask('all is well'), 'all is well');
		assert.ok(!mask(`see ${HOME}/p/Vault/clients.txt`).includes('Vault'));
	}).timeout(10_000);
});
