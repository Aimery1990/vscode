/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentToolExchange } from '../../aiAgent/common/agentLoop.js';
import { IRunLogCall } from '../../aiAgent/common/aiAgentRunRecorder.js';
import { RunLogProtection } from '../../aiAgent/browser/runLogProtection.js';

/**
 * AI-07: what one answer of Agent Central knows of protected locations. The website, the phone and the saved record get
 * its texts through {@link mask}, which knows the paths of these locations also before the first call. Making it takes a
 * moment, so it is made when the answer starts and again after each call that was looked at.
 */
export class AnswerProtection extends RunLogProtection {
	private made: ((text: string) => string) | undefined;
	private readonly seen = (text: string) => this.maskSeen(text);

	/** Another function after each call that was looked at. */
	get mask(): (text: string) => string {
		return this.made ?? this.seen;
	}

	override async setOwnWords(texts: readonly unknown[]): Promise<void> {
		await super.setOwnWords(texts);
		this.made = await this.masker();
	}

	override async judge(call: IRunLogCall): Promise<boolean> {
		const isProtected = await super.judge(call);
		this.made = await this.masker();
		return isProtected;
	}

	/** The results the model gets before its first step (Run again, Try again): what they hold is known before it can repeat it. */
	async judgeAll(exchanges: readonly IAgentToolExchange[]): Promise<void> {
		for (const x of exchanges) {
			await this.judge({ tool: x.name, args: x.args, result: x.text, ...(x.protected ? { protected: true } : {}) });
		}
	}
}
