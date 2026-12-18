/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-144 (ANYAG-0628): what the AI should know before it builds a workflow (anyagent_get_workflow_context):
 * - the files in the workflow ticket's folder (name, size, a short preview of small text files);
 * - the tickets around it (its parent, the tickets next to it, its child tickets) and the Sub-Workflows inside it with
 *   their inputs and outputs;
 * - the card types a node can hold (one line each, with their settings);
 * - the NAMES of the user's credentials (never a value).
 *
 * Secrets are never read: files that usually hold secrets (.env*, keys, certificates, credential / password / token
 * files) are listed by name and size only, and every preview is passed through the secret mask.
 */

import { URI } from '../../../../base/common/uri.js';
import { IFileService, IFileStat } from '../../../../platform/files/common/files.js';
import { CARD_OUTPUT_RULES, getAiConfigProps, getComponentSpec } from '../../customModules/common/componentRegistry.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { aiWorkflowCardTypes, ALWAYS_CONDITIONS, FAILED_CONDITIONS } from './workflowAiCanvas.js';
import { getSubWorkflowDefinitionUri, parseSubWorkflowDefinition } from './subWorkflowTicket.js';

/** The credential names the context lists (`ICredentialVaultService.listNames`). */
export interface IWorkflowContextCredentialNames {
	readonly title: string;
	readonly items: ReadonlyArray<{ readonly name: string; readonly reference: string }>;
}

export interface IWorkflowContextDeps {
	readonly fileService: IFileService;
	readonly listCredentialNames?: () => Promise<readonly IWorkflowContextCredentialNames[]>;
}

/** Files whose names say they usually hold secrets: listed by name and size only, never opened. */
const SECRET_FILE = /^\.env(\..*)?$|^\.netrc$|^\.npmrc$|^\.pypirc$|^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$|\.(pem|key|p12|pfx|jks|keystore|kdbx|crt|cer|der|gpg|asc)$|credential|secret|password|passwd|token|apikey|api_key|keychain/i;
/** Text files that get a short preview. */
const TEXT_FILE = /\.(md|markdown|txt|csv|tsv|json|jsonl|yaml|yml|toml|xml|html?|py|js|mjs|ts|sh|zsh|bash|sql|log|ini|cfg|conf)$/i;
const SKIP_DIR = new Set(['.agents', '.git', 'node_modules', '__pycache__', '.venv', 'venv', '.DS_Store']);
const PREVIEW_MAX_BYTES = 64 * 1024;
const PREVIEW_CHARS = 300;
const MAX_FILES = 60;
const MAX_TICKETS = 40;

export function isSecretLikeFileName(name: string): boolean {
	return SECRET_FILE.test(name);
}

interface ITicketInfo {
	readonly id: string;
	readonly type: string;
	readonly title?: string;
}

