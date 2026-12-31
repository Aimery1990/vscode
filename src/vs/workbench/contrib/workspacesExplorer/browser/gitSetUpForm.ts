/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { checkGitRemote } from '../common/gitRemote.js';
import { IGitSetUpFacts, IGitSetUpOptions } from '../common/workspaceGit.js';
import { GitRemoteSection } from './gitRemoteSection.js';

/** A tick box with a title and a sentence below it. */
export function appendCheckBox(parent: HTMLElement, title: string, detail: string): { readonly input: HTMLInputElement; readonly detail: HTMLElement } {
	const label = append(parent, $('label.workspace-git-ignore-label'));
	const input = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
	input.checked = true;
	const text = append(label, $('span'));
	append(text, $('span.workspace-git-choice-title', {}, title));
	return { input, detail: append(text, $('span.workspace-git-choice-detail', {}, detail)) };
}

/** CI-326: what Set Up Git asks: the name, the address, `.gitignore` and the first commit. */
export class GitSetUpForm {
	private values: (() => IGitSetUpOptions) | undefined;

	constructor(private readonly facts: IGitSetUpFacts, private readonly name: string, private readonly git: ILocalGitService, private readonly copy: (text: string) => Promise<void>) { }

	get options(): IGitSetUpOptions {
		return this.values?.() ?? { name: this.name, addIgnoreFile: false, firstCommit: false };
	}

	render(parent: HTMLElement): void {
		const { ignoreFile, upper, files } = this.facts;
		const row = append(parent, $('.workspace-git-path'));
		append(row, $('label', {}, 'Name:'));
		const name = append(append(row, $('.workspace-git-path-line')), $<HTMLInputElement>('input.monaco-inputbox', { 'aria-label': 'Name' }));
		name.value = this.name;
		append(parent, $('.workspace-git-choice-detail', {}, 'Shown in Add, Commit and Push. It is also a good name for the repository on GitHub.'));

		const remote = new GitRemoteSection(parent, {
			remoteLabel: 'Git Remote URL of an empty repository (leave blank to work on this computer only):',
			branchPlaceholder: 'leave blank for main',
			check: async (url, _branch, token) => {
				if (!url) {
					return { kind: 'info', text: 'No address is filled in. The repository will be on this computer only.' };
				}
				const { empty, ...report } = await checkGitRemote(this.git, url, undefined, token);
				return report.kind === 'failed' ? report : empty ? { kind: 'ok', text: 'This repository can be reached and is empty.' } : { kind: 'failed', text: 'This repository has files already. They are not mixed with the files here. Use the address of an empty repository, or leave it out.' };
			},
			describeTarget: async () => ({ text: '', attention: false }),
			copy: this.copy
		});

		const first = upper?.listed && files.length ? appendCheckBox(parent, `Commit the ${files.length} ${files.length === 1 ? 'file' : 'files'} here as the first commit`,
			'Then the new repository has the files before the upper one drops them. With an address they are pushed too.').input : undefined;
		const ignore = ignoreFile !== undefined ? appendCheckBox(parent, 'Add a .gitignore file', 'Git leaves out what is listed in it. It is committed, and pushed when there is an address.').input : undefined;
		if (ignoreFile !== undefined) {
			append(parent, $('pre.workspace-git-list.workspace-git-ignore-content.small', { 'aria-label': 'Content of the .gitignore file' }, ignoreFile));
		}
		this.values = () => ({ name: name.value.trim(), url: remote.url || undefined, branch: remote.branch || undefined, addIgnoreFile: !!ignore?.checked, firstCommit: !!first?.checked });
	}
}
