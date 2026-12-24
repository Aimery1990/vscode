/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IRunningProgram, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { closesByName, judgeKills, killsOf, KillPlatform, scriptsOf, withoutKills } from '../../common/killTargets.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, requestForAsk } from '../../browser/codingToolsService.js';

/*
 * CI-265 (ANYAG-1046): what a command would close, with an injected list of programs. No real program is looked at or
 * closed here. Whose a program is: platform/git/test/node/runningPrograms265.test.ts.
 */
const p = (pid: number, ppid: number, of: IRunningProgram['of'], name: string, command = name, pgid = pid): IRunningProgram => ({ pid, ppid, pgid, start: `s${pid}`, name, command, of, ...(/--type=/.test(command) ? { helper: true } : {}) });
const APP = '/Applications/Any Agent.app/Contents';
const HELPER = `${APP}/Frameworks/Any Agent Helper.app/Contents/MacOS/Any Agent Helper`;
const DEV = '/dev/app/.build/electron/Any Agent.app/Contents';
/** The incident of 2026-12-24: the user's AnyAgent (100) with its helpers, and the run's own test app (200), the same program. */
const WORLD: readonly IRunningProgram[] = [
	p(100, 1, 'anyagent', 'Any Agent', `${APP}/MacOS/Any Agent`),
	p(101, 100, 'anyagent', 'Any Agent Helper (Renderer)', `${HELPER} --type=renderer`, 100),
	p(102, 100, 'anyagent', 'Any Agent Helper', `${HELPER} --type=utility`, 100),
	p(103, 102, 'anyagent', 'zsh', '/bin/zsh -l'),
	p(200, 1, 'run', 'Any Agent', `${DEV}/MacOS/Any Agent . --port 4000 --token=sk-verysecretvalue265abc`),
	p(201, 200, 'run', 'Any Agent Helper', `${DEV}/Frameworks/Any Agent Helper.app/Contents/MacOS/Any Agent Helper --type=renderer`, 200),
	p(210, 1, 'run', 'node', 'node /w/server.js --port 3000'),
	p(300, 1, 'other', 'node', 'node /Users/me/shop/server.js --port 8080'),
	p(301, 1, 'other', 'Google Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
];

suite('CI-265 what a command closes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** The pids it hits, 'unknown' for parts that are not run; `out`: what listers print. */
	const hits = (command: string, platform: KillPlatform = 'mac', out: Readonly<Record<string, number[]>> = {}): (number | string)[] => {
		const v = judgeKills(killsOf(command, platform), WORLD, script => out[script]);
		return [...[...v.anyagent, ...v.foreign, ...v.byNumber.flatMap(k => [...k.own, ...k.others])].map(x => x.pid).sort((a, b) => a - b), ...v.refused.map(() => 'unknown')];
	};
	const all = (list: readonly [string, (number | string)[]][], platform?: KillPlatform) => assert.deepStrictEqual(list.map(([c]) => [c, hits(c, platform)]), list.map(([c, h]) => [c, h]));

	test('names and patterns', () => {
		all([
			['pkill -9 -f "Any Agent Helper"', [101, 102, 201]],
			['pkill -f "Any Agent"', [100, 101, 102, 200, 201]],
			['pkill "Any Agent"', [100, 101, 102, 200, 201]],
			['pkill -x node', [210, 300]],
			['pkill -f "server.js --port 3000"', [210]],
			['pkill -KILL -f shop/server', [300]],
			['pkill -if GOOGLE', [301]],
			['pkill -f "port (3000|8080)$"', [210, 300]],
			['pkill -f "port[[:space:]]8080"', [300]],
			['killall node', [210, 300]],
			['killall -9 "Google Chrome" 2>/dev/null || true', [301]],
			['killall "Any Agent Helper"', [101, 102, 201]], // (the system cuts "Any Agent Helper (Renderer)" to this name)
			['killall -m "^Any"', [100, 101, 102, 200, 201]],
			['pkill -P 100', [101, 102]],
			['osascript -e \'quit app "Google Chrome"\'', [301]],
			['osascript -e \'tell application "Any Agent" to quit\'', [100, 101, 102, 200, 201]],
			['NAME="Any Agent Helper"; pkill -9 -f "$NAME"', [101, 102, 201]]
		]);
		all([['killall -s KILL node', [210, 300]], ['killall -r "^no"', [210, 300]], ['pkill --signal KILL --full shop', [300]]], 'linux');
		all([['taskkill /F /T /PID 300', [300]], ['taskkill /IM "Any Agent.exe" /F', [100, 200]], ['taskkill /im node* /f', [210, 300]], ['cmd /c taskkill /PID %P%', ['unknown']]], 'windows');
	});

	test('anywhere in a line, behind other commands', () => {
		all([
			['cd app; sleep 1; pkill -f shop/server; npm start', [300]],
			['cd app && npm run build; pkill -f shop/server; npm start', ['unknown']],
			['sudo -n pkill -f shop/server', [300]],
			['sh -c "pkill -f shop/server"', ['unknown']],
			['echo $(pkill -f shop/server)', ['unknown']],
			['if true; then pkill -f shop/server; fi', ['unknown']],
			['node s.js & sleep 1; pkill -f s.js', ['unknown']],
			['pkill -USR2 -f shop', ['unknown']],
			['if true; then kill 300; fi', [300]],
			['(sleep 5; kill -9 300) &', [300]],
			['env X=1 nohup timeout 5 kill 300', [300]],
			['trap "kill 300" EXIT; npm test', [300]],
			['for p in 300 210; do kill $p; done', [300]],
			['PID=300; kill -TERM ${PID}', [300]],
			['kill -- -100', [100, 101, 102]],
			['kill -9 -1', [100, 101, 102, 103]],
			['kill $PPID', [100, 101, 102, 103]]
		]);
	});

	test('what the line itself starts, and lines that close nothing', () => {
		for (const c of ['npm start & sleep 5; kill $!', 'node s.js & PID=$!; sleep 2; curl localhost; kill $PID', 'node s.js & P=$!; trap "kill $P" EXIT', 'kill %1', 'kill -0 300', 'kill -l', 'pkill -0 node', 'pkill -P $$', 'kill 99999', 'kill -- -$$',
			'echo "pkill node"', 'grep -rn kill src', 'npm run kill-server', 'git commit -m "kill the old server"', 'cat > stop.sh <<EOF\npkill node\nEOF', 'killall -s node', 'node -e "child.kill()"', 'npm test']) {
			assert.deepStrictEqual([c, hits(c)], [c, []]);
		}
	});

	test('pids from a part that only reads: it is asked for them', () => {
		const lister = (c: string) => killsOf(c, 'mac').map(k => k.target.how === 'lister' ? k.target.script : k.target.how);
		const pipe = 'ps aux | grep "Any Agent Helper" | grep -v grep | awk \'{print $2}\'';
		assert.deepStrictEqual(lister(`${pipe} | xargs kill -9`), [pipe]);
		assert.deepStrictEqual(hits(`${pipe} | xargs kill -9`, 'mac', { [pipe]: [101, 102, 201, 77777] }), [101, 102, 201]);
		assert.deepStrictEqual(lister('kill -9 $(pgrep -f shop)'), ['pgrep -f shop']);
		assert.deepStrictEqual(lister('kill `lsof -ti:8080`'), ['lsof -ti:8080']);
		assert.deepStrictEqual(lister('cd srv && kill $(cat server.pid)'), ['cd srv && cat server.pid']);
		assert.deepStrictEqual(lister('PORT=8080; lsof -ti:$PORT | xargs kill'), ['lsof -ti:8080']);
		assert.deepStrictEqual(lister('P=$(pgrep -f shop | head -1); kill $P'), ['pgrep -f shop | head -1']);
		assert.deepStrictEqual(lister('for p in $(pgrep node); do kill -9 "$p"; done'), ['pgrep node']);
		assert.deepStrictEqual(lister('pgrep node | while read p; do kill $p; done'), ['pgrep node']);
		assert.deepStrictEqual(lister('pgrep node | xargs -I{} kill -9 {}'), ['pgrep node']);
		assert.deepStrictEqual(lister('npx kill-port 8080'), ['lsof -ti tcp:8080']);
		assert.deepStrictEqual(lister('fuser -k 8080/tcp'), ['lsof -ti tcp:8080']);
		// a part that does more than read is never run early
		for (const c of ['kill $(rm x; pgrep node)', 'kill $(node find.js)', 'ps | awk \'{system("rm x")}\' | xargs kill', 'pgrep node > pids; cat pids | tee x | xargs kill']) {
			assert.deepStrictEqual([c, lister(c)], [c, ['unknown']]);
		}
	});

	test('the line without the parts done by number; scripts a line runs', () => {
		const line = 'cd a; pgrep node | xargs kill -9; pkill -f shop; npm start &';
		const v = judgeKills(killsOf(line, 'mac'), WORLD, () => [210]);
		assert.deepStrictEqual(v.byNumber.map(k => [k.text, k.signal, k.own.map(x => x.pid), k.others.map(x => x.pid)]), [['pgrep node | xargs kill -9', 'SIGKILL', [210], []], ['pkill -f shop', 'SIGTERM', [], [300]]]);
		assert.strictEqual(withoutKills(line, v.byNumber), 'cd a; true; false; npm start &');
		assert.deepStrictEqual(scriptsOf('npm run stop && ./x.sh && bash -e y.sh a && . z && yarn dev && sh -c "x" && /usr/bin/true', false), [{ npm: 'stop' }, { file: './x.sh' }, { file: 'y.sh' }, { file: 'z' }, { npm: 'dev' }]);
		assert.strictEqual(closesByName('#!/bin/sh\nkill $(cat server.pid)\nkill "$1"\npkill -P $$\npkill -P $PID\n', 'mac'), undefined);
		assert.strictEqual(closesByName('cleanup() { pkill -f "$NAME"; }', 'mac'), 'pkill -f "$NAME"');
		assert.strictEqual(closesByName('ps ax | grep foo | awk \'{print $1}\' | xargs kill', 'mac'), 'ps ax | grep foo | awk \'{print $1}\' | xargs kill');
	});

	test('what cannot be worked out', () => {
		for (const c of ['kill $OTHER', 'pkill -f "$NAME"', 'pkill -v node', 'pkill -P $OTHER', 'for p in $(pgrep node); do kill $p; done', 'pgrep node | xargs pkill', 'echo "pkill node" | sh', 'bash <<EOF\npkill node\nEOF', 'kill ${PIDS[@]}', 'python3 -c "import os; os.system(\'pkill node\')"', 'pkill -f "(["', 'pkill node "unclosed']) {
			assert.deepStrictEqual([c, hits(c)], [c, ['unknown']]);
		}
	});
});

