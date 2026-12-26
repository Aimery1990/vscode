/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildProjectIndex, IIndexFs, IProjectIndex } from '../../../../../platform/projectMap/common/projectMapIndex.js';
import { closestFile, closestSymbol, IReferenceQuery, resolveReferences } from '../../../../../platform/projectMap/common/projectReferences.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig } from '../../common/aiAgentConfig.js';
import { AiAgentPermissionId } from '../../common/aiAgentToolGroups.js';
import { formatAiAgentStep } from '../../common/aiAgentOutput.js';
import { codeWordsOf, extractReferences, judgeReferences, looksLikeCode, mergeReferenceAnswers, REFERENCE_CHECK, referenceCheckMessage, referenceQuery, referenceStepText } from '../../common/referenceCheck.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-201 (ANYAG-0871): the reference check. The paths and code names an AI Agent wrote (final answer + the documents it
 * wrote) are looked up in the project map, no model call; wrong ones go back to the agent (at most 2 rounds), then a note.
 * The real case: a design document named `customModules/browser/componentPalette.ts` (the file is in common/).
 */

/** A small project in memory (relative path -> text). */
const PROJECT: Record<string, string> = {
	'src/vs/workbench/contrib/market/common/marketCatalog.ts': 'export interface IMarketComponentEntry {\n\tid: string;\n}\n\nexport function toEntry(x: string): IMarketComponentEntry {\n\treturn { id: x };\n}\n\nexport const COMPONENT_TAGS = [\'a\'];\n',
	'src/vs/workbench/contrib/customModules/common/componentPalette.ts': 'export function paletteEntries(): string[] {\n\treturn [];\n}\n',
	'src/vs/workbench/contrib/customModules/browser/customModuleSchemaEditor.ts': 'export class CustomModuleSchemaEditor {\n\trender(): void { }\n}\n',
	// componentPalette is only an identifier in this file (copied from entityDetailEditor.ts)
	'src/vs/workbench/contrib/workspacesExplorer/browser/entityDetailEditor.ts': 'export class EntityDetailEditor {\n\tprivate componentPalette: string[] = [];\n\tprivate _addAttachmentFiles(): void { }\n}\n',
	'src/vs/workbench/contrib/quickNotes/browser/quickNotesConversionService.ts': Array.from({ length: 40 }, (_, i) => `// line ${i + 1}`).join('\n'),
	'src/vs/base/browser/markdownRenderer.ts': 'export function renderMarkdown(): void { }\n'
};

class MemoryFs implements IIndexFs {
	readonly sep = '/';
	constructor(private readonly root: string, private readonly files: Record<string, string>) { }
	async readdir(dir: string) {
		const prefix = dir === this.root ? '' : `${dir.slice(this.root.length + 1)}/`;
		const out = new Map<string, 'file' | 'dir'>();
		for (const p of Object.keys(this.files)) {
			if (p.startsWith(prefix)) {
				const rest = p.slice(prefix.length);
				const slash = rest.indexOf('/');
				out.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? 'file' : 'dir');
			}
		}
		return [...out].map(([name, kind]) => ({ name, kind }));
	}
	async stat(path: string) {
		const t = this.files[path.slice(this.root.length + 1)];
		return t === undefined ? undefined : { size: t.length, mtime: 1 };
	}
	async read(path: string) {
		const t = this.files[path.slice(this.root.length + 1)];
		return t === undefined ? undefined : new TextEncoder().encode(t);
	}
}

async function indexOf(files: Record<string, string> = PROJECT, root = '/proj'): Promise<IProjectIndex> {
	return (await buildProjectIndex(new MemoryFs(root, files), root, { isSecret: () => false, now: 1 })).index;
}

