/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentToolCall, IAgentToolOutcome } from '../../../common/agentLoop.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { act, EngineBench, IScript, IWorkTurn, planOf, proof, say, tool, write } from './engineBench.js';

/*
 * AI-35: a point about what a picture shows is judged by seeing the picture. The "pictures" of these tests are files whose
 * text is what they show, and the Verifier of the script answers from what stands in its request.
 */
suite('AI-35 the Verifier looks at pictures', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const LOOK = 'anyagent_look_at_image';

	/** `takes`: whether the model takes pictures. */
	function bench(files: Record<string, string>, script: Partial<IScript>, takes = true, more: Partial<IJobHost> = {}) {
		const looked: string[] = [];
		let refused = 0, offered = 0;
		const b: EngineBench = disposables.add(new EngineBench(files, { ...script, work: script.work ?? {} }, {
			readTools: [tool('read_file'), tool(LOOK)],
			read: async (call: IAgentToolCall): Promise<IAgentToolOutcome> => {
				if (call.name !== LOOK) {
					return b.invoke(call);
				}
				const path = String(call.args.path);
				looked.push(path);
				const shows = b.files.get(path);
				return !shows ? { text: JSON.stringify({ success: false, error: `The file "${path}" ${shows === '' ? 'is empty' : 'does not exist'}.` }), isError: true }
					: { text: JSON.stringify({ success: true, path }), images: [{ name: path, mimeType: 'image/png', base64: shows }] };
			},
			transport: {
				request: async (o, t) => {
					if (!takes && String(o.data).includes('image_url')) {
						refused++;
						return { res: { statusCode: 400, headers: {} }, stream: bufferToStream(VSBuffer.fromString(JSON.stringify({ error: { message: 'fake is not a multimodal model' } }))) };
					}
					offered += refused && (JSON.parse(String(o.data)).tools ?? []).some((x: { function?: { name?: string } }) => x.function?.name === LOOK) ? 1 : 0;
					return b.server.request(o, t);
				}
			},
			...more
		}));
		return { b, looked, refused: () => refused, offered: () => offered };
	}
	const planner = (done = 'out/a.png shows a red button') => () => planOf([{ title: 'Make it red', done_when: [done], changes: ['out/a.png'] }]);
	const look = (what = 'Open out/a.png: the button is red', covers = 'out/a.png shows a red button') => () => ({ cases: [{ covers, what, kind: 'new', how: 'look' }] });
	/** It sees the color in the picture that came with the request. */
	const sees = (user: string) => {
		const color = /\[picture data:image\/png;base64,(\w+)\]/.exec(user)?.[1];
		return { results: color ? [{ id: 'C1', got: color === 'red' ? 'pass' : 'fail', why: `It is ${color}`, evidence: `a.png: a ${color} button` }] : [{ id: 'C1', got: 'pass', why: 'It is red', evidence: 'The worker says that it is red' }], false_claim: '', wrong_language: false };
	};
	const retry = () => ({ causes: ['executor: the button is blue'], progress: 'none', decision: 'retry', why: 'The picture shows a blue button', evidence: ['C1'], next: 'Make it red', wrong_cases: [], expected: [], keep: true, question: '' });

	test('the right picture passes, a wrong one fails although the worker says that it is right', async () => {
		const { b, looked } = bench({}, {
			planner: planner(), cases: look(), check: sees, judge: retry,
			work: { T1: [act(write('out/a.png', 'blue')), say('I looked at it, it is red.'), act(write('out/a.png', 'red')), say('Now it is red.')] }
		});
		assert.strictEqual((await b.run()).stopReason, 'done');
		assert.deepStrictEqual([b.story('got').filter(l => l.includes('/C1')), new Set(looked)], [['got T1/S1/C1 fail', 'got T1/S1/C1 pass'], new Set(['out/a.png'])]);
		const asked = b.readBy('check', 0);
		assert.ok(asked.includes('=== THE PICTURES') && asked.includes('These go with this message: 1. out/a.png') && asked.includes(`with ${LOOK} and "area"`), asked);
		// whoever writes the tests knows that a picture can be looked at
		assert.ok(b.readBy('cases', 0).includes('Whoever checks can see a picture file'), b.readBy('cases', 0));
	});

	test('a model that takes no pictures: the point cannot be judged, whatever is said about it, and it is asked only once', async () => {
		const { b, refused, offered } = bench({}, {
			planner: () => planOf([{ title: 'Make a', done_when: ['out/a.png shows a red button'], changes: ['out/a.png'] }, { title: 'Make b', done_when: ['out/b.png shows a red button'], changes: ['out/b.png'] }]),
			cases: user => {
				const file = `out/${user.includes('- out/b.png') ? 'b' : 'a'}.png`;
				return user.includes('Why it is wrong') ? { cases: [proof(`${file} shows a red button`, `has ${file} red`, { replaces: 'C1' })] } : look(`Open ${file}: the button is red`, `${file} shows a red button`)();
			},
			check: sees,
			judge: () => ({ ...retry(), causes: ['verifier: nobody here can look at it'], decision: 'revise', why: 'It can be tried with a command', wrong_cases: [{ id: 'C1', why: 'Nobody here can look at a picture', quote: 'Make it red' }] }),
			work: { T1: [act(write('out/a.png', 'red')), say('It is red.')], T2: [act(write('out/b.png', 'red')), say('It is red.')] }
		}, false);
		const r = await b.run();
		assert.deepStrictEqual([b.story('got'), refused(), r.stopReason], [['got T1/S1/C1 unclear', 'got T1/S1/C2 pass', 'got T2/S1/C1 unclear', 'got T2/S1/C2 pass'], 1, 'done']);
		assert.strictEqual(offered(), 1, 'only in the conversation in which it was refused');
		const got = r.job.tasks[0].steps[0].attempts[0].check.find(c => c.id === 'T1/S1/C1')!;
		assert.strictEqual(got.why, 'Nobody could look at out/a.png: the model of this run takes no pictures');
		// (the first one went out with the picture and was refused)
		const asked = b.asked.filter(a => a.by === 'check').slice(1).map(a => a.text).join('\n');
		assert.ok(asked.includes('The model of this run takes no pictures: nobody here sees out/a.png.') && !asked.includes('These go with this message'), asked);
		assert.ok(b.readBy('cases', 1).includes('nobody here can see what one shows'), 'the tests that are written after that');
	});

	test('a picture that is not there: that is a proof against it, and none for it', async () => {
		for (const [said, got] of [['fail', 'fail'], ['pass', 'unclear']]) {
			const { b } = bench({}, {
				planner: planner(), cases: look(), judge: () => ({ ...retry(), decision: 'abort', causes: ['executor: there is no picture'] }),
				check: () => ({ results: [{ id: 'C1', got: said, why: 'So it is', evidence: 'The file "out/a.png" does not exist.' }], false_claim: '', wrong_language: false }),
				work: { T1: [act(write('out/x.txt', 'red')), say('It is red.')] }
			});
			await b.run();
			assert.strictEqual(b.story('got').find(l => l.includes('/C1')), `got T1/S1/C1 ${got}`);
			assert.ok(b.readBy('check', 0).includes('out/a.png could not be shown: The file "out/a.png" does not exist.'), b.readBy('check', 0));
		}
	});

	test('a point that names no picture is judged from the one the worker made; nothing about pictures: the requests are as before', async () => {
		const { b } = bench({}, {
			planner: planner('The page has a red button'), cases: look('The button of the page is red', 'The page has a red button'), check: sees,
			work: { T1: [act(write('out/a.png', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([(await b.run()).stopReason, b.story('got').find(l => l.includes('/C1'))], ['done', 'got T1/S1/C1 pass']);

		const plain = bench({}, { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await plain.b.run();
		assert.ok(!/picture/i.test(plain.b.asked.map(a => a.text).join('\n')) && !plain.looked.length);
	});

	test('a pass needs every picture the point names, and the one in that folder; a fail stands with one of them', async () => {
		const at = async (what: string, made: Record<string, string>, said: 'pass' | 'fail') => {
			const { b } = bench({}, {
				planner: planner(), cases: look(what), judge: () => ({ ...retry(), decision: 'abort' }),
				check: () => ({ results: [{ id: 'C1', got: said, why: 'I see it', evidence: 'x.png: a red button' }], false_claim: '', wrong_language: false }),
				work: { T1: [act(...Object.entries(made).map(([p, t]) => write(p, t))), say('It is red.')] }
			});
			await b.run();
			const got = b.store.job.tasks[0].steps[0].attempts[0].check.find(c => c.id === 'T1/S1/C1')!;
			return `${got.got}: ${got.why}`;
		};
		const both = { 'dark/x.png': 'red', 'light/x.png': 'red' };
		assert.deepStrictEqual([
			await at('dark/x.png and light/x.png: the button is red', both, 'pass'),
			await at('dark/x.png and light/x.png: the button is red', { 'dark/x.png': 'red' }, 'pass'),
			await at('dark/x.png and light/x.png: the button is red', { 'dark/x.png': 'red' }, 'fail'),
			await at('light/x.png: the button is red', { 'dark/x.png': 'red' }, 'pass'),
			await at('x.png: the button is red', both, 'pass'),
			await at('x.png: the button is red', { ...both, 'other/x.png': '' }, 'pass')
		], [
			'pass: I see it',
			'unclear: Nobody could look at light/x.png: The file "light/x.png" does not exist.',
			'fail: I see it',
			'unclear: Nobody could look at light/x.png: The file "light/x.png" does not exist.',
			'pass: I see it',
			'unclear: Nobody could look at other/x.png: The file "other/x.png" is empty.'
		]);
	});

	test('a picture the work made before it changed the code: the Verifier is told so', async () => {
		const told = async (changed: Date, work: readonly IWorkTurn[], files: Record<string, string> = {}) => {
			const { b } = bench(files, { planner: planner(), cases: look(), check: sees, work: { T1: [...work, say('It is red.')] } }, true, {
				read: async call => ({ text: JSON.stringify({ success: true, path: call.args.path, changed: changed.toISOString() }), images: [{ name: String(call.args.path), mimeType: 'image/png', base64: 'red' }] })
			});
			await b.run();
			return /out\/a\.png was made before the last change of the work \(([^)]*)\)/.exec(b.readBy('check'))?.[1];
		};
		const picture = act(write('out/a.png', 'red')), code = act(write('src/a.ts', 'blue'), write('notes.md', 'x'));
		assert.deepStrictEqual([
			await told(new Date(0), [picture, code]),
			// (made anew by a test since)
			await told(new Date(Date.now() + 60_000), [picture, code]),
			// (it was there before the work: a picture of what it should look like)
			await told(new Date(0), [code], { 'out/a.png': 'red' }),
			await told(new Date(0), [picture])
		], ['src/a.ts', undefined, undefined, undefined]);
	});

	test('more pictures than one check gets: the ones a point names come first', async () => {
		const names = ['a', 'b', 'c', 'd', 'e'].map(n => `out/${n}.png`);
		const { b } = bench({}, {
			planner: planner(), cases: look(), check: sees,
			work: { T1: [act(...names.map(n => write(n, n.includes('a.') ? 'red' : 'blue'))), say('It is red.')] }
		});
		await b.run();
		// (the text of the answer is checked beside it, in a request of its own)
		const asked = b.asked.find(a => a.by === 'check' && a.text.includes('=== THE PICTURES'))?.text ?? '';
		assert.ok(asked.includes('1. out/a.png, 2. out/e.png, 3. out/d.png, 4. out/c.png\n') && asked.includes('More pictures of the work: out/b.png.'), asked);
		assert.strictEqual(b.story('got').find(l => l.includes('/C1')), 'got T1/S1/C1 pass');
	});
});
