/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { OwnFileWrites } from '../../browser/ownFileWrites.js';

suite('CI-109 ticket page: its own writes vs. changes by others', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ticketMd = URI.file('/ws/T-1/.agents/ticket.md');

	test('only the state the page\'s write left is "own"; a later write by anyone else is not (no time window)', () => {
		let now = 1000;
		const own = new OwnFileWrites(60_000, () => now);
		assert.strictEqual(own.isOwn(ticketMd, 'e1'), false);
		own.note(ticketMd, 'e1');
		assert.strictEqual(own.isOwn(ticketMd, 'e1'), true);
		// a CLI run writes 200 ms after the page's save: a new state -> not own -> the page reloads
		now += 200;
		assert.strictEqual(own.isOwn(ticketMd, 'e2'), false);
		assert.strictEqual(own.isOwn(URI.file('/ws/T-1/.agents/README.md'), 'e1'), false);
		// deletes
		own.note(ticketMd, undefined);
		assert.strictEqual(own.isOwn(ticketMd, undefined), true);
		// records expire
		now += 61_000;
		assert.strictEqual(own.isOwn(ticketMd, 'e1'), false);
	});

	test('wrap: writeFile / createFile / del are recorded, other members pass through; whenIdle waits for writes', async () => {
		let release: () => void = () => { };
		const gate = new Promise<void>(r => { release = r; });
		const fake = {
			marker: 42,
			async writeFile(resource: URI) { await gate; return { resource, etag: 'w1' }; },
			async createFile(resource: URI) { return { resource, etag: 'c1' }; },
			async del() { },
			async stat(resource: URI) { return { resource, etag: 'w1' }; }
		};
		const own = new OwnFileWrites();
		const fs = own.wrap(fake as unknown as IFileService);
		assert.strictEqual((fs as unknown as { marker: number }).marker, 42);
		const writing = fs.writeFile(ticketMd, undefined!);
		assert.strictEqual(own.busy, true);
		let idle = false;
		const idleP = own.whenIdle().then(() => { idle = true; });
		await Promise.resolve();
		assert.strictEqual(idle, false);
		release();
		await writing;
		await idleP;
		assert.strictEqual(idle, true);
		assert.strictEqual(own.isOwn(ticketMd, 'w1'), true);
		const other = URI.file('/ws/T-1/attachments/a.mp3');
		await fs.createFile(other, undefined);
		assert.strictEqual(own.isOwn(other, 'c1'), true);
		await fs.del(other);
		assert.strictEqual(own.isOwn(other, undefined), true);
		assert.strictEqual((await fs.stat(ticketMd)).etag, 'w1');
	});
});