/** The design document of the real case (lines copied from docs/design_reader_component.md, shortened). */
const DESIGN = [
	'# Reader design',
	'',
	'## 4. Reuse',
	'',
	'1. `market/common/marketCatalog.ts` - `IMarketComponentEntry`(105-130) / `toEntry`: add an entry; `COMPONENT_TAGS` gets `reader`.',
	'2. `vs/base/browser/markdownRenderer.ts` `renderMarkdown` - Markdown to HTML.',
	'3. quickNotesConversionService.ts:12-30 creates the ticket.',
	'4. See https://github.com/x/y/blob/main/src/notThere.ts and Node.js docs; call `window.show()` with `prompt`.',
	'',
	'## 5. Files',
	'',
	'新建（`src/vs/workbench/contrib/reader/`）：',
	'',
	'1. `common/reader.ts` - `IReaderCardValue` and helpers.',
	'2. `browser/readerWidget.ts` - the widget.',
	'',
	'修改：',
	'',
	'1. `customModules/browser/componentPalette.ts`（:197 附近）- list reader in the palette.',
	'2. `common/reader.ts` is imported by `workbench.common.main.ts`.',
	'3. `customModules/browser/customModuleSchemaEditor.ts` - `CustomModuleSchemaEditor.renderReaderSettings()`.',
	'',
	'```ts',
	'export interface IReaderClip { file: string }',
	'```',
	'Uses `IReaderClip` and a new helper `readerHelper` (new).'
].join('\n');

