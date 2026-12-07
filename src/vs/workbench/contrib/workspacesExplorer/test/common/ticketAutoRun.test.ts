/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	AUTO_RUN_MAX_CHAIN, autoRunByName, coerceRunAfterInput, decideAutoRun, IAutoRunInput, isRunAfterOn, readRunAfterChildren, readRunAfterChildrenSwitch,
	readRunAfterDependencies, readRunAfterDependenciesSwitch, setRunAfterChildrenLine, setRunAfterDependenciesLine
} from '../../common/ticketAutoRun.js';

const md = (...lines: string[]) => ['# T', '', '- **Ticket ID**: DEMO-0003', '- **Status**: Todo', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ...lines, ''].join('\n');

function input(o: Partial<IAutoRunInput> = {}): IAutoRunInput {
	return {
		id: 'DEMO-0003',
		canRun: true,
		running: false,
		ownLastRunAt: '2026-12-06T10:00:00.000Z',
		groups: [{ kind: 'dependencies', members: [{ id: 'DEMO-0001', state: 'passed', at: '2026-12-06T11:00:00.000Z' }] }],
		triggerId: 'DEMO-0001',
		chain: ['DEMO-0001'],
		...o
	};
}

suite('CI-132 ticketAutoRun', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the switches: a missing line is On, Off / false / no / 0 are Off', () => {
		assert.strictEqual(isRunAfterOn(undefined), true);
		assert.strictEqual(isRunAfterOn('On'), true);
		for (const v of ['Off', 'false', 'No', '0']) {
			assert.strictEqual(isRunAfterOn(v), false, v);
		}
		assert.strictEqual(readRunAfterDependenciesSwitch(md()), true);
		assert.strictEqual(readRunAfterChildrenSwitch(md('- **Run After Children**: Off')), false);
		assert.strictEqual(coerceRunAfterInput(false), false);
		assert.strictEqual(coerceRunAfterInput('off'), false);
		assert.strictEqual(coerceRunAfterInput('true'), true);
	});

	test('effective values: Depends On needs a valid entry, children need Follow Children on', () => {
		assert.strictEqual(readRunAfterDependencies(md()), false, 'no Depends On');
		assert.strictEqual(readRunAfterDependencies(md('- **Depends On**: DEMO-0001 (Invalid)')), false, 'only an invalid entry');
		assert.strictEqual(readRunAfterDependencies(md('- **Depends On**: DEMO-0001')), true, 'default on');
		assert.strictEqual(readRunAfterDependencies(md('- **Depends On**: DEMO-0001', '- **Run After Dependencies**: Off')), false);
		assert.strictEqual(readRunAfterChildren(md()), true, 'Follow Children is on by default');
		assert.strictEqual(readRunAfterChildren(md('- **Follow Children**: Off')), false);
		assert.strictEqual(readRunAfterChildren(md('- **Run After Children**: Off')), false);
	});

	test('the lines are written next to their relation and replaced in place', () => {
		const a = setRunAfterDependenciesLine(md('- **Depends On**: DEMO-0001', '- **Follow Children**: On'), false);
		assert.ok(a.includes('- **Depends On**: DEMO-0001\n- **Run After Dependencies**: Off\n- **Follow Children**: On'), a);
		const b = setRunAfterChildrenLine(a, false);
		assert.ok(b.includes('- **Follow Children**: On\n- **Run After Children**: Off'), b);
		const c = setRunAfterDependenciesLine(b, true);
		assert.strictEqual(c.match(/Run After Dependencies/g)?.length, 1);
		assert.ok(c.includes('- **Run After Dependencies**: On'));
		// no Follow Children line: after Run After Dependencies / Depends On
		const d = setRunAfterChildrenLine(md('- **Depends On**: DEMO-0001'), true);
		assert.ok(d.includes('- **Depends On**: DEMO-0001\n- **Run After Children**: On'), d);
	});

	test('runs when every ticket it waits for passed and one run is newer than its own', () => {
		const d = decideAutoRun(input());
		assert.deepStrictEqual(d, { run: true, reason: 'Started because DEMO-0001 finished' });
		assert.strictEqual(autoRunByName('DEMO-0001'), 'after DEMO-0001 finished');
	});

	test('a ticket that never ran runs once everything passed', () => {
		assert.strictEqual(decideAutoRun(input({ ownLastRunAt: undefined })).run, true);
	});

	test('once per round: no run when its own run is newer than every run it waits for', () => {
		const d = decideAutoRun(input({ ownLastRunAt: '2026-12-06T12:00:00.000Z' }));
		assert.strictEqual(d.run, false);
		assert.match(d.reason, /already ran after/);
	});

	test('a failed, stopped or never run dependency: no run', () => {
		for (const [state, word] of [['failed', 'failed'], ['stopped', 'was stopped'], ['notRun', 'has not run']] as const) {
			const d = decideAutoRun(input({ groups: [{ kind: 'dependencies', members: [{ id: 'DEMO-0001', state: 'passed', at: '2026-12-06T11:00:00.000Z' }, { id: 'DEMO-0002', state }] }] }));
			assert.strictEqual(d.run, false, state);
			assert.ok(d.reason.includes(`DEMO-0002 ${word}`), d.reason);
		}
	});

	test('dependencies and children both on: both groups must have passed', () => {
		const groups = [
			{ kind: 'dependencies' as const, members: [{ id: 'DEMO-0001', state: 'passed' as const, at: '2026-12-06T11:00:00.000Z' }] },
			{ kind: 'children' as const, members: [{ id: 'DEMO-0005', state: 'failed' as const, at: '2026-12-06T11:00:00.000Z' }] }
		];
		assert.strictEqual(decideAutoRun(input({ groups })).run, false);
	});

	test('never: nothing to wait for, a root / Removed / Archived ticket, running, locked', () => {
		assert.strictEqual(decideAutoRun(input({ groups: [] })).run, false);
		assert.strictEqual(decideAutoRun(input({ canRun: false })).run, false);
		const running = decideAutoRun(input({ running: true }));
		assert.strictEqual(running.run, false);
		assert.match(running.reason, /already running/);
		const locked = decideAutoRun(input({ locked: 'its canvas is locked' }));
		assert.deepStrictEqual(locked, { run: false, reason: 'DEMO-0003 was not started: its canvas is locked.' });
	});

	test('a cycle stops: a ticket already started in this round is not started again', () => {
		const d = decideAutoRun(input({ chain: ['DEMO-0003', 'DEMO-0001'] }));
		assert.strictEqual(d.run, false);
		assert.match(d.reason, /DEMO-0003 -> DEMO-0001 -> DEMO-0003/);
	});

	test('a chain stops after the maximum', () => {
		const chain = Array.from({ length: AUTO_RUN_MAX_CHAIN + 1 }, (_, i) => `DEMO-01${String(i).padStart(2, '0')}`);
		assert.strictEqual(decideAutoRun(input({ chain })).run, false);
		assert.strictEqual(decideAutoRun(input({ chain: chain.slice(0, AUTO_RUN_MAX_CHAIN) })).run, true);
	});
});
