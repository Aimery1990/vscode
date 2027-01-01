/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Limiter } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, extUriIgnorePathCase, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IGitExecResult, ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { CLONE_TIMEOUT_MS, cloneRepository, countGitStatus, FINDER_FILE, isFreeFolder } from './gitFolder.js';
import { explainGitFailure, gitOwnText, GitReportError, GIT_REMOTE_ENV, IGitLog, publicGitUrl, runGit, withoutGitSecrets } from './gitRemote.js';

/*
 * CI-329: gets a repository, then the repositories in it (submodules), then those in them, level by level. Each one goes to
 * the commit that the repository above it records. No file and no commit of the user is ever lost: a repository with
 * changes of its own is left as it is.
 */

const READ_TIMEOUT_MS = 60_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;
/** How many repositories of one level are fetched at the same time. */
const AT_THE_SAME_TIME = 4;
/** How many files in the way are named. */
const NAMED_FILES = 5;

/**
 * `notFetched`: the one above it failed. `stopped`: the user stopped it. `skipped`: left as it is, because the user has
 * changes in it.
 */
export type RepositoryState = 'waiting' | 'working' | 'done' | 'skipped' | 'failed' | 'notFetched' | 'stopped';

export interface IRepositoryNode {
	/** The path in the repository above it; of the topmost one its name. */
	readonly name: string;
	readonly folder: URI;
	readonly upper?: IRepositoryNode;
	readonly children: readonly IRepositoryNode[];
	readonly state: RepositoryState;
	/** One sentence about the state. */
	readonly note: string;
	/** Git's own text, when it failed. */
	readonly raw?: string;
	/** Everything git was asked to do for it and has answered, without passwords. */
	readonly log: string;
}

/** What the repository above says about one in it. */
interface IRecord {
	readonly path: string;
	readonly commit: string;
	readonly url?: string;
	readonly branch?: string;
}

/** The lines of a terminal: a progress line that was written again and again counts once, as it was last. */
function terminalLines(output: string, ended: boolean): string {
	// (a line that is not finished yet could end in the middle of a password)
	const whole = ended ? output : output.slice(0, Math.max(output.lastIndexOf('\n'), output.lastIndexOf('\r')) + 1);
	return whole.split(/\r?\n/).map(line => line.split('\r').filter(Boolean).pop() ?? '').filter(Boolean).join('\n');
}

class RepositoryNode implements IRepositoryNode, IGitLog {
	children: RepositoryNode[] = [];
	state: RepositoryState = 'waiting';
	note = 'Waiting';
	raw: string | undefined;
	/** Its commit before this began; undefined: it was not there. */
	before: string | undefined;
	private readonly entries: string[] = [];
	private readonly urls = new Set<string>();

	constructor(readonly name: string, readonly folder: URI, readonly upper: RepositoryNode | undefined, readonly record: IRecord | undefined, private readonly changed: (node: RepositoryNode) => void) { }

	get log(): string {
		return this.entries.filter(Boolean).join('\n');
	}

	set(state: RepositoryState, note: string, raw?: string): void {
		this.state = state;
		this.note = note;
		this.raw = raw;
		this.changed(this);
	}

	/** An address whose password must not be in the log. */
	hide(url: string | undefined): void {
		if (url) {
			this.urls.add(url);
		}
	}

	say(line: string): void {
		this.entries.push(this.masked(line));
		this.changed(this);
	}

	command(args: readonly string[]): (output: string, ended: boolean) => void {
		this.say(`$ git ${args.join(' ')}`);
		const at = this.entries.push('') - 1;
		return (output, ended) => {
			const text = this.masked(terminalLines(output, ended));
			if (text !== this.entries[at]) {
				this.entries[at] = text;
				this.changed(this);
			}
		};
	}

	masked(text: string): string {
		return [...this.urls, ''].reduce((masked, url) => withoutGitSecrets(masked, url), text);
	}
}

