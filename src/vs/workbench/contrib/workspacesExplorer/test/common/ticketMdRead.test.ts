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
import { hasTopLevelTicketField, readFileRange, readTicketMdForFields, readTicketMdMetadataText, TICKET_MD_HEAD_BYTES, TICKET_MD_MAX_BYTES, TICKET_MD_TAIL_BYTES, TICKET_MD_TREE_FIELDS, trimToCompleteLines } from '../../common/ticketMdRead.js';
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

	test('UI-65: a ticket.md between half and all of the head size (ANYAG-0096: 5638 bytes) keeps its Status', async () => {
		// before: the ranged head read (readFileStream, length 8 KB) returned only `8192 - size` bytes of such a file
		// (2554 of 5638), which ended before the Status line; the tree then drew the row without a status chip
		const md = longTicketMd(14);
		const bytes = VSBuffer.fromString(md);
		assert.ok(bytes.byteLength > TICKET_MD_HEAD_BYTES / 2 && bytes.byteLength < TICKET_MD_HEAD_BYTES, `fixture is ${bytes.byteLength} bytes`);
		await fileService.writeFile(uri, bytes);
		const head = await readFileRange(fileService, uri, { length: TICKET_MD_HEAD_BYTES });
		assert.strictEqual(head.value.byteLength, bytes.byteLength);
		const read = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.deepStrictEqual(read, { text: md, truncated: false });
		assert.strictEqual(readTicketStatus(read.text), 'Done');
		assert.deepStrictEqual(readTicketLabels(read.text), ['backend', 'urgent']);
	});

	test('UI-65: a ranged read returns min(length, size - position) bytes for every size around the head', async () => {
		for (const size of [1, 100, 4095, 4096, 4097, 5638, 8191, 8192, 8193, 20000]) {
			const bytes = VSBuffer.fromString('x'.repeat(size));
			await fileService.writeFile(uri, bytes);
			const head = await readFileRange(fileService, uri, { length: TICKET_MD_HEAD_BYTES });
			assert.strictEqual(head.value.byteLength, Math.min(size, TICKET_MD_HEAD_BYTES), `head of ${size} bytes`);
			assert.strictEqual(head.size, size);
			const tail = await readFileRange(fileService, uri, { position: Math.floor(size / 2), length: TICKET_MD_TAIL_BYTES });
			assert.strictEqual(tail.value.byteLength, Math.min(size - Math.floor(size / 2), TICKET_MD_TAIL_BYTES), `tail of ${size} bytes`);
		}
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

	test('UI-62: a big file (a stored job page) is read as head + its trailing section, not whole', async () => {
		// ~2 MB of stored results: before UI-62 the 1 MB read never reached the Status line
		const md = longTicketMd(6500);
		assert.ok(md.length > TICKET_MD_MAX_BYTES * 1.5, `fixture is ${md.length} bytes`);
		await fileService.writeFile(uri, VSBuffer.fromString(md));
		const reads: (number | undefined)[] = [];
		const readFileStream = fileService.readFileStream.bind(fileService);
		fileService.readFileStream = (resource, options, token) => { reads.push(options?.length ?? -1); return readFileStream(resource, options, token); };
		const read = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.deepStrictEqual(reads, [TICKET_MD_HEAD_BYTES, -1], 'the head, then the tail (no whole-file read)');
		assert.deepStrictEqual([read.truncated, read.headAndTail], [true, true]);
		assert.ok(read.text.length < TICKET_MD_HEAD_BYTES + TICKET_MD_TAIL_BYTES);
		assert.strictEqual(readTicketStatus(read.text), 'Done');
		assert.deepStrictEqual(readTicketLabels(read.text), ['backend', 'urgent']);
		assert.strictEqual(readIndependentFromParent(read.text), true);
		assert.strictEqual(readTopLevelMetadata(read.text, 'Ticket Type'), 'freestyle');
		// a line that is absent (no Labels) does not force a whole-file read: the trailing section is complete
		const noLabels = md.replace('- **Labels**: backend, urgent\n', '');
		await fileService.writeFile(uri, VSBuffer.fromString(noLabels));
		reads.length = 0;
		const read2 = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.deepStrictEqual([reads.length, read2.headAndTail, readTicketStatus(read2.text), readTicketLabels(read2.text)], [2, true, 'Done', []]);
	});

	test('UI-62: a tail without the trailing section falls back to the whole file', async () => {
		// the Status line is far from the end (a long Link section): the tail alone does not hold it
		const md = longTicketMd(200) + `\n### Notes\n${'- note line\n'.repeat(3000)}`;
		await fileService.writeFile(uri, VSBuffer.fromString(md));
		const read = await readTicketMdForFields(fileService, uri, TICKET_MD_TREE_FIELDS);
		assert.deepStrictEqual([read.truncated, read.headAndTail], [false, undefined]);
		assert.strictEqual(readTicketStatus(read.text), 'Done');
	});

	test('UI-136: readTicketMdMetadataText: small file whole, big file head + trailing section, else whole', async () => {
		const small = longTicketMd(2);
		await fileService.writeFile(uri, VSBuffer.fromString(small));
		assert.strictEqual(await readTicketMdMetadataText(fileService, uri), small);
		const big = longTicketMd(6500);
		await fileService.writeFile(uri, VSBuffer.fromString(big));
		let whole = 0;
		const readFile = fileService.readFile.bind(fileService);
		fileService.readFile = (resource, options, token) => { whole++; return readFile(resource, options, token); };
		const text = await readTicketMdMetadataText(fileService, uri);
		assert.strictEqual(whole, 0);
		assert.ok(text.length < TICKET_MD_HEAD_BYTES + TICKET_MD_TAIL_BYTES);
		assert.deepStrictEqual([readTicketStatus(text), readTopLevelMetadata(text, 'Link To'), readIndependentFromParent(text), readTopLevelMetadata(text, 'Ticket ID')], ['Done', 'None', true, 'ANYAG-0202']);
		// the trailing section is not in the tail: the whole file (nothing cut)
		const odd = longTicketMd(200) + `\n### Notes\n${'- note line\n'.repeat(3000)}`;
		await fileService.writeFile(uri, VSBuffer.fromString(odd));
		assert.strictEqual(await readTicketMdMetadataText(fileService, uri), odd);
		assert.strictEqual(whole, 1);
		await assert.rejects(readTicketMdMetadataText(fileService, URI.from({ scheme: Schemas.inMemory, path: '/missing.md' })));
	});

	test('helpers', () => {
		assert.strictEqual(hasTopLevelTicketField('a\n- **Status**: Done\n', 'Status'), true);
		assert.strictEqual(hasTopLevelTicketField('a\n  - **Status**: Done\n', 'Status'), false);
		assert.strictEqual(hasTopLevelTicketField('- **Entity Type**: x\n', ['Ticket Type', 'Entity Type']), true);
		assert.strictEqual(trimToCompleteLines('a\nb\nc'), 'a\nb\n');
		assert.strictEqual(trimToCompleteLines('abc'), '');
	});
});
