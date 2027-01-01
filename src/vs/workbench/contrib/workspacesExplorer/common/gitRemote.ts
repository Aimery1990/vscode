/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IGitExecResult, ILocalGitService } from '../../../../platform/git/common/localGitService.js';

/*
 * UI-267: asks the server of a Git address whether the repository can be pulled (`git ls-remote`), and says the answer in
 * plain words with git's own text below it. Used by "Test & Verify Git" and before a repository is cloned.
 */

/** How long the server may take to answer. */
export const GIT_CHECK_TIMEOUT_MS = 20_000;
/** Bytes of git's answer that are kept (one line per branch). */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
/** How many branches are named when the wanted one is not there. */
const NAMED_BRANCHES = 5;

/**
 * Only these ways to reach a repository, also when git's own settings rewrite the address (`ext::` and other helpers
 * run commands).
 */
export const GIT_REMOTE_ENV: Readonly<Record<string, string>> = { GIT_ALLOW_PROTOCOL: 'file:git:http:https:ssh' };
/** Git answers in English, so that the reason can be recognised. */
const GIT_ENGLISH_ENV: Readonly<Record<string, string>> = { LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en' };

/** What is shown: one sentence, and git's own text (without passwords) when there is one. */
export interface IGitReport {
	readonly kind: 'ok' | 'failed' | 'info';
	readonly text: string;
	readonly raw?: string;
}

export interface IGitRemoteCheck extends IGitReport {
	readonly kind: 'ok' | 'failed';
	/** The server answered, and the repository has no branches yet. */
	readonly empty?: boolean;
}

/** Something with git that did not work: `report` for the dialog, `message` for everybody else. */
export class GitReportError extends Error {
	constructor(readonly report: IGitReport) {
		super(report.raw ? `${report.text}\n${report.raw}` : report.text);
	}
}

/** Why this address or branch is not given to git at all; undefined: it is. */
export function gitInputProblem(url: string, branch?: string): string | undefined {
	if (url.startsWith('-') || /^[a-z][a-z0-9+.-]*:\/\/([^/@]*@)?-/i.test(url)) {
		return 'This is not a Git address: it starts with "-", which Git would read as an option.';
	}
	if (/^[a-z0-9+.-]+::/i.test(url)) {
		return 'This kind of address can run commands on this computer, so it is not allowed. Use an address that starts with https:// or git@.';
	}
	if (/[\x00-\x1f\x7f]/.test(url)) {
		return 'The address contains characters that are not allowed.';
	}
	if (branch && (/^[-/]|[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|\.lock$|[/.]$/.test(branch))) {
		return `'${branch}' is not a valid branch name.`;
	}
	return undefined;
}

/** `text` without the passwords and tokens that are written in `url` or in any other address in it. */
export function withoutGitSecrets(text: string, url = ''): string {
	const secrets = new Set<string>();
	const userInfo = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)@/i.exec(url);
	if (userInfo) {
		const [, scheme, info] = userInfo;
		const colon = info.indexOf(':');
		// https://TOKEN@host: the name itself is the token; ssh://git@host: it is only a name
		const isWeb = /^https?$/i.test(scheme);
		const name = colon >= 0 ? info.slice(0, colon) : info;
		const password = colon >= 0 ? info.slice(colon + 1) : '';
		const parts = [password, ...(isWeb && (!password || password === 'x-oauth-basic') ? [name] : [])];
		for (const part of parts) {
			secrets.add(part);
			try {
				secrets.add(decodeURIComponent(part));
			} catch { /* not encoded */ }
		}
	}
	let out = text
		.replace(/\b(https?:\/\/)[^\s/@'"]*(?:@[^\s/@'"]*)*@/gi, '$1***@')
		.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]*):[^\s/'"]*@/gi, '$1:***@')
		.replace(/([?&][^=\s&'"]*(?:token|password|secret|key)[^=\s&'"]*=)[^&\s'"]+/gi, '$1***');
	for (const secret of [...secrets].filter(s => s.length >= 4).sort((a, b) => b.length - a.length)) {
		out = out.split(secret).join('***');
	}
	return out;
}

/** `url` as it may be written into files that are committed: without the sign-in (`user:password@`, `TOKEN@`) of a web address. */
export function publicGitUrl(url: string): string {
	return withoutGitSecrets(url.replace(/^(https?:\/\/)[^/?#]*@/i, '$1'), url);
}

/** The branches and the default branch in the answer of `git ls-remote --symref`. */
export function parseLsRemote(stdout: string): { readonly defaultBranch?: string; readonly branches: readonly string[] } {
	let defaultBranch: string | undefined;
	const branches: string[] = [];
	for (const line of stdout.split(/\r?\n/)) {
		const head = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line);
		const branch = /^[0-9a-f]{40,64}\trefs\/heads\/(.+)$/.exec(line);
		if (head) {
			defaultBranch = head[1];
		} else if (branch) {
			branches.push(branch[1]);
		}
	}
	return { defaultBranch, branches };
}

/** Git's own text of a command that failed, without passwords. */
export function gitOwnText(result: IGitExecResult, url: string): string | undefined {
	return withoutGitSecrets([result.stderr.trim(), result.stderr.trim() ? '' : result.stdout.trim(), result.error ?? ''].filter(Boolean).join('\n'), url) || undefined;
}

type GitReasons = readonly (readonly [RegExp, string])[];

/** Known reasons, in the words of git, ssh and curl. Anything else: said as unknown, never guessed. */
const SERVER_REASONS: GitReasons = [
	[/xcode-select|invalid active developer path/i, 'Git is not installed on this computer.'],
	[/REMOTE HOST IDENTIFICATION HAS CHANGED/i, 'The identity (host key) of this server is not the one this computer knows. Do not go on before you know why it changed.'],
	[/Host key verification failed/i, 'This computer does not know this server yet. Connect to it once in a terminal with ssh and confirm its host key, then try again.'],
	[/transport '[^']*' not allowed/i, 'This kind of address is not allowed.'],
	[/Could not resolve host/i, 'The server was not found. Check the address and the internet connection.'],
	[/Connection refused|Network is unreachable|No route to host|Failed to connect|Couldn't connect|Connection timed out|Operation timed out/i, 'The server cannot be reached. Check the internet connection, a VPN if you need one, and the address.'],
	[/SSL certificate problem|server certificate verification failed|unable to get local issuer/i, 'The security certificate of the server is not trusted by this computer.'],
	[/Permission denied \(|Authentication failed|could not read (Username|Password)|returned error: 40[13]|HTTP Basic: Access denied|Access denied|not authorized/i, 'No permission: the server did not accept the sign-in of this computer.'],
	[/Repository not found|repository '[^']*' not found|project you were looking for could not be found|returned error: 404/i, 'The server has no such repository, or this computer may not see it. Check the address and your access to the repository.'],
	[/does not appear to be a git repository|does not exist|No such file or directory/i, 'There is no Git repository at this address.'],
	[/No space left on device/i, 'The disk is full.'],
];

/** One sentence that says why git failed. `failure`: how it starts when the reason is not known; `reasons`: more known ones. */
export function explainGitFailure(result: IGitExecResult, failure: string, reasons: GitReasons = [], server = true): string {
	if (/git executable not found/i.test(result.error ?? '')) {
		return 'Git is not installed on this computer.';
	}
	if (result.timedOut) {
		return `${failure} ${server ? 'The server took too long to answer.' : 'It took too long and was stopped.'}`;
	}
	return [...reasons, ...(server ? SERVER_REASONS : [])].find(([pattern]) => pattern.test(result.stderr))?.[1] ?? `${failure} The original message is below.`;
}

/** Is told what git is asked to do and what it answers, for a log that is shown while git works. */
export interface IGitLog {
	/** Returns what takes everything the command has printed so far. */
	command(args: readonly string[]): (output: string, ended: boolean) => void;
}

/** How often the log of a running command is brought up to date. */
const LOG_INTERVAL_MS = 500;

/** Runs `git <args>` in `cwd` (default: the root folder, so that no other repository's settings count); a cancel stops it and throws. */
export async function runGit(git: ILocalGitService, args: readonly string[], timeoutMs: number, token: CancellationToken = CancellationToken.None, cwd = '/', maxOutputBytes?: number, env = GIT_REMOTE_ENV, log?: IGitLog): Promise<IGitExecResult> {
	if (token.isCancellationRequested) {
		throw new CancellationError();
	}
	const id = generateUuid();
	const cancel = token.onCancellationRequested(() => { void git.cancel(id); });
	const print = log?.command(args);
	const text = (out: { readonly stdout: string; readonly stderr: string }) => [out.stdout, out.stderr].filter(Boolean).join('\n');
	let ended = false;
	const poll = print && setInterval(async () => {
		const sofar = await git.commandOutput(id).catch(() => undefined);
		if (sofar && !ended) {
			print(text(sofar), false);
		}
	}, LOG_INTERVAL_MS);
	try {
		const result = await git.exec(id, args, { cwd, timeoutMs, env: { ...GIT_ENGLISH_ENV, ...env }, maxOutputBytes });
		ended = true;
		print?.([text(result), result.error ?? ''].filter(Boolean).join('\n'), true);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		return result;
	} finally {
		ended = true;
		clearInterval(poll);
		cancel.dispose();
	}
}

/** Asks the server whether `url` can be pulled, and whether it has `branch`. Changes nothing. */
export async function checkGitRemote(git: ILocalGitService, url: string, branch?: string, token?: CancellationToken, log?: IGitLog, env = GIT_REMOTE_ENV): Promise<IGitRemoteCheck> {
	const problem = gitInputProblem(url, branch);
	if (problem) {
		return { kind: 'failed', text: problem };
	}
	const result = await runGit(git, ['ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*'], GIT_CHECK_TIMEOUT_MS, token, undefined, MAX_ANSWER_BYTES, env, log);
	if (result.exitCode !== 0 || result.timedOut) {
		return { kind: 'failed', text: explainGitFailure(result, 'This repository cannot be pulled.'), raw: gitOwnText(result, url) };
	}
	const { defaultBranch, branches } = parseLsRemote(result.stdout);
	if (branches.length === 0) {
		return { kind: 'ok', empty: true, text: 'This repository can be reached, but it is empty: it has no branches and no files yet.' };
	}
	if (!branch) {
		return { kind: 'ok', text: `This repository can be pulled.${defaultBranch ? ` Default branch: ${defaultBranch}.` : ''}` };
	}
	if (branches.includes(branch)) {
		return { kind: 'ok', text: `This repository can be pulled. It has the branch '${branch}'.` };
	}
	const named = [...branches].sort((a, b) => Number(b === defaultBranch) - Number(a === defaultBranch)).slice(0, NAMED_BRANCHES);
	const more = branches.length - named.length;
	return { kind: 'failed', text: `This repository can be reached, but it has no branch '${branch}'. It has: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}.` };
}
