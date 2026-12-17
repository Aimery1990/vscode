/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as http from 'http';
import * as url from 'url';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export interface GoogleUserProfile {
	id: string;
	email: string;
	verified_email: boolean;
	name: string;
	given_name?: string;
	family_name?: string;
	picture?: string;
}

export interface GoogleOAuthSession {
	id: string;
	accessToken: string;
	refreshToken?: string;
	idToken?: string;
	expiresAt: number;
	account: {
		id: string;
		label: string;
		email: string;
		name: string;
		picture?: string;
	};
	scopes: string[];
}

export interface GoogleOAuthConfig {
	clientId: string;
	/**
	 * Only in a source build (the local, git-ignored resources/auth/auth_providers.json). An installed app has no
	 * secret (CI-183): its token swaps go through the AnyAgent server (`tokenServerUrl`), which adds it.
	 */
	clientSecret: string;
	/** CI-183: base address of the AnyAgent server that swaps codes for tokens, e.g. https://urbay.ai/anyagent */
	tokenServerUrl: string;
	authUri: string;
	tokenUri: string;
	userInfoUri: string;
	redirectUri: string;
	scopes: string[];
}

export class GoogleOAuthService {
	private static DEFAULT_CLIENT_ID = process.env.GOOGLE_OAUTH_CLIENT_ID || '';
	private static DEFAULT_CLIENT_SECRET = process.env.GOOGLE_OAUTH_CLIENT_SECRET || '';
	private static DEFAULT_AUTH_URI = 'https://accounts.google.com/o/oauth2/auth';
	private static DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
	private static DEFAULT_USER_INFO_URI = 'https://www.googleapis.com/oauth2/v2/userinfo';
	private static DEFAULT_SCOPES = ['openid', 'profile', 'email'];
	/** CI-183: the AnyAgent server that adds the client secret to Google token swaps (installed apps). */
	public static DEFAULT_TOKEN_SERVER_URL = 'https://urbay.ai/anyagent';
	/** CI-183: shown when the build has no Google client ID (the packaging had no ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID). */
	public static NOT_SET_UP_MESSAGE = 'Google sign-in is not set up in this AnyAgent build (it has no Google client ID).';

	/** Base address of the token server: ANYAGENT_OAUTH_TOKEN_SERVER (dev / tests) > config > default. */
	private static tokenServerUrl(configured: string | undefined): string {
		const fromEnv = (process.env.ANYAGENT_OAUTH_TOKEN_SERVER || '').trim();
		return (fromEnv || (configured || '').trim() || GoogleOAuthService.DEFAULT_TOKEN_SERVER_URL).replace(/\/+$/, '');
	}

