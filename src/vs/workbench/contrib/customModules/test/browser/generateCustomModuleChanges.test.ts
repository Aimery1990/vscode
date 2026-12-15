/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { GenerateCustomModuleTool } from '../../browser/tools/customModuleTools.js';

/*
 * ANYAG-0371: generateCustomModule makes every input that is not applied visible (an error, or changes.ignored) and
 * reports exactly which cards were added / changed / removed.
 */

function savedTemplate(): ICustomModule {
	return {
		id: 'expense',
		name: 'Expense',
		color: '#10b981',
		fields: [
			{ id: 'title', label: 'Title', type: 'text', required: true },
			{ id: 'amount', label: 'Amount', type: 'number', precision: 2 },
			{ id: 'notes', label: 'Notes', type: 'textarea' }
		]
	};
}

function createTool(stored: ICustomModule[]) {
	const saved: ICustomModule[][] = [];
	const modules = {
		getCustomModules: async () => JSON.parse(JSON.stringify(stored)),
		saveCustomModules: async (mods: ICustomModule[]) => { saved.push(JSON.parse(JSON.stringify(mods))); },
		openSchemaDesigner: async () => { }
	} as unknown as ICustomModulesService;
	const explorer = { getWorkspaces: async () => [] } as unknown as IWorkspacesExplorerService;
	return { tool: new GenerateCustomModuleTool(modules, explorer), saved };
}