suite('CI-201 reference check', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('extraction: paths (relative, bare, path:line, path (:N)), backticked names, Class.method, name(); URLs, plain words and Node.js are not references', () => {
		const refs = extractReferences([{ name: 'docs/design.md', text: DESIGN }]);
		const paths = refs.filter(r => r.kind === 'path').map(r => `${r.path}${r.line ? `@${r.line}` : ''}#${r.sourceLine}`);
		assert.deepStrictEqual(paths, [
			'market/common/marketCatalog.ts#5',
			'vs/base/browser/markdownRenderer.ts#6',
			'quickNotesConversionService.ts@30#7',
			'customModules/browser/componentPalette.ts@197#19',
			'workbench.common.main.ts#20',
			'customModules/browser/customModuleSchemaEditor.ts#21'
		]);
		const names = refs.filter(r => r.kind === 'name').map(r => r.parts!.join('.'));
		assert.deepStrictEqual(names, ['IMarketComponentEntry', 'toEntry', 'COMPONENT_TAGS', 'renderMarkdown', 'CustomModuleSchemaEditor.renderReaderSettings']);
		// `window.show()`: window is a global, show is short; `prompt`, `reader`: plain words
		assert.ok(!names.some(n => /show|prompt|reader$/.test(n)));
		assert.ok(looksLikeCode('getTicketTypes') && looksLikeCode('IQuickNotesService') && looksLikeCode('media_player') && looksLikeCode('DEFAULT_INSTALLED') && !looksLikeCode('reader') && !looksLikeCode('Note') && !looksLikeCode('JSON'));
		// the line of a path is the end of its range
		assert.strictEqual(refs.find(r => r.path === 'quickNotesConversionService.ts')!.text, 'quickNotesConversionService.ts:12-30');
	});

	test('new files are not checked: a 新建 / "New files" list, "new" on the line, code a fenced block declares, files the run created, names from the goal and tool names', () => {
		const refs = extractReferences([{ name: 'd.md', text: DESIGN }]);
		// common/reader.ts and readerWidget.ts are planned (also where 修改 mentions common/reader.ts again)
		assert.ok(!refs.some(r => /reader\.ts|readerWidget/.test(r.text)));
		assert.ok(!refs.some(r => r.parts?.includes('IReaderCardValue') || r.parts?.includes('IReaderClip') || r.parts?.includes('readerHelper')));
		const en = extractReferences([{ name: 'a', text: '## New files\n\n- `src/app/orderExport.ts`\n\n## Changes\n\n- `src/app/orderService.ts` calls `exportOrders()`.\n- Add `src/app/extra.ts` (new file).' }]);
		assert.deepStrictEqual(en.map(r => r.text), ['src/app/orderService.ts', 'exportOrders()']);
		const created = extractReferences([{ name: 'a', text: 'Wrote `src/app/made.ts` and `src/app/other.ts`.' }], { created: ['/proj/src/app/made.ts'] });
		assert.deepStrictEqual(created.map(r => r.text), ['src/app/other.ts']);
		const ignored = extractReferences([{ name: 'a', text: 'Called `anyagent_read_file` on `parseOrder`, as the goal says (`legacyThing`).' }], { names: ['anyagent_read_file', ...codeWordsOf('Fix legacyThing in the shop.')] });
		assert.deepStrictEqual(ignored.map(r => r.text), ['parseOrder']);
		// the keys of a value shape the text describes are the plan's own fields (the real doc: audioClips)
		const shape = extractReferences([{ name: 'a', text: '| Card value | `{ filePath, page, audioClips: [{ file, text }] }` |\n\n`audioClips` keeps the clips; `mediaFilePath` is copied.' }]);
		assert.deepStrictEqual(shape.map(r => r.text), ['mediaFilePath']);
	});

	test('resolution: a path by any unique suffix (or the whole path), the line against the line count; a name as a symbol of the map', async () => {
		const index = await indexOf();
		const q: IReferenceQuery = { paths: [{ path: 'market/common/marketCatalog.ts' }, { path: 'contrib/market/common/marketCatalog.ts', line: 9 }, { path: 'quickNotesConversionService.ts', line: 30 }, { path: 'quickNotesConversionService.ts', line: 900 }, { path: 'src/vs/base/browser/markdownRenderer.ts' }], names: ['IMarketComponentEntry', 'toEntry', 'COMPONENT_TAGS', 'renderReaderSettings'] };
		const a = resolveReferences(index, q);
		assert.deepStrictEqual(a.paths.map(p => [p.state, p.match, p.lineOk]), [
			['found', 'src/vs/workbench/contrib/market/common/marketCatalog.ts', undefined],
			['found', 'src/vs/workbench/contrib/market/common/marketCatalog.ts', true],
			['found', 'src/vs/workbench/contrib/quickNotes/browser/quickNotesConversionService.ts', true],
			['found', 'src/vs/workbench/contrib/quickNotes/browser/quickNotesConversionService.ts', false],
			['found', 'src/vs/base/browser/markdownRenderer.ts', undefined]
		]);
		assert.deepStrictEqual(a.names.map(n => [n.name, n.state]), [['IMarketComponentEntry', 'found'], ['toEntry', 'found'], ['COMPONENT_TAGS', 'found'], ['renderReaderSettings', 'unchecked']]);
		assert.strictEqual(a.names[0].where, 'src/vs/workbench/contrib/market/common/marketCatalog.ts:1');
	});

	test('the componentPalette.ts case: customModules/browser/componentPalette.ts is not found; the closest match is customModules/common/componentPalette.ts', async () => {
		const index = await indexOf();
		const a = resolveReferences(index, { paths: [{ path: 'customModules/browser/componentPalette.ts', line: 197 }], names: [] });
		assert.deepStrictEqual(a.paths[0], { path: 'customModules/browser/componentPalette.ts', line: 197, state: 'missing', suggestion: 'src/vs/workbench/contrib/customModules/common/componentPalette.ts' });
		// a file name off by a letter is suggested too; a path into a folder the project does not have is not checked
		assert.strictEqual(closestFile(index, 'market/common/marketCatalogs.ts'), 'src/vs/workbench/contrib/market/common/marketCatalog.ts');
		// a missing name: a near spelling, else names with all its words (the real doc: pickStatus)
		const symbols = new Map([['pickTicketStatusForNote', 'q.ts:137'], ['pickDefaultTicketStatus', 'q.ts:155'], ['parseQuickNoteConversion', 'q.ts:48']]);
		assert.strictEqual(closestSymbol(symbols, 'pickStatus'), 'pickDefaultTicketStatus (q.ts:155) or pickTicketStatusForNote (q.ts:137)');
		assert.strictEqual(closestSymbol(symbols, 'parseQuickNoteConvertion'), 'parseQuickNoteConversion (q.ts:48)');
		assert.strictEqual(closestSymbol(symbols, 'IAgentsManagerService'), undefined);
		const other = resolveReferences(index, { paths: [{ path: 'scripts/anyag_autotest/run.mjs' }, { path: 'customModules/browser/notThere.ts' }], names: [] });
		assert.deepStrictEqual(other.paths.map(p => p.state), ['unchecked', 'missing']);
		// without componentPalette.ts anywhere, the map alone has no suggestion (the shared process then searches the texts:
		// "entityDetailEditor.ts, which has componentPalette", see platform/projectMap/test/node)
		const files = { ...PROJECT };
		delete files['src/vs/workbench/contrib/customModules/common/componentPalette.ts'];
		const without = resolveReferences(await indexOf(files), { paths: [{ path: 'customModules/browser/componentPalette.ts' }], names: [] });
		assert.deepStrictEqual(without.paths[0], { path: 'customModules/browser/componentPalette.ts', state: 'missing' });
	});

	test('judging and the texts: one finding per reference with every place, the message lists each wrong one with its closest match', async () => {
		const refs = extractReferences([{ name: 'docs/design.md', text: DESIGN }, { name: 'the final answer', text: 'Plan in docs/design.md; palette: `customModules/browser/componentPalette.ts`.' }]);
		const index = await indexOf();
		const first = resolveReferences(index, referenceQuery(refs));
		// the names the map has no symbol of: missing after the text search (here: decided by the test)
		const answer = { ...first, names: first.names.map(n => n.state === 'unchecked' ? { ...n, state: 'missing' as const, suggestion: 'render (src/vs/workbench/contrib/customModules/browser/customModuleSchemaEditor.ts:2)' } : n) };
		const result = judgeReferences(refs, mergeReferenceAnswers([answer]), ['the final answer', 'docs/design.md']);
		assert.deepStrictEqual(result.missing.map(f => f.ref.text), ['customModules/browser/componentPalette.ts:197', 'CustomModuleSchemaEditor.renderReaderSettings()', 'customModules/browser/componentPalette.ts']);
		assert.strictEqual(result.unchecked, 1, 'workbench.common.main.ts is in no folder of this project: not checked');
		assert.strictEqual(result.checked, 11);
		const msg = referenceCheckMessage(result);
		assert.match(msg, /^A check of the project map found code references in your work that do not exist in the folders you may use:\n1\. docs\/design\.md line 19: `customModules\/browser\/componentPalette\.ts:197` - no such file\. Did you mean src\/vs\/workbench\/contrib\/customModules\/common\/componentPalette\.ts\?\n2\. docs\/design\.md line 21: `CustomModuleSchemaEditor\.renderReaderSettings\(\)` - no code named renderReaderSettings in the folders\. Did you mean render/);
		// the same path written twice (answer without a line, doc with one) is two references; each place is listed
		assert.ok(result.findings.some(f => f.ref.text === 'customModules/browser/componentPalette.ts' && f.places[0] === 'the final answer line 1'));
		const step = referenceStepText(result, true);
		assert.match(step, /^11 checked, 3 not found \(sent back\)/);
		assert.match(step, /\nFound:\n1\. `market\/common\/marketCatalog\.ts` - src\/vs\/workbench\/contrib\/market\/common\/marketCatalog\.ts/);
	});

	// ---------------------------------------------------------------------------------------------------------------
	// the AI Agent card run (scripted model, project in memory)
	// ---------------------------------------------------------------------------------------------------------------

	const cred: IAgentCredential = { id: 'c1', name: 'Test', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['m1'] };
	const DOC = '/proj/docs/design.md';
	const GOOD = '# Plan\n\n1. `market/common/marketCatalog.ts` - `toEntry`.\n2. `vs/base/browser/markdownRenderer.ts` - `renderMarkdown`.\n3. `customModules/common/componentPalette.ts` - add the reader.\n\n## New files\n\n1. `src/vs/workbench/contrib/reader/common/reader.ts`\n';
	const BAD = GOOD.replace('customModules/common/componentPalette.ts', 'customModules/browser/componentPalette.ts').replace('`renderMarkdown`', '`renderMarkdownFast`');

	async function run(agent: ScriptedReply[], opts: { tools?: string[]; withMap?: boolean } = {}) {
		const index = await indexOf();
		let a = 0;
		const transport = new FakeLlmTransport((_r: IRecordedRequest) => agent[a++] ?? { text: 'Done.' });
		const lookups: IReferenceQuery[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'm1', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {} } } }),
				invokeTool: async (): Promise<IToolResult> => ({ content: [{ kind: 'text', value: '{"success": true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: opts.tools ?? ['files.read', 'files.create', 'files.change'], who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId: string, args: Record<string, unknown>) => toolId === 'anyagent_run_command' ? { text: '{"success":true,"exitCode":0}', isError: false, commandFiles: [{ path: '/tmp/clone/bench.py', after: 'def run_benchmark():\n    return 1\n' }] } : ({ text: JSON.stringify({ success: true, path: args.path }), isError: false, file: { path: String(args.path), after: String(args.content) } }),
				...(opts.withMap === false ? {} : {
					checkReferences: async (q: IReferenceQuery) => {
						lookups.push(q);
						// the map part; names that are no symbol are missing (the text search of the shared process is not here)
						const r = resolveReferences(index, q);
						// (nor is the look into the files the run changed: bench.py has this one)
						const inChanged = (name: string) => name === 'run_benchmark' && !!q.changed?.includes('/tmp/clone/bench.py');
						return [{ ...r, names: r.names.map(n => inChanged(n.name) ? { name: n.name, state: 'found' as const, where: 'bench.py:1' } : n.state === 'unchecked' ? { ...n, state: 'missing' as const } : n) }];
					}
				})
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools: (opts.tools ?? ['files.read', 'files.create', 'files.change']) as AiAgentPermissionId[], agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'm1' }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/T-1#agent-${Math.random()}`,
			ticket: { id: 'T-1', title: 'Reader', path: '/T-1', folder: '/ws/T-1' },
			workspace: { folder: '/ws', code: 'T' },
			goal: 'Write the design of the reader in docs/design.md.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None
		});
		const told = transport.requests.map(r => JSON.stringify(r.body.messages));
		return { record, lookups, told };
	}

	const write = (content: string): ScriptedReply => ({ tools: [{ name: 'anyagent_write_file', args: { path: DOC, content } }] });

	test('a design document with a wrong file and a wrong function is sent back once with exactly those two and the closest matches; the fixed document passes; the run succeeds', async () => {
		const { record, lookups, told } = await run([write(BAD), { text: 'Design written to docs/design.md.' }, write(GOOD), { text: 'Design written to docs/design.md (references fixed).' }]);
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.strictEqual(record.output, 'Design written to docs/design.md (references fixed).');
		assert.strictEqual(lookups.length, 2);
		const steps = record.trace.filter(t => t.sub?.tool === REFERENCE_CHECK);
		assert.strictEqual(steps.length, 2);
		assert.match(steps[0].text!, /^5 checked, 2 not found \(sent back\)\n\nNot found:\n1\. docs\/design\.md line 4: `renderMarkdownFast` - no code named renderMarkdownFast in the folders\.\n2\. docs\/design\.md line 5: `customModules\/browser\/componentPalette\.ts` - no such file\. Did you mean src\/vs\/workbench\/contrib\/customModules\/common\/componentPalette\.ts\?/);
		assert.match(steps[1].text!, /^5 checked, all found/);
		assert.deepStrictEqual(steps.map(s => s.sub), [{ tool: REFERENCE_CHECK, model: 'no model', step: 1 }, { tool: REFERENCE_CHECK, model: 'no model', step: 2 }]);
		// the message the agent got lists the two (and only them)
		const msg = told[2];
		assert.match(msg, /A check of the project map found code references in your work that do not exist/);
		assert.ok(msg.includes('componentPalette.ts') && msg.includes('renderMarkdownFast') && !/marketCatalog\.ts` - no such/.test(msg));
		// the planned file under "New files" was never looked up
		assert.ok(!lookups.some(q => q.paths.some(p => p.path.includes('reader.ts'))));
		// the sent-back answer stays in the steps; the step's copy text
		assert.ok(record.trace.some(t => t.kind === 'text' && !t.sub && t.text === 'Design written to docs/design.md.'));
		assert.match(formatAiAgentStep(steps[0]), /^Step \d+ · Reference check 1 \(no model call\)[^\n]*\nChecked:\nTexts: the final answer, docs\/design\.md\nFolders: \/proj\n.*\nResult:\n5 checked, 2 not found/);
		assert.strictEqual(record.notices.length, 0);
	});

	test('at most 2 rounds: a document that stays wrong is sent back twice, then the run finishes with a visible note of what is still not verified', async () => {
		const { record, lookups } = await run([write(BAD), { text: 'A' }, { text: 'B' }, { text: 'C' }, { text: 'D' }]);
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.strictEqual(record.output, 'C');
		assert.strictEqual(lookups.length, 3);
		const steps = record.trace.filter(t => t.sub?.tool === REFERENCE_CHECK);
		assert.deepStrictEqual(steps.map(s => s.text!.split('\n')[0]), ['5 checked, 2 not found (sent back)', '5 checked, 2 not found (sent back)', '5 checked, 2 not found (not fixed, see the note)']);
		assert.strictEqual(record.notices.length, 1);
		assert.match(record.notices[0], /^Not verified: after 2 rounds these code references were still not found in the folders the agent may use:\n1\. docs\/design\.md line 4: `renderMarkdownFast`[^\n]*\n2\. docs\/design\.md line 5: `customModules\/browser\/componentPalette\.ts`/);
	});

	test('AI-39 names are looked for in the files the run changed too, by its tools or by a command', async () => {
		const code: ScriptedReply = { tools: [{ name: 'anyagent_write_file', args: { path: '/tmp/clone/bench.py', content: 'def run_benchmark():\n    return 1\n' } }] };
		const { record, lookups } = await run([code, { text: 'I wrote `run_benchmark` and `run_everything` in bench.py.' }, { text: 'I wrote `run_benchmark` in bench.py.' }]);
		assert.strictEqual(lookups.length, 2);
		const steps = record.trace.filter(t => t.sub?.tool === REFERENCE_CHECK).map(s => s.text!.split('\n')[0]);
		assert.deepStrictEqual(steps, ['2 checked, 1 not found (sent back)', '1 checked, all found']);
		// (also code a command wrote)
		const byCommand = await run([{ tools: [{ name: 'anyagent_run_command', args: { command: 'cat > /tmp/clone/bench.py' } }] }, { text: 'I wrote `run_benchmark` in bench.py.' }], { tools: ['files.read', 'files.create', 'files.change', 'commands.run'] });
		assert.deepStrictEqual(byCommand.record.trace.filter(x => x.sub?.tool === REFERENCE_CHECK).map(s => s.text!.split('\n')[0]), ['1 checked, all found']);
	});

	test('no check without "Read files", without a map, or when nothing in the texts is a code reference (no step row)', async () => {
		const noRead = await run([write(BAD), { text: 'Done.' }], { tools: ['files.create', 'files.change'] });
		assert.strictEqual(noRead.lookups.length, 0);
		assert.ok(!noRead.record.trace.some(t => t.sub?.tool === REFERENCE_CHECK));
		const noMap = await run([write(BAD), { text: 'Done.' }], { withMap: false });
		assert.ok(!noMap.record.trace.some(t => t.sub?.tool === REFERENCE_CHECK));
		const plain = await run([{ text: 'Nothing to name here.' }]);
		assert.strictEqual(plain.lookups.length, 0);
		assert.strictEqual(plain.record.stopReason, 'done');
	});
});