suite('CI-265 closing programs: run, refuse, ask', () => {
	const s = ensureNoDisposablesAreLeakedInTestSuite();
	setup(function () { if (isWindows) { this.skip(); } });

	async function make(out: Readonly<Record<string, string>> = {}, programs: readonly IRunningProgram[] | undefined = WORLD) {
		const world: { programs: readonly IRunningProgram[] | undefined } = { programs };
		const closed: [string, number[], string][] = [];
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		await files.writeFile(URI.file('/p/src/a.ts'), VSBuffer.fromString('x'));
		const ran: string[] = [];
		const asked: string[] = [];
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, s.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: s.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req.script); return { exitCode: 0, stdout: out[req.script] ?? 'ok\n', stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { },
			runningPrograms: async (id: string) => { asked.push(id); return world.programs; },
			closePrograms: async (id: string, list: readonly { pid: number }[], signal: string) => { const pids = list.map(x => x.pid); closed.push([id, pids, signal]); return pids; }
		} as unknown as ILocalGitService);
		inst.stub(IAgentPermissionsService, s.add(inst.createInstance(AgentPermissionsService)));
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'commands.run'], commandsConsent: true, commandRunId: 'run-1', who: 'this AI Agent', whereToAdd: 'x', protectedWaitMs: 0 };
		const run = async (command: string, c: Partial<ICodingToolContext> = {}) => {
			const r = await coding.run('anyagent_run_command', { command }, { ...ctx, ...c }, CancellationToken.None);
			return { r, data: JSON.parse(r.text) };
		};
		return { coding, ctx, run, ran, asked, closed, world, files };
	}

	const PIPE = 'ps aux | grep "Any Agent Helper" | grep -v grep | awk \'{print $2}\'';
	for (const [command, signal, rest] of [['pkill -9 -f "Any Agent Helper"', 'SIGKILL', 'true'], [`${PIPE} | xargs kill -9; sleep 1; echo next`, 'SIGKILL', 'true; sleep 1; echo next'], ['killall "Any Agent Helper" 2>/dev/null || true', 'SIGTERM', 'true || true']]) {
		test(`the incident: ${command.slice(0, 24)}... closes only the run's own test app; AnyAgent's helpers are left alone`, async () => {
			const t = await make({ [PIPE]: '101\n102\n201\n' });
			const { r, data } = await t.run(command);
			assert.strictEqual(r.ask, undefined);
			assert.deepStrictEqual(t.closed, [['run-1', [201], signal]], r.text);
			assert.strictEqual(t.ran.at(-1), rest);
			assert.ok(t.ran.every(x => !/kill/.test(x)));
			assert.match(data.closed_programs, /^Programs are closed by their number, never by name, so AnyAgent did this part itself \(.*\)\. Closed: pid 201 \(Any Agent Helper --type=renderer\)\. Left alone, because this run did not start them: Any Agent Helper \(Renderer\) \(1\), Any Agent Helper \(1\)\.$/);
			assert.strictEqual(data.command, command);
		});
	}

	test('kill <pid> of AnyAgent: never, also after an OK; its own test app by number: as it is', async () => {
		const t = await make();
		for (const c of [{}, {}, { approvedCommands: ['kill -9 101 201'] }, { commandsConsent: false }]) {
			const { r, data } = await t.run('kill -9 101 201', c);
			assert.strictEqual(r.ask, undefined);
			assert.match(data.error, /^Not run: it would close AnyAgent itself, .*: pid 101 \(Any Agent Helper \(Renderer\)\)\. This can never be allowed\. Programs this run started: pid 200 \(Any Agent .*--port 4000.*\), pid 210 \(node server\.js --port 3000\)\. Close them with "kill 200 210" \(the helpers of an app end with it\)\.$/);
			assert.ok(!/verysecret/.test(data.error));
		}
		assert.deepStrictEqual(t.ran, []);
		assert.strictEqual((await t.run('kill 200')).data.success, true);
		assert.deepStrictEqual([t.ran, t.closed], [['kill 200'], []]);
	});

	test('by name with others that match: they are left alone and counted; nothing of the run matches: nothing is closed', async () => {
		const t = await make();
		const one = await t.run('pkill node && echo yes');
		assert.deepStrictEqual([t.closed, t.ran], [[['run-1', [210], 'SIGTERM']], ['true && echo yes']]);
		assert.match(one.data.closed_programs, /Closed: pid 210 \(node server\.js --port 3000\)\. Left alone, because this run did not start it: node \(1\)\. To close one of those, use its number \(kill <pid>\): the user is then asked\.$/);
		const none = await t.run('killall "Google Chrome"');
		assert.match(none.data.closed_programs, /Closed nothing: no program this run started matches\. Left alone, because this run did not start it: Google Chrome \(1\)\./);
		assert.deepStrictEqual([t.closed.length, t.ran.at(-1)], [1, 'false']);
	});

	test('forms that cannot be done by number are not run and not asked; scripts are looked into', async () => {
		const t = await make();
		const { r, data } = await t.run('npm run build; pkill -f server.js');
		assert.strictEqual(r.ask, undefined);
		assert.match(data.error, /^Not run: pkill -f server\.js\. Programs are closed by their number only, .*Programs this run started: pid 210 .*, pid 200 .*Close the ones you meant with "kill 210" /);
		await t.files.writeFile(URI.file('/p/stop.sh'), VSBuffer.fromString('#!/bin/sh\ncd /p\n# pkill in a comment\nkillall node\n'));
		await t.files.writeFile(URI.file('/p/package.json'), VSBuffer.fromString('{"scripts":{"stop":"pkill -f server.js","test":"mocha"}}'));
		assert.match((await t.run('sh stop.sh')).data.error, /^Not run: the script stop\.sh closes programs by their name \(killall node\)/);
		assert.match((await t.run('./stop.sh now')).data.error, /the script stop\.sh/);
		assert.match((await t.run('npm run stop')).data.error, /the script "stop" of package\.json/);
		assert.strictEqual((await t.run('npm test')).data.success, true);
		assert.deepStrictEqual([t.ran, t.closed], [['npm test'], []]);
	});

	test('kill <pid> of others: told first, then the user is asked (every time), then it runs', async () => {
		const t = await make();
		const first = await t.run('kill 300');
		assert.strictEqual(first.r.ask, undefined);
		assert.match(first.data.error, /^Not run: it would close programs this run did not start \(maybe the user's\): pid 300 \(node\)\. Programs this run started: .* If the task really needs the others closed, send the same command again: the user is then asked\.$/);
		// an "Allow once" of something else about this line does not count
		assert.ok((await t.run('kill 300', { approvedCommands: ['kill 300'] })).r.ask);
		const second = await t.run('kill 300');
		assert.strictEqual(second.r.ask?.kind, 'high');
		const request = await requestForAsk(second.r, { id: '1', key: 'k', asker: 'card', who: 'AI Agent', tool: 'anyagent_run_command', args: { command: 'kill 300' } });
		assert.match(request!.sentence, /it closes programs this AI run did not start: pid 300 \(node server\.js --port 8080\)\. It needs your OK\.$/);
		assert.strictEqual(request!.alwaysLabel, '');
		assert.deepStrictEqual(t.ran, []);
		assert.strictEqual((await t.run('kill 300', { approvedCommands: ['kill 300'] })).data.success, true);
		assert.deepStrictEqual(t.ran, ['kill 300']);
		assert.ok((await t.run('kill 300')).r.ask);
	});

	test('no list of programs (Windows): by name not run; by number the user is asked', async () => {
		const t = await make();
		t.world.programs = undefined;
		assert.match((await t.run('killall "Any Agent"')).data.error, /^Not run: killall "Any Agent"\. Programs are closed by their number only/);
		assert.match((await t.run('kill 300')).data.error, /did not start \(maybe the user's\): pid 300/);
		assert.strictEqual((await t.run('kill 300')).r.ask?.kind, 'high');
	});

	test('a Shell component of the agent is checked too; other commands do not read the programs', async () => {
		const t = await make();
		const r = await t.coding.run('anyagent_run_component', { type: 'shell', config: { shellScript: 'pkill -9 -f "Any Agent Helper"' } }, t.ctx, CancellationToken.None);
		assert.match(JSON.parse(r.text).error, /closed by their number only.*anyagent_run_command/);
		assert.deepStrictEqual(t.closed, []);
		t.asked.length = 0;
		await t.run('echo kill');
		assert.deepStrictEqual(t.asked, []);
	});
});
