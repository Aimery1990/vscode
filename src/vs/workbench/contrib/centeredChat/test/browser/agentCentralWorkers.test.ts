/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IReferenceAnswer } from '../../../../../platform/projectMap/common/projectReferences.js';
import { AgentLoopEvent, IAgentToolCall, IAgentToolExchange, IMAGES_NOT_SUPPORTED_NOTICE } from '../../../aiAgent/common/agentLoop.js';
import { EXPLORE_TOOL } from '../../../aiAgent/common/exploreTool.js';
import { FakeLlmTransport, ScriptedReply } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AgentCentralAnswer, ICentralAnswerHost, ICentralWorker, IChatToolOutcome } from '../../browser/agentCentralConversation.js';
import { AgentCentralAnswerText, IAnswerPlace } from '../../common/agentCentralAnswerText.js';
import { AgentCentralClaimGuard } from '../../common/agentCentralClaimGuard.js';
import { splitAnswerAndSteps } from '../../common/agentCentralConclusion.js';
import { cutHeadForChat, IChatFullText, shownText } from '../../common/agentCentralFullText.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { progressRowCopyTexts } from '../../common/agentCentralWebChat.js';

/*
 * AI-07: an answer of Agent Central can have several conversations (AgentCentralAnswer, makeWorker). Two of them take turns
 * here in one answer, and their models give the same call ids and turn numbers: what belongs to one never counts for the
 * other; what the answer shares (its text, its steps, all calls) is there for both.
 */
