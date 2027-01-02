/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { GoogleOAuthService, GoogleOAuthSession } from './googleOAuthService';

export class GoogleAuthenticationProvider implements vscode.AuthenticationProvider, vscode.Disposable {
	private readonly _onDidChangeSessions = new vscode.EventEmitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
	readonly onDidChangeSessions = this._onDidChangeSessions.event;

	constructor(
		private readonly oauthService: GoogleOAuthService
	) { }

	/** CI-183: when each session's token was last renewed (at most one try per session every 5 minutes). */
	private readonly lastRefreshTry = new Map<string, number>();

	public async getSessions(_scopes?: readonly string[]): Promise<vscode.AuthenticationSession[]> {
		const storedSessions = await this.oauthService.getStoredSessions();
		const fresh = await Promise.all(storedSessions.map(session => this.renewIfExpired(session)));
		return fresh.map(session => this.convertToVscodeSession(session));
	}

	/** A session whose access token ran out gets a new one; if that fails the stored session is kept as it is. */
	private async renewIfExpired(session: GoogleOAuthSession): Promise<GoogleOAuthSession> {
		if (!session.refreshToken || session.expiresAt > Date.now() + 60_000) {
			return session;
		}
		const last = this.lastRefreshTry.get(session.id) || 0;
		if (Date.now() - last < 5 * 60_000) {
			return session;
		}
		this.lastRefreshTry.set(session.id, Date.now());
		try {
			return await this.oauthService.refreshSession(session);
		} catch (err: any) {
			console.warn(`[Google Authentication] Could not renew the Google sign-in of ${session.account.email}. Original error: ${err?.message || err}`);
			return session;
		}
	}

	/** CI-360: a Google ID token of this signed-in account that is still valid, or undefined. */
	public async freshIdToken(accountId: string): Promise<string | undefined> {
		const stored = (await this.oauthService.getStoredSessions()).find(s => s.account.id === accountId);
		const session = stored && await this.renewIfExpired(stored);
		return session && session.expiresAt > Date.now() + 60_000 ? session.idToken : undefined;
	}

	public async createSession(scopes: readonly string[]): Promise<vscode.AuthenticationSession> {
		try {
			const session = await this.oauthService.login(scopes ? [...scopes] : undefined);
			await this.oauthService.storeSession(session);

			this._onDidChangeSessions.fire({
				added: [this.convertToVscodeSession(session)],
				removed: [],
				changed: []
			});

			return this.convertToVscodeSession(session);
		} catch (err: any) {
			vscode.window.showErrorMessage(`Google Sign-In failed: ${err.message}`);
			throw err;
		}
	}

	public async removeSession(sessionId: string): Promise<void> {
		const storedSessions = await this.oauthService.getStoredSessions();
		const targetSession = storedSessions.find(s => s.id === sessionId);
		if (targetSession) {
			await this.oauthService.removeSession(sessionId);
			this._onDidChangeSessions.fire({
				added: [],
				removed: [this.convertToVscodeSession(targetSession)],
				changed: []
			});
		}
	}

	private convertToVscodeSession(session: GoogleOAuthSession): vscode.AuthenticationSession {
		return {
			id: session.id,
			accessToken: session.accessToken,
			account: {
				id: session.account.id,
				label: `${session.account.name} (${session.account.email})`
			},
			scopes: session.scopes
		};
	}

	public dispose(): void {
		this._onDidChangeSessions.dispose();
	}
}
