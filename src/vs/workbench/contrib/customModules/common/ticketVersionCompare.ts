/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { alignedMergeRows, IAlignedMergeRow } from './templateMergeAlignment.js';
import { ITemplateMergeRow, templateMergeRows } from './templateMergeRows.js';
import { ITemplateSnapshot, snapshotContentHash, TemplateStepDecision } from './templateSnapshot.js';
import { IAvailableTemplateVersion } from './templateVersions.js';

/*
 * UI-66: "Change Template Version" of one ticket as the UI-61 aligned comparison: the ticket as it is now (its
 * snapshot's components; the statuses and settings of the version it is on) against the target version. The component
 * rows are the CI-83 update steps (same keys), so the choices made on the lines are the update's decisions.
 */

/** The per-ticket choices that exist for a line (CI-83 / CI-85): changed component, or a component the target lacks. */
export type TicketRowChoice = 'apply' | 'skip' | 'hide' | 'legacy';

export interface ITicketVersionCompare {
	/** The ticket now, as a template (left column). */
	readonly from: ICustomModule;
	/** The target version (right column). */
	readonly to: ICustomModule;
	/** Every difference (components, statuses, settings), one row each. */
	readonly rows: ITemplateMergeRow[];
	/** The aligned lines of the table. */
	readonly lines: IAlignedMergeRow[];
	/** The ticket's components already are the target's (no component row): nothing to update. */
	readonly matches: boolean;
}

/**
 * The template the ticket's version is: a version of its workspace with the ticket's components (by content), else the
 * one with the ticket's version number.
 */
export function ticketVersionTemplate(versions: readonly IAvailableTemplateVersion[], snapshot: ITemplateSnapshot, ticketVersion: number | undefined): ICustomModule | undefined {
	const hash = snapshotContentHash(snapshot);
	return (versions.find(v => v.hash === hash) ?? (ticketVersion !== undefined ? versions.find(v => v.version === ticketVersion) : undefined))?.template;
}

/**
 * The ticket as a template: its snapshot's components (Legacy cards included; the comparison leaves them out), its
 * name / icon / color, and the statuses and other settings of `base` (the template of its version, else its
 * workspace's template).
 */
export function ticketAsTemplate(snapshot: ITemplateSnapshot, base: ICustomModule | undefined): ICustomModule {
	const copy: ICustomModule = base ? JSON.parse(JSON.stringify(base)) : { id: snapshot.templateId, name: snapshot.templateName };
	return {
		...copy,
		id: snapshot.templateId || copy.id,
		name: snapshot.templateName || copy.name,
		...(snapshot.icon ? { icon: snapshot.icon } : {}),
		...(snapshot.color ? { color: snapshot.color } : {}),
		...(snapshot.templateVersion !== undefined ? { version: snapshot.templateVersion } : {}),
		fields: JSON.parse(JSON.stringify(snapshot.fields))
	};
}

/** The comparison of the ticket (`snapshot`, statuses / settings from `base`) with the target version. */
export function ticketVersionCompare(snapshot: ITemplateSnapshot, base: ICustomModule | undefined, target: ICustomModule): ITicketVersionCompare {
	const from = ticketAsTemplate(snapshot, base);
	const rows = templateMergeRows(from, target);
	return { from, to: target, rows, lines: alignedMergeRows(from, target, rows), matches: !rows.some(r => r.kind === 'component') };
}

/** The choices a line offers: none for new components (added) and for statuses / settings (they are the workspace's). */
export function ticketRowChoices(row: ITemplateMergeRow): TicketRowChoice[] {
	if (row.kind !== 'component') {
		return [];
	}
	return row.change === 'modified' ? ['apply', 'skip'] : row.change === 'removed' ? ['hide', 'legacy', 'skip'] : [];
}

/** The pre-selected choice: a changed component takes the target's version, a component the target lacks is hidden. */
export function defaultTicketRowChoice(row: ITemplateMergeRow): TicketRowChoice | undefined {
	const options = ticketRowChoices(row);
	return options.length ? options[0] : undefined;
}

/** The update decisions (by CI-83 step key) of the choices made on the lines (by row key); new components are added. */
export function ticketDecisions(rows: readonly ITemplateMergeRow[], choices: ReadonlyMap<string, TicketRowChoice>): Map<string, TemplateStepDecision> {
	const decisions = new Map<string, TemplateStepDecision>();
	for (const row of rows) {
		if (row.kind !== 'component' || !row.step) {
			continue;
		}
		decisions.set(row.step.key, row.change === 'added' ? 'apply' : choices.get(row.key) ?? defaultTicketRowChoice(row) ?? 'skip');
	}
	return decisions;
}
