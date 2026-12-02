/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-85: "Add Existing Workspace..." registers a workspace folder that already exists on disk in the Managed
 * Workspaces list, without writing anything inside it. This module holds the pure parts: reading the workspace facts
 * from its `.agents/ticket.md` (or README.md) text, deciding what the add does, and the messages shown to the user.
 */

/** The files read (in this order, the first one found wins) to tell whether a folder is a workspace. */
export const WORKSPACE_MARKER_FILES: readonly (readonly string[])[] = [
	['.agents', 'ticket.md'],
	['ticket.md'],
	['.agents', 'README.md'],
	['README.md']
];

export interface IWorkspaceFolderFacts {
	/** The folder's ticket.md / README.md says `Ticket Type: workspace`. */
	readonly isWorkspace: boolean;
	/** The workspace code ({@link readWorkspaceCode}: `Ticket Code`, else the prefix of `Workspace ID`); undefined when none. */
	readonly code?: string;
	/** The `# Heading` or `Title` of the file, when present. */
	readonly title?: string;
}

const NOT_A_WORKSPACE: IWorkspaceFolderFacts = { isWorkspace: false };

function readField(text: string, pattern: RegExp): string | undefined {
	const m = text.match(pattern);
	const v = m?.[1]?.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	return v && v.toLowerCase() !== 'none' ? v : undefined;
}

