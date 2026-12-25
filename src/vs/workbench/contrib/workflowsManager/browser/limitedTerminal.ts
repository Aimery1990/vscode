/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import type { ITerminalInstance } from '../../terminal/browser/terminal.js';
import { IAiRunLimit, ILimitedResult, ILimitedRun } from '../../aiAgent/common/aiRunLimit.js';

/*
 * CI-276 (ANYAG-1093): the Python, SQLite and SSH components run their program in a hidden terminal. A terminal cannot be
 * held to a folder limit, so when an AI started the run the same script runs through the shared process, inside the limit of
 * that AI. For the component it looks like its terminal.
 */

/** What the components use of their hidden terminal. */
export type IRunTerminal = Pick<ITerminalInstance, 'onData' | 'onExit' | 'sendText' | 'dispose'> & {
	/** How long the user was asked, so far: not part of a time limit. */
	readonly waitedMs?: number;
	/** What the limit stopped, for the AI. */
	readonly limitNote?: string;
};

/** For AnyAgent's own small helpers: they write only their result. */
export const ONLY_OWN_FILES: Pick<IAiRunLimit, 'run'> = {
	run: async (run, start) => ({ result: await start({ rules: [], ...(run.own ? { own: run.own } : {}) }), waitedMs: 0 })
};

export interface ILimitedTerminalOptions {
	readonly cwd: string;
	readonly env?: Readonly<Record<string, string>>;
	/** The line the script prints at its end; its first group is the exit code. */
	readonly end?: RegExp;
	/** The file the program writes its output into. */
	readonly log?: string;
}

/** The user's own environment, without what belongs to this app. */
export function programEnv(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(processEnv)) {
		if (typeof value === 'string' && !/^(ELECTRON_|VSCODE_)/.test(name)) {
			out[name] = value;
		}
	}
	return out;
}

export class LimitedTerminal implements IRunTerminal {
	private readonly store = new DisposableStore();
	private readonly data = this.store.add(new Emitter<string>());
	readonly onData = this.data.event;
	private readonly exit = this.store.add(new Emitter<number | undefined>());
	readonly onExit = this.exit.event;
	/** The command in the shared process (ILocalGitService.commandBlocked). */
	operation: string | undefined;
	private stopped = false;
	private waited = 0;
	private waitsSince: number | undefined;
	limitNote: string | undefined;
	/** After its end. */
	result: ILimitedResult | undefined;

	constructor(private readonly service: ILocalGitService, private readonly limit: Pick<IAiRunLimit, 'run'>, private readonly run: ILimitedRun, private readonly options: ILimitedTerminalOptions) { }

	get waitedMs(): number {
		return this.waited + (this.waitsSince === undefined ? 0 : Date.now() - this.waitsSince);
	}

	async sendText(text: string): Promise<void> {
		if (text === '\x03') {
			this.stop();
		} else if (!this.stopped && !this.operation) {
			void this.start(text);
		}
	}

	dispose(): void {
		this.stop();
		this.store.dispose();
	}

	private stop(): void {
		this.stopped = true;
		if (this.operation) {
			this.service.cancel(this.operation).catch(() => undefined);
		}
	}

	private async start(script: string): Promise<void> {
		const { log, cwd, env, end } = this.options;
		// the end of its output also goes to the shared process, which looks there for what was stopped
		const text = log ? `${script}\ntail -c 200000 '${log.replace(/'/g, `'\\''`)}' >&2 2>/dev/null` : script;
		try {
			const ended = await this.limit.run({ ...this.run, stopped: () => this.stopped || this.run.stopped?.() === true }, async limit => {
				this.waited = this.waitedMs;
				this.waitsSince = undefined;
				this.operation = generateUuid();
				const r = await this.service.execShell(this.operation, {
					shell: isMacintosh ? 'zsh' : 'bash', platformShell: true, script: text, cwd, env: { ...programEnv(), ...env },
					timeoutMs: 2_000_000_000, maxOutputBytes: 1024 * 1024, keepTail: true, ...(limit ? { limit } : {})
				});
				this.waitsSince = Date.now();
				const code = end?.exec(r.stdout)?.[1];
				return { ...r, exitCode: code === undefined ? r.exitCode : Number(code) };
			});
			this.waitsSince = undefined;
			this.result = ended.result;
			this.waited = ended.waitedMs;
			this.limitNote = ended.note && (ended.denied || ended.result.exitCode !== 0) ? ended.note : undefined;
			this.data.fire(ended.result.stdout);
			this.exit.fire(ended.result.exitCode);
		} catch (err) {
			this.limitNote = `Not run: the program could not be started inside the folder limit. Original error: ${err instanceof Error ? err.message : String(err)}`;
			this.exit.fire(-1);
		}
	}
}
