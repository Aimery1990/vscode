/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { basename, dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { cloneRepository, cloneTarget, filesInTheWay, isFreeFolder, readRepository, repositoryFolderName } from '../common/gitFolder.js';
import { NEW_IGNORE_FILE } from '../common/gitIgnoreFile.js';
import { checkGitRemote, GitReportError, IGitLog, IGitReport } from '../common/gitRemote.js';
import { RepositoryTree } from '../common/repositoryTree.js';
import { GitRemoteSection, showGitReport } from './gitRemoteSection.js';
import { appendCheckBox } from './gitSetUpForm.js';
import { INNER_REPOSITORIES_TITLE, RepositoryTreeView } from './repositoryTreeView.js';

type Mode = 'clone' | 'folder' | 'none';

const CHOICES: readonly (readonly [Mode, string, string])[] = [
	['clone', 'Clone a repository', 'Download it from GitHub, GitLab or another server'],
	['folder', 'Use a folder that has a Git repository', 'It is already on this computer; nothing is downloaded'],
	['none', 'No Git', 'Continue without a repository'],
];

/** A typed path, without a slash at its end. */
const folderUri = (path: string) => URI.file(path.replace(/(.)[\\/]+$/, '$1'));

export interface IWorkspaceGitStepOptions {
	readonly fileService: IFileService;
	readonly git: ILocalGitService;
	isWorkspaceFolder(folder: URI): Promise<boolean>;
	pickFolder(title: string): Promise<URI | undefined>;
	copy(text: string): Promise<void>;
	/** The words of the button that goes on have changed. */
	onDidChangeNext(text: string): void;
}

/** What the first step ends with. `folder`: the workspace is this folder itself; undefined: without Git. */
export interface IWorkspaceGitChoice {
	readonly folder?: URI;
	/** The name of the repository. */
	readonly name?: string;
	readonly remote?: string;
	readonly branch?: string;
	/** The folder already is a workspace: it is only added to the list. */
	readonly isWorkspace?: boolean;
	/** The repository has no `.gitignore`; with the answer of the user, whether one is to be made. */
	readonly addIgnoreFile?: boolean;
}

/**
 * CI-324: the first step of "Create New Workspace". The folder with the `.git` is the workspace: a repository is
 * downloaded here already, so the second step knows the folder, and no folder is ever put around or below it.
 */
export class WorkspaceGitStep {
	readonly element: HTMLElement;
	private mode: Mode = 'clone';
	private readonly parts: Record<Mode, HTMLElement>;
	private readonly radios = new Map<Mode, HTMLInputElement>();
	private readonly remote: GitRemoteSection;
	private readonly placeInput: HTMLInputElement;
	private readonly folderInput: HTMLInputElement;
	private readonly folderResult: HTMLElement;
	private readonly folderActions: HTMLElement;
	private readonly ignoreFile: HTMLElement;
	private readonly ignoreFileDetail: HTMLElement;
	private readonly ignoreFileInput: HTMLInputElement;
	private readonly innerInput: HTMLInputElement;
	private readonly treePart: HTMLElement;
	/** CI-329: shown instead of the choices, until Next is pressed. */
	private treeView: RepositoryTreeView | undefined;
	private treeOwner: RepositoryTree | undefined;
	private choice: IWorkspaceGitChoice | undefined;
	private folderRequest = 0;
	private folderRead: Promise<void> = Promise.resolve();
	private working: CancellationTokenSource | undefined;
	/** Where a repository was downloaded to by this dialog. */
	cloned: URI | undefined;

	constructor(parent: HTMLElement, private readonly options: IWorkspaceGitStepOptions) {
		this.element = append(parent, $('.workspace-git-step'));
		append(this.element, $('.workspace-git-intro', {}, 'The folder with the Git repository is the workspace: all tickets and files are created directly in it.'));
		const choices = append(this.element, $('.workspace-git-choices', { role: 'radiogroup', 'aria-label': 'Git repository' }));
		for (const [mode, title, detail] of CHOICES) {
			const row = append(choices, $('label.workspace-git-choice'));
			const radio = append(row, $<HTMLInputElement>('input', { type: 'radio', name: 'workspace-git' }));
			const text = append(row, $('span'));
			append(text, $('span.workspace-git-choice-title', {}, title));
			append(text, $('span.workspace-git-choice-detail', {}, detail));
			radio.onchange = () => this.setMode(mode);
			this.radios.set(mode, radio);
		}
		const body = append(this.element, $('.workspace-git-body'));
		const part = () => append(body, $('.workspace-git-part'));
		this.parts = { clone: part(), folder: part(), none: part() };

		let placeInput!: HTMLInputElement;
		this.remote = new GitRemoteSection(this.parts.clone, {
			fixed: true,
			remoteLabel: 'Git Remote URL (e.g. GitHub / GitLab repository URL):',
			branchPlaceholder: 'e.g. main, master, feature/workspace-setup (leave blank for default)',
			check: (url, branch, token) => url ? checkGitRemote(options.git, url, branch, token) : Promise.resolve({ kind: 'failed', text: 'Fill in the address of the repository.' }),
			describeTarget: async url => {
				const target = await this.target(url);
				return target.problem ? { text: target.problem, attention: true } : { text: `Your workspace will be: ${target.folder?.fsPath}`, attention: false };
			},
			moreInputs: el => placeInput = this.pathRow(el, 'Folder for the download:', 'Select or enter folder path...', () => this.remote.updateTarget()),
			copy: options.copy
		});
		this.placeInput = placeInput;
		this.innerInput = appendCheckBox(this.parts.clone, INNER_REPOSITORIES_TITLE, 'Some repositories contain others (submodules). They are downloaded level by level, also those inside them, and you see each one. When there are none, nothing more happens.', false).input;
		this.treePart = append(this.element, $('.workspace-git-tree'));

		this.folderInput = this.pathRow(this.parts.folder, 'Folder with the Git repository:', 'Select or enter the folder that has the .git folder...', () => this.readFolder());
		this.folderResult = append(this.parts.folder, $('.git-remote-result', { role: 'status' }));
		this.folderActions = append(this.parts.folder, $('.workspace-git-actions'));
		this.ignoreFile = append(this.parts.folder, $('.workspace-git-ignore'));
		({ input: this.ignoreFileInput, detail: this.ignoreFileDetail } = appendCheckBox(this.ignoreFile, 'Add a .gitignore file', ''));
		append(this.ignoreFile, $('pre.workspace-git-list.workspace-git-ignore-content', { 'aria-label': 'Content of the .gitignore file' }, NEW_IGNORE_FILE));
		append(this.parts.none, $('.workspace-git-choice-detail', {}, 'The next step asks for the place of the workspace. A new folder with the name of the workspace is made there.'));
		this.setMode('clone');
		this.showFolder(undefined);
	}

	/** Everything that still runs is stopped; what an unfinished download has made is removed again. */
	stop(): void {
		this.working?.dispose(true);
		this.remote.stop();
		this.closeTree();
	}

	/**
	 * Goes on: downloads the repository, or checks the folder. undefined: it cannot go on (the reason is shown), or there
	 * is something new to read first.
	 */
	async next(): Promise<IWorkspaceGitChoice | undefined> {
		if (this.treeView) {
			await this.treeView.ended; // (Try Again was pressed before)
			this.closeTree();
			return this.useCloned();
		}
		if (this.mode === 'none') {
			return {};
		}
		if (this.mode === 'folder') {
			await this.folderRead;
			if (!this.choice && !this.folderInput.value.trim()) {
				this.showFolder({ kind: 'failed', text: 'Select the folder that has the Git repository.' });
			}
			return this.choice && { ...this.choice, addIgnoreFile: this.choice.addIgnoreFile && this.ignoreFileInput.checked };
		}
		const { url, branch } = this.remote;
		const target = await this.target(url);
		if (!url || target.problem || !target.folder) {
			this.remote.showReport({ kind: 'failed', text: url ? target.problem ?? '' : 'Fill in the address of the repository.' });
			return undefined;
		}
		const folder = target.folder;
		const working = this.working = new CancellationTokenSource();
		const download = async (token: CancellationToken, log?: IGitLog) => {
			await cloneRepository(this.options.fileService, this.options.git, folder, url, branch || undefined, token, { log });
			this.cloned = folder;
		};
		if (this.innerInput.checked) {
			return this.cloneWithInner(folder, url, download);
		}
		this.element.classList.add('busy');
		try {
			await download(working.token);
		} catch (err) {
			this.showCloneError(err);
			return undefined;
		} finally {
			this.element.classList.remove('busy');
		}
		return this.useCloned();
	}

	private showCloneError(err: unknown): void {
		if (err instanceof GitReportError) {
			this.remote.showReport(err.report);
		} else if (!isCancellationError(err)) {
			this.remote.showReport({ kind: 'failed', text: 'The repository could not be downloaded. The original message is below.', raw: String((err as Error | undefined)?.message ?? err) });
		}
	}

	/** Shows every repository while it is downloaded. When the first one does not work, it is as without the others. */
	private async cloneWithInner(folder: URI, url: string, download: (token: CancellationToken, log: IGitLog) => Promise<void>): Promise<IWorkspaceGitChoice | undefined> {
		let problem: unknown;
		this.treeOwner = new RepositoryTree(this.options.fileService, this.options.git, {
			name: repositoryFolderName(url), folder, url,
			fetch: async (log, token) => {
				try {
					await download(token, log);
				} catch (err) {
					problem = err;
					throw err;
				}
				return `Downloaded to ${folder.fsPath}.`;
			}
		});
		const view = this.treeView = new RepositoryTreeView(this.treePart, this.treeOwner, this.options.copy);
		this.element.classList.add('with-tree');
		await view.run();
		if (this.treeView !== view) {
			return undefined; // (the dialog was closed)
		}
		if (problem) {
			this.closeTree();
			this.showCloneError(problem);
			return undefined;
		}
		if (this.treeOwner.root.children.length === 0) {
			this.closeTree();
			return this.useCloned();
		}
		this.options.onDidChangeNext('Next');
		return undefined;
	}

	private closeTree(): void {
		this.treeView?.dispose();
		this.treeOwner?.dispose();
		this.treeView = this.treeOwner = undefined;
		this.treePart.replaceChildren();
		this.element.classList.remove('with-tree');
	}

	/** From here on it is a folder that has a repository: Back does not download it again. */
	private async useCloned(): Promise<IWorkspaceGitChoice | undefined> {
		this.folderInput.value = this.cloned!.fsPath;
		this.setMode('folder');
		await this.readFolder();
		return this.choice?.isWorkspace || this.choice?.addIgnoreFile ? undefined : this.choice;
	}

	private get nextText(): string {
		return this.mode === 'clone' ? 'Clone and Continue' : this.mode === 'folder' && this.choice?.isWorkspace ? 'Add Workspace' : 'Next';
	}

	private setMode(mode: Mode): void {
		this.mode = mode;
		for (const [key, radio] of this.radios) {
			radio.checked = key === mode;
			this.parts[key].style.display = key === mode ? '' : 'none';
		}
		this.options.onDidChangeNext(this.nextText);
	}

	private pathRow(parent: HTMLElement, label: string, placeholder: string, changed: () => void): HTMLInputElement {
		const row = append(parent, $('.workspace-git-path'));
		append(row, $('label', {}, label));
		const line = append(row, $('.workspace-git-path-line'));
		const input = append(line, $<HTMLInputElement>('input.monaco-inputbox', { 'aria-label': label }));
		input.placeholder = placeholder;
		input.oninput = () => changed();
		const browse = append(line, $<HTMLButtonElement>('button.workspace-git-button', { type: 'button' }, 'Browse...'));
		browse.onclick = async () => {
			const folder = await this.options.pickFolder(label.replace(/:$/, ''));
			if (folder) {
				input.value = folder.fsPath;
				changed();
			}
		};
		return input;
	}

	/** An empty folder becomes the repository itself; in a folder with files it gets a folder of its own. */
	private async target(url: string): Promise<{ readonly folder?: URI; readonly problem?: string }> {
		const place = this.placeInput.value.trim();
		if (!place) {
			return { problem: 'Select the folder for the download.' };
		}
		const folder = await cloneTarget(this.options.fileService, folderUri(place), url);
		if (!await isFreeFolder(this.options.fileService, folder)) {
			return { problem: `${folder.fsPath} already exists and is not empty. It will not be changed. Select another folder, or "Use a folder that has a Git repository" if it is this repository.` };
		}
		const outer = await this.enclosingWorkspace(folder);
		return outer ? { problem: `This folder is in the workspace ${outer.fsPath}. Select a folder outside it.` } : { folder };
	}

	private async enclosingWorkspace(folder: URI): Promise<URI | undefined> {
		for (let at = dirname(folder); !isEqual(at, dirname(at)); at = dirname(at)) {
			if (await this.options.isWorkspaceFolder(at)) {
				return at;
			}
		}
		return undefined;
	}

	private readFolder(): Promise<void> {
		const request = ++this.folderRequest;
		this.choice = undefined;
		this.showFolder(undefined);
		this.options.onDidChangeNext(this.nextText);
		const path = this.folderInput.value.trim();
		return this.folderRead = (async () => {
			const found = path ? await this.lookAt(folderUri(path)).catch((err): Awaited<ReturnType<typeof this.lookAt>> => ({ report: { kind: 'failed', text: 'The folder could not be read. The original message is below.', raw: String(err?.message ?? err) } })) : undefined;
			if (request === this.folderRequest && found) {
				this.choice = found.choice;
				this.showFolder(found.report, found.root);
				this.options.onDidChangeNext(this.nextText);
			}
		})();
	}

	private async lookAt(folder: URI): Promise<{ readonly report: IGitReport; readonly choice?: IWorkspaceGitChoice; readonly root?: URI }> {
		const { fileService, git } = this.options;
		if (!await fileService.exists(folder)) {
			return { report: { kind: 'failed', text: 'This folder does not exist.' } };
		}
		const facts = await readRepository(git, folder);
		if (facts.kind === 'none') {
			const odd = facts.raw && !/not a git repository/i.test(facts.raw) ? facts.raw : undefined;
			return { report: { kind: 'failed', text: odd ? 'Git cannot read this folder. The original message is below.' : 'There is no Git repository in this folder. Select another folder, or "No Git".', raw: odd } };
		}
		if (facts.kind === 'inside') {
			return { report: { kind: 'failed', text: `This is a folder inside a Git repository. The repository is ${facts.root.fsPath}; the workspace has to be that folder.` }, root: facts.root };
		}
		const changes = facts.changes === undefined ? '' : facts.changes === 0 ? ' Everything is committed.' : ` Not committed yet: ${facts.changes} ${facts.changes === 1 ? 'file or folder' : 'files or folders'}.`;
		const about = `${facts.branch ? `Branch: ${facts.branch}.` : 'It is on no branch.'} ${facts.remote ? `Remote address: ${facts.remote}.` : 'It has no remote address.'}${changes}`;
		if (await this.options.isWorkspaceFolder(folder)) {
			return { report: { kind: 'ok', text: `This folder already is a workspace. It is only added to the list; its files are not changed. ${about}` }, choice: { folder, name: basename(folder), isWorkspace: true } };
		}
		const outer = await this.enclosingWorkspace(folder);
		if (outer) {
			return { report: { kind: 'failed', text: `This folder is in the workspace ${outer.fsPath}. A workspace cannot be in another one.` } };
		}
		const own = await filesInTheWay(fileService, folder);
		if (own.length > 0) {
			return { report: { kind: 'failed', text: `This repository has its own ${own.join(', ')}. A workspace needs these file names, so it cannot be made here without replacing your files.` } };
		}
		const addIgnoreFile = !await fileService.exists(URI.joinPath(folder, '.gitignore'));
		const cloned = this.cloned && isEqual(this.cloned, folder) ? 'The repository was downloaded. ' : '';
		return { report: { kind: 'ok', text: `${cloned}Your workspace will be: ${folder.fsPath}. ${about}${addIgnoreFile ? ' This repository has no .gitignore yet: choose below, then press Next.' : ''}` }, choice: { folder, name: facts.remote ? repositoryFolderName(facts.remote) : basename(folder), remote: facts.remote, branch: facts.branch, addIgnoreFile } };
	}

	private showFolder(report: IGitReport | undefined, root?: URI): void {
		showGitReport(this.folderResult, report ?? 'Select the folder. What Git says about it will be shown here.', this.options.copy);
		clearNode(this.folderActions);
		this.ignoreFile.style.display = this.choice?.addIgnoreFile ? '' : 'none';
		this.ignoreFileDetail.textContent = `Git leaves out what is listed in it. Only this file is committed${this.choice?.remote ? ' and pushed to the server' : ''}, right after the workspace is made.`;
		if (root) {
			const use = append(this.folderActions, $<HTMLButtonElement>('button.workspace-git-button', { type: 'button' }, 'Use the Repository Folder'));
			use.onclick = () => {
				this.folderInput.value = root.fsPath;
				this.readFolder();
			};
		}
	}
}
