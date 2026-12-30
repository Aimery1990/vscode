/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobResult } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { writesTo } from '../../../common/orchestration/lookCalls.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

const DATA = 'data/stations.json';
const run = (command: string) => act({ name: RUN_COMMAND_TOOL, args: { command } });
const ADD = 'pnpm radio add Pop; cat data/stations.json';
const LIST = { points: [{ from: 'request', point: 'The list is red', cases: ['The list is red'] }] };

suite('AI-115 what its own tries have left in the files of the user', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const asked = (b: EngineBench) => Array.from({ length: b.count('T1') }, (_, i) => b.readBy('T1', i)).filter(t => t.startsWith('Commands of yours have changed'));
	const first = (r: IJobResult) => r.finalText.split('\n')[0];
	async function go(work: IScript['work'][string], look: IScript['look'] = () => ({ right: [{ case: '1.1', call: 1, quote: 'red: true' }] })): Promise<{ b: EngineBench; r: IJobResult }> {
		const b: EngineBench = disposables.add(new EngineBench({ 'radio.js': 'list', [DATA]: 'Jazz, News' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: LIST }), look, work: { T1: work }
		}, {
			request: 'Make the list red',
			runCheck: async () => ({ exitCode: 0, output: 'red: true', ms: 10, changed: [] })
		}));
		b.meanwhile = line => {
			if (line === ADD) {
				b.files.set(DATA, 'Jazz, News, Pop');
			}
		};
		return { b, r: await b.run(runOneAi) };
	}
	const LOOKS = (_user: string, n: number) => n ? { right: [{ case: '1.1', call: 1, quote: 'red: true' }] } : act({ name: TRY_COMMAND_TOOL, args: { command: 'node radio.js list' } });

	test('it is asked once, with what is different, and puts it back', async () => {
		const { b, r } = await go([act(write('radio.js', 'list, red')), run(ADD), say('The list is red.'), act(write(DATA, 'Jazz, News')), say('The list is red now.')], LOOKS);
		assert.match(asked(b).join('\n---\n'), /^Commands of yours have changed a file that was there before, and you did not edit it yourself:\n- data\/stations\.json \(the last one: pnpm radio add Pop[^]*What is different there now:\n[^]*Jazz, News, Pop[^]*goes back to exactly what it was/);
		assert.deepStrictEqual([b.files.get(DATA), first(r), asked(b).length], ['Jazz, News', 'The list is red now.', 1]);
	});

	test('what it leaves then belongs to the work: it is not asked again', async () => {
		const { b, r } = await go([act(write('radio.js', 'list, red')), run(ADD), say('The list is red.'), say('The list is red, and Pop is there as you asked.')], LOOKS);
		assert.deepStrictEqual([asked(b).length, first(r)], [1, 'The list is red, and Pop is there as you asked.']);
	});

	test('after the corrections it is asked for what the tries of the corrections have left', async () => {
		const { b } = await go([act(write('radio.js', 'list')), say('The list is red.'), act(write('radio.js', 'list, red')), run(ADD), say('It is red.'), act(write(DATA, 'Jazz, News')), say('The list is red now.')],
			(user, n) => n === 0 ? act({ name: TRY_COMMAND_TOOL, args: { command: 'node radio.js list' } }) : { wrong: [{ case: '1.1', what: 'It is not red', call: 1, quote: 'red: true' }] });
		assert.deepStrictEqual([asked(b).length, b.files.get(DATA)], [1, 'Jazz, News']);
	});

	test('nothing is asked when it edited the file itself, or when it is again what it was', async () => {
		const edited = await go([act(write('radio.js', 'list, red'), write(DATA, 'Jazz')), run(ADD), say('The list is red.')], LOOKS);
		const back = await go([act(write('radio.js', 'list, red')), run(ADD), act(write(DATA, 'Jazz, News')), say('The list is red.')], LOOKS);
		assert.deepStrictEqual([edited, back].map(x => [asked(x.b).length, first(x.r)]), [[0, 'The list is red.'], [0, 'The list is red.']]);
	});

	test('a command that says it writes the file does so on purpose', () => {
		for (const c of [`cat > ${DATA} <<'E'\n[]\nE`, `cp /tmp/a.json ${DATA}`, `sed -i '' 's/a/b/' ${DATA}`, `git checkout -- ${DATA}`, `python3 -c "open('${DATA}','w').write('[]')"`]) {
			assert.strictEqual(writesTo(c, `/w/${DATA}`), true, c);
		}
		for (const c of [ADD, 'node radio.js hide Pop', `RADIO_FILE=${DATA} node radio.js add Pop > /tmp/out.txt`]) {
			assert.strictEqual(writesTo(c, `/w/${DATA}`), false, c);
		}
	});
});
