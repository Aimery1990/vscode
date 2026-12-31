/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/skills.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ISkillRecord } from '../../../../platform/skills/common/skills.js';
import { accButton, accIconButton, showAnchoredPopup } from '../../customModules/browser/componentCardStyles.js';
import { findSkill, licenseText, missingSkillsText, parseSkillRef, skillRef, skillTitle } from '../common/skillText.js';
import type { ISkillsService } from '../common/skillsService.js';

/*
 * CI-210: picking skills, the same for Agent Central and for the AI Agent card: a small window with a tick per installed
 * skill, and one chip per picked skill.
 */

export const SKILLS_ICON = Codicon.mortarBoard;

export interface ISkillPickHost {
	readonly service: Pick<ISkillsService, 'skills' | 'problem' | 'whenLoaded' | 'onDidChange' | 'open'>;
	/** The picked skills as they are stored (`skillRef`). */
	picked(): readonly string[];
	pick(refs: readonly string[]): void;
}

/** Whether a stored skill is this installed one. */
function isPicked(host: ISkillPickHost, skill: ISkillRecord): boolean {
	return host.picked().some(ref => findSkill(host.service.skills, ref)?.id === skill.id);
}

export function togglePickedSkill(host: ISkillPickHost, skill: ISkillRecord, on: boolean): void {
	const others = host.picked().filter(ref => findSkill(host.service.skills, ref)?.id !== skill.id);
	host.pick(on ? [...others, skillRef(skill)] : others);
}

let openPicker: { readonly anchor: HTMLElement; readonly close: () => void } | undefined;

/** Opens the list at `anchor` (a second call for the same one closes it). */
export function showSkillPicker(anchor: HTMLElement, host: ISkillPickHost, onClose?: () => void): void {
	const same = openPicker?.anchor === anchor;
	openPicker?.close();
	if (same) {
		return;
	}
	const list = $('div.skill-picker-list', { role: 'group', 'aria-label': 'Installed skills' });
	const filter = $<HTMLInputElement>('input.acc-input', { type: 'text', placeholder: 'Find a skill', 'aria-label': 'Find a skill', spellcheck: 'false' });
	const add = accButton('Add Skills', 'secondary', { small: true, icon: Codicon.add, className: 'skill-picker-add' });
	const popup = $('div.acc-menu.skill-picker', { role: 'dialog', 'aria-label': 'Skills' }, filter, list, $('div.skill-picker-foot', undefined, $('span.skill-picker-note', undefined, 'The AI gets only the skills you tick.'), add));
	const draw = () => {
		const wanted = filter.value.trim().toLowerCase();
		const skills = host.service.skills.filter(s => !wanted || [s.name, s.title, s.description].some(t => t?.toLowerCase().includes(wanted)));
		const top = list.scrollTop;
		clearNode(list);
		if (!skills.length) {
			append(list, $('div.skill-picker-empty', undefined, host.service.problem ?? (host.service.skills.length ? 'No skill with these words.' : 'No skill is installed yet. Press Add Skills to get one from GitHub.')));
		}
		for (const s of skills) {
			const box = $<HTMLInputElement>('input', { type: 'checkbox', 'data-skill': s.id });
			box.checked = isPicked(host, s);
			box.onchange = () => togglePickedSkill(host, s, box.checked);
			append(list, $('label.skill-picker-row', { title: s.description }, box,
				$('span.skill-picker-words', undefined,
					$('span.skill-picker-name', undefined, skillTitle(s), ...(s.id === skillTitle(s) ? [] : [$('span.skill-picker-id', undefined, `/${s.id}`)])),
					$('span.skill-picker-about', undefined, s.description || 'No description'))));
		}
		list.scrollTop = top;
	};
	const listener = host.service.onDidChange(draw);
	filter.oninput = draw;
	const { close } = showAnchoredPopup(anchor, popup, () => {
		openPicker = undefined;
		listener.dispose();
		onClose?.();
	}, true);
	openPicker = { anchor, close };
	add.onclick = () => { close(); void host.service.open(); };
	draw();
	void host.service.whenLoaded().then(draw);
	filter.focus();
}

/** One chip per picked skill; one that is not installed says so. `className`: the classes of a chip of the place it is in. */
export function drawSkillChips(parent: HTMLElement, host: ISkillPickHost, o: { readonly className?: string; readonly readOnly?: boolean } = {}): void {
	clearNode(parent);
	for (const ref of host.picked()) {
		const skill = findSkill(host.service.skills, ref);
		const chip = append(parent, $(`span.skill-chip${o.className ? `.${o.className}` : ''}`, {
			'data-skill': skill?.id ?? parseSkillRef(ref).name,
			title: skill ? `${skillTitle(skill)}: ${skill.description}\n${licenseText(skill)}` : missingSkillsText([ref]).replace(/^t/, 'T')
		}, $(`span${ThemeIcon.asCSSSelector(skill ? SKILLS_ICON : Codicon.warning)}`, { 'aria-hidden': 'true' }), $('span.skill-chip-name', undefined, skill ? skillTitle(skill) : `${parseSkillRef(ref).name} (not installed)`)));
		chip.classList.toggle('missing', !skill);
		if (!o.readOnly) {
			const remove = append(chip, accIconButton(Codicon.close, `Do not use ${skill ? skillTitle(skill) : parseSkillRef(ref).name}`, undefined, 'skill-chip-remove'));
			remove.onclick = e => { e.stopPropagation(); host.pick(host.picked().filter(r => r !== ref)); };
		}
	}
}