	private config: GoogleOAuthConfig;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.config = this.loadConfig();
	}

	private loadConfig(): GoogleOAuthConfig {
		try {
			// CI-181: the config sits in <app root>/resources/auth/ both when running from sources (the desktop repo) and
			// in a packaged app (copied into the bundle at build time). Never read it from an opened workspace folder.
			const possiblePaths = [
				vscode.env.appRoot ? path.join(vscode.env.appRoot, 'resources', 'auth', 'auth_providers.json') : '',
				path.join(__dirname, '..', '..', '..', 'resources', 'auth', 'auth_providers.json'),
				path.join(__dirname, '..', '..', 'resources', 'auth', 'auth_providers.json')
			];

			for (const p of possiblePaths) {
				if (p && fs.existsSync(p)) {
					const content = fs.readFileSync(p, 'utf8');
					const json = JSON.parse(content);
					if (json.providers && json.providers.google) {
						const g = json.providers.google;
						return {
							clientId: g.clientId || GoogleOAuthService.DEFAULT_CLIENT_ID,
							clientSecret: g.clientSecret || GoogleOAuthService.DEFAULT_CLIENT_SECRET,
							tokenServerUrl: GoogleOAuthService.tokenServerUrl(g.tokenServerUrl),
							authUri: g.authUri || GoogleOAuthService.DEFAULT_AUTH_URI,
							tokenUri: g.tokenUri || GoogleOAuthService.DEFAULT_TOKEN_URI,
							userInfoUri: g.userInfoUri || GoogleOAuthService.DEFAULT_USER_INFO_URI,
							redirectUri: g.redirectUri || 'http://localhost:54321/callback',
							scopes: g.scopes || GoogleOAuthService.DEFAULT_SCOPES
						};
					}
				}
			}
		} catch (err) {
			console.warn('[GoogleOAuthService] Failed to load custom config, using defaults:', err);
		}

		return {
			clientId: GoogleOAuthService.DEFAULT_CLIENT_ID,
			clientSecret: GoogleOAuthService.DEFAULT_CLIENT_SECRET,
			tokenServerUrl: GoogleOAuthService.tokenServerUrl(undefined),
			authUri: GoogleOAuthService.DEFAULT_AUTH_URI,
			tokenUri: GoogleOAuthService.DEFAULT_TOKEN_URI,
			userInfoUri: GoogleOAuthService.DEFAULT_USER_INFO_URI,
			redirectUri: 'http://localhost:54321/callback',
			scopes: GoogleOAuthService.DEFAULT_SCOPES
		};
	}

	public async login(scopes: string[] = this.config.scopes): Promise<GoogleOAuthSession> {
		// CI-183: a build made without ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID has no client ID; say so at once instead of
		// opening a Google error page in the browser and waiting for a callback that never comes
		if (!this.config.clientId) {
			throw new Error(GoogleOAuthService.NOT_SET_UP_MESSAGE);
		}
		const port = 54321;
		const redirectUri = `http://localhost:${port}/callback`;
		// CI-183: PKCE (RFC 7636) for the installed-app flow, plus a state value against forged callbacks
		const codeVerifier = crypto.randomBytes(48).toString('base64url');
		const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
		const state = crypto.randomBytes(24).toString('base64url');

		return new Promise<GoogleOAuthSession>((resolve, reject) => {
			const server = http.createServer(async (req: http.IncomingMessage, res: http.ServerResponse) => {
				try {
					const reqUrl = url.parse(req.url || '', true);
					if (reqUrl.pathname === '/callback') {
						const code = reqUrl.query.code as string;
						const error = reqUrl.query.error as string;
						if (!error && reqUrl.query.state !== state) {
							res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
							res.end('This sign-in answer does not belong to the sign-in AnyAgent started. Close this tab and sign in again from AnyAgent.');
							return;
						}

						if (error) {
							res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
							res.end(`<html><body style="font-family:sans-serif;text-align:center;padding:50px;"><h2>Google Authentication Failed</h2><p>${error}</p></body></html>`);
							server.close();
							reject(new Error(`Authentication failed: ${error}`));
							return;
						}

						if (code) {
							res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
							res.end(`
								<html>
									<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;text-align:center;padding:50px;background:#1e1e1e;color:#ffffff;">
										<h2 style="color:#4ec9b0;">✓ AnyAgent Google Authentication Successful</h2>
										<p style="color:#cccccc;">You can close this tab and return to AnyAgent Desktop.</p>
										<script>setTimeout(() => window.close(), 3000);</script>
									</body>
								</html>
							`);
							server.close();

							try {
								const session = await this.exchangeCodeForToken(code, codeVerifier, redirectUri, scopes);
								resolve(session);
							} catch (tokenErr) {
								reject(tokenErr);
							}
						}
					}
				} catch (e) {
					server.close();
					reject(e);
				}
			});

			server.listen(port, async () => {
				const authUrl = `${this.config.authUri}?client_id=${encodeURIComponent(this.config.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent(scopes.join(' '))}&access_type=offline&prompt=consent&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&state=${encodeURIComponent(state)}`;
				await vscode.env.openExternal(vscode.Uri.parse(authUrl));
			});

			server.on('error', (err: any) => {
				reject(new Error(`Failed to start auth callback server: ${err.message}`));
			});
		});
	}

	/**
	 * CI-183: one token swap with Google. A source build that has the client secret in its local config talks to Google
	 * directly (as before). Otherwise (every installed app) the AnyAgent server adds the secret and asks Google.
	 */
	private async tokenRequest(kind: 'token' | 'refresh', fields: Record<string, string>): Promise<any> {
		let response: Response;
		let where: string;
		if (this.config.clientSecret) {
			where = this.config.tokenUri;
			const params = new URLSearchParams({ ...fields, client_id: this.config.clientId, client_secret: this.config.clientSecret, grant_type: kind === 'token' ? 'authorization_code' : 'refresh_token' });
			response = await fetch(where, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: params.toString() });
		} else {
			where = `${this.config.tokenServerUrl}/api/desktop-oauth/${kind}`;
			try {
				response = await fetch(where, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ ...fields, client_id: this.config.clientId }),
					signal: AbortSignal.timeout(30_000)
				});
			} catch (err: any) {
				throw new Error(`Could not reach the AnyAgent sign-in server (${where}). Original error: ${err?.cause?.message || err?.message || err}`);
			}
		}
		if (!response.ok) {
			const text = await response.text();
			const what = kind === 'token' ? 'Google sign-in could not be finished' : 'The Google sign-in could not be renewed';
			throw new Error(`${what}. Original error: (${response.status} from ${where}) ${text}`);
		}
		return response.json();
	}

	private async exchangeCodeForToken(code: string, codeVerifier: string, redirectUri: string, scopes: string[]): Promise<GoogleOAuthSession> {
		if (!this.config.clientId) {
			throw new Error(GoogleOAuthService.NOT_SET_UP_MESSAGE);
		}
		const tokenData: any = await this.tokenRequest('token', { code, code_verifier: codeVerifier, redirect_uri: redirectUri });
		const accessToken = tokenData.access_token;
		const refreshToken = tokenData.refresh_token;
		const idToken = tokenData.id_token;
		const expiresIn = tokenData.expires_in || 3600;

		const profile = await this.fetchUserProfile(accessToken);

		const session: GoogleOAuthSession = {
			id: `google-${profile.id}`,
			accessToken,
			refreshToken,
			idToken,
			expiresAt: Date.now() + expiresIn * 1000,
			account: {
				id: profile.id,
				label: profile.name || profile.email,
				email: profile.email,
				name: profile.name,
				picture: profile.picture
			},
			scopes
		};

		return session;
	}

	/**
	 * CI-183: a new access token for a stored session whose token ran out (refresh token swap, through the AnyAgent
	 * server in an installed app). Returns the updated, stored session; throws with the original error otherwise.
	 */
	public async refreshSession(session: GoogleOAuthSession): Promise<GoogleOAuthSession> {
		if (!session.refreshToken) {
			throw new Error('This Google session has no refresh token; sign in again.');
		}
		const tokenData: any = await this.tokenRequest('refresh', { refresh_token: session.refreshToken });
		const updated: GoogleOAuthSession = {
			...session,
			accessToken: tokenData.access_token || session.accessToken,
			idToken: tokenData.id_token || session.idToken,
			refreshToken: tokenData.refresh_token || session.refreshToken,
			expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000
		};
		await this.storeSession(updated);
		return updated;
	}

	public async fetchUserProfile(accessToken: string): Promise<GoogleUserProfile> {
		const response = await fetch(this.config.userInfoUri, {
			headers: { Authorization: `Bearer ${accessToken}` }
		});

		if (!response.ok) {
			const text = await response.text();
			throw new Error(`Failed to fetch Google profile (${response.status}): ${text}`);
		}

		return (await response.json()) as GoogleUserProfile;
	}

	public async storeSession(session: GoogleOAuthSession): Promise<void> {
		const existingSessions = await this.getStoredSessions();
		const filtered = existingSessions.filter(s => s.id !== session.id);
		filtered.push(session);
		await this.context.secrets.store('anyagent_google_sessions', JSON.stringify(filtered));
	}

	public async getStoredSessions(): Promise<GoogleOAuthSession[]> {
		try {
			const raw = await this.context.secrets.get('anyagent_google_sessions');
			if (raw) {
				return JSON.parse(raw) as GoogleOAuthSession[];
			}
		} catch (e) {
			console.error('[GoogleOAuthService] Error reading stored sessions:', e);
		}
		return [];
	}

	public async removeSession(sessionId: string): Promise<void> {
		const existingSessions = await this.getStoredSessions();
		const filtered = existingSessions.filter(s => s.id !== sessionId);
		await this.context.secrets.store('anyagent_google_sessions', JSON.stringify(filtered));
	}
}
