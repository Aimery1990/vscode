/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICustomField, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import {
	describeTemplateStep, findTemplateLocations, ITemplateSnapshot, ITemplateUpdateStep, normalizeTemplateFields, planTemplateBatch, structuralFields,
	TemplateStepDecision, templateVersionOf, versionLabel
} from '../../customModules/common/templateSnapshot.js';
import {
	applyNewTicketsChoice, choicesDifferFromWorkspace, defaultNewTicketsChoice, INewTicketsChoiceResult, newTicketsQuestion, NewTicketsChoice, templateFromChoices,
	versionChangeDirection
} from '../../customModules/common/templateVersions.js';
import { ITicketVersionCompare, TicketRowChoice, ticketDecisions, ticketVersionCompare } from '../../customModules/common/ticketVersionCompare.js';
import { applyTemplateDecisionsToTicket, recordTicketTemplateVersion } from './ticketTemplateUpdate.js';

/*
 * CI-83 / CI-85: moving tickets to another template version, component by component. New components are added
 * automatically ("Apply All Safe Changes"); every changed or removed component is one step: "Replace with the vN
 * version" / "Keep current" (removed: "Hide (keep data archived)" / "Keep as Legacy" / Skip) or "Cancel update".
 * Nothing is written until the final confirmation. The same steps serve one ticket (ticket
 * page) and a batch (template designer): with tickets on different snapshot versions the steps are the union of their
 * changes, and tickets that can't take a decision cleanly are left unchanged and listed at the final confirmation.
 *
 * Kept / skipped components keep the ticket's current version; the snapshot records the target version.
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
	/** CI-84: the person's choice per step (empty when cancelled). */
	readonly decisions?: ReadonlyMap<string, TemplateStepDecision>;
	/** CI-84: the structure the updated tickets had (the first compatible ticket's snapshot). */
	readonly baseFields?: ICustomField[];
	readonly updated: ITemplateUpdateTarget[];
	readonly excluded: ITemplateUpdateTarget[];
	readonly failed: { target: ITemplateUpdateTarget; error: string }[];
}

type StepAnswer = TemplateStepDecision | 'cancel';

function stepDetail(step: ITemplateUpdateStep, to: string): string {
	switch (step.kind) {
		case 'added': return 'Added automatically.';
		case 'modified': return `Replace with the ${to} version${step.renamedFrom ? ` (its value moves from "${step.renamedFrom}" to "${step.label}")` : ''}: settings this ticket never changed take the template's value, settings it changed are kept.\nKeep current: this ticket keeps its version of the component.`;
		case 'deleted': return `${to} has no "${step.label}".\nHide (keep data archived): the card is no longer shown and its value is archived, not used in runs (it comes back if the ticket moves to a version that has the component again).\nKeep as Legacy: the card stays visible and read-only with a "Legacy" badge; its value is kept but not used in runs.\nSkip: keep the component as it is for now.`;
	}
}

/**
 * CI-85: moves the tickets to `live` (any version: newer = upgrade, older = downgrade; the tickets' snapshots are the
 * "from" side). Components only in the target are added without a question ("Apply All Safe Changes"), with their
 * archived value restored when the ticket has one; for a changed component: "Replace with the vN version" / "Keep
 * current"; for a component the target doesn't have: Hide (archive) / Keep as Legacy / Skip. Nothing is written
 * until the final confirmation; the snapshots record the target version.
 */