/** `url` as git reads it in `.gitmodules`: `./` and `../` start from the address of the repository above. */
export function submoduleUrl(url: string, upper: string): string {
	if (!/^\.\.?\//.test(url)) {
		return url;
	}
	let base = upper.replace(/\/+$/, ''), rest = url, separator = '/';
	for (let step = /^(\.\.?)\/+/.exec(rest); step; step = /^(\.\.?)\/+/.exec(rest)) {
		rest = rest.slice(step[0].length);
		if (step[1] === '..') {
			const at = Math.max(base.lastIndexOf('/'), base.lastIndexOf(':'));
			separator = base[at] === ':' ? ':' : '/';
			base = base.slice(0, Math.max(at, 0));
		}
	}
	return `${base}${separator}${rest.replace(/\/+$/, '')}`;
}

/** A folder on this computer, not a server. */
const isLocalAddress = (url: string) => /^file:/i.test(url) || !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^[^/\\]{2,}:/.test(url);

/** Not outside the repository, and not in git's own folder. */
const isSafePath = (path: string) => path.split(/[\\/]/).every(part => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part));

const failed = (text: string, raw?: string) => new GitReportError({ kind: 'failed', text, raw });
const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const short = (commit: string) => commit.slice(0, 7);

export interface IRepositoryTreeOptions {
	readonly name: string;
	readonly folder: URI;
	/** An address that is used for the topmost repository, to keep its password out of the log. */
	readonly url?: string;
	/** Gets the topmost repository. A text: what was done. */
	fetch(log: IGitLog, token: CancellationToken): Promise<string>;
	/** Asked before anything is changed; throws when it must not be now. */
	check?(): void;
}

/** The repositories recorded in the last commit of `folder`. */
async function readRecords(git: ILocalGitService, folder: URI, token?: CancellationToken): Promise<IRecord[]> {
	const read = (...args: string[]) => runGit(git, args, READ_TIMEOUT_MS, token, folder.fsPath, MAX_LIST_BYTES);
	const tree = await read('ls-tree', '-r', '-z', '--full-tree', 'HEAD');
	const links = tree.stdout.split('\0').map(entry => /^160000 commit ([0-9a-f]+)\t([^]+)$/.exec(entry)).filter(link => !!link);
	if (links.length === 0) {
		return [];
	}
	const modules = new Map<string, Map<string, string>>();
	for (const entry of (await read('config', '--blob', 'HEAD:.gitmodules', '--null', '--get-regexp', '^submodule\\..*\\.(path|url|branch)$')).stdout.split('\0').filter(Boolean)) {
		const at = entry.indexOf('\n'), dot = entry.lastIndexOf('.', at), name = entry.slice(0, dot);
		modules.set(name, (modules.get(name) ?? new Map()).set(entry.slice(dot + 1, at), entry.slice(at + 1)));
	}
	return links.map(([, commit, path]) => {
		const module = [...modules.values()].find(m => m.get('path') === path);
		return { path, commit, url: module?.get('url'), branch: module?.get('branch') };
	});
}

/** Whether other repositories are recorded in the last commit of `repository`. */
export async function hasInnerRepositories(git: ILocalGitService, repository: URI): Promise<boolean> {
	return (await readRecords(git, repository)).length > 0;
}

