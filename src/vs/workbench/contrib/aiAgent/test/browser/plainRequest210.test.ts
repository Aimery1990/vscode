/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NotificationViewItem } from '../../../../common/notifications.js';
import { NotificationsFilter, Severity } from '../../../../../platform/notification/common/notification.js';
import { webPermissionRequest } from '../../../centeredChat/common/agentCentralWebPermission.js';
import { permissionRequests, renderPermissionRequest } from '../../browser/permissionRequests.js';
import { setRequestCopy } from '../../browser/plainRequestView.js';
import { fillRequestWords } from '../../browser/requestWordsRunner.js';
import { ILlmTransport } from '../../browser/llmProviders/llmHttp.js';
import { buildOnceRequest, buildPermissionRequest, buildProjectRequest, buildProtectedRequest, buildRiskRequest, buildShellConfirmRequest, buildWaitRequest, IPermissionRequest } from '../../common/permissionRequest.js';
import { FACTS_COUNT, placeLine, plainRequest, shortPlace, UNCLEAR_FILES } from '../../common/plainRequest.js';
import { cleanRequestWords, requestWordsMessage, wordsNameTheList } from '../../common/requestWords.js';
import { FakeLlmTransport } from './fakeLlmTransport.js';

suite('UI-210 permission requests in plain words', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const base = { id: 'r1', key: 'k', asker: 'card' as const, who: 'AI Agent "Reader"' };
	const at = { cwd: '/w/proj', home: '/Users/me' };
	const project = (command: string, place: IPermissionRequest['place'] = at): IPermissionRequest => ({ ...buildProjectRequest({ ...base, tool: 'anyagent_run_command', args: { command }, project: '/w/proj', permission: 'commands.run', command, reason: 'x' }), place });
	const facts = (command: string) => { const p = plainRequest(project(command)); return [p.level, p.title, ...p.places.map(placeLine), ...(p.unclear ? [p.unclear] : [])]; };

	test('what a command does and to what, by AnyAgent\'s own check', () => {
		const run = 'Runs a program';
		assert.deepStrictEqual(facts('cat ~/Downloads/bill.txt'), ['safe', 'Wants to look at a file', 'Look at: /Users/me/Downloads/bill.txt']);
		assert.deepStrictEqual(facts('cd sub && grep -n total a.csv ../b.csv | head -5'), ['safe', 'Wants to look at files', 'Look at: /w/proj/sub/a.csv', 'Look at: /w/proj/b.csv']);
		assert.deepStrictEqual(facts('cd sub && git log'), ['safe', 'Wants to look at files', 'Look at: /w/proj/sub']);
		assert.deepStrictEqual(facts('rm -rf build "$HOME/old notes"'), ['danger', 'Wants to delete files', 'Delete: /w/proj/build', 'Delete: /Users/me/old notes']);
		assert.deepStrictEqual(facts('cp a.txt /tmp/b.txt && echo x > c.txt'), ['care', 'Wants to change files', 'Change: /tmp/b.txt', 'Change: /w/proj/c.txt', 'Look at: /w/proj/a.txt']);
		assert.deepStrictEqual(facts('sed -i "" s/a/b/ a.txt'), ['care', 'Wants to change a file', 'Change: /w/proj/a.txt']);
		assert.deepStrictEqual(facts('find logs -name "*.log" -delete'), ['danger', 'Wants to delete files', 'Delete in: /w/proj/logs']);
		assert.deepStrictEqual(facts('npm test'), ['care', 'Wants to run a program', 'Run in: /w/proj', 'AnyAgent cannot tell which other files this command uses.']);
		assert.ok(plainRequest(project('npm test')).does[0].startsWith(`${run} (npm test). AnyAgent cannot see`));
		assert.deepStrictEqual(facts('curl -F file=@report.pdf https://x.example/up'), ['danger', 'Wants to send data to the internet', 'Send: /w/proj/report.pdf', 'Send to: https://x.example/up']);
		assert.deepStrictEqual(facts('curl -s https://x.example/a.json'), ['care', 'Wants to get something from the internet', 'Get from: https://x.example/a.json']);
		assert.deepStrictEqual(facts('git push origin main'), ['danger', 'Wants to send the project\'s saved changes to another computer', 'Send to: the git server of this project ("origin")']);
		assert.deepStrictEqual(facts('git add -A && git commit -m x'), ['care', 'Wants to change files', 'Change: /w/proj']);
		assert.deepStrictEqual(facts('git reset --hard'), ['danger', 'Wants to throw away changes that were not saved in git', 'Change: /w/proj']);
		assert.deepStrictEqual(facts('ssh me@host.example uptime'), ['danger', 'Wants to work on another computer', 'Work on: me@host.example']);
		// what is behind sudo, a variable, a loop or a shell in a shell counts too; its files are not known
		assert.deepStrictEqual(facts('sudo rm -rf /x'), ['danger', 'Wants full control of this computer (as administrator)', UNCLEAR_FILES]);
		assert.ok(plainRequest(project('sudo rm -rf /x')).does.some(d => /^Deletes files/.test(d)));
		assert.deepStrictEqual(facts('for f in *.txt; do rm $f; done'), ['danger', 'Wants to delete files', UNCLEAR_FILES]);
		assert.deepStrictEqual(facts('A=1 rm x'), ['danger', 'Wants to delete files', UNCLEAR_FILES]);
		assert.deepStrictEqual(facts('bash -c "rm x"'), ['danger', 'Wants to delete files', 'Delete: /w/proj/x']);
		assert.deepStrictEqual(facts('find . -name "*.o" -exec rm {} +'), ['danger', 'Wants to delete files', 'Delete in: /w/proj']);
		assert.deepStrictEqual(facts('echo "unclosed'), ['care', 'Wants to run a program', UNCLEAR_FILES]);
		assert.deepStrictEqual(facts('cat $X/a'), ['safe', 'Wants to look at files', UNCLEAR_FILES]);
	});

	test('the other requests: folder, permission, tickets, closing programs, script, protected, 10 s card', () => {
		const outside = plainRequest({ ...buildPermissionRequest({ ...base, refusal: { kind: 'folder', missing: '/Users/me/Downloads', whereToAdd: 'w', error: 'e' }, tool: 'anyagent_read_file', args: { path: '~/Downloads/bill.txt' } }), place: at });
		assert.deepStrictEqual([outside.asks, outside.title, outside.level, outside.does, outside.places.map(placeLine), outside.covers], [
			'AI Agent "Reader" asks for your permission', 'Wants to look at a file outside this project', 'safe', ['Only looks at files outside this project. Nothing is changed.'], ['Look at: /Users/me/Downloads/bill.txt'],
			'"Always allow" covers: looking at files in /Users/me/Downloads. For this AI Agent card, until you remove the folder in its settings.'
		]);
		const ticket = plainRequest(buildOnceRequest({ ...base, tool: 'anyagent_create_ticket', args: { title: 'Pay the bill', workspace_id: 'HOME-0000' }, why: 'w', needs: 'n' }));
		assert.deepStrictEqual([ticket.title, ticket.does, ticket.places.map(placeLine), ticket.covers], ['Wants to make a new ticket in another workspace', ['Makes one new ticket. Nothing else is changed.'], ['Make: ticket "Pay the bill" (workspace HOME-0000)'], 'AnyAgent asks every time for this.']);
		const kill = plainRequest({ ...buildRiskRequest({ ...base, tool: 'anyagent_run_command', args: { command: 'kill 300' }, project: '/w/proj', command: 'kill 300', reason: 'x', risks: ['programs'] }), place: { ...at, programs: ['node server.js --port 8080 (number 300)'] } });
		assert.deepStrictEqual([kill.title, kill.level, kill.places.map(placeLine), kill.unclear, kill.covers], ['Wants to close programs it did not start', 'danger', ['Close: node server.js --port 8080 (number 300)'], undefined, 'AnyAgent asks every time for this.']);
		assert.match(kill.does[0], /^Closes programs that this AI did not start\./);
		const script = plainRequest(buildShellConfirmRequest({ ...base, tool: 'anyagent_run_ticket', shell: { shell: 'zsh', script: 'rm -rf /w/x', cardLabel: 'Clean', where: 'ticket A-1' } }));
		assert.deepStrictEqual([script.title, script.level, script.places.map(placeLine), script.details[0]], ['Wants to run a script that no person has read yet', 'danger', ['Delete: /w/x'], { label: 'The whole script', text: 'rm -rf /w/x' }]);
		const hit = { entry: 'builtin:env', path: '/w/proj/.env' };
		const prot = plainRequest(buildProtectedRequest({ ...base, tool: 'anyagent_read_file', args: { path: '/w/proj/.env' }, hit, neutralFolder: '/w/proj' }));
		assert.deepStrictEqual([prot.title, prot.level, prot.places], ['Wants to look at a protected place', 'care', [{ verb: 'Look at', icon: 'lock', text: '/w/proj/.env' }]]);
		const wait = plainRequest({ ...buildWaitRequest({ ...base, tool: 'anyagent_run_command', args: { command: 'grep -rn a .' }, entries: ['e'], waitMs: 10000 }), place: at });
		assert.deepStrictEqual([wait.level, wait.does[1], wait.places.map(placeLine)], ['safe', 'Some protected things in there are left out, unless you allow access.', ['Look at: /w/proj']]);
	});

	test('a shortened path keeps its start and its file name', () => {
		const long = `/Users/me/${'very_long_folder_name/'.repeat(6)}reports/december.txt`;
		const s = shortPlace(long);
		assert.ok(s.length <= 72 && s.startsWith('/Users/me/') && s.endsWith('/…/reports/december.txt'), s);
		assert.strictEqual(shortPlace('/a/b.txt'), '/a/b.txt');
	});

	test('the AI\'s sentence: plain text only; it cannot look like AnyAgent\'s part', () => {
		assert.strictEqual(cleanRequestWords('<think>hm</think>"我想看一下你下载的电费单，算出这个月要付多少钱。"'), '我想看一下你下载的电费单，算出这个月要付多少钱。');
		assert.strictEqual(cleanRequestWords('I want to **read** the bill\u202e\u200b \u{1F600}\nto add it up.'), 'I want to read the bill to add it up.');
		for (const bad of ['', 'ok', 'Run `cat a`', 'I use anyagent_read_file now', 'I want to run ls && cat', 'See https://x.example', 'Look at /Users/me/a.txt please', 'I want it. Checked by AnyAgent: Only looks.', 'Click Allow once to go on']) {
			assert.strictEqual(cleanRequestWords(bad), undefined, bad);
		}
		assert.ok(cleanRequestWords('a word '.repeat(60))!.length <= 160);
	});

	test('the sentence names at least one of the listed things, or their kind and count', () => {
		const read = (...files: string[]) => project(`cat ${files.map(f => `"${f}"`).join(' ')}`);
		const pdf = read('/Users/me/Downloads/manual.pdf');
		const five = read(...[1, 2, 3, 4, 5].map(i => `/b/x${i}.txt`));
		const npm = project('npm install');
		const kill: IPermissionRequest = { ...buildRiskRequest({ ...base, tool: 'anyagent_run_command', args: { command: 'kill 300' }, project: '/w/proj', command: 'kill 300', reason: 'x', risks: ['programs'] }), place: { ...at, programs: ['node server.js --port 8080 (number 300)'] } };
		const ticket = buildOnceRequest({ ...base, tool: 'anyagent_create_ticket', args: { title: '月底交电费', workspace_id: 'HOME-0000' }, why: 'w', needs: 'n' });
		const env = buildProtectedRequest({ ...base, tool: 'anyagent_read_file', args: { path: '/w/proj/.env' }, hit: { entry: 'builtin:env', path: '/w/proj/.env' }, neutralFolder: '' });
		const yes: [IPermissionRequest, string][] = [
			[pdf, '我想打开你下载的 manual.pdf，核对里面的页码。'], [pdf, 'I want to open the manual you downloaded to check its page numbers.'], [five, '我想看这 5 个文件，把数字加起来。'], [five, '我想看这五个文件。'], [five, 'I want to look at these five text files.'],
			[npm, '我想给这个项目装上它缺的两个组件，装好才能运行测试。'], [npm, 'I want to use npm to add two missing parts.'], [kill, '我想关掉 server.js，它占着端口。'], [ticket, '我想新建一张票「月底交电费」来提醒你。'],
			[project('curl -s https://api.example.com/a.json'), '我想从 example.com 下载价格表。'], [env, '我想看一个受保护的文件。'], [env, '我想看一个只有你能打开的地方，查邮件为什么发不出去。']
		];
		const no: [IPermissionRequest, string][] = [
			[pdf, '我想把阅读器做好。'], [pdf, '读取 PDF 以校验 pagination 元数据。'], [pdf, 'I want to make the reader work well.'], [five, '我想看这 3 个文件。'], [five, '我想看 15 个文件。'], [npm, '我想完成你的任务。'], [npm, 'I want to test your work.'],
			[kill, '我想让电脑快一点。'], [ticket, '我想帮你管好家里的开支。'], [env, '我想看一下邮箱的设置。'], [read('/a/port.txt'), 'I want to finish the report.']
		];
		assert.deepStrictEqual([yes.filter(([r, w]) => !wordsNameTheList(w, r)).map(x => x[1]), no.filter(([r, w]) => wordsNameTheList(w, r)).map(x => x[1])], [[], []]);
	});

	test('the message of the call names no command, no whole path, no protected location', () => {
		const r = project('cat ~/Downloads/bill.txt');
		const m = requestWordsMessage({ request: r, task: '算一下电费', why: 'needs the bill', language: 'Chinese' });
		assert.ok(/算一下电费/.test(m) && /bill\.txt, in the folder Downloads/.test(m) && /in Chinese\.$/.test(m) && !/cat |\/Users/.test(m), m);
		const p = requestWordsMessage({ request: buildProtectedRequest({ ...base, tool: 'anyagent_read_file', args: { path: '/w/proj/.env' }, hit: { entry: 'builtin:env', path: '/w/proj/.env' }, neutralFolder: '' }), task: 't', why: 'read .env' });
		assert.ok(!/\.env|protect/i.test(p), p);
		const wait = (command: string) => requestWordsMessage({ request: { ...buildWaitRequest({ ...base, tool: 'anyagent_run_command', args: { command }, entries: ['e'], waitMs: 10000 }), place: at }, task: 't', why: 'look in vault' });
		assert.ok(/Look at: proj, in the folder w/.test(wait('grep -rn a .')) && !/vault/.test(wait('grep -rn a vault')));
	});

	const provider = { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' };

	test('the view: facts at once, the sentence when it comes, buttons, places, details; no answer in time leaves the title', async () => {
		const host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
		const copied: string[] = [];
		setRequestCopy(async t => { copied.push(t); });
		try {
			const r = { ...project(`cat ${[1, 2, 3, 4, 5, 6, 7].map(i => `f${i}.txt`).join(' ')}`), id: 'view1' };
			const answer = permissionRequests.ask(r, CancellationToken.None);
			const box = renderPermissionRequest(host, r, a => permissionRequests.answer(r.id, a));
			const text = (cls: string) => box.querySelector(`.anyagent-permission-${cls}`)?.textContent ?? '';
			assert.strictEqual(text('request-wants'), 'Wants to look at files.');
			assert.deepStrictEqual([...box.querySelectorAll('.anyagent-permission-request-buttons button')].map(b => b.textContent), ['Allow once', 'Always allow', 'Don\'t allow']);
			assert.strictEqual(box.querySelectorAll('.anyagent-permission-place').length, 5);
			assert.strictEqual(text('show-all'), 'Show all 7 places');
			box.querySelector<HTMLButtonElement>('.anyagent-permission-show-all')!.click();
			assert.strictEqual(box.querySelectorAll('.anyagent-permission-place').length, 7);
			box.querySelector<HTMLButtonElement>('.anyagent-permission-copy-places')!.click();
			assert.strictEqual(copied[0].split('\n')[6], 'Look at: /w/proj/f7.txt');
			assert.strictEqual(box.querySelector<HTMLDetailsElement>('details')!.open, false);
			const silent: ILlmTransport = { request: () => new Promise(() => { }) } as unknown as ILlmTransport;
			const run = await fillRequestWords(silent, provider, { request: r, task: 't' }, CancellationToken.None, 30);
			assert.ok(run?.usage.estimated && text('request-wants') === 'Wants to look at files.');
			permissionRequests.setAiWords(r.id, '我想看看这些文件。');
			assert.strictEqual(text('request-wants'), 'The AI says:我想看看这些文件。');
			// drawn again: the same words, and what was opened stays open
			host.textContent = '';
			const again = renderPermissionRequest(host, r, a => permissionRequests.answer(r.id, a));
			assert.strictEqual(again.querySelectorAll('.anyagent-permission-place').length, 7);
			assert.ok(/我想看看/.test(again.textContent ?? ''));
			again.querySelector<HTMLButtonElement>('.anyagent-permission-once')!.click();
			assert.strictEqual((await answer).answer, 'once');
			assert.strictEqual(permissionRequests.aiWords(r.id), undefined);
		} finally {
			host.remove();
		}
	});

	test('AI-81: Claude refuses to write the sentence: AnyAgent\'s own title stays, and what it cost counts', async () => {
		const claude = new FakeLlmTransport([], { words: () => ({ text: 'I would', refused: null, usage: { input: 900, output: 40 } }) });
		const run = await fillRequestWords(claude, { providerId: 'anthropic', model: 'claude-opus-5-5', apiKey: 'k' }, { request: { ...project('cat a.txt'), id: 'refused1' }, task: 't' }, CancellationToken.None);
		assert.deepStrictEqual([run?.usage, permissionRequests.aiWords('refused1')], [{ input: 900, output: 40 }, undefined]);
	});

	test('AnyAgent Web: the same words, made safe; a protected place is not named; the old fields stay', () => {
		const safe = (t: string) => t.split('/Users/me').join('~');
		const w = webPermissionRequest(project('rm ~/a.txt'), undefined, 0, safe, '我想删掉它。');
		assert.deepStrictEqual([w.plain?.words, w.plain?.level, w.plain?.places.map(placeLine), w.plain?.checked], ['我想删掉它。', 'danger', ['Delete: ~/a.txt'], FACTS_COUNT]);
		assert.ok(w.sentence && w.details?.text && w.buttons.length === 3 && w.heading);
		const p = webPermissionRequest(buildProtectedRequest({ ...base, tool: 'anyagent_read_file', args: { path: '/w/proj/.env' }, hit: { entry: 'builtin:env', path: '/w/proj/.env' }, neutralFolder: '', why: 'the .env' }), undefined, 0, safe, 'I want the .env file.');
		assert.ok(!/\.env/.test(JSON.stringify(p)), JSON.stringify(p));
		assert.deepStrictEqual(p.plain?.places, []);
		const del = webPermissionRequest(buildProtectedRequest({ ...base, tool: 'anyagent_run_command', args: { command: 'rm -rf /w/secret' }, hit: { entry: 'e', path: '/w/secret' }, neutralFolder: '' }), undefined, 0, safe);
		assert.ok(del.plain?.level === 'danger' && /^Deletes files/.test(del.plain.does[0]) && !/secret/.test(JSON.stringify(del)), JSON.stringify(del));
	});

	test('a notification of several lines: line breaks stay, only the named line is a link', () => {
		const filter = { global: NotificationsFilter.OFF, sources: new Map() };
		const item = NotificationViewItem.create({ severity: Severity.Warning, message: 'A [x](command:evil)\nShow all 3 places', plainLines: { links: [{ label: 'Show all 3 places', href: 'command:ok' }] } }, filter)!;
		assert.deepStrictEqual(item.message.linkedText.nodes, ['A [x](command:evil)', '\n', { label: 'Show all 3 places', href: 'command:ok' }]);
		const one = NotificationViewItem.create({ severity: Severity.Info, message: 'a\nb' }, filter)!;
		assert.strictEqual(one.message.linkedText.toString(), 'a b');
		item.close();
		one.close();
	});
});
