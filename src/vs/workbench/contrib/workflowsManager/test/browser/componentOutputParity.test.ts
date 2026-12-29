/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { FakeLlmTransport } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { COMPONENT_SPECS, IComponentSpec } from '../../../customModules/common/componentRegistry.js';
import { marketInstalledState } from '../../../market/common/marketInstalled.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { CustomFieldType, ICustomField, ICustomModule, IEntityPersistenceService, IGitRunResult, IShellRunResult } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { IHumanDecisionService } from '../../common/humanDecision.js';
import { ITicketRunOptions, ITicketRunResult, TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-48: a component publishes the same variables (names and types) in a ticket run and in a workflow node run.
 * Both sides run the REAL runtime code (TicketWorkflowRuntime.runTicket for the ticket, executeNodeComponent for the
 * node); only the outside world is stubbed (Python process, SQLite, SSH, web fetch, AI model, voice model, git / shell
 * processes, other tickets, the decision service).
 */

const ROOT = URI.file('/ws');
const TICKET = URI.joinPath(ROOT, 'T-1');

/** Stub results of the outside world. */
const PY_RESULT = { status: 'ok', count: 2 };
const ROWS = [{ job_id: 1, title: 'Engineer' }, { job_id: 2, title: 'Designer' }];
const SSH_JSON = { 'echo hi': ['hi'] };
const PAGE = 'Readable page text';
const SUBTITLES = [{ start: 1.2, end: 3.4, text: 'Hello there' }];
const DECISION = { label: 'Approve', buttonId: 'approve', by: 'User', at: '2026-11-29T00:00:00.000Z' };

function gitResult(): IGitRunResult {
	return { ok: true, exitCode: 0, stdout: 'On branch main', stderr: '', command: 'git status', gitCommand: 'status', repoPath: '/ws/repo', branch: 'main', commit: 'abc1234', durationMs: 1 };
}
function shellResult(): IShellRunResult {
	return { ok: true, exitCode: 0, stdout: 'hello', stderr: '', command: 'echo hello', shell: 'zsh', cwd: '/ws', durationMs: 1 };
}

/** A runnable component of `type` (its registry example, made runnable with the stubs). */
function componentOf(spec: IComponentSpec): ICustomField {
	const field = JSON.parse(JSON.stringify(spec.example)) as ICustomField;
	field.type = spec.type as CustomFieldType;
	field.id = field.id || `${spec.type}_1`;
	field.label = field.label || spec.displayName;
	const overridesByType: Record<string, Partial<ICustomField>> = {
		python: { pythonCode: 'OUTPUT = {"status": "ok"}' },
		tts: { targetProvider: 'gemini', targetModel: 'gemini-2.5-flash-preview-tts' },
		ssh: { sshHost: 'mock-host', sshCommands: ['echo hi'], sshPassword: '' },
		browser: { defaultUrl: 'https://example.test/page', credentials: [] },
		media_player: { mediaFilePath: '/ws/media/clip.mp3', mediaSubtitlesEnabled: true },
		table: { tableDbPath: '/ws/jobs.db', tableDbTableName: 'job_listings', tableSqlQuery: 'SELECT * FROM job_listings', tableColumns: [{ id: 'job_id', name: 'job_id', dataType: 'INTEGER' }, { id: 'title', name: 'title', dataType: 'TEXT' }] },
		run_tickets: { wfTicketTarget: 'X-9' },
		get_outputs: { wfTicketTarget: 'X-9' },
		get_ticket: { wfTicketId: 'X-9', wfTicketTarget: 'X-9' },
		prompt: { defaultContent: 'Summarize the notes.', defaultUserPrompt: '', defaultUserPrompts: [] },
		ai_agent: { agentGoal: 'Summarize the notes.', targetProvider: 'custom-openai', targetModel: 'fake-model' },
		// "Run in flow" on: a commentary-only Voice Note is skipped by both runs (the ticket run and the workflow engine)
		voice_note: { voiceRunInFlow: true, voiceClips: [], voiceTranscript: 'note text' },
		sub_workflow: { subWorkflowId: 'SW-1' },
		button_group: { buttons: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }] },
		check: { checkValue: 'hello', checkMode: 'text', checkCriteria: { conditions: [{ op: 'contains', value: 'hell', ignoreCase: true }] } },
		output: { outputSpecs: [{ label: 'success', fieldKey: 'success', sourceExpression: 'True', enabled: true }, { label: 'summary', fieldKey: 'summary', varName: 'summary', sourceExpression: 'all done', enabled: true }] }
	};
	return { ...field, ...(overridesByType[spec.type] ?? {}) };
}