export class RepositoryTree extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<IRepositoryNode>());
	/** This one repository: its state, its log, or which ones are in it. */
	readonly onDidChange = this._onDidChange.event;
	private readonly top: RepositoryNode;

	constructor(private readonly fileService: IFileService, private readonly git: ILocalGitService, private readonly options: IRepositoryTreeOptions) {
		super();
		this.top = new RepositoryNode(options.name, options.folder, undefined, undefined, node => this._onDidChange.fire(node));
		this.top.hide(options.url);
	}

	get root(): IRepositoryNode {
		return this.top;
	}

	/** Gets `from` (default: the topmost one) and everything in it. Never throws: what went wrong is said at the repository. */
	async run(token: CancellationToken, from: IRepositoryNode = this.top): Promise<void> {
		const limiter = new Limiter<void>(AT_THE_SAME_TIME);
		try {
			for (let level = [from as RepositoryNode]; level.length > 0; level = level.flatMap(node => node.children.filter(c => c.state === 'waiting'))) {
				await Promise.all(level.map(node => limiter.queue(() => this.runOne(node, token))));
			}
		} finally {
			limiter.dispose();
		}
	}

	private async runOne(node: RepositoryNode, token: CancellationToken): Promise<void> {
		if (token.isCancellationRequested) {
			node.set('stopped', 'Not fetched: it was stopped before.');
			return;
		}
		node.children = [];
		node.set('working', 'Working...');
		try {
			this.options.check?.();
			node.before ??= await this.commitOf(node.folder);
			const { state, note } = node.record ? await this.fetchInner(node, node.record, token) : { state: 'done' as const, note: await this.options.fetch(node, token) };
			node.children = await this.childrenOf(node, 'waiting', 'Waiting', token);
			node.say(note);
			node.set(state, note);
		} catch (err) {
			if (isCancellationError(err)) {
				node.say('Stopped.');
				node.set('stopped', 'Stopped before it was done.');
				return;
			}
			const report = err instanceof GitReportError ? err.report : { text: 'This did not work. The original message is below.', raw: String((err as Error | undefined)?.message ?? err) };
			node.children = await this.childrenOf(node, 'notFetched', 'Not fetched, because the repository above it failed.', CancellationToken.None, true).catch(() => []);
			const note = node.masked(report.text) + (node.record && !node.children.length ? ' Repositories inside it, if there are any, were not fetched either.' : '');
			node.say(note);
			node.set('failed', note, report.raw && node.masked(report.raw));
		}
	}

	private async childrenOf(node: RepositoryNode, state: RepositoryState, note: string, token: CancellationToken, deep = false): Promise<RepositoryNode[]> {
		// (without a .git of its own, git would answer for the repository above)
		if (!await this.fileService.exists(URI.joinPath(node.folder, '.git'))) {
			return [];
		}
		return Promise.all((await readRecords(this.git, node.folder, token)).map(async record => {
			const child = new RepositoryNode(record.path, isSafePath(record.path) ? URI.joinPath(node.folder, record.path) : node.folder, node, record, n => this._onDidChange.fire(n));
			child.state = state;
			child.note = note;
			child.children = deep && isSafePath(record.path) ? await this.childrenOf(child, state, note, token, true) : [];
			return child;
		}));
	}

	private async fetchInner(node: RepositoryNode, record: IRecord, token: CancellationToken): Promise<{ readonly state: 'done' | 'skipped'; readonly note: string }> {
		const upper = node.upper!, { folder } = node;
		if (!isSafePath(record.path) || !await this.isInside(upper.folder, folder)) {
			throw failed('The path of this repository leads out of the repository above it. That is not allowed, so it was not fetched.');
		}
		node.say(`The repository above records the commit ${short(record.commit)}.`);
		if (await this.fileService.exists(URI.joinPath(folder, '.git'))) {
			return this.update(node, record, token);
		}
		if (!await isFreeFolder(this.fileService, folder)) {
			const files = ((await this.fileService.resolve(folder)).children ?? []).map(c => c.name).filter(name => name !== FINDER_FILE).sort(), more = files.length - NAMED_FILES;
			throw failed(`There are files in this folder that belong to no repository: ${files.slice(0, NAMED_FILES).join(', ')}${more > 0 ? ` and ${more} more` : ''}. Nothing was deleted. Move them to another place, then try again.`);
		}
		if (!record.url) {
			throw failed('It has no address: .gitmodules of the repository above does not say where to get it. Whoever made it has to push it to a server and commit the repository above again.');
		}
		const upperUrl = await this.addressOf(upper.folder);
		const url = submoduleUrl(record.url, upperUrl ?? upper.folder.fsPath);
		upper.hide(url);
		node.hide(url);
		node.hide(upperUrl);
		if (isLocalAddress(url) && upperUrl && !isLocalAddress(upperUrl)) {
			throw failed(`Its address is a folder on a computer (${url}), but the repository above comes from a server. That is not allowed, because it could copy private files of this computer.`);
		}
		let note = '';
		await cloneRepository(this.fileService, this.git, folder, url, undefined, token, {
			log: node,
			env: GIT_REMOTE_ENV,
			checkOut: async () => { note = await this.goTo(node, record, 'origin', token); }
		});
		return { state: 'done', note: `${note} Downloaded from ${publicGitUrl(url)}.` };
	}

	/** It is on this computer already. */
	private async update(node: RepositoryNode, record: IRecord, token: CancellationToken): Promise<{ readonly state: 'done' | 'skipped'; readonly note: string }> {
		const { folder } = node, head = await this.commitOf(folder);
		const url = await this.addressOf(folder);
		node.hide(url);
		const status = await this.exec(folder, ['--no-optional-locks', 'status', '--porcelain', '-z', '--ignore-submodules=dirty'], token);
		if (status.exitCode !== 0) {
			throw failed('Its files could not be read. Nothing was changed in it.', gitOwnText(status, url ?? ''));
		}
		const changes = countGitStatus(status.stdout);
		if (head === record.commit) {
			const branch = await this.branchOf(folder);
			return { state: 'done', note: branch || changes ? `It already has the recorded commit. ${this.place(record, branch)}` : `It already has the recorded commit. ${await this.goTo(node, record, await this.remoteOf(folder), token)}` };
		}
		if (changes) {
			return { state: 'skipped', note: `Skipped, nothing was changed in it: ${count(changes, 'file or folder is', 'files or folders are')} not committed. Commit first, then try again.` };
		}
		const remote = await this.remoteOf(folder);
		if (remote) {
			await this.write(node, ['fetch', '--progress', '--no-recurse-submodules', remote], 'The new commits could not be fetched.', token, url);
		}
		if (!remote && !await this.hasCommit(folder, record.commit)) {
			throw failed('The recorded commit is not on this computer, and this repository has no remote address to get it from.');
		}
		await this.needCommit(node, record, remote, token);
		if (head) {
			const own = Number((await this.exec(folder, ['rev-list', '--count', 'HEAD', '--not', record.commit, '--remotes'], token)).stdout.trim());
			if (own) {
				return { state: 'skipped', note: `Skipped, nothing was changed in it: ${count(own, 'commit is', 'commits are')} not on the server. Push first, then try again.` };
			}
			// The user has gone on here and the repository above does not know it yet: that is a change too
			const recorded = node.upper?.before ? (await this.exec(node.upper.folder, ['rev-parse', '--verify', '-q', `${node.upper.before}:${record.path}`], token)).stdout.trim() : undefined;
			if (head !== recorded && await this.isAncestor(folder, record.commit, head)) {
				return { state: 'skipped', note: `Skipped, nothing was changed in it: it is at a newer commit (${short(head)}) than the repository above records (${short(record.commit)}). Commit the repository above to record the newer one.` };
			}
		}
		return { state: 'done', note: `Updated. ${await this.goTo(node, record, remote, token)}` };
	}

	/** A server gives a commit that is on no branch only when it is asked for it by name. */
	private async needCommit(node: RepositoryNode, record: IRecord, remote: string | undefined, token: CancellationToken): Promise<void> {
		if (await this.hasCommit(node.folder, record.commit)) {
			return;
		}
		const asked = await runGit(this.git, ['fetch', '--progress', '--no-recurse-submodules', remote ?? 'origin', record.commit], CLONE_TIMEOUT_MS, token, node.folder.fsPath, undefined, GIT_REMOTE_ENV, node);
		if (!await this.hasCommit(node.folder, record.commit)) {
			throw failed(`The commit ${short(record.commit)}, which the repository above records, is not on the server. Whoever made it has to push it first.`, gitOwnText(asked, await this.addressOf(node.folder) ?? ''));
		}
	}

	/** Goes to the recorded commit; on a branch when it is the newest one of it, so that the user can commit at once. */
	private async goTo(node: RepositoryNode, record: IRecord, remote: string | undefined, token: CancellationToken): Promise<string> {
		const { folder } = node, { commit } = record;
		await this.needCommit(node, record, remote, token);
		const names = async (place: string, strip: number) => (await this.exec(folder, ['for-each-ref', `--points-at=${commit}`, `--format=%(refname:strip=${strip})`, place], token)).stdout.split('\n').filter(name => name && name !== 'HEAD');
		const onServer = remote ? await names(`refs/remotes/${remote}`, 3) : [];
		const main = remote ? (await this.exec(folder, ['symbolic-ref', '--short', '-q', `refs/remotes/${remote}/HEAD`], token)).stdout.trim().slice(remote.length + 1) : '';
		const wanted = [record.branch, await this.branchOf(folder), main, 'main', 'master'];
		const rank = (name: string) => { const at = wanted.indexOf(name); return at < 0 ? wanted.length : at; };
		const go = (...args: string[]) => this.write(node, ['-c', 'submodule.recurse=false', 'switch', '--no-overwrite-ignore', ...args], 'Its files could not be changed.', token);
		for (const branch of [...new Set([...onServer, ...await names('refs/heads', 2)])].sort((a, b) => rank(a) - rank(b))) {
			const local = (await this.exec(folder, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`], token)).stdout.trim();
			if (!local) {
				await go('--create', branch, '--track', `${remote}/${branch}`);
			} else if (local === commit) {
				await go(branch);
			} else if (await this.isAncestor(folder, local, commit)) {
				await go('--force-create', branch, commit); // (it only goes forward: no commit of it is lost)
			} else {
				continue;
			}
			return this.place(record, branch);
		}
		await go('--detach', commit);
		return this.place(record, undefined);
	}

	private place({ commit }: IRecord, branch: string | undefined): string {
		return branch ? `Branch: ${branch}, commit ${short(commit)}.` : `It is on no branch: the recorded commit ${short(commit)} is not the newest one of a branch. Switch to a branch before you commit in it.`;
	}

	/** `folder` really is below `upper`: no link on the way leads elsewhere. */
	private async isInside(upper: URI, folder: URI): Promise<boolean> {
		let there = folder;
		while (!isEqual(there, upper) && !await this.fileService.exists(there)) {
			there = dirname(there);
		}
		const [real, realUpper] = await Promise.all([this.fileService.realpath(there), this.fileService.realpath(upper)]);
		const rest = there.path.slice(upper.path.length);
		return !!real && !!realUpper && extUriIgnorePathCase.isEqual(real, realUpper.with({ path: `${realUpper.path}${rest}` }));
	}

	private async commitOf(folder: URI): Promise<string | undefined> {
		return await this.fileService.exists(URI.joinPath(folder, '.git')) ? (await this.exec(folder, ['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim() || undefined : undefined;
	}

	private async branchOf(folder: URI): Promise<string | undefined> {
		return (await this.exec(folder, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim() || undefined;
	}

	private async remoteOf(folder: URI): Promise<string | undefined> {
		const remotes = (await this.exec(folder, ['remote'])).stdout.split('\n').filter(Boolean);
		return remotes.includes('origin') ? 'origin' : remotes[0];
	}

	private async addressOf(folder: URI): Promise<string | undefined> {
		const remote = await this.remoteOf(folder);
		return remote && (await this.exec(folder, ['config', '--get', `remote.${remote}.url`])).stdout.trim() || undefined;
	}

	private async hasCommit(folder: URI, commit: string): Promise<boolean> {
		return (await this.exec(folder, ['cat-file', '-e', `${commit}^{commit}`])).exitCode === 0;
	}

	private async isAncestor(folder: URI, older: string, newer: string): Promise<boolean> {
		return (await this.exec(folder, ['merge-base', '--is-ancestor', older, newer])).exitCode === 0;
	}

	private exec(folder: URI, args: readonly string[], token?: CancellationToken): Promise<IGitExecResult> {
		return runGit(this.git, args, READ_TIMEOUT_MS, token, folder.fsPath, MAX_LIST_BYTES);
	}

	/** A command that changes something: it is in the log. */
	private async write(node: RepositoryNode, args: readonly string[], failure: string, token: CancellationToken, url?: string): Promise<void> {
		const result = await runGit(this.git, args, CLONE_TIMEOUT_MS, token, node.folder.fsPath, undefined, GIT_REMOTE_ENV, node);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (result.exitCode !== 0 || result.timedOut) {
			throw failed(explainGitFailure(result, failure, [], url !== undefined), gitOwnText(result, url ?? ''));
		}
	}
}