suite('AI-07 two conversations in one answer of Agent Central', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface IRan { readonly id: string; readonly name: string; readonly outcome: IChatToolOutcome; readonly block: IAnswerPlace; readonly conversation: string }
	interface IOpen {
		/** What a tool gives back, and what it says besides (default: a file with its path in it). */
		readonly run?: (call: IAgentToolCall, outcome: IChatToolOutcome) => string | Promise<string>;
		/** Paths that do not exist (the reference check runs). */
		readonly missing?: readonly string[];
		readonly explore?: readonly ScriptedReply[];
	}

	const readResult = (path: unknown) => JSON.stringify({ success: true, path, lines: '1-2 of 2', content: `1: ${path}\n2: end` });

	function open(o: IOpen = {}) {
		const texts: string[] = [];
		const fullTexts: IChatFullText[] = [];
		const ran: IRan[] = [];
		const progress = new AgentCentralProgress(20, () => 0);
		const done: IAgentToolExchange[] = [];
		const ofChat: IAgentToolExchange[] = [];
		const shown = new AgentCentralAnswerText(t => texts.push(t), fullTexts);
		const claimGuard = new AgentCentralClaimGuard();
		let refused = 0;
		const provider = { providerId: 'custom-openai', model: 'fast', apiKey: 'k', baseUrl: 'http://127.0.0.1:9/v1' };
		const explore: ICentralAnswerHost['explore'] = o.explore && {
			transport: new FakeLlmTransport([...o.explore]),
			routing: { active: true, context: { auto: true, selectedModel: 'strong', tiers: {} }, providerFor: () => provider, pick: () => ({ model: 'fast', tier: 'fast', routed: true, why: '' }) },
			tools: [EXPLORE_TOOL, 'anyagent_read_file', 'anyagent_search_files'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
			allowedFolders: ['/p'],
			runRead: async () => ({ content: [] })
		};
		const answer = new AgentCentralAnswer({
			shown, claimGuard, progress, extras: { done },
			maxSteps: 20,
			languageRule: '',
			explore,
			references: o.missing && {
				lookUp: async (q): Promise<IReferenceAnswer[]> => [{ folder: '/p', paths: q.paths.map(p => ({ path: p.path, state: o.missing!.includes(p.path) ? 'missing' as const : 'found' as const })), names: [] }],
				folders: () => ['/p'],
				ignore: []
			},
			// (writes the block of a call like _runChatToolCall: its head before the call, the result after it)
			runTool: async (call, _token, block, outcome, _worker, conversation) => {
				ran.push({ id: call.id, name: call.name, outcome, block, conversation });
				block.write(`\n\n> **AI Invoking Tool:** \`${call.name}\`\n>\n> **Parameters:**\n> \`\`\`json\n> ${shownText(JSON.stringify(call.args), t => cutHeadForChat(t, 40), block.fullTexts).split('\n').join('\n> ')}\n> \`\`\`\n`);
				const text = await (o.run?.(call, outcome) ?? readResult(call.args.path));
				block.write(`>\n> **Result:**\n> \`\`\`json\n> ${text}\n> \`\`\`\n> **Tool Completed Successfully**\n\n`);
				return text;
			},
			takeToolExchanges: () => ofChat.splice(0),
			keepToolExchanges: x => ofChat.push(...x),
			onImagesRefused: () => refused++
		});
		return { answer, progress, claimGuard, texts, shown, fullTexts, ran, done, ofChat, refused: () => refused, a: answer.makeWorker('T1', 'executor'), b: answer.makeWorker('T2', 'executor') };
	}

	// (both models call their first call "call_0")
	const call = (name: string, args: Record<string, unknown>): IAgentToolCall => ({ id: 'call_0', name, args });
	const read = (path: string) => call('anyagent_read_file', { path });
	const edit = (path: string) => call('anyagent_edit_file', { path, old_text: 'x', new_text: 'y' });
	const silent = { answers: false };
	/** One model turn with one call, as the loop reports it. */
	const turn = async (w: ICentralWorker, step: number, c: IAgentToolCall, durationMs = 1) => {
		const send = (e: AgentLoopEvent) => w.onEvent(e, silent);
		send({ kind: 'step_start', step });
		send({ kind: 'usage', step, usage: { input: 10, output: 1 }, total: { input: 10 * step, output: step }, byModel: { m: { input: 10 * step, output: step } } });
		send({ kind: 'tool_call', step, call: c });
		const outcome = await w.invokeTool(c, CancellationToken.None);
		send({ kind: 'tool_result', step, call: c, outcome, durationMs });
		return outcome;
	};
	const says = (w: ICentralWorker, step: number, text: string, place?: { readonly answers?: boolean }) => {
		w.onEvent({ kind: 'step_start', step }, place);
		w.onEvent({ kind: 'text_delta', step, text }, place);
	};

	test('equal call ids and turn numbers, calls at the same time: blocks, originals and step rows do not mix', async () => {
		const newGates = () => new Map([['T1/call_0', new DeferredPromise<string>()], ['T2/call_0', new DeferredPromise<string>()]]);
		let gates = newGates();
		const { a, b, ran, progress, shown, fullTexts } = open({ run: (c, outcome) => { outcome.note = `note of ${c.id}`; return gates.get(c.id)!.p; } });
		const long = 'x'.repeat(60);
		const [ofA, ofB] = [turn(a, 1, read(`a/${long}`), 7), turn(b, 1, read(`b/${long}`), 9)];
		// the second one ends first
		await gates.get('T2/call_0')!.complete('result of b');
		await ofB;
		assert.deepStrictEqual(progress.rows.map(r => [r.kind, r.step, r.state]), [['model', 1, 'ok'], ['tool', 1, 'running'], ['model', 2, 'ok'], ['tool', 2, 'ok']]);
		await gates.get('T1/call_0')!.complete('result of a');
		assert.deepStrictEqual([(await ofA).text, (await ofB).text], ['result of a', 'result of b']);
		assert.deepStrictEqual(ran.map(r => r.id), ['T1/call_0', 'T2/call_0'], 'the tools see two calls');
		assert.deepStrictEqual(progress.rows.filter(r => r.kind === 'tool').map(r => [r.step, r.state, r.ms, r.note]), [[1, 'ok', 7, 'note of T1/call_0'], [2, 'ok', 9, 'note of T2/call_0']]);
		// every reader of the blocks finds each row's own call, whole
		const text = (path: string, result: string) => `AI Invoking Tool: \`anyagent_read_file\`\n\nParameters:\n\`\`\`json\n{"path":"${path}"}\n\`\`\`\n\nResult:\n\`\`\`json\n${result}\n\`\`\`\nTool Completed Successfully`;
		assert.deepStrictEqual(progressRowCopyTexts(progress.toWeb(), shown.text, fullTexts).filter(t => t.includes('Invoking')).map(t => t.replace(/\*\*/g, '')), [text(`a/${long}`, 'result of a'), text(`b/${long}`, 'result of b')]);
		assert.deepStrictEqual([progress.step, progress.toolCalls], [2, 2]);
		// the next time the first one ends first
		gates = newGates();
		const next = [turn(a, 2, read('c')), turn(b, 2, read('d'))];
		await gates.get('T1/call_0')!.complete('result of a');
		await next[0];
		assert.deepStrictEqual(progress.rows.filter(r => r.kind === 'tool').map(r => r.state), ['ok', 'ok', 'ok', 'running']);
		await gates.get('T2/call_0')!.complete('result of b');
		await next[1];
	});

	test('every conversation has a name of its own, also a later one of the same task: what one read is not in the other', async () => {
		const { answer, a, b, ran } = open();
		await turn(a, 1, read('a.ts'));
		await turn(a, 2, read('b.ts'));
		await turn(b, 1, read('a.ts'));
		// a new loop of the same worker, and the task begun a second time
		a.noProgress.bind(() => true);
		await turn(a, 1, read('c.ts'));
		await turn(answer.makeWorker('T1', 'executor'), 1, read('a.ts'));
		const names = ran.map(r => r.conversation);
		assert.deepStrictEqual([names.length, names[0] === names[1], new Set(names).size], [5, true, 4]);
	});

	test('the tokens of the answer are those of all its conversations', async () => {
		const { a, b, progress } = open();
		await turn(a, 1, read('a.ts'));
		await turn(b, 1, read('b.ts'));
		await turn(a, 2, read('c.ts'));
		assert.deepStrictEqual([progress.tokens, progress.byModel], [33, { m: { input: 30, output: 3 } }]);
	});

	test('the same file read in both is no repetition; a repetition in one is no stall of the other', async () => {
		const { a, b, ran } = open();
		assert.ok(!(await turn(a, 1, read('a.ts'))).blocked);
		assert.ok(!(await turn(b, 1, read('first.ts'))).blocked);
		assert.ok(!(await turn(b, 2, read('a.ts'))).blocked, 'the other conversation has not seen it');
		assert.strictEqual(ran.length, 3);
		for (let step = 2; step <= 8; step++) {
			assert.ok((await turn(a, step, read('a.ts'))).blocked);
			assert.ok(!(await turn(b, step + 1, read(`b${step}.ts`))).blocked);
		}
		assert.match(a.noProgress.repeated()!.join(), /^anyagent_read_file .*a\.ts/);
		assert.strictEqual(b.noProgress.repeated(), undefined);
		// the model is told the step of its own conversation, not the one of the answer
		assert.match((await turn(b, 10, read('a.ts'))).text, /at step 2 of this answer/);
		await turn(b, 11, call('anyagent_get_ticket_data', {}));
		assert.match((await turn(b, 12, call('anyagent_get_ticket_data', {}))).text, /at step 11 of this answer/);
		// a change of approach of one starts only its own count again; what one model still holds says nothing about the other
		a.noProgress.restart();
		assert.strictEqual(a.noProgress.repeated(), undefined);
		a.noProgress.bind(() => false);
		b.noProgress.bind(() => true);
		assert.ok(!(await turn(a, 9, read('a.ts'))).blocked, 'lost: it is read again');
		assert.ok((await turn(b, 13, read('a.ts'))).blocked);
		await turn(a, 10, read('c.ts'));
		await turn(a, 11, read('a.ts'));
		assert.deepStrictEqual([a.filesRead(), b.filesRead().slice(0, 2), b.filesRead().slice(-2)], [['a.ts', 'c.ts'], ['b8.ts', 'b7.ts'], ['a.ts', 'first.ts']], 'the newest first');
	});

	test('what one of them changed can be read again by the other, also when it changed while the other was reading', async () => {
		const slow = new DeferredPromise<string>();
		let hold = false;
		const { a, b } = open({ run: c => hold && c.name === 'anyagent_read_file' ? slow.p : readResult(c.args.path) });
		const ticket = call('anyagent_get_ticket_data', { workspace_id: 'W', ticket_id: 'W-1' });
		await turn(a, 1, read('a.ts'));
		await turn(a, 2, ticket);
		assert.deepStrictEqual([!!(await turn(a, 3, read('a.ts'))).blocked, !!(await turn(a, 4, ticket)).blocked], [true, true]);
		await turn(b, 1, edit('a.ts'));
		assert.deepStrictEqual([!!(await turn(a, 5, read('a.ts'))).blocked, !!(await turn(a, 6, ticket)).blocked], [false, false]);
		hold = true;
		const reading = turn(a, 7, read('b.ts'));
		await turn(b, 2, edit('b.ts'));
		await slow.complete(readResult('b.ts'));
		await reading;
		assert.ok(!(await turn(a, 8, read('b.ts'))).blocked, 'the text it read may be the one from before the change');
		assert.ok((await turn(a, 9, read('b.ts'))).blocked, 'nothing was changed since');
	});

	test('each has its own evidence; the answer the user reads is held against the calls of all', async () => {
		const { a, b, answer, claimGuard, progress, texts } = open({
			missing: ['src/made/up.ts', 'src/seen/byA.ts'],
			run: (c, outcome) => {
				outcome.failed = c.args.path === 'src/broken.ts';
				if (c.name === 'anyagent_edit_file' && !outcome.failed) {
					outcome.made = { changedFiles: [String(c.args.path)] };
				}
				return outcome.failed ? '{"success":false,"error":"No such file"}' : c.name === 'anyagent_edit_file' ? '{"success":true}' : 'It is in src/seen/byA.ts';
			}
		});
		await turn(a, 1, edit('src/login.ts'));
		await turn(a, 2, read('list.txt'));
		await turn(b, 1, edit('src/broken.ts'));
		const check = (w: ICentralWorker, text: string) => w.checkText(text, CancellationToken.None);
		says(a, 3, 'x', silent);
		says(b, 2, 'x', silent);
		const wrote = texts.length;
		const done = '- [x] src/login.ts is done';
		assert.strictEqual(await check(a, done), undefined);
		assert.match(await check(b, done) ?? '', /no commit, diff or file change of this run shows src\/login\.ts/);
		assert.strictEqual(await check(a, 'See src/seen/byA.ts.'), undefined, 'a result of its own calls showed it');
		assert.match(await check(b, 'See src/seen/byA.ts.') ?? '', /src\/seen\/byA\.ts/);
		assert.strictEqual(texts.length, wrote, 'their texts are not the answer: nothing of these checks is in it');
		assert.deepStrictEqual(progress.rows.map(r => r.label).filter(l => l?.includes('check')), ['Reference check 1: all found', 'Reference check 1: all found', 'Answer check 1: 1 done claim without evidence, sent back', 'Reference check 2: 1 not found, sent back'], 'the steps show them');
		assert.deepStrictEqual([a.did(), b.did()].map(d => [d.list, d.calls.succeeded, d.calls.failed]), [
			['1. Called anyagent_edit_file: succeeded (changed login.ts)\n2. Read with anyagent_read_file: succeeded', 1, 0],
			['1. Called anyagent_edit_file: not run (nothing changed): No such file', 0, 1]
		]);
		// a third one writes the answer from what they did
		const writer = answer.makeWorker('', 'writer');
		says(writer, 1, done);
		assert.strictEqual(await check(writer, done), undefined);
		assert.strictEqual(await check(writer, 'See src/seen/byA.ts.'), undefined);
		assert.strictEqual(writer.did().list, claimGuard.didList());
		assert.match(await check(writer, 'See src/made/up.ts.') ?? '', /src\/made\/up\.ts/);
		assert.ok(texts.at(-1)!.endsWith(`${done}\n\n*(AnyAgent check: this code reference was not found in the project: \`src/made/up.ts\`. The AI corrects them.)*\n\n`));
	});

	test('only the text of the conversation that answers is in the answer, and only that one is replaced when it is sent back; refused pictures are said once', async () => {
		const { a, b, claimGuard, shown, refused } = open();
		says(a, 1, 'What the first task found. ', silent);
		says(b, 1, 'The answer. ', { answers: true });
		says(a, 2, 'More of the first task. ', silent);
		b.onEvent({ kind: 'text_delta', step: 1, text: 'Its end. ' }, { answers: true });
		a.onEvent({ kind: 'notice', text: IMAGES_NOT_SUPPORTED_NOTICE }, silent);
		b.onEvent({ kind: 'notice', text: IMAGES_NOT_SUPPORTED_NOTICE }, silent);
		b.onEvent({ kind: 'text_delta', step: 1, text: '' }, { answers: true });
		b.write('(a check)');
		const said = `\n\n*${IMAGES_NOT_SUPPORTED_NOTICE}*\n\n`;
		assert.deepStrictEqual([shown.text, refused()], [`The answer. Its end. (a check)${said}`, 1]);
		a.write('(a note)');
		a.onAnswerSentBack();
		assert.strictEqual(claimGuard.finishAnswer(shown.text), `The answer. Its end. (a check)${said}(a note)`);
		b.onAnswerSentBack();
		says(b, 2, 'The better answer.');
		b.onAnswerSentBack();
		says(b, 3, 'The best answer.');
		assert.strictEqual(claimGuard.finishAnswer(shown.text).trim(), `${said.trim()}\n\n(a note)The best answer.`);
	});

	test('a call the user runs again goes to the AI that made it; after its end to the next answer of the chat', async () => {
		const { a, b, ran, ofChat } = open();
		await turn(a, 1, read('a.ts'));
		await turn(b, 1, read('b.ts'));
		const again = (text: string): IAgentToolExchange => ({ name: 'anyagent_read_file', args: {}, text });
		const earlier = again('of an earlier answer');
		ofChat.push(earlier);
		const [ofA, ofB, late] = [again('of a'), again('of b'), again('of b, taken too late')];
		assert.deepStrictEqual([ran[1].outcome.ranAgain!(ofB), ran[0].outcome.ranAgain!(ofA)], [true, true]);
		assert.deepStrictEqual([a.takeToolExchanges(), b.takeToolExchanges(), a.takeToolExchanges()], [[earlier, ofA], [ofB], []]);
		assert.strictEqual(ran[1].outcome.ranAgain!(late), true);
		b.end();
		assert.deepStrictEqual([ran[1].outcome.ranAgain!(late), ran[0].outcome.ranAgain!(ofA)], [false, true]);
		assert.deepStrictEqual(ofChat, [late]);
	});

	test('the answer builds when one of them does; the step limit stays the same', async () => {
		const { a, b, answer, progress } = open();
		await turn(b, 1, read('b.ts'));
		assert.deepStrictEqual([answer.isBuilding, progress.stepLimit], [false, 20]);
		await turn(a, 1, call('anyagent_edit_workflow', {}));
		assert.deepStrictEqual([answer.isBuilding, progress.stepLimit], [true, 20]);
	});

	test('explore helper: a question that failed in one may be asked in the other; its block stands where the call began', async () => {
		const failed: ScriptedReply = { text: 'Answer: maybe\nCONFIDENCE: not sure' };
		const { a, b, shown } = open({ explore: [failed, { text: 'Answer: in a.ts\nCONFIDENCE: sure' }] });
		const ask = call(EXPLORE_TOOL, { question: 'Where is it?' });
		const [first] = await Promise.all([turn(a, 1, ask), turn(b, 1, read('b.ts'))]);
		assert.strictEqual(JSON.parse(first.text).confident, false);
		assert.match((await turn(a, 2, ask)).text, /Not run again/);
		assert.strictEqual(JSON.parse((await turn(b, 2, ask)).text).confident, true);
		assert.deepStrictEqual([...shown.text.matchAll(/Invoking Tool:\*\* `(\w+)`/g)].map(m => m[1]), [EXPLORE_TOOL, 'anyagent_read_file', EXPLORE_TOOL, EXPLORE_TOOL]);
	});

	test('one conversation: ids and turns are its own, everything is written at the end, also a late line of an earlier call', async () => {
		const { answer, ran, texts, shown, fullTexts, progress, done } = open({ missing: ['src/made/up.ts'] });
		const only = answer.makeWorker('', 'executor');
		only.onEvent({ kind: 'step_start', step: 1 });
		only.onEvent({ kind: 'text_delta', step: 1, text: 'I look it up.' });
		const first = read('a.ts');
		only.onEvent({ kind: 'tool_call', step: 1, call: first });
		only.onEvent({ kind: 'tool_result', step: 1, call: first, outcome: await only.invokeTool(first, CancellationToken.None), durationMs: 1 });
		// a request about a program the first call left in the background is answered while the second call runs
		const second: IAgentToolCall = { ...read('b.ts'), argsProblem: undefined };
		only.onEvent({ kind: 'step_start', step: 2 });
		const running = only.invokeTool(second, CancellationToken.None);
		ran[0].block.write('> **Permission:** late\n');
		await running;
		const broken: IAgentToolCall = { ...call('anyagent_edit_file', {}), argsProblem: { raw: `{"path": "${'y'.repeat(3000)}`, length: 3010, parserError: 'Unterminated string', cutOff: true } };
		only.onEvent({ kind: 'tool_result', step: 2, call: broken, outcome: { text: 'Not run', isError: true }, durationMs: 0 });
		only.onEvent({ kind: 'step_start', step: 3 });
		only.onEvent({ kind: 'text_delta', step: 3, text: 'The answer.' });
		assert.ok(texts.every((t, i) => i === 0 || t.startsWith(texts[i - 1])), 'nothing that was written moves');
		assert.deepStrictEqual(ran.map(r => r.id), ['call_0', 'call_0']);
		assert.ok(shown.text.indexOf('late') > shown.text.indexOf('b.ts'));
		assert.deepStrictEqual([splitAnswerAndSteps(shown.text).answer.trim(), fullTexts.map(t => t.full), progress.step, done.map(d => d.name)], ['The answer.', [broken.argsProblem!.raw], 3, ['anyagent_read_file']]);
		assert.strictEqual(only.did().list, '1. Read with anyagent_read_file: succeeded\n2. Read with anyagent_read_file: succeeded\n3. Called anyagent_edit_file: not run (nothing changed): Not run');
	});

	test('AI-37: a reply that went round is not in the answer, the sentence about it only as long as nothing follows; one that broke off stays until the whole one is there', () => {
		const ROUND = 'I will check the window again. '.repeat(700);
		const start = (place?: { readonly answers?: boolean }) => {
			const w = open();
			const send = (e: AgentLoopEvent) => w.a.onEvent(e, place);
			return { ...w, send, saved: () => w.claimGuard.finishAnswer(w.shown.text) };
		};
		const once = start();
		says(once.a, 1, ROUND);
		once.send({ kind: 'reply_dropped', step: 1, because: 'It repeated itself.' });
		assert.strictEqual(once.shown.text, '\n\n*It repeated itself.*\n\n');
		says(once.a, 2, 'All is there.');
		assert.strictEqual(once.saved(), '\n\nAll is there.'.trimStart());

		// twice: what it said before that is the answer, with the sentence under it; nothing at all: the sentence alone
		for (const [kept, saved] of [['All is there.', 'All is there.\n\n*Once more.*'], [undefined, '*Once more.*']] as const) {
			const twice = start();
			for (const because of ['It repeated itself.', 'Once more.']) {
				says(twice.a, 1, kept ? ROUND : '');
				twice.send({ kind: 'reply_dropped', step: 1, because, ...(because === 'Once more.' && kept ? { kept } : {}) });
			}
			assert.strictEqual(twice.saved().trim(), saved);
		}

		// (what it kept ends inside a block of code: the sentence is no code)
		const code = start();
		says(code.a, 1, '```html\n<table>\n');
		code.send({ kind: 'reply_dropped', step: 1, because: 'Once more.', kept: '```html\n<table>' });
		assert.strictEqual(code.shown.text, '```html\n<table>\n```\n\n*Once more.*\n\n');

		// in a job its view says why; what it kept is the answer that is replaced by the next one
		const job = start({ answers: true });
		says(job.a, 1, ROUND, { answers: true });
		job.send({ kind: 'reply_dropped', step: 1, because: 'It repeated itself.', kept: 'Half of it is there.' });
		assert.strictEqual(job.shown.text, 'Half of it is there.');
		says(job.a, 2, 'All is there.', { answers: true });
		assert.strictEqual(job.saved(), 'All is there.');

		// the connection broke inside a block of code: what is under it is no code
		const broke = start();
		says(broke.a, 1, 'Look:\n```js\nlet a;');
		broke.send({ kind: 'reply_dropped', step: 1 });
		assert.ok(/^Look:\n```js\nlet a;\n```\n\n\*[^`]+\*\n\n$/.test(broke.shown.text), broke.shown.text);
		broke.send({ kind: 'text_delta', step: 1, text: 'Look:\n```js\nlet a = 1;\n```\n' });
		assert.strictEqual(broke.saved(), 'Look:\n```js\nlet a = 1;\n```\n');
	});
});
