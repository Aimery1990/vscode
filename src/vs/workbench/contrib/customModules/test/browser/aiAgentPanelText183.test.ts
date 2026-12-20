/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildAiAgentSystemPrompt } from '../../../aiAgent/browser/aiAgentCardRunner.js';
import { effectiveAiAgentConfig, IAiAgentConfig, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { aiAgentValueForGoal, unresolvedCardTitles } from '../../../aiAgent/common/aiAgentGoalValues.js';
import { AI_GAVE_NO_REASON, describeToolSources, toolGrantByText, toolGrantTimeText } from '../../../aiAgent/common/aiAgentNeeds.js';
import { renderAiAgentConfigForm, renderInsertChips } from '../../browser/aiAgentComponentView.js';

/*
 * UI-183 (ANYAG-0899): the AI Agent settings panel, shorter:
 * - the Rules box has the same "+ {Title}" insert chips as the Goal (one shared helper);
 * - "Tools the agent may use" shows only what is ticked (the full summary, wrapping); where the ticks came from is in the
 *   "i" popup, an AI's reason said once for all the permissions it ticked for it;
 * - the long explanations of the other sections are behind their "i" buttons (nothing lost).
 */
suite('UI-183 AI Agent panel: Rules chips, details behind info buttons', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const QUOTE = 'you said "please let the agent change the tickets and write the report files in the docs folder"';
	const grants = [
		{ permission: 'tickets.change', by: 'AI (Agent Central)', because: QUOTE, at: '2026-12-20T10:00:00Z' },
		{ permission: 'files.create', by: 'AI (Agent Central)', because: QUOTE, at: '2026-12-20T10:00:00Z' },
		{ permission: 'files.read', by: 'AI (workflow builder)', because: 'the goal says "read the log"', at: '2026-12-20T09:00:00Z' }
	];

	function mount(config: IAiAgentConfig, options: Parameters<typeof renderAiAgentConfigForm>[3] = {}) {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		const changes: { config: IAiAgentConfig; key: string }[] = [];
		renderAiAgentConfigForm(el, config, (next, key) => changes.push({ config: next, key }), options);
		return {
			el, changes, dispose: () => {
				el.remove();
				mainWindow.document.querySelectorAll('.acc-info-popup').forEach(p => p.remove());
			}
		};
	}
	const popup = () => mainWindow.document.querySelector<HTMLElement>('.acc-info-popup');
	const closePopup = () => mainWindow.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	const tick = () => new Promise(resolve => setTimeout(resolve, 0));

	test('the shared chip helper: deduped titles, 4 shown then "+N More...", inserts at the end or at the cursor, template text first', () => {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		try {
			const box = mainWindow.document.createElement('textarea');
			el.appendChild(box);
			const saved: string[] = [];
			const row = renderInsertChips(el, box, { titles: ['Title', 'Description', ' Log ', 'Log', 'Notes', 'Plan', ''], readOnly: false, templateText: 'Template rule.', role: 'r', onInsert: v => saved.push(v) });
			assert.strictEqual(row.getAttribute('data-role'), 'r');
			const chips = [...row.querySelectorAll<HTMLButtonElement>('button.ai-agent-card-ref')];
			assert.deepStrictEqual(chips.map(c => c.getAttribute('data-card')), ['Title', 'Description', 'Log', 'Notes', 'Plan']);
			assert.strictEqual(row.querySelector('.ai-agent-card-ref-hidden')!.querySelectorAll('button').length, 1, 'one hidden chip');
			assert.strictEqual(row.querySelector('.acc-chip-more')!.textContent, '+1 More...');
			// an empty box of a ticket starts from the template's text; the reference goes on a new line
			chips[2].click();
			assert.strictEqual(box.value, 'Template rule.\n{Log}');
			// at the cursor (after "Template ")
			box.focus();
			box.setSelectionRange(9, 9);
			box.dispatchEvent(new Event('keyup'));
			chips[0].click();
			assert.strictEqual(box.value, 'Template {Title} rule.\n{Log}');
			assert.deepStrictEqual(saved, ['Template rule.\n{Log}', 'Template {Title} rule.\n{Log}'], 'saved like typing');
		} finally {
			el.remove();
		}
	});

	test('read-only: the chips are disabled and do nothing', () => {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		try {
			const box = mainWindow.document.createElement('textarea');
			let called = false;
			const row = renderInsertChips(el, box, { titles: ['Title'], readOnly: true, role: 'r', onInsert: () => called = true });
			const chip = row.querySelector<HTMLButtonElement>('button.ai-agent-card-ref')!;
			assert.ok(chip.disabled);
			chip.click();
			assert.strictEqual(box.value, '');
			assert.ok(!called);
		} finally {
			el.remove();
		}
	});

	test('the Rules box has the same chips as the Goal; a click saves the rules like typing', () => {
		const { el, changes, dispose } = mount({ agentGoal: 'Do it.', agentInstructions: 'Be brief.' }, { cardChoices: ['Build log', 'Notes', 'Plan'] });
		try {
			const goalChips = [...el.querySelectorAll('[data-role="ai-agent-card-refs"] button.ai-agent-card-ref')].map(b => b.textContent);
			const rulesRow = el.querySelector('[data-role="ai-agent-rules-refs"]')!;
			assert.ok(rulesRow, 'chips under the rules');
			assert.strictEqual(rulesRow.parentElement, el.querySelector('textarea.ai-agent-rules-input')!.parentElement, 'in the Rules field');
			const rulesChips = [...rulesRow.querySelectorAll('button.ai-agent-card-ref')].map(b => b.textContent);
			assert.deepStrictEqual(rulesChips, goalChips);
			assert.deepStrictEqual(rulesChips, ['+ {Title}', '+ {Description}', '+ {Build log}', '+ {Notes}', '+ {Plan}']);
			assert.strictEqual(rulesRow.querySelector('.acc-chip-more')!.textContent, '+1 More...');
			rulesRow.querySelector<HTMLButtonElement>('button[data-card="Build log"]')!.click();
			assert.strictEqual(el.querySelector<HTMLTextAreaElement>('textarea.ai-agent-rules-input')!.value, 'Be brief.\n{Build log}');
			const last = changes[changes.length - 1];
			assert.strictEqual(last.key, 'agentInstructions');
			assert.strictEqual(last.config.agentInstructions, 'Be brief.\n{Build log}');
			assert.strictEqual(el.querySelector<HTMLTextAreaElement>('textarea.ai-agent-goal-input')!.value, 'Do it.', 'the goal is not touched');
		} finally {
			dispose();
		}
	});

	test('an AI\'s reason is said once with every permission it ticked for it; defaults and card ticks are their own lines', () => {
		const ticked = ['tickets.read', 'tickets.create', 'tickets.change', 'files.read', 'files.create', 'web.request'] as const;
		const lines = describeToolSources(ticked, grants);
		const texts = lines.map(l => l.text);
		assert.ok(texts[0].startsWith('Ticked by default: '), texts[0]);
		const ai = lines.filter(l => l.kind === 'ai');
		assert.strictEqual(ai.length, 2, JSON.stringify(texts));
		assert.strictEqual(ai[0].text, `Ticked by an AI because ${QUOTE}: Change tickets, Create files`);
		assert.deepStrictEqual(ai[0].permissions, ['tickets.change', 'files.create']);
		assert.strictEqual(texts.join('\n').split(QUOTE).length - 1, 1, 'the quote is shown once');
		assert.strictEqual(ai[1].text, 'Ticked by the AI that built this workflow because the goal says "read the log": Read files');
		assert.ok(!lines[0].permissions.includes('files.read' as never), 'a default an AI ticked is named once, with the AI');
		// who and when for people: local time like the rest of the UI, never the raw ISO time
		const local = new Date('2026-12-20T10:00:00Z');
		const hhmm = `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`;
		assert.strictEqual(ai[0].detail, `by the AI in Agent Central, Dec ${local.getDate()}, ${hhmm}`);
		assert.ok(!lines.some(l => (l.detail ?? '').includes('T10:00:00Z')), 'no raw ISO time');
		assert.ok(ai[1].detail && !ai[1].detail.startsWith('by '), 'the workflow builder is not named twice');
		assert.strictEqual(toolGrantByText('AI (workflow builder)'), 'the AI that built this workflow');
		assert.strictEqual(toolGrantTimeText('not a time'), 'not a time');
		assert.ok(lines.some(l => l.kind === 'card' && l.permissions.includes('web.request')), JSON.stringify(texts));
		// a tick the building AI gave no reason for reads plainly (not "because the AI ... ticked it")
		const noReason = describeToolSources(['tickets.change'] as never, [{ permission: 'tickets.change', by: 'AI (workflow builder)', because: AI_GAVE_NO_REASON, at: '' }]);
		assert.strictEqual(noReason.find(l => l.kind === 'ai')?.text, 'Ticked by the AI that built this workflow (it gave no reason): Change tickets');
		// a grant whose permission is no longer ticked is not shown
		assert.ok(!describeToolSources(['tickets.read'] as never, grants).some(l => l.kind === 'ai'));
	});

	test('Tools: only what is ticked shows (full summary, wraps); where the ticks came from is in the "i" popup', async () => {
		const tools = ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.run', 'templates.read', 'files.read', 'files.create'] as const;
		const { el, dispose } = mount({ agentGoal: 'x', agentTools: [...tools], agentToolsGrantedBy: grants as never });
		try {
			const tools0 = el.querySelector<HTMLElement>('.ai-agent-tools')!;
			assert.ok(!/Ticked by/.test(tools0.textContent!), 'no "Ticked by" text on the panel');
			const summary = tools0.querySelector<HTMLElement>('.ai-agent-tools-summary')!;
			assert.ok(summary.textContent!.startsWith('Tickets: read, create, change, run'), summary.textContent!);
			assert.ok(summary.textContent!.includes('Files: '), summary.textContent!);
			assert.notStrictEqual(summary.style.textOverflow, 'ellipsis');
			assert.strictEqual(summary.style.whiteSpace, 'normal');
			const info = tools0.querySelector<HTMLButtonElement>('button[data-role="ai-agent-tools-info"]')!;
			assert.ok(info, 'the info button');
			assert.strictEqual(info.getAttribute('aria-label'), 'Where the ticks came from');
			assert.ok(info.querySelector('.codicon-info'));
			assert.strictEqual(popup(), null);
			info.click();
			const p = popup()!;
			assert.ok(p, 'the popup opens');
			assert.strictEqual(info.getAttribute('aria-expanded'), 'true');
			const text = p.innerText || p.textContent!;
			assert.ok(/Ticked by default: /.test(text), text);
			assert.strictEqual(text.split(QUOTE).length - 1, 1, 'the AI quote once');
			assert.ok(/Ticked by an AI because you said ".*": Change tickets, Create files/.test(text), text);
			assert.ok(text.includes('Templates: only the templates'), 'the numbered limits are kept in the popup');
			await tick();
			closePopup();
			assert.strictEqual(popup(), null, 'Escape closes it');
			assert.strictEqual(info.getAttribute('aria-expanded'), 'false');
			assert.strictEqual(mainWindow.document.activeElement, info, 'the focus goes back to the button');
		} finally {
			dispose();
		}
	});

	test('the other long explanations are behind their "i" buttons, nothing lost', async () => {
		const { el, dispose } = mount({ agentGoal: 'x', agentTools: ['files.read'], limitsSetBy: { by: 'AI (workflow builder)', because: 'you said "a short run"', at: '2026-12-20T10:00:00Z', values: { agentMaxSteps: 5 } } as never, agentMaxSteps: 5 }, { inWorkflowNode: true });
		try {
			const panelText = el.textContent!;
			for (const gone of ['The model you pick is the strongest one used', 'Reading is not limited', 'Commands run with your own permissions', 'Each limit can be "No limit"', 'When set: at least', 'The answer is what later cards get', 'goes back to the agent to fix', 'except the ones whose names look like secrets']) {
				assert.ok(!panelText.includes(gone), `not on the panel: ${gone}`);
			}
			const roles = ['ai-agent-model-info', 'ai-agent-scope-info', 'ai-agent-folders-info', 'ai-agent-limits-info', 'ai-agent-format-info'];
			const texts: Record<string, string> = {};
			for (const role of roles) {
				const btn = el.querySelector<HTMLButtonElement>(`button[data-role="${role}"]`)!;
				assert.ok(btn, role);
				assert.ok(btn.getAttribute('aria-label'), `${role} has an aria-label`);
				btn.click();
				texts[role] = popup()!.textContent!;
				await tick();
				closePopup();
			}
			assert.ok(texts['ai-agent-model-info'].includes('The model you pick is the strongest one used'));
			assert.ok(texts['ai-agent-scope-info'].includes('Reading is not limited') && texts['ai-agent-scope-info'].includes('In a workflow node'));
			assert.ok(texts['ai-agent-folders-info'].includes('Commands run with your own permissions') && texts['ai-agent-folders-info'].includes('except the ones whose names look like secrets'));
			assert.ok(texts['ai-agent-limits-info'].includes('Each limit can be "No limit"') && texts['ai-agent-limits-info'].includes('When set: at least'));
			assert.ok(texts['ai-agent-format-info'].includes('The answer is what later cards get') && texts['ai-agent-format-info'].includes('goes back to the agent to fix'));
			// the one short line that helps decide stays
			assert.ok(panelText.includes('Files and commands work only inside these folders.'));
		} finally {
			dispose();
		}
	});

	test('a {card} in the Rules reaches the model filled in, secrets masked (the run fills rules like the goal)', () => {
		const secret = 'sk-proj-UI183secretABCDEFGHIJKLMNOPQRS';
		const rules = 'Follow the notes: {Build notes}';
		// what the runtime does with the rules (ticketWorkflowRuntime: interpolate with forAi = aiAgentValueForGoal)
		const filled = rules.replace('{Build notes}', aiAgentValueForGoal(`NOTES-183 api_key=${secret}`));
		assert.deepStrictEqual(unresolvedCardTitles([rules], [filled], ['Build notes']), []);
		assert.deepStrictEqual(unresolvedCardTitles([rules], [rules], ['Build notes']), ['Build notes'], 'an unfilled {card} in the rules stops the run');
		const config = effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'x', agentInstructions: rules }), {});
		const prompt = buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: filled }, []);
		assert.ok(prompt.includes('=== RULES FROM THE USER ===\nFollow the notes: NOTES-183 api_key='), prompt.slice(-300));
		assert.ok(!prompt.includes(secret), 'the secret is masked');
	});
});
