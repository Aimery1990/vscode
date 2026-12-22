/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/promptChat.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { PROMPT_CHECK_VARIABLES, PROMPT_FIX_ATTEMPTS_DEFAULT, PROMPT_FIX_ATTEMPTS_MAX, PROMPT_SCHEMA_CHECK_NOTE, promptCheckOf, promptFixAttemptsOf, promptTurnsFromSaved } from '../common/promptChat.js';
import { accButton, accChip, accChipRow, accIconButton, accPanel, accPill, accSectionHeader, accSelectWrap, accToggle, accToggleRow } from './componentCardStyles.js';
import { createPromptChatElements, renderPromptChat } from './promptChatView.js';
import { createPythonTimeLimitRow } from './pythonTimeLimitView.js';
import { attachVoiceInput } from '../../voiceModels/browser/textAreaVoiceInput.js';

/*
 * CI-221: the AI Prompt settings (template designer, workflow node, Freestyle settings) for the multi-turn chat and the
 * answer check:
 *   "Follow-up prompts"  a list; each is sent after the first answer in ticket and workflow runs, in order
 *   "Check the answer"   collapsed until opened: "Answer must be valid JSON" (+ optional JSON Schema), "Python check"
 *                        (the {answer} / {conversation} chips, the code box, its time limit), "Fix attempts on failure"
 * A workflow node also shows the check result and the conversation of its last run.
 */

export interface IPromptChatSettingsHost {
	readonly isNode: boolean;
	/** A setting changed (`persistNow`: save it now, else only the draft). */
	changed(persistNow: boolean): void;
	copy(text: string, what: string): void;
}

function checkSummary(field: ICustomField): string {
	const check = promptCheckOf(field);
	if (!check) {
		return 'Off';
	}
	return `On: ${[check.json ? 'JSON' : '', check.python.trim() ? 'Python' : ''].filter(Boolean).join(' + ')}`;
}

/** Inserts `text` at the cursor of a text box. */
function insertAtCursor(box: HTMLTextAreaElement, text: string): void {
	const start = box.selectionStart ?? box.value.length;
	const end = box.selectionEnd ?? start;
	box.value = box.value.slice(0, start) + text + box.value.slice(end);
	box.selectionStart = box.selectionEnd = start + text.length;
	box.focus();
}

