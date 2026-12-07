/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IAgentCredentialService, IAgentsManagerService, getGlobalDefaultModel, isNonChatModelId } from '../../agentsManager/common/agentsManager.js';
import { AgentProfileField, AgentProfileValidationError, applyAgentProfileUpdate, applyAgentRegistryEdit, IAgentModelChoice, IAgentProfileUpdateResult, IAgentRegistryEdit, isEmptyAgentRegistryEdit } from '../common/agentProfile.js';
import { TicketChangeActorInput } from '../common/ticketChangeLog.js';
import { readTopLevelMetadata } from '../common/workspaceLifecycle.js';
import { writeTicketFiles } from './ticketChangeRecorder.js';
import { readTicketFileResolvedIfExists } from './ticketFieldFiles.js';

/*
 * UI-100: writing an agent's profile fields (AI Model, Agent Role, System Prompt), shared by the AI tool
 * (anyagent_update_ticket) and the hand editors of the agent's page. See common/agentProfile.ts for the file format.
 */

/**
 * The models an agent can use: the Default Model, then the chat models of every enabled credential (its cached model
 * list). Empty when no credential is configured (a model id can still be typed).
 */
export async function agentModelChoices(credentials: IAgentCredentialService | undefined): Promise<IAgentModelChoice[]> {
	const out: IAgentModelChoice[] = [];
	const seen = new Set<string>();
	const add = (c: IAgentModelChoice) => {
		const key = `${c.providerId}\u0000${c.modelId}`.toLowerCase();
		if (c.modelId && !seen.has(key)) {
			seen.add(key);
			out.push(c);
		}
	};
	const def = credentials?.getDefaultModel?.() ?? getGlobalDefaultModel();
	if (def) {
		add({ modelId: def.modelId, providerId: def.providerId, credentialId: def.credentialId, source: `Default Model (${def.providerId})` });
	}
	let creds: Awaited<ReturnType<IAgentCredentialService['getCredentials']>> = [];
	try {
		creds = credentials ? await credentials.getCredentials() : [];
	} catch {
		creds = [];
	}
	for (const cred of creds) {
		if (cred.isEnabled === false) {
			continue;
		}
		for (const m of cred.cachedModels ?? []) {
			if (!isNonChatModelId(m)) {
				add({ modelId: m, providerId: cred.providerId, credentialId: cred.id, source: `${cred.name} (${cred.providerId})` });
			}
		}
	}
	return out;
}

/** Whether the ticket.md content is an agent's (Ticket Type: agent). */
export function isAgentTicketContent(ticketMd: string): boolean {
	return (readTopLevelMetadata(ticketMd, 'Ticket Type') || readTopLevelMetadata(ticketMd, 'Type') || '').trim().toLowerCase() === 'agent';
}

/** Applies the registry part of an update to the registered agent of `folder` (if any): a run uses the same values. */
export async function syncAgentRegistry(agents: IAgentsManagerService | undefined, folder: URI, registry: IAgentProfileUpdateResult['registry']): Promise<void> {
	if (!agents?.updateAgentProfile) {
		return;
	}
	try {
		await agents.updateAgentProfile(folder.fsPath, registry);
	} catch (err) {
		console.warn('[agentProfile] Failed to update the agent registry:', err);
	}
}

export interface IWriteAgentProfileFieldOptions {
	readonly fileService: IFileService;
	readonly agents: IAgentsManagerService | undefined;
	readonly credentials: IAgentCredentialService | undefined;
	/** The agent's folder (the one holding `.agents/`). */
	readonly folder: URI;
	readonly ticketMdUri: URI;
	readonly instructionMdUri: URI;
	readonly field: AgentProfileField;
	readonly value: unknown;
	readonly actor: TicketChangeActorInput;
}

/**
 * Writes one profile field of an agent (validated; recorded in the history as `actor`) and updates the registered
 * agent. Throws {@link AgentProfileValidationError} for an invalid value or a ticket that is not an agent.
 */
export async function writeAgentProfileField(o: IWriteAgentProfileFieldOptions): Promise<IAgentProfileUpdateResult> {
	const ticketMd = await readTicketFileResolvedIfExists(o.fileService, o.ticketMdUri);
	if (ticketMd === undefined || !isAgentTicketContent(ticketMd)) {
		throw new AgentProfileValidationError(`${o.field} belongs to an agent: this ticket is not an agent.`);
	}
	const instructionMd = (await readTicketFileResolvedIfExists(o.fileService, o.instructionMdUri)) ?? '';
	const result = applyAgentProfileUpdate({ ticketMd, instructionMd, field: o.field, value: o.value, choices: await agentModelChoices(o.credentials), isNonChatModelId });
	const writes = [
		...(result.ticketMd !== ticketMd ? [{ uri: o.ticketMdUri, content: result.ticketMd }] : []),
		...(result.instructionMd !== instructionMd ? [{ uri: o.instructionMdUri, content: result.instructionMd }] : []),
	];
	if (writes.length > 0) {
		await writeTicketFiles(o.fileService, writes, o.actor);
	}
	await syncAgentRegistry(o.agents, o.folder, result.registry);
	return result;
}

/**
 * UI-101: writes an edit of the registered agent (the Agents view's edit dialog) into the agent's files with the line
 * setters, so only the edited fields change (it used to regenerate ticket.md / instruction.md / README.md, which lost
 * AI Model, AI Provider, Agent Role, relations, Status, custom values, ...). Returns false when the folder has no
 * `.agents/ticket.md` (nothing written).
 */
export async function writeAgentRegistryEdit(fileService: IFileService, folder: URI, edit: IAgentRegistryEdit, actor: TicketChangeActorInput): Promise<boolean> {
	const dir = URI.joinPath(folder, '.agents');
	const ticketMdUri = URI.joinPath(dir, 'ticket.md');
	const ticketMd = await readTicketFileResolvedIfExists(fileService, ticketMdUri);
	if (ticketMd === undefined) {
		return false;
	}
	if (isEmptyAgentRegistryEdit(edit)) {
		return true;
	}
	const instructionMdUri = URI.joinPath(dir, 'instruction.md');
	const readmeMdUri = URI.joinPath(dir, 'README.md');
	const instructionMd = (await readTicketFileResolvedIfExists(fileService, instructionMdUri)) ?? '';
	const readmeMd = (await readTicketFileResolvedIfExists(fileService, readmeMdUri)) ?? '';
	const next = applyAgentRegistryEdit({ ticketMd, instructionMd, readmeMd }, edit);
	const writes = [
		...(next.ticketMd !== ticketMd ? [{ uri: ticketMdUri, content: next.ticketMd }] : []),
		...(next.instructionMd !== instructionMd ? [{ uri: instructionMdUri, content: next.instructionMd }] : []),
		...(next.readmeMd !== readmeMd ? [{ uri: readmeMdUri, content: next.readmeMd }] : []),
	];
	if (writes.length > 0) {
		await writeTicketFiles(fileService, writes, actor);
	}
	return true;
}
