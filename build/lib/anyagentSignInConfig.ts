/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// CI-183 (ANYAG-0818): an installer carries only the PUBLIC Google sign-in client ID, never a client secret.
//
//   node build/lib/anyagentSignInConfig.ts check-app <folder>   # fails (exit 1) if a client secret is inside
//
// The check prints only file names and the kind of finding, never a value.

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

/** The AnyAgent server that adds the client secret to the desktop app's Google token swaps. */
export const DEFAULT_TOKEN_SERVER_URL = 'https://urbay.ai/anyagent';

/** Where the build machine keeps the local sign-in config of a source build (git-ignored; has secrets). */
function localProvidersFile(root: string, env: NodeJS.ProcessEnv): string {
	return env['ANYAGENT_AUTH_PROVIDERS_FILE'] || path.join(root, 'resources', 'auth', 'auth_providers.json');
}

function readJson(file: string): any {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return undefined;
	}
}

/**
 * The sign-in config written into a packaged app (resources/auth/auth_providers.json): only Google, only public fields.
 * The client ID comes from ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID, else from `providers.google.clientId` of the build
 * machine's local config (ANYAGENT_AUTH_PROVIDERS_FILE or resources/auth/auth_providers.json). Only that one field is
 * taken from the local file. Returns undefined when no client ID is known (the app then cannot sign in).
 */
export function publicSignInConfig(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	const local = readJson(localProvidersFile(root, env));
	const google = local?.providers?.google;
	const clientId = (env['ANYAGENT_GOOGLE_DESKTOP_CLIENT_ID'] || (typeof google?.clientId === 'string' ? google.clientId : '')).trim();
	if (!clientId || /^YOUR_/.test(clientId)) {
		return undefined;
	}
	const pick = (key: string, fallback: string) => (typeof google?.[key] === 'string' && google[key] ? google[key] : fallback);
	const config = {
		version: '1.0.0',
		appName: 'Any Agent',
		comment: 'Public sign-in settings only (CI-183). Token swaps go through tokenServerUrl, which adds the client secret.',
		activeProviders: ['google'],
		providers: {
			google: {
				id: 'google',
				name: 'Google',
				enabled: true,
				icon: 'google',
				clientId,
				authUri: pick('authUri', 'https://accounts.google.com/o/oauth2/auth'),
				tokenUri: pick('tokenUri', 'https://oauth2.googleapis.com/token'),
				userInfoUri: pick('userInfoUri', 'https://www.googleapis.com/oauth2/v2/userinfo'),
				redirectUri: pick('redirectUri', 'http://localhost:54321/callback'),
				scopes: Array.isArray(google?.scopes) ? google.scopes : ['openid', 'profile', 'email'],
				tokenServerUrl: (env['ANYAGENT_OAUTH_TOKEN_SERVER'] || DEFAULT_TOKEN_SERVER_URL).replace(/\/+$/, '')
			}
		}
	};
	return JSON.stringify(config, null, '\t') + '\n';
}

/** Every secret value in the build machine's local sign-in files (to look for them inside the built app). */
function knownSecretValues(root: string, env: NodeJS.ProcessEnv): string[] {
	const values = new Set<string>();
	const add = (v: unknown) => {
		if (typeof v === 'string' && v.length >= 8 && !/^YOUR_/.test(v)) {
			values.add(v);
		}
	};
	const providers = readJson(localProvidersFile(root, env))?.providers || {};
	for (const p of Object.values<any>(providers)) {
		add(p?.clientSecret);
	}
	const googleFile = readJson(path.join(path.dirname(localProvidersFile(root, env)), 'google_client_secret.json'));
	add(googleFile?.installed?.client_secret);
	add(googleFile?.web?.client_secret);
	add(env['GOOGLE_OAUTH_CLIENT_SECRET']);
	add(env['ANYAGENT_DESKTOP_GOOGLE_CLIENT_SECRET']);
	return [...values];
}

/** What counts as "a client secret with a value" in a file of the app. */
const SECRET_PATTERNS: { kind: string; re: RegExp }[] = [
	// Google OAuth client secrets start with GOCSPX-
	{ kind: 'a Google client secret (GOCSPX-...)', re: /GOCSPX-[A-Za-z0-9_-]{8,}/ },
	// "client_secret": "<value>" / "clientSecret": "<value>" (JSON or JS object with a literal value)
	{ kind: 'client_secret / clientSecret with a value', re: /["']?(?:client_secret|clientSecret)["']?\s*:\s*["'](?!YOUR_)[^"'\s]{6,}["']/ },
	// client_secret=<value> in a literal query string or form body
	{ kind: 'client_secret=<value>', re: /client_secret=(?!\$\{|["'+])[A-Za-z0-9_-]{8,}/ }
];

export interface ISecretFinding { file: string; kind: string }

/** Every file under `folder` (including inside .asar archives, read as raw bytes) that holds a client secret. */
export function findClientSecrets(folder: string, root: string, env: NodeJS.ProcessEnv = process.env): ISecretFinding[] {
	const findings: ISecretFinding[] = [];
	const known = knownSecretValues(root, env);
	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const abs = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) {
				continue;
			}
			if (entry.isDirectory()) {
				walk(abs);
				continue;
			}
			if (!entry.isFile()) {
				continue;
			}
			const content = fs.readFileSync(abs).toString('latin1');
			const rel = path.relative(folder, abs);
			if (known.some(v => content.includes(v))) {
				findings.push({ file: rel, kind: 'the client secret of the build machine\'s local sign-in config' });
			}
			for (const p of SECRET_PATTERNS) {
				if (p.re.test(content)) {
					findings.push({ file: rel, kind: p.kind });
				}
			}
		}
	};
	walk(folder);
	return findings;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [command, folder] = process.argv.slice(2);
	if (command !== 'check-app' || !folder || !fs.existsSync(folder)) {
		console.error('Usage: node build/lib/anyagentSignInConfig.ts check-app <built app folder>');
		process.exit(2);
	}
	const root = path.resolve(import.meta.dirname, '..', '..');
	const findings = findClientSecrets(folder, root);
	if (findings.length) {
		console.error(`[AnyAgent] A client secret is inside the built app (CI-183). Remove it before shipping. Files (values not shown):`);
		for (const f of findings) {
			console.error(`  ${f.file}: ${f.kind}`);
		}
		process.exit(1);
	}
	console.log(`[AnyAgent] No client secret inside ${folder} (CI-183 check passed).`);
}
