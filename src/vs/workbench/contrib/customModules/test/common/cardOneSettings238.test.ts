/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { promptCardSettings, promptValueAfterRun, PROMPT_FALLBACK_MODEL } from '../../common/promptCardSettings.js';
import { ttsCardSettings, ttsModelLabel, ttsOwnSettings, ttsTargetOf, ttsValueAfterRun } from '../../common/ttsCardSettings.js';
import { pythonCodeOfValue, pythonValueAfterRun, pythonValueObject } from '../../common/pythonCardValue.js';
import { aiWrittenCardValue, freestyleCardSettings, freestyleValueForRun, mergeStructureEdit, splitFreestyleCardValue, voiceNoteContent } from '../../common/freestyleCardSettings.js';
import { runnableCardTexts } from '../../common/selfContainedInputs.js';

/*
 * CI-238 (ANYAG-0998): a card's settings have one place and one rule; what the card shows is what runs. Item numbers are
 * the ticket's.
 */
suite('CI-238 one set of card settings', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// ---------------- 1. AI Prompt ----------------
	const promptTemplate = { targetProvider: 'custom-openai', targetModel: 'ci238-gpu', targetCredentialId: 'cred-gpu', defaultContent: 'You are the new instructions.' };
	// what an older run wrote into the value every time: the model and Pre-injected prompt of that time
	const frozenByRun = { userPrompt: 'Summarize.', userPrompts: ['Summarize.'], preInjectedPrompt: 'You are the OLD instructions.', prompt: 'You are the OLD instructions.\n\n--- [USER PROMPT / INSTRUCTIONS] ---\nSummarize.', targetModel: 'ci238-paid', targetProvider: 'aliyun', output: 'old answer', lastExecuted: '2026-12-20T00:00:00Z' };

	test('1. a copy an older run froze into the value never wins: the template\'s model, key and Pre-injected prompt', () => {
		const s = promptCardSettings(promptTemplate, JSON.stringify(frozenByRun), false, undefined);
		assert.deepStrictEqual(s, { provider: 'custom-openai', model: 'ci238-gpu', credentialId: 'cred-gpu', ticketTarget: false, preInjectedPrompt: 'You are the new instructions.', thinking: 'default', ticketPreInjected: false });
	});

	test('1. the ticket\'s own choice: provider, model AND key from the ticket (never the ticket model with the template key)', () => {
		const own = { ...frozenByRun, userCustomizedTarget: true, targetProvider: 'aliyun', targetModel: 'qwen-flash' };
		const s = promptCardSettings(promptTemplate, own, false, undefined);
		assert.strictEqual(s.model, 'qwen-flash');
		assert.strictEqual(s.provider, 'aliyun');
		assert.strictEqual(s.credentialId, undefined, 'not the template\'s cred-gpu');
		assert.strictEqual(s.ticketTarget, true);
		const withKey = promptCardSettings(promptTemplate, { ...own, targetCredentialId: 'cred-aliyun' }, false, undefined);
		assert.strictEqual(withKey.credentialId, 'cred-aliyun');
	});

	test('1. the ticket\'s own Pre-injected prompt counts only with its flag', () => {
		assert.strictEqual(promptCardSettings(promptTemplate, { preInjectedPrompt: 'Mine.', preInjectedCustomized: true }, false, undefined).preInjectedPrompt, 'Mine.');
		assert.strictEqual(promptCardSettings(promptTemplate, { preInjectedPrompt: 'Mine.' }, false, undefined).preInjectedPrompt, 'You are the new instructions.');
	});

	test('1. Freestyle: the structure wins; a value choice only where the structure has none', () => {
		const own = { userCustomizedTarget: true, targetProvider: 'aliyun', targetModel: 'qwen-flash', preInjectedPrompt: 'Mine.', preInjectedCustomized: true };
		const s = promptCardSettings(promptTemplate, own, true, undefined);
		assert.strictEqual(s.model, 'ci238-gpu');
		assert.strictEqual(s.preInjectedPrompt, 'You are the new instructions.');
		const empty = promptCardSettings({}, own, true, undefined);
		assert.strictEqual(empty.model, 'qwen-flash');
		assert.strictEqual(empty.preInjectedPrompt, 'Mine.');
	});

	test('1. no model anywhere: the Default Model (with its provider), else the one fallback', () => {
		assert.deepStrictEqual(promptCardSettings({}, undefined, false, { providerId: 'aliyun', modelId: 'qwen-def' }).provider, 'aliyun');
		assert.strictEqual(promptCardSettings({}, undefined, false, { providerId: 'aliyun', modelId: 'qwen-def' }).model, 'qwen-def');
		assert.strictEqual(promptCardSettings({}, undefined, false, undefined).model, PROMPT_FALLBACK_MODEL);
		assert.strictEqual(promptCardSettings({}, undefined, false, undefined).provider, undefined);
	});

	test('1. a run writes only its result: no model, provider or Pre-injected prompt copied into the value', () => {
		const after = promptValueAfterRun(promptTemplate, JSON.stringify(frozenByRun), { output: 'new answer', lastExecuted: 'now', lastSentPayload: { model: 'ci238-gpu' } }, false);
		assert.strictEqual(after.output, 'new answer');
		assert.strictEqual(after.userPrompt, 'Summarize.', 'the user\'s prompt stays');
		for (const k of ['targetModel', 'targetProvider', 'preInjectedPrompt', 'prompt']) {
			assert.strictEqual(after[k], undefined, `${k} is not in the value`);
		}
		// the run after it still uses the template's model
		assert.strictEqual(promptCardSettings(promptTemplate, after, false, undefined).model, 'ci238-gpu');
		// a ticket's own choice stays as it is
		const own = promptValueAfterRun(promptTemplate, { userCustomizedTarget: true, targetModel: 'qwen-flash', userPrompts: ['x'] }, { output: 'a' }, false);
		assert.strictEqual(own.targetModel, 'qwen-flash');
		// an old value whose only prompt is `prompt` keeps it (it is the user's prompt there)
		assert.strictEqual(promptValueAfterRun(promptTemplate, { prompt: 'Only this.' }, { output: 'a' }, false).prompt, 'Only this.');
	});

	// ---------------- 2. TTS ----------------
	const ttsTemplate = { targetProvider: 'aliyun', targetModel: 'qwen-tts', targetCredentialId: 'cred-a', ttsVoice: 'Cherry', ttsFormat: 'wav' };
	const ttsFrozenByRun = { text: 'Hello', displayText: '', ttsShowSpeechTextInTicket: false, targetCredentialId: 'cred-old', targetProvider: 'gemini', targetModel: 'gemini-tts', ttsFormat: 'mp3', ttsVoice: 'Kore', ttsLanguage: '', ttsAutoPlay: false, audioFileName: 'a.mp3', audioRelativePath: 'attachments/a.mp3', lastGenerated: 'x', lastSynthesizedText: 'Hello' };

	test('2. TTS: a value written by a run keeps no settings (the template\'s apply)', () => {
		const s = ttsCardSettings(ttsTemplate, ttsFrozenByRun, false);
		assert.strictEqual(s.targetModel, 'qwen-tts');
		assert.strictEqual(s.targetCredentialId, 'cred-a');
		assert.strictEqual(s.ttsVoice, 'Cherry');
		assert.strictEqual(s.ttsFormat, 'wav');
	});

	test('2. TTS: own settings count with ttsCustomized (or an older page save), key / provider / model / voice together', () => {
		const own = ttsCardSettings(ttsTemplate, { ttsCustomized: true, targetModel: 'qwen-tts-2' }, false);
		assert.strictEqual(own.targetModel, 'qwen-tts-2');
		assert.strictEqual(own.targetCredentialId, '', 'not the template\'s key with this ticket\'s model');
		assert.strictEqual(own.targetProvider, 'gemini');
		const olderPage = ttsCardSettings(ttsTemplate, { ...ttsFrozenByRun, ttsPlaybackRate: 1.25 }, false);
		assert.strictEqual(olderPage.targetModel, 'gemini-tts');
		assert.strictEqual(olderPage.ttsPlaybackRate, 1.25);
	});

	test('2. TTS: the page keeps only what differs from the template; a run writes only the audio', () => {
		const shown = ttsCardSettings(ttsTemplate, undefined, false);
		assert.strictEqual(ttsOwnSettings(ttsTemplate, shown), undefined);
		const changed = ttsOwnSettings(ttsTemplate, { ...shown, ttsVoice: 'Ethan' });
		assert.deepStrictEqual(Object.keys(changed ?? {}).sort(), ['targetCredentialId', 'targetModel', 'targetProvider', 'ttsVoice']);
		const after = ttsValueAfterRun(ttsTemplate, ttsFrozenByRun, { audioFileName: 'b.wav', audioRelativePath: 'attachments/b.wav', lastGenerated: 'y', lastSynthesizedText: 'Hello' }, false);
		assert.deepStrictEqual(Object.keys(after).sort(), ['audioFileName', 'audioRelativePath', 'displayText', 'lastGenerated', 'lastSynthesizedText', 'text']);
		assert.strictEqual(ttsCardSettings(ttsTemplate, after, false).targetModel, 'qwen-tts');
	});

	test('2. TTS Freestyle: the structure\'s settings; a value copy only fills what it lacks', () => {
		assert.strictEqual(ttsCardSettings(ttsTemplate, { ...ttsFrozenByRun, ttsCustomized: true }, true).targetModel, 'qwen-tts');
		assert.strictEqual(ttsCardSettings({ ttsVoice: 'Cherry' }, { ttsLanguage: 'English' }, true).ttsLanguage, 'English');
	});

	test('CI-298 TTS: the card\'s own model as stored, else the Speech Model, else nobody speaks', () => {
		const speech = { providerId: 'aliyun', modelId: 'qwen-s', credentialId: 'cred-s', voice: 'Serena' };
		const own = ttsCardSettings(ttsTemplate, undefined, false);
		assert.deepStrictEqual(ttsTargetOf(own, speech), { targetCredentialId: 'cred-a', targetProvider: 'aliyun', targetModel: 'qwen-tts', ttsVoice: 'Cherry' });
		assert.deepStrictEqual(ttsTargetOf(own, undefined), ttsTargetOf(own, speech));
		const empty = ttsCardSettings({}, undefined, false);
		assert.deepStrictEqual([empty.targetModel, empty.ttsVoice], ['', '']);
		assert.deepStrictEqual(ttsTargetOf(empty, speech), { targetCredentialId: 'cred-s', targetProvider: 'aliyun', targetModel: 'qwen-s', ttsVoice: 'Serena' });
		assert.strictEqual(ttsTargetOf({ ttsVoice: 'Kore' }, speech)?.ttsVoice, 'Serena', 'a voice of another provider does not count');
		assert.strictEqual(ttsTargetOf({ ttsVoice: 'Ethan' }, speech)?.ttsVoice, 'Ethan');
		assert.strictEqual(ttsTargetOf(empty, undefined), undefined);
		assert.strictEqual(ttsOwnSettings({}, empty), undefined, 'the Speech Model is never saved into the card');
		assert.deepStrictEqual([ttsModelLabel('m', speech), ttsModelLabel('', speech), ttsModelLabel('', undefined)], ['m', 'Speech Model (qwen-s)', 'Pick a model']);
	});

	// ---------------- 3. Python ----------------
	test('3. Python: one code key: `code` wins, `pythonCode` is read only without it; a run and a save keep only `code`', () => {
		assert.strictEqual(pythonCodeOfValue({ code: 'new()', pythonCode: 'old()' }), 'new()');
		assert.strictEqual(pythonCodeOfValue({ pythonCode: 'old()' }), 'old()');
		assert.strictEqual(pythonCodeOfValue(pythonValueObject('print(1)')), 'print(1)');
		const after = pythonValueAfterRun(JSON.stringify({ code: 'new()', pythonCode: 'old()', locked: true, pythonPath: '' }), { output: 'ok', exitCode: 0 });
		assert.deepStrictEqual(after, { code: 'new()', locked: true, pythonPath: '', output: 'ok', exitCode: 0 });
		assert.deepStrictEqual(pythonValueAfterRun(JSON.stringify({ pythonCode: 'old()' }), { output: 'x' }), { code: 'old()', output: 'x' });
		// a run never copies the template's code into the value
		assert.deepStrictEqual(pythonValueAfterRun(undefined, { output: 'x' }), { output: 'x' });
	});

	// ---------------- 4. Component settings dialog ----------------
	test('4. the dialog applies only its own changes to the structure as it is now', () => {
		const original: ICustomModule = { id: 'freestyle', name: 'Freestyle', fields: [{ id: 'shell_1', label: 'Build', type: 'shell', shellScript: 'make' }, { id: 'ai_agent_1', label: 'Agent', type: 'ai_agent', agentEffort: 'medium' }] } as ICustomModule;
		const edited: ICustomModule = JSON.parse(JSON.stringify(original));
		edited.fields![0].shellScript = 'make all';
		// meanwhile an AI changed the other card and a run saved Always allow
		const current: ICustomModule = JSON.parse(JSON.stringify(original));
		Object.assign(current.fields![1], { agentEffort: 'high', agentTools: ['files.read'] });
		const merged = mergeStructureEdit(original, edited, current);
		assert.strictEqual(merged.fields![0].shellScript, 'make all');
		assert.strictEqual(merged.fields![1].agentEffort, 'high');
		assert.deepStrictEqual(merged.fields![1].agentTools, ['files.read']);
	});

	// ---------------- 7. Freestyle cards of other types ----------------
	test('7. Freestyle Shell / Check / Git / Schedule / Quiz / Table: a setting copy in the value never wins', () => {
		const shell = { shellScript: 'echo structure', shellTimeoutSec: 30 };
		const value = JSON.stringify({ shellScript: 'echo stale', shellCwd: '/tmp', shellLastResult: { ok: true } });
		const read = JSON.parse(freestyleValueForRun('shell', shell, value));
		assert.deepStrictEqual(read, { shellCwd: '/tmp', shellLastResult: { ok: true } }, 'the structure\'s script; a cwd only the value has still fills in');
		assert.deepStrictEqual(freestyleCardSettings('shell', shell, value), { shellScript: 'echo structure', shellCwd: '/tmp', shellTimeoutSec: 30 });
		assert.strictEqual(freestyleValueForRun('table', { tableAutoWriteDb: false }, { autoWriteDb: true, rows: [] }).autoWriteDb, undefined);
		assert.deepStrictEqual(freestyleCardSettings('check', { checkValue: '{x}' }, { checkValue: '{old}', checkLastResult: { passed: true } }), { checkValue: '{x}' });
	});

	test('7. a Freestyle panel save: settings to the structure (unset ones removed), the rest to the value', () => {
		const split = splitFreestyleCardValue('git', { gitCommand: 'pull', gitBranch: '', gitLastResult: { ok: true } });
		assert.strictEqual(split.structure.gitCommand, 'pull');
		assert.ok(Object.keys(split.structure).includes('gitBranch') && split.structure.gitBranch === undefined);
		assert.deepStrictEqual(split.value, { gitLastResult: { ok: true } });
		const quiz = splitFreestyleCardValue('quiz', { quizQuestions: [{ id: 'q1' }], quizAttempts: 2 });
		assert.deepStrictEqual(quiz.value, { quizAttempts: 2 });
		assert.deepStrictEqual(quiz.structure.quizQuestions, [{ id: 'q1' }]);
	});

	test('7. Voice Note: the ticket\'s recordings (its value) win for the page and a run alike', () => {
		const field = { voiceClips: [{ id: 'template' }], voiceTranscript: 'template words' };
		assert.deepStrictEqual(voiceNoteContent(field, JSON.stringify({ voiceClips: [{ id: 'mine' }] })).clips, [{ id: 'mine' }]);
		assert.strictEqual(voiceNoteContent(field, undefined).transcript, 'template words');
	});

	test('1/2/7. an AI writing a card value follows the card\'s rule', () => {
		assert.strictEqual(aiWrittenCardValue('prompt', { targetModel: 'm' }, false).value.userCustomizedTarget, true);
		assert.strictEqual(aiWrittenCardValue('prompt', { preInjectedPrompt: 'p' }, false).value.preInjectedCustomized, true);
		assert.strictEqual(aiWrittenCardValue('tts', { ttsVoice: 'v' }, false).value.ttsCustomized, true);
		const fsPrompt = aiWrittenCardValue('prompt', { targetModel: 'm', userPrompts: ['a'] }, true);
		assert.deepStrictEqual(fsPrompt.value, { userPrompts: ['a'] });
		assert.strictEqual(fsPrompt.structurePatch?.targetModel, 'm');
		const fsShell = aiWrittenCardValue('shell', { shellScript: 'ls' }, true);
		assert.deepStrictEqual(fsShell, { value: {}, structurePatch: { shellScript: 'ls' } });
	});

	// ---------------- 8. selfContainedInputs ----------------
	test('8. the {variables} check reads a card the way its run does', () => {
		const agent = { id: 'a', label: 'Agent', type: 'ai_agent', agentGoal: 'Use {new_input}.' };
		const stale = JSON.stringify({ agentGoal: 'Use {old_input}.' });
		assert.deepStrictEqual(runnableCardTexts(agent as never, stale, true), ['Use {new_input}.'], 'Freestyle: the structure\'s goal');
		assert.deepStrictEqual(runnableCardTexts(agent as never, stale, false), ['Use {old_input}.'], 'template ticket: the ticket\'s own goal');
		const prompt = { id: 'p', label: 'P', type: 'prompt', defaultContent: 'New {a}.' };
		assert.ok(runnableCardTexts(prompt as never, JSON.stringify({ preInjectedPrompt: 'Old {b}.' }), false).includes('New {a}.'));
		const py = { id: 'py', label: 'Py', type: 'python', pythonCode: 'x = 1' };
		const texts = runnableCardTexts(py as never, JSON.stringify({ code: 'print({c})', pythonCode: 'print({d})' }), false);
		assert.ok(texts.includes('print({c})') && !texts.includes('print({d})'), JSON.stringify(texts));
	});
});