export async function runTemplateUpdateFlow(deps: ITemplateUpdateFlowDeps, targets: readonly ITemplateUpdateTarget[], live: ICustomModule, options: ITemplateUpdateFlowOptions = {}): Promise<ITemplateUpdateFlowResult> {
	const name = live.name || live.id;
	const targetVersion = templateVersionOf(live);
	const to = versionLabel(targetVersion);
	const liveFields = normalizeTemplateFields(live);
	const plan = planTemplateBatch(targets.map(t => t.snapshot.fields), liveFields);
	const decisions = new Map<string, TemplateStepDecision>();
	const isBatch = targets.length > 1;
	const who = isBatch ? `${targets.length} tickets` : targets[0]?.ticketId ?? 'the ticket';
	const from = targets[0]?.snapshot.templateVersion;
	const direction = versionChangeDirection(isBatch ? undefined : from, targetVersion);
	const verb = direction === 'upgrade' ? 'Upgrade' : direction === 'downgrade' ? 'Downgrade' : 'Change';
	const safe = plan.steps.filter(s => s.kind === 'added');
	const questions = plan.steps.filter(s => s.kind !== 'added');
	for (const s of safe) {
		decisions.set(s.key, 'apply');
	}
	try {
		if (safe.length) {
			options.highlight?.(safe[0].key);
			const { result: go } = await deps.dialogService.prompt<boolean>({
				type: 'info',
				message: `${verb} ${who}${!isBatch && from !== undefined ? ` from ${versionLabel(from)}` : ''} to "${name}" ${to}`,
				// UI-94: the components are a list, one per line
				detail: [
					`${safe.length} new component${safe.length === 1 ? '' : 's'} will be added automatically:`,
					...safe.map(s => `- "${s.label}"`),
					'An archived value is restored when the ticket has one.',
					...(questions.length ? [`${questions.length} change${questions.length === 1 ? '' : 's'} need${questions.length === 1 ? 's' : ''} your choice next.`] : [])
				].join('\n'),
				buttons: [{ label: 'Apply All Safe Changes', run: () => true }],
				cancelButton: { label: 'Cancel', run: () => false }
			});
			if (!go) {
				return { cancelled: true, updated: [], excluded: [], failed: [] };
			}
		}
		for (let i = 0; i < questions.length; i++) {
			const step = questions[i];
			options.highlight?.(step.key);
			const appliesTo = plan.perTicket.filter(steps => steps.some(s => s.key === step.key)).length;
			const buttons = step.kind === 'deleted'
				? [{ label: 'Hide (keep data archived)', run: (): StepAnswer => 'hide' }, { label: 'Keep as Legacy', run: (): StepAnswer => 'legacy' }, { label: 'Skip', run: (): StepAnswer => 'skip' }]
				: [{ label: `Replace with the ${to} version`, run: (): StepAnswer => 'apply' }, { label: 'Keep current', run: (): StepAnswer => 'skip' }];
			const { result } = await deps.dialogService.prompt<StepAnswer>({
				type: 'info',
				message: `Step ${i + 1} of ${questions.length}: ${describeTemplateStep(step)}`,
				detail: `${stepDetail(step, to)}${isBatch ? `\n\nApplies to ${appliesTo} of ${targets.length} selected tickets.` : ''}`,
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
	const count = (kind: string | undefined, d: TemplateStepDecision) => plan.steps.filter(s => (!kind || s.kind === kind) && decisions.get(s.key) === d).length;
	const summaryItems = [
		`Added: ${safe.length}`, `Replaced: ${count('modified', 'apply')}`, `Kept current: ${count('modified', 'skip')}`,
		`Hide (archived): ${count('deleted', 'hide')}`, `Keep as Legacy: ${count('deleted', 'legacy')}`, `Skip: ${count('deleted', 'skip')}`
	];
	// the notification is one line; the dialog shows one count per line (UI-94)
	const summary = summaryItems.join(' · ');
	const notes: string[] = [summaryItems.join('\n')];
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
			? `Update ${compatible.length} ticket(s) to template "${name}" ${to}?`
			: `Update ${compatible[0].ticketId} to template "${name}" ${to}?`,
		detail: notes.join('\n\n'),
		buttons: [{ label: 'Update', run: () => true }],
		cancelButton: { label: 'Cancel', run: () => false }
	});
	if (!confirmed) {
		return { cancelled: true, updated: [], excluded: [], failed: [] };
	}
	const updated: ITemplateUpdateTarget[] = [];
	const failed: { target: ITemplateUpdateTarget; error: string }[] = [];
	const restored = new Set<string>();
	for (const target of compatible) {
		const r = await applyTemplateDecisionsToTicket(deps.fileService, target.folder, live, decisions, 'User', new Date(), { restoreArchived: true, targetVersion });
		if (r.ok) {
			updated.push(target);
			r.restored?.forEach(l => restored.add(l));
		} else {
			failed.push({ target, error: r.error || 'unknown error' });
		}
	}
	const parts = [`Updated ${updated.length} ticket(s) to template "${name}" ${to} (${summary}).`];
	if (restored.size) {
		parts.push(`Restored archived value: ${[...restored].map(l => `"${l}"`).join(', ')}.`);
	}
	if (excluded.length) {
		parts.push(`Left unchanged (can't be updated together): ${excluded.map(t => t.ticketId).join(', ')}.`);
	}
	if (failed.length) {
		parts.push(`Failed: ${failed.map(f => `${f.target.ticketId}: ${f.error}`).join('; ')}`);
		deps.notificationService.error(parts.join(' '));
	} else {
		deps.notificationService.info(parts.join(' '));
	}
	return { cancelled: false, updated, excluded, failed, decisions, baseFields: structuralFields(compatible[0].snapshot.fields) };
}

// ---------------------------------------------------------------------------------------------------------------------
// UI-66: one ticket's "Change Template Version" as the aligned comparison (the ticket page)
// ---------------------------------------------------------------------------------------------------------------------

export interface ITicketVersionPanelInput {
	readonly ticketId: string;
	/** The target template's name. */
	readonly name: string;
	readonly fromVersion: number | undefined;
	readonly toVersion: number;
	readonly direction: 'upgrade' | 'downgrade' | 'change';
	readonly compare: ITicketVersionCompare;
}

export type TicketVersionPanelResult =
	/** "Upgrade to vN" (etc.): the choice per line (by row key). */
	| { readonly kind: 'update'; readonly choices: ReadonlyMap<string, TicketRowChoice> }
	/** "OK" of "This ticket already matches vN". */
	| { readonly kind: 'ok' }
	| { readonly kind: 'cancel' };

export type TicketVersionPanel = (input: ITicketVersionPanelInput) => Promise<TicketVersionPanelResult>;

export interface ITicketVersionChangeResult extends ITemplateUpdateFlowResult {
	/** The ticket already had the target's components: only its version was recorded (no update, no question). */
	readonly matched?: boolean;
}

/**
 * UI-66: moves one ticket to `target` (any version: upgrade or downgrade) through the aligned comparison panel. `base`:
 * the template of the ticket's current version (its statuses and settings for the left column; the workspace's
 * template when unknown). When the components already match, the panel only says so ("OK") and the ticket is recorded
 * as on the target version, so no hint or prompt remains. Otherwise the choices on the lines are the update's
 * decisions (new components are added, archived values restored), applied on "Upgrade / Downgrade / Change to vN".
 */
export async function runTicketVersionChange(deps: ITemplateUpdateFlowDeps, ticket: ITemplateUpdateTarget, target: ICustomModule, base: ICustomModule | undefined, panel: TicketVersionPanel): Promise<ITicketVersionChangeResult> {
	const toVersion = templateVersionOf(target);
	const fromVersion = ticket.snapshot.templateVersion;
	const compare = ticketVersionCompare(ticket.snapshot, base, target);
	const answer = await panel({
		ticketId: ticket.ticketId, name: target.name || target.id, fromVersion, toVersion,
		direction: versionChangeDirection(fromVersion, toVersion), compare
	});
	if (compare.matches) {
		if (answer.kind === 'cancel') {
			return { cancelled: true, updated: [], excluded: [], failed: [] };
		}
		try {
			await recordTicketTemplateVersion(deps.fileService, ticket.folder, target);
		} catch (err) {
			const error = err instanceof Error ? err.message : String(err);
			deps.notificationService.error(`Could not record ${ticket.ticketId} as on ${versionLabel(toVersion)}: ${error}`);
			return { cancelled: false, updated: [], excluded: [], failed: [{ target: ticket, error }], matched: true };
		}
		return { cancelled: false, updated: [ticket], excluded: [], failed: [], matched: true };
	}
	if (answer.kind !== 'update') {
		return { cancelled: true, updated: [], excluded: [], failed: [] };
	}
	const decisions = ticketDecisions(compare.rows, answer.choices);
	const r = await applyTemplateDecisionsToTicket(deps.fileService, ticket.folder, target, decisions, 'User', new Date(), { restoreArchived: true, targetVersion: toVersion });
	const name = target.name || target.id;
	if (!r.ok) {
		deps.notificationService.error(`Could not change ${ticket.ticketId} to template "${name}" ${versionLabel(toVersion)}: ${r.error || 'unknown error'}`);
		return { cancelled: false, updated: [], excluded: [], failed: [{ target: ticket, error: r.error || 'unknown error' }] };
	}
	const res = r.result;
	const summary = res ? [
		`Added: ${res.applied.filter(s => s.kind === 'added').length}`, `Replaced: ${res.applied.filter(s => s.kind === 'modified').length}`,
		`Kept current: ${res.skipped.filter(s => s.kind === 'modified').length}`, `Hide (archived): ${res.hidden.length}`,
		`Keep as Legacy: ${res.legacy.length}`, `Skip: ${res.skipped.filter(s => s.kind === 'deleted').length}`
	].join(' · ') : '';
	deps.notificationService.info([
		`Changed ${ticket.ticketId} to template "${name}" ${versionLabel(toVersion)}${summary ? ` (${summary})` : ''}.`,
		...(r.restored?.length ? [`Restored archived value: ${r.restored.map(l => `"${l}"`).join(', ')}.`] : [])
	].join(' '));
	return { cancelled: false, updated: [ticket], excluded: [], failed: [], decisions, baseFields: structuralFields(ticket.snapshot.fields) };
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-84: "Use these choices for new <Type> tickets from now on?"
// ---------------------------------------------------------------------------------------------------------------------

export interface INewTicketsChoiceDeps {
	readonly fileService: IFileService;
	readonly dialogService: IDialogService;
	readonly notificationService: INotificationService;
	readonly globalTemplateDir: URI;
	/** The workspace the person works in ("This workspace"). */
	readonly currentRoot: URI | undefined;
	/** Every workspace the app knows ("All workspaces": the ones with a copy of the template). */
	readonly allRoots: readonly URI[];
}

export interface INewTicketsChoiceOutcome extends INewTicketsChoiceResult {
	/** undefined: not asked (the choices give the template this workspace already uses). */
	readonly choice: NewTicketsChoice | undefined;
}

/**
 * Asks, in plain words, whether new tickets of this type use the choices just made: "This workspace" / "All
 * workspaces" / "Not now". The pre-selected answer comes first (Not now when the workspace already uses this version or
 * a newer one). Not asked when the choices give the template the workspace already uses.
 */
export async function askNewTicketsChoice(deps: INewTicketsChoiceDeps, target: ICustomModule, baseFields: readonly ICustomField[], decisions: ReadonlyMap<string, TemplateStepDecision>): Promise<INewTicketsChoiceOutcome> {
	const result = templateFromChoices(target, baseFields, decisions);
	const locations = deps.currentRoot ? await findTemplateLocations(deps.fileService, deps.globalTemplateDir, deps.currentRoot, target.id) : {};
	const current = (locations.workspaceCopy ?? locations.global)?.module;
	if (!choicesDifferFromWorkspace(result, current)) {
		return { choice: undefined, written: [], kept: [] };
	}
	const typeName = target.name || target.id;
	const copyVersion = locations.workspaceCopy ? templateVersionOf(locations.workspaceCopy.module) : undefined;
	const preselected = defaultNewTicketsChoice(templateVersionOf(result), copyVersion);
	const options: { label: string; run: () => NewTicketsChoice }[] = [
		{ label: 'This workspace', run: () => 'thisWorkspace' },
		{ label: 'All workspaces', run: () => 'allWorkspaces' }
	];
	const detail = [
		`New ${typeName} tickets in this workspace use ${current ? versionLabel(templateVersionOf(current)) : 'the global template'} now.`,
		'This workspace: new tickets here use the template with your choices.',
		'All workspaces: the same for every workspace that has its own copy of this template.',
		'Not now: new tickets keep using the template they use now.',
		...(preselected === 'notNow' ? [`This workspace already uses ${versionLabel(copyVersion)}, so "Not now" is suggested.`] : [])
	].join('\n');
	const buttons = preselected === 'notNow'
		? [{ label: 'Not now', run: (): NewTicketsChoice => 'notNow' }, ...options]
		: [...options, { label: 'Not now', run: (): NewTicketsChoice => 'notNow' }];
	const { result: answer } = await deps.dialogService.prompt<NewTicketsChoice>({
		type: 'question',
		message: newTicketsQuestion(typeName),
		detail,
		buttons,
		cancelButton: { label: 'Cancel', run: () => 'notNow' }
	});
	const choice = answer ?? 'notNow';
	const written = await applyNewTicketsChoice(deps.fileService, choice, result, deps.globalTemplateDir, deps.currentRoot, deps.allRoots);
	if (written.written.length) {
		deps.notificationService.info(`New ${typeName} tickets now use ${versionLabel(templateVersionOf(result))} with your choices (${written.written.length} workspace${written.written.length === 1 ? '' : 's'}). The previous version is kept in Version History.`);
	}
	return { choice, ...written };
}
