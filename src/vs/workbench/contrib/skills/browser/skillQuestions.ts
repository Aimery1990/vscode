/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/skills.css';
import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { closeOnEscapeAndOutsideClick, overlayHostOf } from '../../../browser/overlayHost.js';
import { accButton, accDialogFrame } from '../../customModules/browser/componentCardStyles.js';
import { SKILL_CHOICE_ORDER, skillChoiceLabel } from '../common/skillText.js';
import type { ISkillPlace, ISkillQuestion, SkillChoice, SkillChoices } from '../common/skillsService.js';

/*
 * CI-210: "may the AI use these skills?", one row per skill with its own answer. The same table when the user picks skills
 * (a small window) and before a run whose skills nobody was asked about (in the permission request).
 */

/** Calls `onDone` once every row has an answer. `onChoice`: a row got one. */
export function drawSkillQuestions(parent: HTMLElement, skills: readonly ISkillQuestion[], where: ISkillPlace['where'], onDone: (choices: SkillChoices) => void, onChoice?: (choices: SkillChoices) => void): HTMLElement {
	const choices: Record<string, SkillChoice> = {};
	const all: HTMLButtonElement[] = [];
	const table = append(parent, $('div.skill-questions', { role: 'table', 'aria-label': 'Skills to allow' }));
	for (const s of skills) {
		const buttons = SKILL_CHOICE_ORDER.map(choice => {
			const b = accButton(skillChoiceLabel(choice, where), 'secondary', { small: true, className: 'skill-choice', attrs: { 'data-choice': choice, 'aria-pressed': 'false' } });
			b.title = choice === 'always' ? 'Any chat or card may use this skill without a question. You can take it back in Skills.'
				: choice === 'here' ? `Only this ${where} may use it. Any Agent does not ask here again.` : `Take it off this ${where}. You can pick it again.`;
			b.onclick = e => {
				e.stopPropagation();
				choices[s.id] = choice;
				buttons.forEach(o => o.setAttribute('aria-pressed', String(o === b)));
				onChoice?.({ ...choices });
				if (skills.every(o => choices[o.id])) {
					all.forEach(o => o.disabled = true);
					onDone({ ...choices });
				}
			};
			all.push(b);
			return b;
		});
		append(table, $('div.skill-question', { role: 'row', 'data-skill': s.id },
			$('div.skill-question-words', { role: 'cell' }, $('span.skill-name', undefined, s.name), $('span.skill-facts', undefined, s.from)),
			$('div.skill-buttons', { role: 'cell' }, ...buttons)));
	}
	return table;
}

/** Asks in a small window that waits for the user. Closed: the rows without an answer are removed. */
export function askAboutSkills(skills: readonly ISkillQuestion[], place: ISkillPlace): Promise<SkillChoices> {
	return new Promise(done => {
		const { where } = place;
		const before = mainWindow.document.activeElement;
		let choices: SkillChoices = {};
		const body = $('div.skill-ask-body', undefined, $('div', undefined,
			`The AI reads ${skills.length === 1 ? 'the instructions and files of this skill' : 'the instructions and files of these skills'}. Running a script still needs "Run commands".${where === 'card' && !place.key ? ' A ticket made from this template asks once before its first run, unless you choose Always allow.' : ''}`));
		const { element, closeButton } = accDialogFrame({ icon: Codicon.mortarBoard, title: skills.length === 1 ? 'Allow this skill?' : 'Allow these skills?', className: 'skill-ask-dialog', body, onClose: () => close() });
		const overlay = $('div.skill-dialog-overlay', undefined, element);
		overlayHostOf(mainWindow).appendChild(overlay);
		const close = closeOnEscapeAndOutsideClick(overlay, overlay, () => {
			overlay.remove();
			(before as HTMLElement | null)?.focus?.();
			done(choices);
		});
		drawSkillQuestions(body, skills, where, all => { choices = all; close(); }, some => { choices = some; });
		if (skills.length > 1) {
			append(body, $('div.skill-facts', undefined, 'Choose for each skill. A skill without a choice is removed when you close this.'));
		}
		closeButton.focus();
	});
}