export function mountPromptChatSettings(container: HTMLElement, field: ICustomField, host: IPromptChatSettingsHost): void {
	// ---------------- Follow-up prompts
	const followPanel = append(container, accPanel('prompt-settings-followups'));
	const followCount = accPill('', 'neutral');
	for (const el of accSectionHeader('Follow-up prompts', { titleExtras: [followCount], subtitle: 'Optional. Sent one by one after the first answer in ticket and workflow runs; each gets the whole conversation. Supports {Field Label}. Empty: one question, one answer.' })) {
		append(followPanel, el);
	}
	const followList = append(followPanel, $('div.prompt-followups-body'));
	const followUps: string[] = Array.isArray(field.promptFollowUps) ? field.promptFollowUps.map(x => String(x ?? '')) : [];
	const saveFollowUps = (persistNow: boolean) => {
		if (followUps.length) {
			field.promptFollowUps = [...followUps];
		} else {
			delete field.promptFollowUps;
		}
		host.changed(persistNow);
	};
	const renderFollowUps = () => {
		clearNode(followList);
		followCount.textContent = followUps.length ? `${followUps.length}` : '';
		followCount.style.display = followUps.length ? '' : 'none';
		followUps.forEach((text, i) => {
			const box = $<HTMLTextAreaElement>('textarea.prompt-followup-input', { rows: '2', placeholder: `Follow-up prompt ${i + 1}`, 'aria-label': `Follow-up prompt ${i + 1}` });
			box.value = text;
			box.oninput = () => {
				followUps[i] = box.value;
				saveFollowUps(false);
			};
			box.onchange = () => saveFollowUps(true);
			box.onmousedown = e => e.stopPropagation();
			const remove = accIconButton(Codicon.trash, `Remove follow-up prompt ${i + 1}`, undefined, 'prompt-followup-remove');
			remove.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				followUps.splice(i, 1);
				saveFollowUps(true);
				renderFollowUps();
			};
			append(followList, $('div.prompt-followup-item', undefined, $('span.prompt-followup-index', { style: 'font-size: 11px; opacity: 0.75; padding-top: 6px;' }, `${i + 1}.`), box, remove));
			attachVoiceInput(box); // CI-224
		});
	};
	const addFollow = accButton('Add follow-up prompt', 'secondary', { icon: Codicon.add, small: true, className: 'prompt-settings-add-followup', attrs: { title: 'Add a prompt that is sent after the answer before it, with the whole conversation' } });
	addFollow.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		followUps.push('');
		saveFollowUps(false);
		renderFollowUps();
	};
	append(followPanel, $('div.acc-row.acc-row-end', undefined, addFollow));
	renderFollowUps();

	// ---------------- Check the answer (collapsed until opened)
	const checkPanel = append(container, accPanel('prompt-settings-check'));
	const details = append(checkPanel, $<HTMLDetailsElement>('details.prompt-check-settings'));
	const statePill = accPill(checkSummary(field), 'neutral');
	statePill.classList.add('prompt-check-state-pill');
	append(details, $('summary', { title: 'Optional: check the final answer (valid JSON and / or a Python check)' }, 'Check the answer ', statePill));
	const body = append(details, $('div.prompt-check-settings-body'));
	const changed = (persistNow: boolean) => {
		statePill.textContent = checkSummary(field);
		host.changed(persistNow);
	};

	// valid JSON + schema
	const schemaBox = $<HTMLTextAreaElement>('textarea.prompt-check-json-schema', { rows: '4', placeholder: 'Optional JSON Schema, e.g. {"type": "object", "required": ["name"]}', 'aria-label': 'JSON Schema' });
	schemaBox.value = typeof field.promptCheckJsonSchema === 'string' ? field.promptCheckJsonSchema : '';
	const schemaArea = $('div.prompt-check-schema-area', undefined,
		$('div.prompt-check-settings-help', undefined, `Optional JSON Schema the answer must match. ${PROMPT_SCHEMA_CHECK_NOTE} An answer that is one \`\`\`json block is unwrapped first.`),
		schemaBox
	);
	const jsonToggle = accToggle({
		checked: field.promptCheckJson === true,
		ariaLabel: 'Answer must be valid JSON',
		className: 'prompt-check-json-toggle',
		onChange: on => {
			if (on) {
				field.promptCheckJson = true;
			} else {
				delete field.promptCheckJson;
			}
			schemaArea.style.display = on ? '' : 'none';
			changed(true);
		}
	});
	schemaArea.style.display = field.promptCheckJson === true ? '' : 'none';
	schemaBox.onmousedown = e => e.stopPropagation();
	schemaBox.oninput = () => {
		if (schemaBox.value.trim()) {
			field.promptCheckJsonSchema = schemaBox.value;
		} else {
			delete field.promptCheckJsonSchema;
		}
		changed(false);
	};
	schemaBox.onchange = () => changed(true);
	append(body, $('div.prompt-check-settings-row', undefined, accToggleRow('Answer must be valid JSON', jsonToggle)), schemaArea);

	// Python check
	const codeBox = $<HTMLTextAreaElement>('textarea.prompt-check-python-code', { rows: '6', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', placeholder: 'e.g.\nimport json\ndata = json.loads({answer})\nassert data["score"] >= 0, "score must not be negative"', 'aria-label': 'Python check code' });
	codeBox.value = typeof field.promptCheckPython === 'string' ? field.promptCheckPython : '';
	const timeRow = createPythonTimeLimitRow({
		value: field.promptCheckPythonTimeoutSec,
		code: () => field.promptCheckPython || '',
		onChange: seconds => {
			if (seconds === undefined) {
				delete field.promptCheckPythonTimeoutSec;
			} else {
				field.promptCheckPythonTimeoutSec = seconds;
			}
			changed(true);
		}
	});
	const chips = PROMPT_CHECK_VARIABLES.map(v => {
		const chip = accChip(`+ {${v.name}}`, { title: `{${v.name}}: ${v.help} Click to insert.`, 'data-insert': `{${v.name}}` }, 'prompt-check-var-chip');
		chip.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			insertAtCursor(codeBox, `{${v.name}}`);
			field.promptCheckPython = codeBox.value;
			changed(true);
		};
		return chip;
	});
	codeBox.onmousedown = e => e.stopPropagation();
	codeBox.onkeydown = e => {
		if (e.key === 'Tab' && !e.shiftKey) {
			e.preventDefault();
			insertAtCursor(codeBox, '    ');
		}
	};
	codeBox.oninput = () => {
		if (codeBox.value.trim()) {
			field.promptCheckPython = codeBox.value;
		} else {
			delete field.promptCheckPython;
		}
		timeRow.refresh();
		changed(false);
	};
	codeBox.onchange = () => changed(true);
	append(body,
		$('div.acc-section-title', { style: 'font-size: 12px; font-weight: 600;' }, 'Python check'),
		$('div.prompt-check-settings-help', undefined, 'Optional. Runs after the final answer, like a Python card. Exit code 0 passes; an error, a failed assert or another exit code fails, and the last line printed is the reason. In the code, {answer} and {conversation} are Python values:'),
		accChipRow(chips, 'prompt-check-var-chips'),
		codeBox,
		timeRow.element
	);

	// fix attempts
	const fixSelect = $<HTMLSelectElement>('select.prompt-check-fix-attempts', { 'aria-label': 'Fix attempts on failure' });
	for (let n = 0; n <= PROMPT_FIX_ATTEMPTS_MAX; n++) {
		const opt = append(fixSelect, $<HTMLOptionElement>('option', { value: String(n) }, `${n}${n === PROMPT_FIX_ATTEMPTS_DEFAULT ? ' (default)' : ''}`));
		opt.selected = n === promptFixAttemptsOf(field);
	}
	fixSelect.onchange = () => {
		const n = Number(fixSelect.value);
		if (n === PROMPT_FIX_ATTEMPTS_DEFAULT) {
			delete field.promptFixAttempts;
		} else {
			field.promptFixAttempts = n;
		}
		changed(true);
	};
	append(body,
		$('div.prompt-check-settings-row', undefined, $('span', { style: 'font-weight: 600;' }, 'Fix attempts on failure'), $('span', { style: 'width: 120px;' }, accSelectWrap(fixSelect))),
		$('div.prompt-check-settings-help', undefined, 'Ticket and workflow runs: how many times the AI is asked to fix an answer that failed the check. Still failing after that: the card fails, so the workflow can branch on it. On the ticket page, "Ask AI to fix" does this by hand.')
	);
	if (promptCheckOf(field)) {
		details.open = true;
	}

	// a node's last run: the check result and the conversation
	if (host.isNode && (field.lastPromptCheck || (field.lastPromptTurns && field.lastPromptTurns.length > 1))) {
		const lastPanel = append(container, accPanel('prompt-settings-last-chat'));
		for (const el of accSectionHeader('Last run: conversation and check')) {
			append(lastPanel, el);
		}
		const els = createPromptChatElements();
		append(lastPanel, els.check, els.list);
		renderPromptChat(els, { turns: promptTurnsFromSaved({ turns: field.lastPromptTurns }), check: field.lastPromptCheck ?? undefined, hasAnswer: false, readOnly: true }, {
			send: () => { },
			startOver: () => { },
			fix: () => { },
			copy: (text, what) => host.copy(text, what)
		});
	}
}
