/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../../base/common/arrays.js';
import { crashIn, forgetCommand, inWordsOf, lookCommand, NOT_SHARED, startCommand, startOf } from '../../common/orchestration/sharedStart.js';
import { ICheckCommandResult, IJobHost } from './jobHost.js';

type RunCheck = NonNullable<IJobHost['runCheck']>;

/** So long a program may run for several tests at most. */
const MOST_SEC = 300;

/**
 * AI-51: runs tests that start the same program (sharedStart.ts) as one: the program once, and then what each of them does
 * with it, as a command of its own, before anything of it goes back. `parts`: what each of them gave; undefined: there is
 * nothing to share, and each has to start the program itself. `name`: of the files that keep what it printed. Undefined: they
 * cannot be run as one.
 */
export function startingOnce(runCheck: RunCheck, commands: readonly string[], name: string): { readonly run: RunCheck; readonly parts: () => readonly ICheckCommandResult[] | undefined } | undefined {
	const starts = commands.map(c => startOf(c)!);
	const start = startCommand(starts, name);
	if (start === undefined) {
		return undefined;
	}
	let parts: readonly ICheckCommandResult[] | undefined;
	const run: RunCheck = async (_command, timeoutSec, token) => {
		parts = undefined;
		// (one by one they would have had this time together)
		const program = await runCheck(start, Math.min(MOST_SEC, timeoutSec * commands.length), token);
		if (token.isCancellationRequested || program.timedOut) {
			// (what was stopped was stopped for all of them)
			parts = starts.map(s => ({ ...program, output: inWordsOf(s, program.output, name) }));
			return program;
		}
		if (program.leftRunning) {
			// (that was ended with it, and a test may look for it)
			await runCheck(forgetCommand(name), timeoutSec, token);
			return program;
		}
		if (program.notRun || program.exitCode === NOT_SHARED) {
			return program;
		}
		const crash = program.exitCode > 128 ? crashIn(program.output) : undefined;
		const looks: ICheckCommandResult[] = [];
		for (const [i, start] of starts.entries()) {
			const r = await runCheck(lookCommand(start, name, program.exitCode, i === starts.length - 1), timeoutSec, token);
			looks.push({ ...r, output: [inWordsOf(start, r.output, name), crash].filter(x => x).join('\n'), ms: program.ms + r.ms });
		}
		parts = looks;
		const all = [program, ...looks];
		const files = (of: 'changed' | 'own' | 'built' | 'beside') => distinct(all.flatMap(r => r[of] ?? []));
		return {
			// (another one as soon as one of them ends in another way: whoever runs it twice compares them)
			exitCode: all.reduce((n, r) => (n * 257 + (r.exitCode & 255)) % 1_000_003, 0), output: '',
			changed: files('changed'), own: files('own'), built: files('built'), beside: files('beside'), ms: all.slice(1).reduce((n, r) => n + r.ms - program.ms, program.ms)
		};
	};
	return { run, parts: () => parts };
}