function cleanCode(raw: string | undefined): string | undefined {
	if (!raw) {
		return undefined;
	}
	const code = raw.replace(/-\d+$/, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
	return code || undefined;
}

/**
 * UI-86: the workspace code written in a ticket.md / README.md: `Ticket Code`, else the prefix of `Workspace ID`
 * (`ABC-0000` -> `ABC`); upper case, letters and digits only. Undefined when neither is there (or `None`).
 * Tickets carry their workspace's code in the same lines, so this also reads the code from a ticket's file.
 */
export function readWorkspaceCode(text: string | undefined): string | undefined {
	if (!text) {
		return undefined;
	}
	return cleanCode(readField(text, /^[ \t]*-\s+\*\*Ticket\s+Code\*\*:[ \t]*([^\r\n]*)/im))
		?? cleanCode(readField(text, /^[ \t]*-\s+\*\*Workspace\s+ID\*\*:[ \t]*([^\r\n]*)/im));
}

/** Reads the workspace facts from the text of a ticket.md / README.md. */
export function parseWorkspaceFolderFacts(text: string | undefined): IWorkspaceFolderFacts {
	if (!text) {
		return NOT_A_WORKSPACE;
	}
	const type = readField(text, /^[ \t]*-\s+\*\*(?:Ticket|Entity)\s+Type\*\*:[ \t]*([^\r\n]*)/im);
	if (!type || type.toLowerCase() !== 'workspace') {
		return NOT_A_WORKSPACE;
	}
	const code = readWorkspaceCode(text);
	const title = readField(text, /^[ \t]*-\s+\*\*Title\*\*:[ \t]*([^\r\n]*)/im) ?? text.match(/^#[ \t]+([^\r\n]+)/m)?.[1].trim();
	return { isWorkspace: true, code, title: title || undefined };
}

export interface IListedWorkspaceRef {
	/** Folder path of the listed workspace (a `.code-workspace` entry: its folder). */
	readonly path: string;
	readonly name: string;
	readonly code?: string;
}

export type ExistingWorkspaceAddDecision =
	| { readonly kind: 'notWorkspace' }
	| { readonly kind: 'alreadyListed'; readonly workspace: IListedWorkspaceRef }
	| { readonly kind: 'insideListed'; readonly workspace: IListedWorkspaceRef }
	| { readonly kind: 'containsListed'; readonly workspace: IListedWorkspaceRef }
	| { readonly kind: 'codeClash'; readonly workspace: IListedWorkspaceRef; readonly code: string }
	| { readonly kind: 'add'; readonly readded: boolean };

function normalizePath(p: string, ignoreCase: boolean): string {
	const trimmed = p.length > 1 ? p.replace(/[\\/]+$/, '') : p;
	return ignoreCase ? trimmed.toLowerCase() : trimmed;
}

function isInside(child: string, parent: string): boolean {
	return child.startsWith(parent + '/') || child.startsWith(parent + '\\');
}

/**
 * Decides what adding the folder `candidatePath` does. `listed`: the workspaces shown in the list now;
 * `removedPaths`: folders the user removed from the list before. Order: not a workspace, already listed, inside or
 * around a listed workspace, code clash with a listed workspace, else add (`readded` when it was removed before).
 */
export function decideExistingWorkspaceAdd(candidatePath: string, facts: IWorkspaceFolderFacts, listed: readonly IListedWorkspaceRef[], removedPaths: readonly string[], ignoreCase: boolean): ExistingWorkspaceAddDecision {
	if (!facts.isWorkspace) {
		return { kind: 'notWorkspace' };
	}
	const target = normalizePath(candidatePath, ignoreCase);
	const same = listed.find(w => normalizePath(w.path, ignoreCase) === target);
	if (same) {
		return { kind: 'alreadyListed', workspace: same };
	}
	const parent = listed.find(w => isInside(target, normalizePath(w.path, ignoreCase)));
	if (parent) {
		return { kind: 'insideListed', workspace: parent };
	}
	const child = listed.find(w => isInside(normalizePath(w.path, ignoreCase), target));
	if (child) {
		return { kind: 'containsListed', workspace: child };
	}
	if (facts.code) {
		const clash = listed.find(w => w.code && w.code.toUpperCase() === facts.code);
		if (clash) {
			return { kind: 'codeClash', workspace: clash, code: facts.code };
		}
	}
	return { kind: 'add', readded: removedPaths.some(p => normalizePath(p, ignoreCase) === target) };
}

export interface IExistingWorkspaceAddMessage {
	readonly severity: 'info' | 'warning';
	readonly message: string;
}

/**
 * The message for a decision. `folderName`: the picked folder's name; `suggestionName`: a workspace found one level
 * up or down from a folder that is not a workspace (offered as "Add ... instead").
 */
export function describeExistingWorkspaceAdd(decision: ExistingWorkspaceAddDecision, folderName: string, suggestion?: { readonly name: string; readonly relation: 'parent' | 'child' }): IExistingWorkspaceAddMessage {
	switch (decision.kind) {
		case 'notWorkspace': {
			const base = `'${folderName}' is not a workspace folder: it has no .agents/ticket.md (or README.md) with Ticket Type "workspace".`;
			if (suggestion) {
				const where = suggestion.relation === 'parent' ? 'its parent folder' : 'a folder inside it';
				return { severity: 'warning', message: `${base} Did you mean ${where} '${suggestion.name}'?` };
			}
			return { severity: 'warning', message: `${base} Pick the workspace's own folder (the one that contains .agents).` };
		}
		case 'alreadyListed':
			return { severity: 'info', message: `Workspace '${decision.workspace.name}' is already in the list. It is shown in the tree.` };
		case 'insideListed':
			return { severity: 'warning', message: `'${folderName}' is inside the workspace '${decision.workspace.name}', which is already in the list. Nothing was added.` };
		case 'containsListed':
			return { severity: 'warning', message: `'${folderName}' contains the workspace '${decision.workspace.name}', which is already in the list. Remove '${decision.workspace.name}' from the list first if you want to add '${folderName}'. Nothing was added.` };
		case 'codeClash':
			return { severity: 'warning', message: `Workspace '${folderName}' was not added: its code ${decision.code} is already used by the workspace '${decision.workspace.name}' in the list. Two workspaces with the same code would give their tickets the same IDs. Remove '${decision.workspace.name}' from the list first, or change the code of one of them.` };
		case 'add':
			return decision.readded
				? { severity: 'info', message: `Workspace '${folderName}' was added back to the list. Its files were not changed.` }
				: { severity: 'info', message: `Workspace '${folderName}' was added to the list. Its files were not changed.` };
	}
}
