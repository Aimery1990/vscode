/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IFoundSkill, ISkillFile, ISkillFileChange, ISkillRecord, ISkillsFound, SkillAddress } from '../../../../platform/skills/common/skills.js';

export const ISkillsService = createDecorator<ISkillsService>('anyagentSkillsService');

export const SKILLS_VIEWLET_ID = 'workbench.view.anyagentSkills';
export const SKILLS_VIEW_ID = 'workbench.view.anyagentSkills.main';

/** The skills of one run of a card or one answer of a chat. */
export interface ISkillSet {
	/** Each with where it is from, for the question to the user. */
	readonly labels: readonly string[];
	/** The full paths of their folders, for the same question. */
	readonly places: readonly string[];
	/** The user allowed reading them, for this run or answer. Before that `folders` is empty, and neither `prompt` nor `read` gives anything of them. */
	allow(): void;
	/** Whether the AI can open more than the text it starts with (other files, scripts, a text that is too long). */
	readonly needsTools: boolean;
	/** For the system prompt: their text, or that they were not allowed. */
	readonly prompt: string;
	/** The folders it may read now, not write; the same list all the time. */
	readonly folders: readonly string[];
	/** For the record of the run. */
	readonly used: string;
	/** What the tool READ_SKILL_TOOL gives. Never throws. */
	read(args: Readonly<Record<string, unknown>>): Promise<{ readonly text: string; readonly isError?: boolean }>;
}

/** What `checkForUpdate` found. */
export interface ISkillUpdate {
	/** The skill as it is there now. */
	readonly found: IFoundSkill;
	readonly stage: string;
	readonly changes: readonly ISkillFileChange[];
	readonly license?: string;
}

/** CI-210 (ANYAG-1302): the skills of this computer, for all workspaces. */
export interface ISkillsService {
	readonly _serviceBrand: undefined;
	/** The installed skills changed, in any window. */
	readonly onDidChange: Event<void>;
	/** The installed skills by name, as last read. */
	readonly skills: readonly ISkillRecord[];
	/** Why they could not be read. */
	readonly problem: string | undefined;
	whenLoaded(): Promise<void>;
	folderOf(id: string): URI;

	/** Reads what the user typed. A string: what is wrong with it. */
	parse(typed: string): SkillAddress | string;
	look(address: SkillAddress): Promise<ISkillsFound>;
	/** Installs found skills. Returns them. */
	install(found: ISkillsFound, paths: readonly string[]): Promise<readonly ISkillRecord[]>;
	drop(stage: string): Promise<void>;
	files(id: string): Promise<readonly ISkillFile[]>;
	remove(id: string): Promise<void>;
	/** Undefined: nothing changed. Nothing is replaced. */
	checkForUpdate(id: string): Promise<ISkillUpdate | undefined>;
	update(id: string, update: ISkillUpdate): Promise<void>;

	/** The skills a card or a chat picked (`skillRef`), ready for a run. A string: they cannot be used, and why. */
	prepare(refs: readonly string[], said: string, where: 'chat' | 'card'): Promise<ISkillSet | string>;
	/** Shows the Skills view. */
	open(): Promise<void>;
}
