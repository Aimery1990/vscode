/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-211 (ANYAG-1057): the runs of an AI Agent card in AnyAgent Web: the same list as on the computer, and the record of
 * one of them to read. The ticket and the card are looked up like for the other calls; a run is named only by its ID in
 * the list made now, never by a file. Nothing of a protected location leaves this computer.
 */

import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { aiAgentLiveRuns } from '../../aiAgent/browser/aiAgentLiveRuns.js';
import { readInterruptedRun } from '../../aiAgent/browser/aiAgentProgressSaver.js';
import { AiAgentRunHistory } from '../../aiAgent/browser/aiAgentRunHistory.js';
import { runLogFolderOfWorkflow } from '../../aiAgent/browser/aiAgentRunLogWriter.js';
import { aiAgentRunOfNode } from '../../aiAgent/common/aiAgentOutput.js';
import { runLogBase } from '../../aiAgent/common/aiAgentRunLog.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { findWebCard } from '../common/anyagentWebCardRun.js';
import { IWebAgentCardRef, IWebRunLogPart, IWebRunLogRequest, webRunLogPart, withoutQuizSteps } from '../common/anyagentWebRunLog.js';
import { AnyAgentWebActions } from './anyagentWebActions.js';

/** Copies of opened records kept for their next parts (the oldest go). */
const COPIES_KEPT = 4;

export class AnyAgentWebRunLogs {
	/** by ID: whose record it is, and its text as it was when it was opened */
	private readonly copies = new Map<string, { readonly of: string; readonly text: string; readonly running: boolean }>();

	constructor(
		private readonly actions: AnyAgentWebActions,
		@IFileService private readonly fileService: IFileService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) { }

	private async nodeCards(workspaceId: string, ticketId: string, nodeId: string) {
		const w = await this.actions.loadWorkflow(workspaceId, ticketId);
		const cards = (w.data.nodes.find(n => n.id === nodeId)?.pipeline ?? []).flatMap((step, index) => {
			const c = step.component as Record<string, unknown> | undefined;
			// (the ID getWorkflowNode gives the card)
			return String(c?.type ?? '').toLowerCase() === 'ai_agent' ? [{ id: String(step.id ?? c!.id ?? `step-${index}`), component: c! }] : [];
		});
		return { w, cards };
	}

	private nodeHistory(folder: Awaited<ReturnType<AnyAgentWebActions['loadWorkflow']>>['folder'], nodeId: string, component: Record<string, unknown>): AiAgentRunHistory {
		const key = String(component.id || component.label || '');
		const saved = { record: aiAgentRunOfNode(component)?.record };
		return this.instantiationService.createInstance(AiAgentRunHistory, { folder: runLogFolderOfWorkflow(folder), base: runLogBase(key, nodeId), card: String(component.label || key), saved: () => saved });
	}

	private async historyOf(of: IWebAgentCardRef): Promise<AiAgentRunHistory> {
		if (of.nodeId) {
			const { w, cards } = await this.nodeCards(of.workspaceId, of.ticketId, of.nodeId);
			const card = cards.find(c => c.id === of.cardId);
			if (!card) {
				throw new Error(`This node of the workflow ${w.ticketId} has no AI Agent card '${of.cardId}'. Refresh the page: the canvas may have changed.`);
			}
			return this.nodeHistory(w.folder, of.nodeId, card.component);
		}
		const t = await this.actions.find(of.workspaceId, of.ticketId);
		const card = findWebCard(await this.actions.cardsOf(t), of.cardId);
		if (!card || (card.type || '').toLowerCase() !== 'ai_agent') {
			throw new Error(`Ticket ${t.ticketId} has no AI Agent card '${of.cardId}'.`);
		}
		const id = card.id || card.label || '';
		const key = aiAgentLiveRuns.cardKey(t.folder.fsPath, id);
		const live = aiAgentLiveRuns.get(key);
		const record = live?.result ?? await this.actions.storedAgentRecord(t, card).catch(() => undefined);
		const interrupted = live ? undefined : await readInterruptedRun(this.fileService, key, t.folder, id, record?.lastExecuted);
		return this.instantiationService.createInstance(AiAgentRunHistory, { folder: t.folder, base: runLogBase(id), card: card.label || id, ticket: t.ticketId, saved: () => ({ record, interrupted }) });
	}

	/** agent.runs: newest first; a run with several rounds has them (newest first too). */
	async list(of: IWebAgentCardRef): Promise<unknown> {
		return { runs: (await (await this.historyOf(of)).list()).runs };
	}

	/** agent.runLog: a part of the record of a run (the first one begins where the round `runId` begins). */
	async read(of: IWebAgentCardRef, r: IWebRunLogRequest): Promise<IWebRunLogPart & { readonly copy: string; readonly running: boolean }> {
		const owner = JSON.stringify([of.workspaceId, of.ticketId, of.nodeId, of.cardId, r.runId]);
		if (r.copy) {
			const had = this.copies.get(r.copy);
			if (had?.of !== owner) {
				throw new Error('This record was opened a while ago. Close it and open it again.');
			}
			return { ...webRunLogPart(had.text, r), copy: r.copy, running: had.running };
		}
		const history = await this.historyOf(of);
		const { text, line, running } = await history.text(r.runId);
		const lines = text.split('\n');
		const safe = async (part: string) => withoutQuizSteps(maskSecretsInTextForWeb(await history.safe(part)));
		const before = line > 1 ? `${await safe(lines.slice(0, line - 1).join('\n'))}\n` : '';
		const whole = before + await safe(lines.slice(line - 1).join('\n'));
		const copy = generateUuid();
		this.copies.set(copy, { of: owner, text: whole, running });
		if (this.copies.size > COPIES_KEPT) {
			this.copies.delete(this.copies.keys().next().value!);
		}
		return { ...webRunLogPart(whole, { from: before.length }), copy, running };
	}

	/** The AI Agent cards of a getWorkflowNode answer say whether they have runs. */
	async markNode(workspaceId: string, ticketId: string, nodeId: string, node: unknown): Promise<unknown> {
		const shown = (node as { cards?: Record<string, unknown>[] }).cards ?? [];
		if (shown.some(c => String(c.type ?? '').toLowerCase() === 'ai_agent')) {
			const { w, cards } = await this.nodeCards(workspaceId, ticketId, nodeId);
			for (const c of cards) {
				const card = shown.find(x => x.id === c.id);
				if (card) {
					card.has_runs = await this.nodeHistory(w.folder, nodeId, c.component).any();
				}
			}
		}
		return node;
	}
}
