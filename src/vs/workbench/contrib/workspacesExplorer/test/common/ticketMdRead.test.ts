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
import { readIndependentFromParent } from '../../common/ticketFollowChildren.js';
import { hasTopLevelTicketField, readTicketMdForFields, TICKET_MD_HEAD_BYTES, TICKET_MD_TREE_FIELDS, trimToCompleteLines } from '../../common/ticketMdRead.js';
import { readTicketLabels, readTicketStatus, readTopLevelMetadata } from '../../common/workspaceLifecycle.js';

/** A ticket.md shaped like ANYAG-0202: stored card results push Status / Labels / the Link section past 8 KB. */
function longTicketMd(resultLines: number): string {
	const results: string[] = [];
	for (let i = 0; i < resultLines; i++) {
		results.push(`  - **Check ${i}**: {"checkLastResult":{"passed":true,"actual":"${'x'.repeat(300)}","expected":"ok"}}`);
	}
	return [
		'# ANYAG-0202',
		'',
		'## Overview',
		'',
		'- **Workspace ID**: ANYAG-0000',
		'- **Ticket ID**: ANYAG-0202',
		'- **Ticket Type**: freestyle',
		'',
		'### Self Defined Data (If any)',
		'- **Self Defined Data Structure**: None',
		'- **Self Defined Data Value**:',
		'  - **Status**: a card titled Status',
		...results,
		'',
		'- **Current AI Agent**: None',
		'- **Status**: Done',
		'- **Priority**: Medium',
		'- **Labels**: backend, urgent',
		'',
		'### Link',
		'- **Link To**: None',
		'- **Independent from Parent**: Yes',
		''
	].join('\n');
}

suite('ticketMdRead (UI-43)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const uri = URI.from({ scheme: Schemas.inMemory, path: '/ws/ANYAG-0202/.agents/ticket.md' });

	setup(() => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
	});

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	test('Status, Labels and Independent past the 8 KB mark are read from the whole file', async () => {
		const md = longTicketMd(40);
		const bytes = VSBuffer.fromString(md);
		assert.ok(bytes.byteLength > TICKET_MD_HEAD_BYTES + 1000, `fixture is ${bytes.byteLength} bytes`);
		assert.ok(md.indexOf('- **Status**: Done') > TICKET_MD_HEAD_BYTES);
		assert.ok(md.indexOf('- **Labels**:') > TICKET_MD_HEAD_BYTES);
		assert.ok(md.indexOf('- **Independent from Parent**:') > TICKET_MD_HEAD_BYTES);
		await fileService.writeFile(uri, bytes);

		// the bug: the 8 KB head alone has no Status line
		const head = (await fileService.readFile(uri, { length: TICKET_MD_HEAD_BYTES })).value.toString();
		assert.strictEqual(readTicketStatus(head), undefined);

		const read = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.strictEqual(read.truncated, false);
		assert.strictEqual(read.text, md);
		assert.strictEqual(readTicketStatus(read.text), 'Done');
		assert.deepStrictEqual(readTicketLabels(read.text), ['backend', 'urgent']);
		assert.strictEqual(readIndependentFromParent(read.text), true);
		assert.strictEqual(readTopLevelMetadata(read.text, 'Priority'), 'Medium');
	});

	test('a small file keeps the single head read', async () => {
		const md = longTicketMd(2);
		await fileService.writeFile(uri, VSBuffer.fromString(md));
		const read = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.deepStrictEqual(read, { text: md, truncated: false });
	});

	test('a cut head that already has every wanted line is used without a full read (complete lines only)', async () => {
		const md = longTicketMd(40);
		await fileService.writeFile(uri, VSBuffer.fromString(md));
		const read = await readTicketMdForFields(fileService, uri, ['Ticket ID', ['Ticket Type', 'Entity Type']]);
		assert.strictEqual(read.truncated, true);
		assert.ok(read.text.length <= TICKET_MD_HEAD_BYTES);
		assert.ok(read.text.endsWith('\n'));
		assert.strictEqual(readTopLevelMetadata(read.text, 'Ticket ID'), 'ANYAG-0202');
	});

	test('a line cut by the head is not parsed as a value', async () => {
		// Status line straddles the head boundary: "- **Status**: Do" must not be read
		const prefix = '# T\n- **Ticket Type**: freestyle\n- **Labels**: None\n- **Independent from Parent**: No\n';
		const pad = 'p'.repeat(TICKET_MD_HEAD_BYTES - prefix.length - '- **Status**: Do'.length - 1) + '\n';
		const md = `${prefix}${pad}- **Status**: Done\n`;
		await fileService.writeFile(uri, VSBuffer.fromString(md));
		const read = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.strictEqual(read.truncated, false);
		assert.strictEqual(readTicketStatus(read.text), 'Done');
	});

	test('helpers', () => {
		assert.strictEqual(hasTopLevelTicketField('a\n- **Status**: Done\n', 'Status'), true);
		assert.strictEqual(hasTopLevelTicketField('a\n  - **Status**: Done\n', 'Status'), false);
		assert.strictEqual(hasTopLevelTicketField('- **Entity Type**: x\n', ['Ticket Type', 'Entity Type']), true);
		assert.strictEqual(trimToCompleteLines('a\nb\nc'), 'a\nb\n');
		assert.strictEqual(trimToCompleteLines('abc'), '');
	});
});
