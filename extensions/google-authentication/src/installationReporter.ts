/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { GoogleAuthenticationProvider } from './googleAuthProvider';
import { GoogleOAuthService } from './googleOAuthService';

/** What the program says about itself (see platform/anyagentInstallation in the app). */
interface IInstallationReport {
	readonly account: string;
	readonly installation: { readonly installationId: string; readonly appVersion: string; readonly os: string; readonly osVersion: string; readonly computerName: string };
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * CI-360: after a Google sign-in, and then at most once a day, tells the AnyAgent server which installation this is:
 * installation ID, AnyAgent version, system and computer name. The server takes the user from Google's sign-in token.
 * The app decides when a report is due (one for all windows). When it cannot be sent, nothing is shown; the next try is
 * an hour later.
 */
export class InstallationReporter implements vscode.Disposable {
	private readonly timer: ReturnType<typeof setInterval>;
	private readonly listener: vscode.Disposable;

	constructor(private readonly oauthService: GoogleOAuthService, private readonly provider: GoogleAuthenticationProvider) {
		this.timer = setInterval(() => this.reportIfDue(), HOUR_MS);
		// changes nothing on the screen: only starts the report of the account that signed in
		this.listener = provider.onDidChangeSessions(e => {
			if (e.added?.length) {
				void this.reportIfDue(e.added[0].account.id);
			}
		});
		void this.reportIfDue();
	}

	private async reportIfDue(signedInNow?: string): Promise<void> {
		try {
			const sessions = await this.oauthService.getStoredSessions();
			const accounts = sessions.map(s => s.account.id);
			if (!accounts.length) {
				return;
			}
			const report = await vscode.commands.executeCommand<IInstallationReport | undefined>('_anyagent.installation.beginReport', accounts, signedInNow);
			if (!report) {
				return;
			}
			let sent = false;
			try {
				const idToken = await this.provider.freshIdToken(report.account);
				sent = !!idToken && await this.oauthService.sendInstallation({ idToken, ...report.installation });
			} finally {
				await vscode.commands.executeCommand('_anyagent.installation.endReport', report.account, sent);
			}
		} catch (err) {
			console.warn(`[Google Authentication] The daily installation report was not sent: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	dispose(): void {
		clearInterval(this.timer);
		this.listener.dispose();
	}
}
