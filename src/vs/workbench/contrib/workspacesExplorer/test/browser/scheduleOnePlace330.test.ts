/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ILanguageModelToolsService, IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { freestyleCardSettings, freestyleValueForRun, winningValueCopies } from '../../../customModules/common/freestyleCardSettings.js';
import { readFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { EditComponentsTool } from '../../browser/tools/componentEditTool.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';

/*
 * CI-330: the schedule that is shown and the one that runs never differ. A Freestyle Schedule card's settings are in the
 * ticket's structure; a newer copy an older version left in the value (it wins at the scheduler) is shown as such and
 * moves into the structure with the next change, without changing the other settings.
 */
suite('CI-330 a Freestyle schedule has one place', () => {
	const disposables = new DisposableStore();
	let files: FileService;
	let engine: TicketDataEngine;
	const ws = URI.file('/ws');
	const ticket = URI.joinPath(ws, 'FS-0001');
	const LABEL = 'Nightly Run';
	const CARD = { id: 'nightly_run', label: LABEL, type: 'schedule', scheduleTimes: ['09:00'], scheduleRepeat: 'daily', schedulePaused: false };
	const write = (uri: URI, text: string) => files.writeFile(uri, VSBuffer.fromString(text));
	const read = async (uri: URI) => (await files.readFile(uri)).value.toString();
	const mdUri = URI.joinPath(ticket, '.agents', 'ticket.md');
	const record = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };

	async function fixture(value: object | undefined): Promise<void> {
		await write(URI.joinPath(ticket, '.agents', 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', fields: [{ id: 'title', label: 'Title', type: 'text' }, CARD, { id: 'note', label: 'Note', type: 'text' }] }));
		await write(mdUri, [
			'# FS-0001', '', '## Overview', '', '- **Workspace ID**: FS-0000', '- **Ticket ID**: FS-0001', '- **Ticket Type**: freestyle', '',
			'### Self Defined Data (If any)', '- **Self Defined Data Value**:', '  - **Note**: n', ...(value ? [`  - **${LABEL}**: ${JSON.stringify(value)}`] : []), '',
			'- **Status**: Todo', '- **Priority**: Medium', ''
		].join('\n'));
	}
	const field = async () => (await readFreestyleSchema(files, ticket))!.fields!.find(f => f.id === 'nightly_run') as unknown as Record<string, unknown>;
	const shown = async () => {
		const full = await engine.getTicketData('FS-0000', 'FS-0001', `/Custom/${LABEL}`) as unknown;
		return (typeof full === 'string' ? JSON.parse(full) : full) as Record<string, unknown>;
	};

	setup(async () => {
		files = disposables.add(new FileService(new NullLogService()));
		disposables.add(files.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: FS-0000\n- **Ticket ID**: FS-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		const wsService = {
			getWorkspaces: async () => [{ name: 'FS', code: 'FS', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'FS',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { }
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(files, wsService, {} as IInstantiationService, { userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the card shows the copy that runs; other cards still read the structure first', () => {
		const value = JSON.stringify({ scheduleTimes: ['07:15'], note: 'x' });
		assert.deepStrictEqual(freestyleCardSettings('schedule', CARD, value), { scheduleTimes: ['07:15'], scheduleRepeat: 'daily', schedulePaused: false });
		assert.strictEqual(freestyleValueForRun('schedule', CARD, value), value);
		assert.deepStrictEqual(winningValueCopies('schedule', value), { structurePatch: { scheduleTimes: ['07:15'] }, value: { note: 'x' } });
		assert.deepStrictEqual([winningValueCopies('schedule', '{}'), winningValueCopies('schedule', undefined), winningValueCopies('git', { gitAction: 'pull' })], [undefined, undefined, undefined]);
	});

	test('reading the ticket shows what runs and writes nothing', async () => {
		await fixture({ scheduleTimes: ['07:15'] });
		const before = [await read(mdUri), await field()];
		const now = await shown();
		assert.deepStrictEqual([now.scheduleTimes, now.scheduleRepeat], [['07:15'], 'daily']);
		assert.deepStrictEqual([await read(mdUri), await field()], before);
	});

	test('an AI that writes one setting keeps the others as they run', async () => {
		await fixture({ scheduleTimes: ['07:15'] });
		await engine.updateTicket({ workspace_id: 'FS-0000', ticket_id: 'FS-0001', updates: { [`/Custom/${LABEL}`]: { scheduleRepeat: 'weekly', scheduleWeekdays: ['mon'] } }, worklog_record: record });
		const f = await field();
		assert.deepStrictEqual([f.scheduleTimes, f.scheduleRepeat, f.scheduleWeekdays], [['07:15'], 'weekly', ['mon']]);
		assert.ok(!/scheduleTimes/.test(await read(mdUri)));
		assert.deepStrictEqual((await shown()).scheduleTimes, ['07:15']);
	});

	test('anyagent_edit_components: the leftover moves into the structure, the change wins over it', async () => {
		const tool = new EditComponentsTool(engine, files, { getCustomModules: async () => [] } as unknown as ICustomModulesService, {} as ILanguageModelToolsService);
		const edit = async (operations: unknown[]) => {
			const r = await tool.invoke({ parameters: { workspace_id: 'FS-0000', ticket_id: 'FS-0001', operations } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			const out = JSON.parse(String((r.content[0] as { value?: unknown }).value));
			assert.strictEqual(out.success, true, JSON.stringify(out));
		};
		await fixture({ scheduleTimes: ['07:15'], scheduleRepeat: 'weekly', scheduleWeekdays: ['fri'] });
		await edit([{ action: 'add', type: 'text', title: 'Extra' }]);
		let f = await field();
		assert.deepStrictEqual([f.scheduleTimes, f.scheduleRepeat, f.scheduleWeekdays], [['07:15'], 'weekly', ['fri']], 'a change of another card does not change when the ticket runs');
		assert.ok(!/scheduleTimes/.test(await read(mdUri)));

		await fixture({ scheduleTimes: ['07:15'], scheduleRepeat: 'weekly', scheduleWeekdays: ['fri'] });
		await edit([{ action: 'update', card: LABEL, settings: { scheduleTimes: ['10:30'] } }]);
		f = await field();
		assert.deepStrictEqual([f.scheduleTimes, f.scheduleRepeat, f.scheduleWeekdays], [['10:30'], 'weekly', ['fri']]);
		assert.ok(!/scheduleTimes/.test(await read(mdUri)));
	});
});