/** The value kind of a published variable (compared between the two sides). */
function kindOf(v: unknown): string {
	if (v === null || v === undefined) {
		return 'none';
	}
	return Array.isArray(v) ? 'array' : typeof v;
}

suite('CI-48 component outputs: the same variables in a ticket run and in a workflow node', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let module: ICustomModule;
	let promptAnswer = 'The answer is 42.';
	let promptError: { error: string; noAnswer?: true } = { error: 'x' };

	setup(async () => {
		promptAnswer = 'The answer is 42.';
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		await fileService.writeFile(URI.joinPath(ROOT, 'media', 'clip.mp3'), VSBuffer.fromString('ID3'));
		module = { id: 'parity', name: 'Parity', color: '#06b6d4', fields: [] };
		const services = new Map<unknown, unknown>([
			[IHumanDecisionService, { request: async () => ({ ...DECISION }) }],
			[IAgentCredentialService, {
				executePrompt: async () => ({ success: false, ...promptError }),
				synthesizeSpeech: async () => ({ success: true, audioBuffer: new Uint8Array([1, 2, 3]), format: 'mp3' }),
				// CI-140: the AI Agent card's model (a scripted local model, see aiAgentTransportForTests)
				getCredentials: async () => [{ id: 'fake', name: 'Fake', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }],
				getDefaultModel: () => undefined,
				getApiKey: async () => 'k'
			}],
			[ILanguageModelToolsService, { getTool: () => undefined, invokeTool: async () => ({ content: [] }) }]
		]);
		const accessor: ServicesAccessor = {
			get: <T>(id: unknown): T => {
				if (!services.has(id)) {
					throw new Error('service not available in the test');
				}
				return services.get(id) as T;
			}
		};
		const instantiation = { invokeFunction: <R>(fn: (a: ServicesAccessor) => R): R => fn(accessor) } as unknown as IInstantiationService;
		const entity = { getAllSnapshots: () => [] } as unknown as IEntityPersistenceService;
		const customModules = {
			getCustomModules: async () => [module],
			getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type')
		} as unknown as ICustomModulesService;
		const explorer = {
			findWorkspaceRootUri: async () => ROOT,
			getWorkspaces: async () => [],
			getStatusInfoForTicket: async () => undefined
		} as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, instantiation, new NullLogService(), explorer, {} as ITerminalService);
		stubOutsideWorld(runtime);
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	/** Replaces the calls to the outside world (processes, network, models, other tickets) with fixed results. */
	function stubOutsideWorld(rt: TicketWorkflowRuntime): void {
		const target = rt as unknown as Record<string, unknown>;
		target.executePythonScript = async () => ({ success: true, exitCode: 0, result: { ...PY_RESULT }, output: 'console line', durationMs: 1, pythonPath: 'python3' });
		target.executeSqliteTableOperation = async () => ({ success: true, rows: ROWS.map(r => ({ ...r })), queryRows: ROWS.map(r => ({ ...r })), queryColumns: ['job_id', 'title'], isSelectQuery: true, message: `${ROWS.length} row(s)` });
		target.executeSshBatchCommands = async () => ({ success: true, exitCode: 0, jsonOutput: JSON.parse(JSON.stringify(SSH_JSON)), terminalTranscript: '$ echo hi\nhi', rawEntries: [{ command: 'echo hi', rawOutput: 'hi', exitCode: 0 }], resolvedCommands: ['echo hi'], host: 'mock-host', port: 22, user: 'root', cwd: '/root', durationMs: 1 });
		target._extractWebContentWithRetry = async () => ({ title: 'Page', content: PAGE, attempts: 1, retryLogs: [] });
		target._ensureMediaSubtitles = async () => ({ doc: { segments: SUBTITLES.map(s => ({ ...s })) }, subtitlesFile: 'attachments/subtitles_media.json', extracted: false, log: 'Subtitles: using the saved file (stub).' });
		target._executePrompt = async () => promptAnswer;
		target.aiAgentTransportForTests = new FakeLlmTransport(() => ({ text: promptAnswer }));
		target.executeGitComponent = async () => gitResult();
		target.executeShellComponent = async () => shellResult();
		target.executeHttpRequest = async () => ({ ok: true, status: 200, statusText: 'OK', headers: {}, data: { a: 1 }, body: { a: 1 }, rawText: '{"a":1}', method: 'GET', url: 'https://api.test', durationMs: 1 });
		target.createTicket = async () => ({ success: true, ticketId: 'X-9', ticketName: 'X-9', ticketType: 'task', entityUri: 'file:///ws/X-9', targetFolder: 'file:///ws', fields: {} });
		target.getOutputs = async () => ({ success: true, summary: 'done' });
		target.getTicket = wrapTicketLookup(rt.getTicket.bind(rt));
		target.getTickets = async () => [{ ticketId: 'X-9', ticketName: 'X-9', ticketType: 'task', title: 'X', status: 'Done', priority: 'Medium', entityUri: 'file:///ws/X-9', customMetadata: {} }];
		target._evaluateDisplayExpression = async () => 'shown';
		target._playVoiceNoteClipsSequentially = async () => 0;
		target._invokeSubWorkflowField = async () => ({ output: { result: 'sub done' } });
		const realRun = rt.runTicket.bind(rt);
		target.runTicket = async (options: ITicketRunOptions): Promise<ITicketRunResult> => options.ticketIdOrPath === 'X-9'
			? { success: true, ticketId: 'X-9', ticketName: 'X-9', ticketType: 'task', entityUri: 'file:///ws/X-9', status: 'success', output: { summary: 'done' }, stepResults: [], contextVariables: {}, durationMs: 1 }
			: realRun(options);
	}

	/** getTicket of the other ticket 'X-9' is stubbed; the parity ticket itself is read for real. */
	function wrapTicketLookup(real: TicketWorkflowRuntime['getTicket']): TicketWorkflowRuntime['getTicket'] {
		return (async (ws: string | URI, idOrPath: unknown, field?: string) => {
			if (idOrPath === 'X-9') {
				return { success: true, ticketId: 'X-9', ticketName: 'X-9', ticketType: 'task', entityUri: 'file:///ws/X-9', title: 'X', description: '', status: 'Done', priority: 'Medium', customMetadata: {} };
			}
			return field === undefined ? real(ws, idOrPath) : real(ws, idOrPath, field);
		}) as TicketWorkflowRuntime['getTicket'];
	}

	/** Variables the component published in a real ticket run (minus what a ticket run without it has). */
	async function ticketVariables(field: ICustomField): Promise<Record<string, unknown>> {
		const run = async (fields: ICustomField[]) => {
			module.fields = [{ id: 'title', label: 'Title', type: 'text' } as ICustomField, ...fields];
			await fileService.writeFile(URI.joinPath(TICKET, '.agents', 'ticket.md'), VSBuffer.fromString('# T-1\n\n## Overview\n\n- **Ticket ID**: T-1\n- **Ticket Type**: parity\n- **Status**: Todo\n- **Priority**: Medium\n'));
			const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User' });
			assert.ok(res.success, `ticket run with ${fields.map(f => f.type).join(', ') || 'no component'} failed: ${res.error}`);
			return res.contextVariables;
		};
		const base = await run([]);
		const withField = await run([JSON.parse(JSON.stringify(field))]);
		return Object.fromEntries(Object.entries(withField).filter(([k]) => !Object.prototype.hasOwnProperty.call(base, k)));
	}

	/** Variables the component published as a workflow node component (real executeNodeComponent). */
	async function nodeVariables(field: ICustomField): Promise<Record<string, unknown>> {
		const context: Record<string, unknown> = {};
		const res = await runtime.executeNodeComponent(ROOT, URI.joinPath(ROOT, 'WF-1'), JSON.parse(JSON.stringify(field)), context, { workflowRunId: 'run-1', workflowNodeId: 'n1', workflowNodeLabel: 'Node 1' });
		assert.strictEqual(res.status, 'success', `node run of ${field.type} failed: ${res.error}`);
		return context;
	}

	/** Names and value kinds. */
	function shape(vars: Record<string, unknown>): string[] {
		return Object.keys(vars).sort().map(k => `${k}: ${kindOf(vars[k])}`);
	}

	/** Types a workflow node runs through executeNodeComponent (a Sub-Workflow node runs through the workflow engine; Quiz is ticket only, CI-220). */
	const NODE_RUNTIME_TYPES = Object.values(COMPONENT_SPECS).filter(s => s.type !== 'sub_workflow' && s.type !== 'attachment' && s.type !== 'quiz');

	for (const spec of NODE_RUNTIME_TYPES) {
		test(`${spec.type}: the same variables (names and value kinds) in a ticket and in a node`, async () => {
			const field = componentOf(spec);
			const inTicket = await ticketVariables(field);
			const inNode = await nodeVariables(field);
			assert.deepStrictEqual(shape(inNode), shape(inTicket));
		});
	}

	// UI-153: deleting a component in the Market only hides it from the lists for NEW cards; the runtime never checks it
	test('UI-153: cards of deleted (not installed) components still run in a ticket and in a node', async () => {
		marketInstalledState.set({ version: 1, installed: [{ kind: 'component', id: 'text' }], updatedAt: '' });
		try {
			assert.ok(!marketInstalledState.isComponentInstalled('python') && !marketInstalledState.isComponentInstalled('browser'));
			const py = field('python', { id: 'py_card', label: 'Py Card' });
			for (const vars of [await ticketVariables(py), await nodeVariables(py)]) {
				assert.deepStrictEqual(vars['Py Card'], PY_RESULT);
			}
			const web = field('browser', { id: 'web', label: 'Web' });
			const inTicket = await ticketVariables(web);
			assert.deepStrictEqual(shape(await nodeVariables(web)), shape(inTicket));
			assert.ok(Object.keys(inTicket).includes('Web'));
		} finally {
			marketInstalledState.set(undefined);
		}
	});

	test('CI-306: a refusal fails the AI Prompt in a ticket and in a node; the rows of its table never take the place of the answer', async () => {
		delete (runtime as unknown as Record<string, unknown>)._executePrompt; // the real one, with the answer of the credential service
		const prompt = field('prompt', { id: 'ask', label: 'Ask', defaultContent: 'Which of these is best? {Jobs}' });
		module.fields = [{ id: 'title', label: 'Title', type: 'text' } as ICustomField, field('table', { id: 'jobs', label: 'Jobs' }), prompt];
		const both = async () => {
			await fileService.writeFile(URI.joinPath(TICKET, '.agents', 'ticket.md'), VSBuffer.fromString('# T-1\n\n## Overview\n\n- **Ticket ID**: T-1\n- **Ticket Type**: parity\n- **Status**: Todo\n- **Priority**: Medium\n'));
			const ticket = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User' });
			const node = await runtime.executeNodeComponent(ROOT, URI.joinPath(ROOT, 'WF-1'), JSON.parse(JSON.stringify(prompt)), { Jobs: ROWS }, { workflowRunId: 'run-1', workflowNodeId: 'n1', workflowNodeLabel: 'Node 1' });
			return { ticket, node };
		};
		promptError = { error: 'The answer was cut.' };
		const cut = await both(); // as before
		assert.deepStrictEqual([cut.ticket.success, cut.node.status], [true, 'success']);
		promptError = { error: 'The model "claude-opus-5-6" refused to answer this request: Not allowed.', noAnswer: true };
		const refused = await both();
		assert.deepStrictEqual([refused.ticket.success, refused.node.status], [false, 'failed']);
		for (const e of [refused.ticket.error, refused.node.error]) {
			assert.ok(e?.includes('refused to answer this request: Not allowed.'), e);
		}
	});

	test('every registry output is published in both runs (no ticket-only / node-only outputs)', () => {
		for (const spec of Object.values(COMPONENT_SPECS)) {
			for (const out of spec.outputs) {
				assert.strictEqual(out.when, 'both', `${spec.type} ${out.name}`);
			}
		}
	});

	// ---- backward compatibility: the names that existed before CI-48 resolve to exactly the same values ----

	function field(type: string, extra: Partial<ICustomField> = {}): ICustomField {
		const spec = Object.values(COMPONENT_SPECS).find(s => s.type === type);
		assert.ok(spec);
		return { ...componentOf(spec), ...extra };
	}

	test('python: {Label} / {var} are the OUTPUT in both; the ticket keeps _result / _output / _logs / _code; the node now has them too', async () => {
		const f = field('python', { id: 'clean_dataset', label: 'Clean Dataset', outputVariableName: 'clean_data' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		for (const v of [t, n]) {
			assert.deepStrictEqual([v['Clean Dataset'], v['clean_dataset'], v['clean_data']], [PY_RESULT, PY_RESULT, PY_RESULT]);
			assert.deepStrictEqual(v['clean_dataset_result'], PY_RESULT);
			assert.deepStrictEqual(v['clean_dataset_output'], PY_RESULT);
			assert.strictEqual(v['clean_dataset_logs'], 'console line');
			assert.strictEqual(v['clean_dataset_code'], 'OUTPUT = {"status": "ok"}');
			assert.strictEqual(v['clean_data_logs'], 'console line');
		}
	});

	test('ssh: {Label} / {var} are the command output object in both; _output added to the node', async () => {
		const f = field('ssh', { id: 'gpu', label: 'Check GPU Server', outputVariableName: 'gpu_status' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		for (const v of [t, n]) {
			assert.deepStrictEqual([v['Check GPU Server'], v['check_gpu_server'], v['gpu_status']], [SSH_JSON, SSH_JSON, SSH_JSON]);
			assert.deepStrictEqual([v['check_gpu_server_output'], v['gpu_status_output']], [SSH_JSON, SSH_JSON]);
		}
	});

	test('table: {Label} stays the whole payload and {var} the rows on each side; the node gains .table / .columns / .dbPath / .tableName', async () => {
		const f = field('table', { id: 'jobs_tbl', label: 'Job Listings Table', outputVariableName: 'job_rows' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		for (const [side, v] of [['ticket', t], ['node', n]] as const) {
			const payload = v['Job Listings Table'] as Record<string, unknown>;
			assert.ok(payload && !Array.isArray(payload), `${side}: {Label} is the payload object`);
			assert.deepStrictEqual(payload.rows, ROWS, `${side}: payload rows`);
			assert.strictEqual(payload.dbPath, '/ws/jobs.db');
			assert.strictEqual(payload.tableName, 'job_listings');
			assert.deepStrictEqual(v['job_listings_table'], payload, `${side}: cleaned label = payload`);
			assert.deepStrictEqual(v['job_rows'], ROWS, `${side}: {var} = rows`);
			assert.deepStrictEqual([v['Job Listings Table.rows'], v['job_rows.rows'], v['job_listings_table_rows']], [ROWS, ROWS, ROWS], `${side}: rows aliases`);
			assert.deepStrictEqual(v['job_listings_table_payload'], payload);
			for (const base of ['Job Listings Table', 'job_listings_table', 'job_rows']) {
				assert.strictEqual(typeof v[`${base}.table`], 'string', `${side}: ${base}.table`);
				assert.ok(String(v[`${base}.table`]).includes('Engineer'), `${side}: ${base}.table has the rows`);
				assert.deepStrictEqual(v[`${base}.columns`], f.tableColumns, `${side}: ${base}.columns`);
				assert.strictEqual(v[`${base}.dbPath`], '/ws/jobs.db', `${side}: ${base}.dbPath`);
				assert.strictEqual(v[`${base}.tableName`], 'job_listings', `${side}: ${base}.tableName`);
			}
			assert.deepStrictEqual([v['job_listings_table_columns'], v['job_listings_table_db_path'], v['job_listings_table_table_name']], [f.tableColumns, '/ws/jobs.db', 'job_listings']);
		}
		// the node keeps its own text values (SQL summary) for .output / _output, as before
		assert.ok(String(n['Job Listings Table.output']).startsWith('Status: SUCCESS'));
		assert.strictEqual(n['job_listings_table.output'], n['Job Listings Table.output']);
	});

	test('media_player: the node output stays the media path; with subtitles both sides publish {Label Subtitles} / {Label Path}', async () => {
		const text = '[0:01.2 - 0:03.4] Hello there';
		const f = field('media_player', { id: 'clip', label: 'Clip', outputVariableName: 'clip' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		assert.strictEqual(t['clip'], text, 'ticket: {var} = subtitle text (as before)');
		assert.strictEqual(n['clip'], '/ws/media/clip.mp3', 'node: {var} = media path (as before)');
		assert.strictEqual(n['Clip'], '/ws/media/clip.mp3');
		for (const v of [t, n]) {
			assert.deepStrictEqual([v['Clip Subtitles'], v['clip_subtitles'], v['Clip Path']], [text, text, '/ws/media/clip.mp3']);
		}
		// subtitles off: only the path, no subtitle variables, in both
		const off = { ...f, mediaSubtitlesEnabled: false };
		const t2 = await ticketVariables(off);
		const n2 = await nodeVariables(off);
		for (const v of [t2, n2]) {
			assert.strictEqual(v['clip'], '/ws/media/clip.mp3');
			assert.ok(!Object.keys(v).some(k => k === 'Clip Subtitles' || k === 'Clip Path'));
		}
	});

	test('browser: the node keeps {Label}_url; the ticket now has it too; the cleaned _url / _resolved_url stay', async () => {
		const f = field('browser', { id: 'page', label: 'Job Page', outputVariableName: 'job_page' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		for (const v of [t, n]) {
			assert.deepStrictEqual([v['Job Page'], v['job_page']], [PAGE, PAGE]);
			assert.deepStrictEqual([v['Job Page_url'], v['Job Page_resolved_url'], v['job_page_url'], v['job_page_resolved_url']], Array(4).fill('https://example.test/page'));
		}
	});

	test('output: output and OUTPUT are both the result dictionary, in a ticket and in a node', async () => {
		const f = field('output', { id: 'out', label: 'Output' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		const dict = { success: true, summary: 'all done' };
		for (const v of [t, n]) {
			assert.deepStrictEqual(v['output'], dict);
			assert.deepStrictEqual(v['OUTPUT'], dict);
			assert.deepStrictEqual(v['Output'], dict);
			assert.deepStrictEqual([v['success'], v['summary']], [true, 'all done']);
		}
	});

	test('prompt (kept as before, not part of CI-48): an answer that is JSON text is parsed in a node, kept as text in a ticket', async () => {
		promptAnswer = '{"answer": 42}';
		const f = field('prompt', { id: 'ask', label: 'Ask', outputVariableName: 'ask' });
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		assert.strictEqual(t['ask'], '{"answer": 42}');
		assert.deepStrictEqual(n['ask'], { answer: 42 });
	});

	test('inputs (CI-91): a default value is read the same way in a ticket (first run, nothing saved yet) and in a node', async () => {
		const f = field('parameters', {
			id: 'inputs', label: 'Inputs', parameters: [
				{ id: 'p1', name: 'count', defaultValue: '2' },
				{ id: 'p2', name: 'flag', defaultValue: 'true' },
				{ id: 'p3', name: 'ids', defaultValue: '[1, 2]' },
				{ id: 'p4', name: 'quoted', defaultValue: '\'2\'' },
				{ id: 'p5', name: 'env', defaultValue: 'testing' }
			]
		});
		const t = await ticketVariables(f);
		const n = await nodeVariables(f);
		for (const v of [t, n]) {
			assert.deepStrictEqual([v['count'], v['flag'], v['ids'], v['quoted'], v['env']], [2, true, [1, 2], '2', 'testing']);
			assert.deepStrictEqual(v['Inputs'], { count: 2, flag: true, ids: [1, 2], quoted: '2', env: 'testing' });
		}
	});

	test('inputs: a value saved on the ticket is still read as before (literals parsed)', async () => {
		const f = field('parameters', { id: 'inputs', label: 'Inputs', parameters: [{ id: 'p1', name: 'count', defaultValue: '2' }] });
		module.fields = [{ id: 'title', label: 'Title', type: 'text' } as ICustomField, JSON.parse(JSON.stringify(f))];
		await fileService.writeFile(URI.joinPath(TICKET, '.agents', 'ticket.md'), VSBuffer.fromString('# T-1\n\n## Overview\n\n- **Ticket ID**: T-1\n- **Ticket Type**: parity\n- **Status**: Todo\n- **Priority**: Medium\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Inputs**: {"count":"7"}\n'));
		const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User' });
		assert.ok(res.success, res.error);
		assert.strictEqual(res.contextVariables['count'], 7);
	});
});