async function invoke(tool: GenerateCustomModuleTool, parameters: object): Promise<IToolResult> {
	return tool.invoke({ parameters } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
}

function json(result: IToolResult) {
	const part = result.content[0];
	return JSON.parse(part && part.kind === 'text' ? part.value : '{}');
}

suite('ANYAG-0371 generateCustomModule: ignored inputs are visible, the result names every change', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a card without id, label or type is an error and nothing is saved', async () => {
		for (const card of [{ label: 'Amount', type: 'number' }, { id: 'amount', type: 'number' }, { id: 'amount', label: 'Amount' }]) {
			const { tool, saved } = createTool([savedTemplate()]);
			const res = await invoke(tool, { module_id: 'expense', auto_open: false, fields: [card] });
			assert.match(String(res.toolResultError), /fields\[0\].* is missing '(id|label|type)': every card needs id, label and type/, JSON.stringify(card));
			assert.strictEqual(saved.length, 0);
		}
	});

	test('two cards with the same id, an unknown status category, an invalid storage_scope: errors, nothing saved', async () => {
		const cases: [object, RegExp][] = [
			[{ fields: [{ id: 'a', label: 'A', type: 'text' }, { id: 'a', label: 'B', type: 'text' }] }, /has the same id 'a' as card 'A'/],
			[{ statuses: [{ id: 'review', label: 'Review', color: '#123456', category: 'Reviewing' }] }, /category 'Reviewing' is not valid\. Use one of: Todo, In Progress, Done, Blocked, Error, Archived, Removed/],
			[{ storage_scope: 'local' }, /Invalid storage_scope 'local': use 'global' or 'workspace'/],
			[{ fields: { id: 'a' } }, /'fields' must be an array/]
		];
		for (const [extra, expected] of cases) {
			const { tool, saved } = createTool([savedTemplate()]);
			const res = await invoke(tool, { module_id: 'expense', auto_open: false, ...extra });
			assert.match(String(res.toolResultError), expected);
			assert.strictEqual(saved.length, 0);
		}
	});

	test('a status category in another case is accepted', async () => {
		const { tool, saved } = createTool([savedTemplate()]);
		const res = await invoke(tool, { module_id: 'expense', auto_open: false, statuses: [{ id: 'wip', label: 'WIP', color: '#123456', category: 'in progress' }] });
		assert.strictEqual(res.toolResultError, undefined);
		assert.strictEqual(saved[0][0].statuses?.[0].category, 'In Progress');
		assert.deepStrictEqual(json(res).changes.settings_changed, ['statuses']);
	});

	test('fields replace the card list: added, changed, removed and unchanged cards are reported', async () => {
		const { tool, saved } = createTool([savedTemplate()]);
		const res = await invoke(tool, {
			module_id: 'expense', auto_open: false,
			fields: [
				{ id: 'amount', label: 'Amount', type: 'number', unit: '$' },
				{ id: 'run', label: 'Run Script', type: 'shell', config: { shellScript: 'echo hi', shellTimeoutSec: 30 } }
			]
		});
		assert.strictEqual(res.toolResultError, undefined);
		assert.deepStrictEqual(saved[0][0].fields?.map(f => f.id), ['title', 'amount', 'run']);
		const changes = json(res).changes;
		assert.deepStrictEqual(changes.cards, {
			added: ['Run Script (run, shell)'],
			changed: ['Amount (amount, number)'],
			removed: ['Notes (notes, textarea)'],
			unchanged: ['Title (title, text)']
		});
		assert.deepStrictEqual(changes.ignored, []);
		assert.match(String(res.toolResultMessage), /cards: 1 added, 1 changed, 1 removed/);
	});

	test('omitted fields keep every card; only the sent settings change', async () => {
		const { tool, saved } = createTool([savedTemplate()]);
		const res = await invoke(tool, { module_id: 'expense', auto_open: false, type_prompt: 'Check totals.' });
		assert.deepStrictEqual(saved[0][0].fields, savedTemplate().fields);
		const changes = json(res).changes;
		assert.match(changes.cards, /^unchanged/);
		assert.deepStrictEqual(changes.settings_changed, ['type_prompt']);
	});

	test('keys a card type does not use, a Title card, a kept label and an invalid color are listed in changes.ignored', async () => {
		const { tool, saved } = createTool([savedTemplate()]);
		const res = await invoke(tool, {
			module_id: 'expense', auto_open: false, color: 'green',
			fields: [
				{ id: 'title', label: 'Title', type: 'text' },
				{ id: 'amount', label: 'Total', type: 'number' },
				{ id: 'run', label: 'Run', type: 'shell', command: 'ls', shellScript: 'ls' }
			]
		});
		assert.strictEqual(res.toolResultError, undefined);
		const ignored: string[] = json(res).changes.ignored;
		assert.ok(ignored.some(l => /^color 'green' is not a hex color like #10b981; kept #10b981\.$/.test(l)), ignored.join('\n'));
		assert.ok(ignored.some(l => /fields\[0\] 'Title': ignored; the Title card is always the first card/.test(l)), ignored.join('\n'));
		assert.ok(ignored.some(l => /fields\[2\] 'Run': ignored 'command' \(not used for type shell; the keys it uses: .*shellScript/.test(l)), ignored.join('\n'));
		assert.ok(ignored.some(l => /"Amount" kept its name/.test(l)), ignored.join('\n'));
		// the settings it does use are applied
		assert.strictEqual(saved[0][0].fields?.find(f => f.id === 'run')?.shellScript, 'ls');
		assert.match(String(res.toolResultMessage), /Not applied: /);
	});

	test('a new template reports every card as added', async () => {
		const { tool } = createTool([]);
		const res = await invoke(tool, { module_id: 'trip', module_name: 'Trip', auto_open: false, fields: [{ id: 'city', label: 'City', type: 'text' }] });
		assert.deepStrictEqual(json(res).changes.cards.added, ['Title (title, text)', 'Inputs (inputs, parameters)', 'City (city, text)', 'Output (output, output)'], 'CI-166: a new template also gets an Inputs and an Output card');
	});

	test('CI-123b: a new Data Table card is saved with tableAutoWriteDb false; a given value or an existing table keeps its value', async () => {
		const { tool, saved } = createTool([{ ...savedTemplate(), fields: [...savedTemplate().fields!, { id: 'old_jobs', label: 'Old Jobs', type: 'table' }] }]);
		await invoke(tool, {
			module_id: 'expense', auto_open: false, fields: [
				...savedTemplate().fields!.filter(f => f.id !== 'title'),
				{ id: 'jobs', label: 'Jobs', type: 'table' },
				{ id: 'auto_jobs', label: 'Auto Jobs', type: 'table', config: { tableAutoWriteDb: true } },
				{ id: 'old_jobs', label: 'Old Jobs', type: 'table' }
			]
		});
		const fields = saved[0][0].fields!;
		assert.strictEqual(fields.find(f => f.id === 'jobs')?.tableAutoWriteDb, false);
		assert.strictEqual(fields.find(f => f.id === 'auto_jobs')?.tableAutoWriteDb, true);
		assert.strictEqual(fields.find(f => f.id === 'old_jobs')?.tableAutoWriteDb, undefined, 'an existing card is not rewritten');
	});

	test('CI-150: a save keeps the data and settings the author left in the template (audio, rows, cached rows, response, model, In-Ticket JSON Only)', async () => {
		const audio = `data:audio/wav;base64,${'UklGRg'.repeat(100)}`;
		const rows = [{ job: 'Author row' }];
		const template: ICustomModule = {
			...savedTemplate(), fields: [...savedTemplate().fields!,
			{ id: 'speak', label: 'Speak', type: 'tts', ttsVoice: 'Kore', ttsAudioDataUrl: audio },
			{ id: 'jobs', label: 'Jobs', type: 'table', tableDbEngine: 'none', tableRows: rows, lastQueryRows: rows } as ICustomField,
			{ id: 'api', label: 'API', type: 'http_request', httpResponseBody: '{"a":1}', httpResponseStatus: 200 } as ICustomField,
			{ id: 'ask', label: 'Ask', type: 'prompt', targetProvider: 'openai', targetModel: 'gpt-4o-mini' }]
		};
		const { tool, saved } = createTool([template]);
		const res = await invoke(tool, { module_id: 'expense', description: 'changed', auto_open: false, fields: template.fields!.filter(f => f.id !== 'title').map(f => ({ id: f.id, label: f.label, type: f.type })) });
		assert.ok(!res.toolResultError, String(res.toolResultError));
		const byId = Object.fromEntries(saved[0][0].fields!.map(f => [f.id, f as ICustomField & Record<string, unknown>]));
		assert.strictEqual(byId.speak.ttsAudioDataUrl, audio);
		assert.strictEqual(byId.jobs.tableDbEngine, 'none');
		assert.deepStrictEqual(byId.jobs.tableRows, rows);
		assert.deepStrictEqual(byId.jobs.lastQueryRows, rows);
		assert.strictEqual(byId.api.httpResponseBody, '{"a":1}');
		assert.strictEqual(byId.ask.targetModel, 'gpt-4o-mini');
	});
});
