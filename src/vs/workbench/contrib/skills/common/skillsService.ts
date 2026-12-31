/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IFoundSkill, ISkillAllowance, ISkillFile, ISkillFileChange, ISkillRecord, ISkillsFound, SkillAddress } from '../../../../platform/skills/common/skills.js';

export const ISkillsService = createDecorator<ISkillsService>('anyagentSkillsService');

export const SKILLS_VIEWLET_ID = 'workbench.view.anyagentSkills';
export const SKILLS_VIEW_ID = 'workbench.view.anyagentSkills.main';

/** The skills of one run of a card or one answer of a chat. */
export interface ISkillSet {
	/** Those the user was not asked about for this chat or card. Until `decide`, neither `prompt` nor `read` nor `folders` gives anything of them. */
	readonly toAsk: readonly ISkillQuestion[];
	/** The answer of the user, stored too; undefined: nobody answered. */
	decide(choices: SkillChoices | undefined): Promise<void>;
	/** Whether the AI can open more than the text it starts with (other files, scripts, a text that is too long). */
	readonly needsTools: boolean;
	/** For the system prompt: their text, and which ones nobody allowed ('': nothing to say). */
	readonly prompt: string;
	/** The folders it may read now, not write; the same list all the time. */
	readonly folders: readonly string[];
	/** For the record of the run; '' is none. */
	readonly used: string;
	/** What the run says about those nobody answered for. */
	readonly notUsed: string | undefined;
	/** What the tool READ_SKILL_TOOL gives. Never throws. */
	read(args: Readonly<Record<string, unknown>>): Promise<{ readonly text: string; readonly isError?: boolean }>;
}

/** A skill the user is asked about. */
export interface ISkillQuestion {
	readonly id: string;
	readonly name: string;
	readonly from: string;
}

/** 'here': for this chat or card. */
export type SkillChoice = 'always' | 'here' | 'remove';
/** By the id of the skill; one that is not in it is removed. */
export type SkillChoices = Readonly<Record<string, SkillChoice>>;

/** The chat or the card that picks skills. */
export interface ISkillPlace {
	readonly where: 'chat' | 'card';
	/** What "Allow for this ..." is stored under. Undefined: the card of a template, there is no ticket yet. */
	readonly key: string | undefined;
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

	/** Never throws: what cannot be stored is asked again. */
	allow(changes: readonly ISkillAllowance[]): Promise<void>;

	/** The skills a card or a chat picked (`skillRef`), ready for a run. A string: they cannot be used, and why. `onRemove`: the user took some off when asked. */
	prepare(refs: readonly string[], said: string, place: ISkillPlace, onRemove: (rest: readonly string[]) => void | Promise<void>): Promise<ISkillSet | string>;
	/** Shows the Skills view. */
	open(): Promise<void>;
}
