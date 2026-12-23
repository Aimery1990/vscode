/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { aiAgentStoredSettingName } from '../../../aiAgent/common/aiAgentCardSettings.js';
import { cardAiAgentConfig, parseAiAgentTicketValue, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { isLikelySecretPath, looksBinary } from '../../../aiAgent/common/codingTools.js';
import { CopyRead, TicketCopySource } from '../../../aiAgent/common/copyValue.js';
import { isFreestyleTicketType } from '../../../customModules/common/freestyleTicket.js';
import { isPlainAttachmentName } from '../../common/ticketAttachmentOpen.js';
import { TicketDataEngine } from './ticketDataEngine.js';

/*
 * CI-208 (ANYAG-0892): reads the ticket sources of a {"copy": ...} value (a ticket field, a card's setting, a ticket
 * attachment). Only reading; the host checks first that the caller may read that ticket (its own rules).
 */

const ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
const STANDARD_FIELDS = ['title', 'status', 'description', 'priority', 'labels'];

function errText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function asText(v: unknown): string | undefined {
	if (v === undefined || v === null) {
		return undefined;
	}
	return typeof v === 'string' ? v : JSON.stringify(v, undefined, 2);
}

export class TicketCopySourceReader {

	constructor(
		private readonly engine: TicketDataEngine,
		private readonly fileService: IFileService
	) { }

	async read(s: TicketCopySource): Promise<CopyRead> {
		try {
			switch (s.kind) {
				case 'ticket_field': return await this.field(s.workspace_id, s.ticket_id, s.field);
				case 'card_setting': return await this.cardSetting(s.workspace_id, s.ticket_id, s.card, s.setting);
				case 'attachment': return await this.attachment(s.workspace_id, s.ticket_id, s.name);
			}
		} catch (err) {
			return { error: errText(err) };
		}
	}

	/** A field: "/Description", "Description" or a card's title ("/Custom/<title>"). */
	private async field(ws: string | undefined, ticket: string, field: string): Promise<CopyRead> {
		const f = field.trim();
		const tries = f.startsWith('/') ? [f] : STANDARD_FIELDS.includes(f.toLowerCase()) ? [`/${f[0].toUpperCase()}${f.slice(1).toLowerCase()}`, `/Custom/${f}`] : [`/Custom/${f}`, `/${f}`];
		let first: string | undefined;
		for (const path of tries) {
			try {
				// the same read as anyagent_get_ticket_data (secrets typed as plain text come back as ••••)
				const r = await this.engine.getTicketDataForTool(ws ?? '', ticket, path);
				const text = asText(r.value);
				return text === undefined ? { error: `the field ${path} of ticket ${ticket} is empty` } : { text };
			} catch (err) {
				first ??= errText(err);
			}
		}
		return { error: first ?? `ticket ${ticket} has no field "${field}"` };
	}

	/** A card's setting: an AI Agent card's goal / rules ... as its settings panel shows them; other cards: the setting by name. */
	private async cardSetting(ws: string | undefined, ticket: string, card: string, setting: string): Promise<CopyRead> {
		const t = await this.engine.readTicketCards(ws, ticket);
		const want = card.trim().toLowerCase();
		const field = t.fields.find(f => (f.label || '').trim().toLowerCase() === want) ?? t.fields.find(f => (f.id || '').toLowerCase() === want);
		if (!field) {
			return { error: `ticket ${t.ticketId} has no card "${card}". Its cards: ${t.fields.map(f => `"${f.label}" (${f.id})`).join(', ') || '(none)'}` };
		}
		const raw = field as unknown as Record<string, unknown>;
		let settings: Record<string, unknown>;
		if (field.type === 'ai_agent') {
			let value: Record<string, unknown> = {};
			try { value = parseAiAgentTicketValue(await this.engine.getTicketData(t.workspaceId, t.ticketId, `/Custom/${field.label}`)) ?? {}; } catch { value = {}; }
			const shown: object = cardAiAgentConfig(pickAiAgentConfig(raw), pickAiAgentConfig(value), isFreestyleTicketType(t.ticketType));
			settings = { ...shown };
		} else {
			settings = { ...(raw.config && typeof raw.config === 'object' ? raw.config as Record<string, unknown> : {}), ...raw };
		}
		const key = field.type === 'ai_agent' ? aiAgentStoredSettingName(setting) : setting.trim();
		const found = Object.keys(settings).find(k => k === key) ?? Object.keys(settings).find(k => k.toLowerCase() === key.toLowerCase());
		const text = found ? asText(settings[found]) : undefined;
		if (text === undefined || text === '') {
			const names = Object.keys(settings).filter(k => typeof settings[k] === 'string' && (settings[k] as string).length > 0 && k !== 'id' && k !== 'type');
			return { error: `the card "${field.label}" has ${found ? `an empty setting "${setting}"` : `no setting "${setting}"`}. Its text settings: ${names.join(', ') || '(none)'}${field.type === 'ai_agent' ? ' (plain names: goal, rules)' : ''}` };
		}
		return { text };
	}

	/** A text file in the ticket's attachments/ folder. */
	private async attachment(ws: string | undefined, ticket: string, name: string): Promise<CopyRead> {
		const t = await this.engine.readTicketCards(ws, ticket);
		const n = name.trim();
		if (!isPlainAttachmentName(n)) {
			return { error: `"${name}" is not a plain file name (no folders)` };
		}
		if (isLikelySecretPath(n)) {
			return { error: `"${n}" looks like a file with secrets (keys, passwords); it is never copied` };
		}
		const folder = URI.joinPath(t.folderUri, 'attachments');
		const uri = URI.joinPath(folder, n);
		if (!(await this.fileService.exists(uri))) {
			let names: string[] = [];
			try { names = ((await this.fileService.resolve(folder)).children ?? []).filter(c => !c.isDirectory).map(c => c.name); } catch { names = []; }
			return { error: `ticket ${t.ticketId} has no attachment "${n}". Its attachments: ${names.join(', ') || '(none)'}` };
		}
		const stat = await this.fileService.stat(uri);
		if (stat.size > ATTACHMENT_MAX_BYTES) {
			return { error: `the attachment "${n}" is too large to copy as text (${stat.size} bytes; at most ${ATTACHMENT_MAX_BYTES})` };
		}
		const bytes = (await this.fileService.readFile(uri)).value.buffer;
		if (looksBinary(bytes)) {
			return { error: `the attachment "${n}" is not a text file (only text can be copied)` };
		}
		return { text: new TextDecoder().decode(bytes) };
	}
}
