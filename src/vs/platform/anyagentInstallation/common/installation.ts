/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IProductService } from '../../product/common/productService.js';

/**
 * CI-360: this installation of AnyAgent: a random number made at the first start, kept over updates and shared by all
 * profiles (never a hardware number), with the version, the system and the computer's name. A signed-in user's program
 * reports it to the AnyAgent server at most once a day; no tickets, files, chats or keys are in it.
 */
export const ANYAGENT_INSTALLATION_CHANNEL = 'anyagentInstallation';

/** Commands for the Google sign-in extension, which has the sign-in token that a report needs. */
export const BEGIN_INSTALLATION_REPORT_COMMAND = '_anyagent.installation.beginReport';
export const END_INSTALLATION_REPORT_COMMAND = '_anyagent.installation.endReport';

/** Shown where a user signs in. It must name everything a report holds (the email is in the sign-in token). */
export const SIGNED_IN_DATA_NOTE = 'When you sign in with Google, and at most once a day after that, Any Agent sends its server your email, installation ID, Any Agent version, system version and computer name. Connecting to Any Agent Web also sends the installation ID, version and computer name. These reports never contain your tickets, files, chats or keys.';

export interface IAnyAgentInstallation {
	readonly installationId: string;
	/** AnyAgent's own version, not the one of the VS Code it is built on. */
	readonly appVersion: string;
	readonly os: 'macOS' | 'Windows' | 'Linux';
	readonly osVersion: string;
	readonly computerName: string;
}

export interface IInstallationReport {
	/** The signed-in Google account the report is for (one of those given to `beginReport`). */
	readonly account: string;
	readonly installation: IAnyAgentInstallation;
}

export const IAnyAgentInstallationService = createDecorator<IAnyAgentInstallationService>('anyagentInstallationService');

export interface IAnyAgentInstallationService {
	readonly _serviceBrand: undefined;
	getInstallation(): Promise<IAnyAgentInstallation>;
	/**
	 * Asks whether a report is due, given the signed-in Google accounts and the one that signed in just now. Several
	 * windows may ask; only one of them gets a report to send.
	 */
	beginReport(accounts: readonly string[], signedInNow: string | undefined): Promise<IInstallationReport | undefined>;
	endReport(account: string, sent: boolean): Promise<void>;
}

/** AnyAgent's own version. `productService.version` is the version of VS Code, which extensions need. */
export function anyAgentVersion(productService: IProductService): string {
	return productService.anyagentVersion ?? productService.version;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A report whose window was closed meanwhile is given up after this time. */
const REPORT_MS = 2 * 60 * 1000;
/** After a report that did not arrive, the next try (the windows ask once an hour). */
const RETRY_MS = 50 * 60 * 1000;

export interface ILastInstallationReport {
	readonly account: string;
	readonly at: number;
}

/** Decides when a report is sent and for which account. */
export class InstallationReports {
	private running: ILastInstallationReport | undefined;
	private failed: ILastInstallationReport | undefined;

	constructor(
		private readonly readLast: () => ILastInstallationReport | undefined,
		private readonly writeLast: (last: ILastInstallationReport) => void,
		private readonly now: () => number = Date.now
	) { }

	/** The account to report for now, or undefined when nothing is due. */
	begin(accounts: readonly string[], signedInNow: string | undefined): string | undefined {
		const last = this.readLast();
		// with several accounts: the one that signed in now, then the one reported before, so that it does not change by itself
		const account = [signedInNow, last?.account].find(a => a !== undefined && accounts.includes(a)) ?? accounts[0];
		if (account === undefined || this.within(last, account, DAY_MS) || this.within(this.running, account, REPORT_MS) || (signedInNow !== account && this.within(this.failed, account, RETRY_MS))) {
			return undefined;
		}
		this.running = { account, at: this.now() };
		return account;
	}

	end(account: string, sent: boolean): void {
		if (this.running?.account === account) {
			this.running = undefined;
		}
		const at = this.now();
		if (sent) {
			this.writeLast({ account, at });
			this.failed = undefined;
		} else {
			this.failed = { account, at };
		}
	}

	private within(what: ILastInstallationReport | undefined, account: string, ms: number): boolean {
		// a time in the future (the clock was set back) does not hold a report back
		const age = what?.account === account ? this.now() - what.at : -1;
		return age >= 0 && age < ms;
	}
}
