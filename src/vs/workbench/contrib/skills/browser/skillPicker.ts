/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/skills.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { isSkillAllowed, ISkillRecord } from '../../../../platform/skills/common/skills.js';
import { accButton, accIconButton, showAnchoredPopup } from '../../customModules/browser/componentCardStyles.js';
import { allowancesOf, findSkill, licenseText, missingSkillsText, parseSkillRef, skillQuestion, skillRef, skillTitle } from '../common/skillText.js';
import type { ISkillPlace, ISkillsService } from '../common/skillsService.js';
import { askAboutSkills } from './skillQuestions.js';

/*
 * CI-210: picking skills, the same for Agent Central and for the AI Agent card: a small window with a tick per installed
 * skill, and one chip per picked skill.
 */

export const SKILLS_ICON = Codicon.mortarBoard;

export interface ISkillPickHost {
	readonly service: Pick<ISkillsService, 'skills' | 'problem' | 'whenLoaded' | 'onDidChange' | 'open' | 'allow'>;
	place(): Promise<ISkillPlace>;
	/** The picked skills as they are stored (`skillRef`). */
	picked(): readonly string[];
	pick(refs: readonly string[]): void;
}

/** Whether a stored skill is this installed one. */
function isPicked(host: ISkillPickHost, skill: ISkillRecord): boolean {
	return host.picked().some(ref => findSkill(host.service.skills, ref)?.id === skill.id);
}

/** Picks skills; the user is asked once, now, about those that are not allowed yet. Returns whether all of them are picked. */
export async function pickSkills(host: ISkillPickHost, skills: readonly ISkillRecord[]): Promise<boolean> {
	const place = await host.place();
	const toAsk = skills.filter(s => !isSkillAllowed(s, place.key) && !isPicked(host, s));
	const choices = toAsk.length ? await askAboutSkills(toAsk.map(skillQuestion), place) : {};
	await host.service.allow(allowancesOf(choices, place.key));
	const wanted = skills.filter(s => !toAsk.includes(s) || (choices[s.id] ?? 'remove') !== 'remove');
	const add = wanted.filter(s => !isPicked(host, s));
	if (add.length) {
		host.pick([...host.picked(), ...add.map(skillRef)]);
	}
	return wanted.length === skills.length;
}

/** Takes a stored skill off. Picked again, it is asked about again. */
async function unpickSkill(host: ISkillPickHost, isIt: (ref: string) => boolean): Promise<void> {
	const off = host.picked().filter(isIt);
	host.pick(host.picked().filter(ref => !isIt(ref)));
	const { key } = await host.place();
	const known = off.map(ref => findSkill(host.service.skills, ref));
	await host.service.allow(known.flatMap(s => s && key && s.allowed?.places?.includes(key) ? [{ id: s.id, place: key, allow: false }] : []));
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
	const ready = accButton('Done', 'primary', { small: true, className: 'skill-picker-done' });
	/** Ticked, but the user is asked first: when the list closes, about all of them at once. */
	const wanted = new Set<string>();
	let key: string | undefined;
	const popup = $('div.acc-menu.skill-picker', { role: 'dialog', 'aria-label': 'Skills' }, filter, list, $('div.skill-picker-foot', undefined, $('span.skill-picker-note', undefined, 'The AI gets only the skills you tick.'), add, ready));
	const draw = () => {
		const words = filter.value.trim().toLowerCase();
		const skills = host.service.skills.filter(s => !words || [s.name, s.title, s.description].some(t => t?.toLowerCase().includes(words)));
		const top = list.scrollTop;
		clearNode(list);
		if (!skills.length) {
			append(list, $('div.skill-picker-empty', undefined, host.service.problem ?? (host.service.skills.length ? 'No skill with these words.' : 'No skill is installed yet. Press Add Skills to get one from GitHub.')));
		}
		for (const s of skills) {
			const box = $<HTMLInputElement>('input', { type: 'checkbox', 'data-skill': s.id });
			box.checked = isPicked(host, s) || wanted.has(s.id);
			box.onchange = () => {
				if (!box.checked) {
					if (!wanted.delete(s.id)) {
						void unpickSkill(host, ref => findSkill(host.service.skills, ref)?.id === s.id);
					}
				} else if (isSkillAllowed(s, key)) {
					void pickSkills(host, [s]);
				} else {
					wanted.add(s.id);
				}
			};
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
		const skills = host.service.skills.filter(s => wanted.has(s.id));
		void (skills.length ? pickSkills(host, skills) : Promise.resolve()).finally(() => onClose?.());
	}, true);
	openPicker = { anchor, close };
	void host.place().then(p => { key = p.key; });
	ready.onclick = () => close();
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
			remove.onclick = e => { e.stopPropagation(); void unpickSkill(host, r => r === ref); };
		}
	}
}
