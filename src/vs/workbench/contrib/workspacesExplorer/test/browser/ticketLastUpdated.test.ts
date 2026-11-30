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
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { formatTicketTimestamp, readTicketRecency, stampTicketLastUpdated } from '../../common/ticketRecency.js';
import { flushTicketChangeRecorder, touchTicketLastUpdated, writeTicketFile, writeTicketFiles } from '../../browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../browser/ticketFieldFiles.js';

const OLD_AT = '2020-01-02 03:04';
const TICKET_MD = [
	'# WS-0001', '', '## Overview', '- **Workspace ID**: WS-0000', '- **Ticket ID**: WS-0001', '',
	'### Profile Data', '- **Created By**: User', `- **Created At**: ${OLD_AT}`, `- **Last Updated At**: ${OLD_AT}`, '- **Last Updated By**: User', '',
	'### Self Defined Data (If any)', '- **Self Defined Data Value**:', '  - **Notes**: hello', '',
	'- **Status**: Todo', '- **Priority**: Medium', '- **Follow Children**: false', ''
].join('\n');
const README_MD = '# T-1\n\n- **Title**: First\n- **Description**: None\n';

suite('UI-68 Last Updated At / By on ticket writes', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0001' });
	const agents = URI.joinPath(ticket, '.agents');
	const ticketMd = URI.joinPath(agents, 'ticket.md');
	const readmeMd = URI.joinPath(agents, 'README.md');

	setup(async () => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(ticketMd, VSBuffer.fromString(TICKET_MD));
		await fileService.writeFile(readmeMd, VSBuffer.fromString(README_MD));
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const raw = async () => (await fileService.readFile(ticketMd)).value.toString();
	const recency = async () => readTicketRecency(await raw());
	const isNow = (at: string | undefined) => !!at && at !== OLD_AT && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at);

	test('a status change by the User sets Last Updated At (creation format) and By', async () => {
		await writeTicketFile(fileService, ticketMd, TICKET_MD.replace('- **Status**: Todo', '- **Status**: Done'), 'User');
		const r = await recency();
		assert.ok(isNow(r.updatedAt), r.updatedAt);
		assert.strictEqual(r.updatedBy, 'User');
		assert.ok((await raw()).includes('- **Status**: Done'));
	});

	test('the actor kind is recorded: Workflow and AI Agent', async () => {
		await writeTicketFile(fileService, ticketMd, TICKET_MD.replace('Todo', 'In Progress'), { kind: 'Workflow', name: 'Run' });
		assert.strictEqual((await recency()).updatedBy, 'Workflow');
		await writeTicketFile(fileService, ticketMd, (await raw()).replace('Medium', 'High'), 'AI Agent');
		assert.strictEqual((await recency()).updatedBy, 'AI Agent');
	});

	test('no bump on a no-op write or a re-serialization; a writer\'s own stamp on a no-op is dropped', async () => {
		await writeTicketFile(fileService, ticketMd, TICKET_MD, 'Workflow');
		await writeTicketFile(fileService, ticketMd, TICKET_MD.replace('- **Priority**: Medium', '- **Priority**:   Medium  ').replace('\n\n### Self', '\n\n\n### Self'), 'Workflow');
		assert.deepStrictEqual([(await recency()).updatedAt, (await recency()).updatedBy], [OLD_AT, 'User']);
		await writeTicketFile(fileService, ticketMd, stampTicketLastUpdated(TICKET_MD, '2030-01-01 00:00', 'AI Agent'), 'AI Agent');
		assert.deepStrictEqual([(await recency()).updatedAt, (await recency()).updatedBy], [OLD_AT, 'User']);
	});

	test('an untracked line change (Follow Children) is a change', async () => {
		await writeTicketFile(fileService, ticketMd, TICKET_MD.replace('- **Follow Children**: false', '- **Follow Children**: true'), 'User');
		assert.ok(isNow((await recency()).updatedAt));
	});

	test('a Title edit (README.md only) stamps ticket.md', async () => {
		await writeTicketFile(fileService, readmeMd, README_MD.replace('First', 'Second'), 'User');
		const r = await recency();
		assert.ok(isNow(r.updatedAt));
		assert.strictEqual(r.updatedBy, 'User');
		// same README again: nothing changes
		const before = await raw();
		await writeTicketFiles(fileService, [{ uri: readmeMd, content: README_MD.replace('First', 'Second') }], 'Workflow');
		assert.strictEqual(await raw(), before);
	});

	test('CI-106: a long value stays a reference; writing the resolved text back changes nothing', async () => {
		const long = 'x'.repeat(20000);
		await writeTicketFile(fileService, ticketMd, TICKET_MD.replace('hello', long), 'User');
		const afterLong = await raw();
		assert.ok(!afterLong.includes(long), 'externalized');
		assert.ok(isNow(readTicketRecency(afterLong).updatedAt));
		// put the old stamp back to see that the round trip does not bump it
		await fileService.writeFile(ticketMd, VSBuffer.fromString(stampTicketLastUpdated(afterLong, OLD_AT, 'User')));
		const resolved = await readTicketFileResolved(fileService, ticketMd);
		assert.ok(resolved.includes(long));
		await writeTicketFile(fileService, ticketMd, resolved, 'Workflow');
		const after = await raw();
		assert.ok(!after.includes(long), 'the reference is kept');
		assert.deepStrictEqual([readTicketRecency(after).updatedAt, readTicketRecency(after).updatedBy], [OLD_AT, 'User']);
	});

	test('touchTicketLastUpdated stamps without other changes', async () => {
		await touchTicketLastUpdated(fileService, ticketMd, 'Workflow');
		await flushTicketChangeRecorder();
		const after = await raw();
		assert.strictEqual((await recency()).updatedBy, 'Workflow');
		assert.strictEqual(after.replace(/Last Updated At\*\*: .*/, '').replace(/Last Updated By\*\*: .*/, ''), TICKET_MD.replace(/Last Updated At\*\*: .*/, '').replace(/Last Updated By\*\*: .*/, ''));
	});
});

suite('UI-68 stampTicketLastUpdated', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('replaces the lines in place', () => {
		const out = stampTicketLastUpdated(TICKET_MD, '2026-11-30 10:05', 'Workflow');
		assert.strictEqual(out, TICKET_MD.replace(`- **Last Updated At**: ${OLD_AT}`, '- **Last Updated At**: 2026-11-30 10:05').replace('- **Last Updated By**: User', '- **Last Updated By**: Workflow'));
	});

	test('adds missing lines at the end of Profile Data; no Profile Data: unchanged', () => {
		const noLines = TICKET_MD.replace(`- **Last Updated At**: ${OLD_AT}\n- **Last Updated By**: User\n`, '');
		const out = stampTicketLastUpdated(noLines, '2026-11-30 10:05', 'User');
		assert.ok(out.includes(`- **Created At**: ${OLD_AT}\n- **Last Updated At**: 2026-11-30 10:05\n- **Last Updated By**: User\n\n### Self`), out);
		const noProfile = '# X\n- **Status**: Todo\n';
		assert.strictEqual(stampTicketLastUpdated(noProfile, '2026-11-30 10:05', 'User'), noProfile);
	});

	test('formatTicketTimestamp is YYYY-MM-DD HH:mm', () => {
		assert.strictEqual(formatTicketTimestamp(new Date(2026, 0, 5, 7, 8, 9)), '2026-01-05 07:08');
	});
});
