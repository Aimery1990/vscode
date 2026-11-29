/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import {
	describeTemplateStep, ITemplateSnapshot, ITemplateUpdateStep, normalizeTemplateFields, planTemplateBatch, TemplateStepDecision
} from '../../customModules/common/templateSnapshot.js';
import { applyTemplateDecisionsToTicket } from './ticketTemplateUpdate.js';

/*
 * CI-83: "Update to latest template", component by component. Every changed component (new, modified / renamed,
 * deleted) is one step: the person chooses Apply / Skip (a deleted one: "Hide (keep data archived)" / "Keep as Legacy"
 * / Skip) or "Cancel update". Nothing is written until the final confirmation. The same steps serve one ticket (ticket
 * page) and a batch (template designer): with tickets on different snapshot versions the steps are the union of their
 * changes, and tickets that can't take a decision cleanly are left unchanged and listed at the final confirmation.
 *
 * Skipped components keep the ticket's current version; the ticket stays marked "Template updated" until they are
 * applied (its snapshot then still differs from the template).
 */

export interface ITemplateUpdateTarget {
	readonly folder: URI;
	readonly ticketId: string;
	readonly snapshot: ITemplateSnapshot;
}

export interface ITemplateUpdateFlowDeps {
	readonly fileService: IFileService;
	readonly dialogService: IDialogService;
	readonly notificationService: INotificationService;
}

export interface ITemplateUpdateFlowOptions {
	/** Highlights the step's cards in the preview (undefined: no step). */
	readonly highlight?: (stepKey: string | undefined) => void;
}

export interface ITemplateUpdateFlowResult {
	readonly cancelled: boolean;
	readonly updated: ITemplateUpdateTarget[];
	readonly excluded: ITemplateUpdateTarget[];
	readonly failed: { target: ITemplateUpdateTarget; error: string }[];
}

type StepAnswer = TemplateStepDecision | 'cancel';

function stepDetail(step: ITemplateUpdateStep): string {
	switch (step.kind) {
		case 'added': return 'Apply adds this component to the ticket. Skip leaves it out for now.';
		case 'modified': return `Apply takes the new version${step.renamedFrom ? ` (its value moves from "${step.renamedFrom}" to "${step.label}")` : ''}: settings this ticket never changed take the template's value, settings it changed are kept. Skip keeps the current version.`;
		case 'deleted': return 'Hide (keep data archived): the card is no longer shown and its value is archived, not used in runs.\nKeep as Legacy: the card stays visible and read-only with a "Legacy" badge; its value is kept but not used in runs.\nSkip: keep the component as it is for now.';
	}
}

/** Runs the confirmation and, when confirmed, updates the compatible targets. */
export async function runTemplateUpdateFlow(deps: ITemplateUpdateFlowDeps, targets: readonly ITemplateUpdateTarget[], live: ICustomModule, options: ITemplateUpdateFlowOptions = {}): Promise<ITemplateUpdateFlowResult> {
	const name = live.name || live.id;
	const liveFields = normalizeTemplateFields(live);
	const plan = planTemplateBatch(targets.map(t => t.snapshot.fields), liveFields);
	const decisions = new Map<string, TemplateStepDecision>();
	const isBatch = targets.length > 1;
	try {
		for (let i = 0; i < plan.steps.length; i++) {
			const step = plan.steps[i];
			options.highlight?.(step.key);
			const appliesTo = plan.perTicket.filter(steps => steps.some(s => s.key === step.key)).length;
			const buttons = step.kind === 'deleted'
				? [{ label: 'Hide (keep data archived)', run: (): StepAnswer => 'hide' }, { label: 'Keep as Legacy', run: (): StepAnswer => 'legacy' }, { label: 'Skip', run: (): StepAnswer => 'skip' }]
				: [{ label: 'Apply', run: (): StepAnswer => 'apply' }, { label: 'Skip', run: (): StepAnswer => 'skip' }];
			const { result } = await deps.dialogService.prompt<StepAnswer>({
				type: 'info',
				message: `Step ${i + 1} of ${plan.steps.length}: ${describeTemplateStep(step)}`,
				detail: `${stepDetail(step)}${isBatch ? `\n\nApplies to ${appliesTo} of ${targets.length} selected tickets.` : ''}`,
				buttons,
				cancelButton: { label: 'Cancel update', run: (): StepAnswer => 'cancel' }
			});
			if (result === undefined || result === 'cancel') {
				return { cancelled: true, updated: [], excluded: [], failed: [] };
			}
			decisions.set(step.key, result);
		}
	} finally {
		options.highlight?.(undefined);
	}

	const excluded = plan.incompatible.map(i => targets[i]);
	const compatible = targets.filter((_, i) => !plan.incompatible.includes(i));
	const count = (d: TemplateStepDecision) => [...decisions.values()].filter(v => v === d).length;
	const summary = [
		`Apply: ${count('apply')}`, `Skip: ${count('skip')}`, `Hide (archived): ${count('hide')}`, `Keep as Legacy: ${count('legacy')}`
	].join(' · ');
	const notes: string[] = [summary];
	if (count('skip') > 0) {
		notes.push('Skipped components keep their current version: the ticket stays marked "Template updated" until they are applied.');
	}
	if (excluded.length > 0) {
		notes.push(`These ${excluded.length} tickets can't be updated together and were left unchanged: ${excluded.map(t => t.ticketId).join(', ')}. Update them one by one from their ticket page.`);
	}
	if (compatible.length === 0) {
		await deps.dialogService.prompt({ type: 'warning', message: 'No ticket can be updated with these decisions.', detail: notes.join('\n\n'), buttons: [{ label: 'OK', run: () => undefined }] });
		return { cancelled: false, updated: [], excluded, failed: [] };
	}
	const { result: confirmed } = await deps.dialogService.prompt<boolean>({
		type: 'info',
		message: isBatch || compatible.length !== 1
			? `Update ${compatible.length} ticket(s) to the latest template "${name}"?`
			: `Update ${compatible[0].ticketId} to the latest template "${name}"?`,
		detail: notes.join('\n\n'),
		buttons: [{ label: 'Update', run: () => true }],
		cancelButton: { label: 'Cancel', run: () => false }
	});
	if (!confirmed) {
		return { cancelled: true, updated: [], excluded: [], failed: [] };
	}
	const updated: ITemplateUpdateTarget[] = [];
	const failed: { target: ITemplateUpdateTarget; error: string }[] = [];
	for (const target of compatible) {
		const r = await applyTemplateDecisionsToTicket(deps.fileService, target.folder, live, decisions, 'User');
		if (r.ok) {
			updated.push(target);
		} else {
			failed.push({ target, error: r.error || 'unknown error' });
		}
	}
	const parts = [`Updated ${updated.length} ticket(s) to the latest template "${name}" (${summary}).`];
	if (excluded.length) {
		parts.push(`Left unchanged (can't be updated together): ${excluded.map(t => t.ticketId).join(', ')}.`);
	}
	if (failed.length) {
		parts.push(`Failed: ${failed.map(f => `${f.target.ticketId}: ${f.error}`).join('; ')}`);
		deps.notificationService.error(parts.join(' '));
	} else {
		deps.notificationService.info(parts.join(' '));
	}
	return { cancelled: false, updated, excluded, failed };
}