async function readText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/** Ticket ID, type and title of a ticket folder; undefined when it is no ticket folder. */
export async function readTicketInfo(fileService: IFileService, folder: URI): Promise<ITicketInfo | undefined> {
	const md = await readText(fileService, URI.joinPath(folder, '.agents', 'ticket.md'));
	if (md === undefined) {
		return undefined;
	}
	const field = (text: string | undefined, name: string) => (text?.match(new RegExp(`^-\\s*\\*\\*${name}\\*\\*:\\s*(.+)$`, 'm')) || [])[1]?.trim();
	const readme = await readText(fileService, URI.joinPath(folder, '.agents', 'README.md'));
	const id = field(md, 'Ticket ID') || folder.path.split('/').filter(Boolean).pop() || '';
	const type = (field(md, 'Ticket Type') || field(md, 'Type') || '').replace(/^[`'"]+|[`'"]+$/g, '');
	const title = field(readme, 'Title');
	return { id, type, ...(title && title !== 'None' ? { title } : {}) };
}

async function childrenOf(fileService: IFileService, folder: URI): Promise<IFileStat[]> {
	try {
		const stat = await fileService.resolve(folder, { resolveMetadata: true });
		return [...(stat.children ?? [])].sort((a, b) => a.name.localeCompare(b.name));
	} catch {
		return [];
	}
}

async function isTicketFolder(fileService: IFileService, folder: URI): Promise<boolean> {
	try {
		return await fileService.exists(URI.joinPath(folder, '.agents', 'ticket.md'));
	} catch {
		return false;
	}
}

/** Inputs and outputs of a Sub-Workflow ticket (from its definition file). */
async function subWorkflowSummary(fileService: IFileService, folder: URI, info: ITicketInfo): Promise<Record<string, unknown>> {
	const def = parseSubWorkflowDefinition(await readText(fileService, getSubWorkflowDefinitionUri(folder)) ?? '', info.id);
	return {
		ticket_id: info.id,
		name: def?.name ?? info.title ?? info.id,
		inputs: (def?.inputs ?? []).map(i => ({ name: i.name, ...(i.defaultValue ? { default: i.defaultValue } : {}) })),
		outputs: (def?.outputs ?? []).map(o => ({ name: o.varName || o.label, ...(o.defaultFormat ? { format: o.defaultFormat } : {}) })),
		node_count: def?.nodes.length ?? 0,
		how_to_call: `a card of type sub_workflow with settings {"subWorkflowId": "${info.id}", "subWorkflowInputs": {${(def?.inputs ?? []).map(i => `"${i.name}": "..."`).join(', ')}}}`
	};
}

/** The files of the ticket folder (child ticket folders are listed as tickets, not as files). */
async function folderFiles(fileService: IFileService, folder: URI): Promise<{ files: Record<string, unknown>[]; secretFiles: string[]; more: number; childTickets: URI[] }> {
	const files: Record<string, unknown>[] = [];
	const secretFiles: string[] = [];
	const childTickets: URI[] = [];
	let more = 0;
	const visit = async (dir: URI, prefix: string, depth: number) => {
		for (const child of await childrenOf(fileService, dir)) {
			if (SKIP_DIR.has(child.name)) {
				continue;
			}
			const rel = prefix ? `${prefix}/${child.name}` : child.name;
			if (child.isDirectory) {
				if (depth === 0 && await isTicketFolder(fileService, child.resource)) {
					childTickets.push(child.resource);
					continue;
				}
				if (files.length >= MAX_FILES) {
					more++;
					continue;
				}
				files.push({ name: `${rel}/`, kind: 'folder' });
				if (depth < 1) {
					await visit(child.resource, rel, depth + 1);
				}
				continue;
			}
			if (isSecretLikeFileName(child.name)) {
				secretFiles.push(rel);
				continue;
			}
			if (files.length >= MAX_FILES) {
				more++;
				continue;
			}
			const entry: Record<string, unknown> = { name: rel, kind: 'file', size: child.size ?? 0 };
			if (TEXT_FILE.test(child.name) && (child.size ?? 0) <= PREVIEW_MAX_BYTES) {
				const text = await readText(fileService, child.resource);
				if (text !== undefined) {
					const flat = text.replace(/\r\n/g, '\n').slice(0, PREVIEW_CHARS * 2);
					const masked = maskSecretsInTextForWeb(flat).slice(0, PREVIEW_CHARS);
					entry.preview = text.length > PREVIEW_CHARS ? `${masked}…` : masked;
				}
			}
			files.push(entry);
		}
	};
	await visit(folder, '', 0);
	return { files, secretFiles, more, childTickets };
}

async function ticketList(fileService: IFileService, folders: readonly URI[]): Promise<Record<string, unknown>[]> {
	const out: Record<string, unknown>[] = [];
	for (const f of folders.slice(0, MAX_TICKETS)) {
		const info = await readTicketInfo(fileService, f);
		if (info) {
			out.push({ ticket_id: info.id, type: info.type, ...(info.title ? { title: info.title } : {}) });
		}
	}
	return out;
}

/** Sub-Workflow tickets inside a folder (up to three levels down). */
async function subWorkflowsIn(fileService: IFileService, folder: URI, depth = 0): Promise<Record<string, unknown>[]> {
	const out: Record<string, unknown>[] = [];
	if (depth > 2) {
		return out;
	}
	for (const child of await childrenOf(fileService, folder)) {
		if (!child.isDirectory || SKIP_DIR.has(child.name)) {
			continue;
		}
		const info = await readTicketInfo(fileService, child.resource);
		if (!info) {
			continue;
		}
		if (isSubWorkflowTicketType(info.type)) {
			out.push(await subWorkflowSummary(fileService, child.resource, info));
		}
		out.push(...await subWorkflowsIn(fileService, child.resource, depth + 1));
	}
	return out;
}

/** The card types a node can hold: one line each plus the settings the AI may write (* = needed to run). */
export function workflowCardCatalogForAi(): Record<string, unknown>[] {
	return aiWorkflowCardTypes().map(type => {
		const spec = getComponentSpec(type)!;
		const settings = getAiConfigProps(type).filter(p => !['outputVariableName', 'disabled', 'ignoreError', 'required'].includes(p.name)).map(p => `${p.name}${p.required ? '*' : ''}`);
		const extra = type === 'parameters' ? ['parameters: [{name, default_value, description}]'] : type === 'output' ? ['outputSpecs: [{name, value}]'] : type === 'button_group' ? ['buttons: [{label, color}]'] : [];
		return { type, name: spec.displayName, use: spec.purpose, settings: [...extra, ...settings] };
	});
}

/** The rules of a run the AI must know when it builds a flow. */
export function workflowRulesForAi(): string[] {
	return [
		'A run starts at the Start node (a circle titled "Start") and follows the links. A node runs its cards from top to bottom.',
		`Link conditions: no condition on any outgoing link of a node = all of them run at the same time. With conditions, each link is checked: ${ALWAYS_CONDITIONS.map(c => `"${c}"`).join(', ')} always pass; ${FAILED_CONDITIONS.map(c => `"${c}"`).join(', ')} pass only when the node before failed or was rejected (use them for the error branch; a node that fails and has a "fail" link goes on along it instead of failing the run); any other text is a Python expression over the variables, e.g. "score > 80" or "attempt < 3".`,
		'A loop is a link back to an earlier node. Count with a node variable (e.g. name "attempt", initial_value "0", expression "+= 1") and give the loop two conditioned links: back ("attempt < 3") and out ("attempt >= 3").',
		`Variables: ${CARD_OUTPUT_RULES} All nodes of one run share the variables.`,
		'The Inputs card (type parameters) in the first step node is the input of the whole workflow; the Output card (type output) in the last step node is its result.',
		'A run waits for a person ONLY at an Action Buttons card (type button_group): it stops there until a person clicks one of its buttons, and the clicked label is the card\'s variable (branch with @review == \'Approve\'). Words in a node title or description (review, approval, manual ...) never make a run wait. Where a person must approve or confirm, put an Action Buttons card in that step.',
		'Whether the AI may press an Action Buttons card for the user is the user\'s choice: the card setting "Let the AI press these buttons" (allowAiPress, default off). Off: anyagent_resume_workflow_step refuses and you ask the user to click. On: you may press when the user asked you to decide; the press is written to the ticket\'s Work Log. Only a person can turn it on.',
		'By default, put concrete cards in each node; for every step judge whether a ticket (Create Tickets from a template, Run Tickets) or cards in the node (AI Prompt, Python, HTTP Request ...) do it better; when neither is clearly better, prefer tickets (they leave a trace and hold their result). No fitting template: create one first (with Inputs and Output), then tickets from it. Use an AI Agent card when a step really needs open-ended multi-step judgement, or when the user asks for it; an AI Prompt card only for text a person reads (formatting, counting, checking: Python, Shell, Display). An AI Agent card gets only the tools of its permissions (agentTools; a new card has tickets.read, tickets.create, tickets.run, templates.read; in a workflow node a card without agentScope works on the whole workspace). Tick in agentTools what the agent itself must do (nothing is guessed from the goal; you may tick the low-risk ones: change tickets, create / change templates); the user\'s own words in the chat allowing an action count as approval (pass them as user_said); deleting needs the user\'s words; other workspaces / adding workspaces: stop and ask the user first. Set limits per task with limits_reason: on AI Agent cards a time limit that fits (agentTimeLimitSec, default 1200) and no step or token limit (leave agentMaxSteps / agentMaxTokens out); timeouts of other cards.',
		'Secrets are never written as plain text: use a credential reference {{credential:Title/item}} (names below) or a {variable}.',
		'Run folders (workflow setting "Put each run\'s results in its own folder", settings.run_folders of anyagent_get_workflow; on for new workflows): each run gets a new folder under the workflow ticket, e.g. run-003_2026-12-14_0157. A Create Tickets card / CREATE_TICKETS path is relative to it ("." = the run folder, "sub/dir" a folder inside it), Python and Shell cards start inside it (reach workflow files with ../), and a Sub-Workflow called by the run uses the same folder. Off: paths are relative to the workflow ticket folder as before.'
	];
}

/** The context the AI reads before it builds the workflow in `ticketFolder`. */
export async function buildWorkflowContextForAi(deps: IWorkflowContextDeps, args: { readonly workspaceFolder: URI; readonly ticketFolder: URI; readonly ticketId: string; readonly ticketType: string }): Promise<Record<string, unknown>> {
	const { fileService } = deps;
	const me = await readTicketInfo(fileService, args.ticketFolder);
	const { files, secretFiles, more, childTickets } = await folderFiles(fileService, args.ticketFolder);
	const wsPath = args.workspaceFolder.path.replace(/\/+$/, '');
	const myPath = args.ticketFolder.path.replace(/\/+$/, '');
	const parentFolder = args.ticketFolder.with({ path: myPath.replace(/\/[^/]+$/, '') || '/' });
	const parent = myPath === wsPath ? undefined : await readTicketInfo(fileService, parentFolder);
	const siblings: URI[] = [];
	if (parent) {
		for (const c of await childrenOf(fileService, parentFolder)) {
			if (c.isDirectory && !SKIP_DIR.has(c.name) && c.resource.path.replace(/\/+$/, '') !== myPath && await isTicketFolder(fileService, c.resource)) {
				siblings.push(c.resource);
			}
		}
	}
	let credentials: Record<string, unknown>[] = [];
	let credentialNote: string | undefined;
	if (deps.listCredentialNames) {
		try {
			credentials = (await deps.listCredentialNames()).map(c => ({ title: c.title, items: c.items.map(i => ({ name: i.name, reference: i.reference })) }));
		} catch (err) {
			credentialNote = `Credential names could not be read: ${err instanceof Error ? err.message : String(err)}`;
		}
	}
	return {
		ticket: {
			ticket_id: args.ticketId,
			type: args.ticketType,
			...(me?.title ? { title: me.title } : {}),
			ticket_path: myPath.startsWith(wsPath) ? (myPath.slice(wsPath.length) || '/') : myPath,
			folder: args.ticketFolder.fsPath
		},
		files,
		...(more > 0 ? { files_not_listed: more } : {}),
		...(secretFiles.length ? { secret_files_not_read: secretFiles, secret_files_note: 'These files usually hold secrets: only their names are listed; their contents are never read.' } : {}),
		parent: parent ? { ticket_id: parent.id, type: parent.type, ...(parent.title ? { title: parent.title } : {}) } : null,
		siblings: await ticketList(fileService, siblings),
		children: await ticketList(fileService, childTickets),
		sub_workflows: await subWorkflowsIn(fileService, args.ticketFolder),
		card_types: workflowCardCatalogForAi(),
		credentials,
		...(credentialNote ? { credentials_note: credentialNote } : {}),
		credentials_usage: 'Only names: put the reference, e.g. {{credential:Title/item}}, into a secret setting. Values are never available to AI tools.',
		rules: workflowRulesForAi()
	};
}
