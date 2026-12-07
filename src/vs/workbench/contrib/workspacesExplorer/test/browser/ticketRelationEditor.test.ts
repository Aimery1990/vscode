/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { appendRelationRef, filterTicketPickCandidates, ITicketPickSetup, ITicketPickSource, ITicketPopover, newestFirst, otherWorkspacePickCandidates, showTicketRelationEditor, ticketPickCandidates, ticketPickGroupLabel, workspacePickCandidates } from '../../browser/ticketRelationEditor.js';

suite('Ticket relation editor picker (UI-99)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const t = (id: string, path: string, o: Partial<ITicketPickSource> = {}): ITicketPickSource => ({
		id, title: `Title of ${id}`, type: 'task', ticketPath: path, folderUri: URI.file(path === '/' ? '/ws' : `/ws/${path}`), removed: false, isWorkspaceRoot: path === '/', ...o
	});
	const tickets = [
		t('DEMO-0000', '/'),
		t('DEMO-0001', 'DEMO-0001', { title: 'Write the plan' }),
		t('DEMO-0002', 'DEMO-0002', { title: 'Old work', removed: true }),
		t('DEMO-0003', 'DEMO-0003', { title: 'Review the plan' }),
		t('DEMO-0010', 'DEMO-0001/DEMO-0010', { title: 'Child step' }),
		t('DEMO-0010', 'DEMO-0003/DEMO-0010', { title: 'Same ID, other folder' })
	];

	test('candidates: not the ticket itself, not the workspace root, not Removed', () => {
		const c = ticketPickCandidates(tickets, URI.file('/ws/DEMO-0003'), false);
		assert.deepStrictEqual(c.map(x => x.ticketPath), ['DEMO-0001', 'DEMO-0001/DEMO-0010', 'DEMO-0003/DEMO-0010']);
	});

	test('candidates: an ID used by two folders is offered by its Ticket Path when asked', () => {
		const c = ticketPickCandidates(tickets, undefined, true);
		assert.deepStrictEqual(c.map(x => x.ref), ['DEMO-0001', 'DEMO-0003', 'DEMO-0001/DEMO-0010', 'DEMO-0003/DEMO-0010']);
		assert.deepStrictEqual(ticketPickCandidates(tickets, undefined, false).map(x => x.ref), ['DEMO-0001', 'DEMO-0003', 'DEMO-0010', 'DEMO-0010']);
	});

	test('filter: by ID or title words, without the listed ones (valid or invalid entries)', () => {
		const c = ticketPickCandidates(tickets, undefined, true);
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'plan', '').shown.map(x => x.id), ['DEMO-0001', 'DEMO-0003']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'review PLAN', '').shown.map(x => x.id), ['DEMO-0003']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, '0003', '').shown.map(x => x.ref), ['DEMO-0003', 'DEMO-0003/DEMO-0010']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, '', 'demo-0001, DEMO-0003 (Invalid), DEMO-0001/DEMO-0010').shown.map(x => x.ref), ['DEMO-0003/DEMO-0010']);
		const capped = filterTicketPickCandidates(c, '', '', 1);
		assert.deepStrictEqual([capped.shown.length, capped.more], [1, 3]);
	});

	test('append: at the end, once; empty and None lists start fresh; invalid markers stay', () => {
		assert.strictEqual(appendRelationRef('', 'DEMO-0001'), 'DEMO-0001');
		assert.strictEqual(appendRelationRef('None', 'DEMO-0001'), 'DEMO-0001');
		assert.strictEqual(appendRelationRef('DEMO-0002 (Invalid), DEMO-0003, ', 'DEMO-0001'), 'DEMO-0002 (Invalid), DEMO-0003, DEMO-0001');
		assert.strictEqual(appendRelationRef('DEMO-0001', 'demo-0001'), 'DEMO-0001');
		assert.strictEqual(appendRelationRef('DEMO-0001', 'DEMO-0003/DEMO-0010'), 'DEMO-0001, DEMO-0003/DEMO-0010');
	});

	test('UI-102: tickets of every workspace, the current one first, grouped by name and code; another workspace\'s ticket only when its bare ID names it alone', () => {
		const o = (id: string, path: string, x: Partial<ITicketPickSource> = {}): ITicketPickSource => ({ ...t(id, path, x), folderUri: URI.file(path === '/' ? '/other' : `/other/${path}`) });
		const third = (id: string, path: string): ITicketPickSource => ({ ...t(id, path), folderUri: URI.file(path === '/' ? '/third' : `/third/${path}`) });
		const workspaces = [
			{ name: 'Other', code: 'OTH', isCurrent: false, tickets: [o('OTH-0000', '/'), o('OTH-0001', 'OTH-0001', { title: 'Other plan' }), o('OTH-0002', 'OTH-0002', { removed: true }), o('DEMO-0001', 'DEMO-0001'), o('DUP-0001', 'DUP-0001')] },
			{ name: 'Demo', code: 'DEMO', isCurrent: true, tickets },
			{ name: 'Third', code: 'THR', isCurrent: false, tickets: [third('THR-0000', '/'), third('DUP-0001', 'DUP-0001'), third('THR-0001', 'THR-0001')] }
		];
		const c = workspacePickCandidates(workspaces, URI.file('/ws/DEMO-0003'), true);
		assert.deepStrictEqual(c.map(x => `${x.group}|${x.ref}`), [
			'Demo (DEMO)|DEMO-0001', 'Demo (DEMO)|DEMO-0001/DEMO-0010', 'Demo (DEMO)|DEMO-0003/DEMO-0010',
			'Other (OTH)|OTH-0001',
			'Third (THR)|THR-0001'
		], 'no workspace root, no Removed, not DEMO-0001 of Other (the current workspace has it), not DUP-0001 (in two workspaces)');
		assert.deepStrictEqual(c.map(x => !!x.otherWorkspace), [false, false, false, true, true]);
		assert.strictEqual(ticketPickGroupLabel({ name: 'DEMO', code: 'DEMO' }), 'DEMO');
		// search across all workspaces (also by workspace name)
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'plan', '').shown.map(x => x.id), ['DEMO-0001', 'OTH-0001']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'third', '').shown.map(x => x.id), ['THR-0001']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, '', 'OTH-0001, DEMO-0001').shown.map(x => x.id), ['DEMO-0010', 'DEMO-0010', 'THR-0001']);
	});

	test('UI-105: newest first per group (Last Updated At), undated last in their order', () => {
		const c = (id: string, group: string, updated?: number) => ({ id, ref: id, title: '', type: 'task', ticketPath: id, group, ...(updated !== undefined ? { updated } : {}) });
		assert.deepStrictEqual(newestFirst([c('A1', 'A', 1), c('A2', 'A'), c('A3', 'A', 3), c('B1', 'B', 9), c('A4', 'A', 2), c('A5', 'A')]).map(x => x.id), ['A3', 'A4', 'A1', 'A2', 'A5', 'B1']);
	});

	test('UI-105: candidates of very large workspaces are built in linear time', () => {
		const big = (prefix: string, root: string, n: number) => Array.from({ length: n }, (_, i): ITicketPickSource => ({ id: `${prefix}-${i}`, title: `Title ${i}`, type: 'task', ticketPath: `${prefix}-${i}`, folderUri: URI.file(`/${root}/${prefix}-${i}`), removed: false, isWorkspaceRoot: false, updated: i }));
		const local = big('BIG', 'big', 20000);
		const start = Date.now();
		const mine = ticketPickCandidates(local, URI.file('/big/BIG-5'), true);
		const others = otherWorkspacePickCandidates(local, [{ name: 'Other', code: 'OTH', tickets: big('OTH', 'other', 20000) }], undefined);
		const found = filterTicketPickCandidates(mine, 'title 19999', '');
		assert.ok(Date.now() - start < 2000, `took ${Date.now() - start} ms`);
		assert.deepStrictEqual([mine.length, others.length, found.shown.map(x => x.id)], [19999, 20000, ['BIG-19999']]);
	});

	suite('the picker of the relation editor', () => {
		const ticks = () => new Promise<void>(resolve => setTimeout(resolve, 0));
		let anchor: HTMLElement;
		let popover: ITicketPopover | undefined;
		setup(() => {
			anchor = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		});
		teardown(() => {
			popover?.close();
			popover = undefined;
			anchor.remove();
		});
		const src = (id: string, root: string, updated?: number, o: Partial<ITicketPickSource> = {}): ITicketPickSource => ({ id, title: `Title of ${id}`, type: 'task', ticketPath: id, folderUri: URI.file(`/${root}/${id}`), removed: false, isWorkspaceRoot: false, ...(updated !== undefined ? { updated } : {}), ...o });
		const open = (pickSetup: () => Promise<ITicketPickSetup>) => {
			popover = showTicketRelationEditor({ anchor, field: 'Link To', className: 'test-link-to', text: '', placeholder: '', inputLabel: 'Link To', loadPicker: pickSetup, save: async () => undefined });
			return popover.element;
		};
		const ids = (el: HTMLElement) => [...el.querySelectorAll('.ticket-relation-picker-item')].map(e => e.getAttribute('data-ticket-id'));
		const statusOf = (el: HTMLElement) => el.querySelector('.ticket-relation-picker-status')!.textContent ?? '';
		const othersBtn = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button.ticket-relation-picker-other-workspaces')!;
		const type = (el: HTMLElement, text: string) => {
			const box = el.querySelector<HTMLInputElement>('input.ticket-relation-picker-search')!;
			box.value = text;
			box.dispatchEvent(new Event('input'));
		};

		test('lists this workspace\'s 30 most recent tickets at once; other workspaces only on the button, as they arrive', async () => {
			const local = Array.from({ length: 40 }, (_, i) => src(`CUR-${String(i).padStart(2, '0')}`, 'cur', i));
			let othersAsked = 0;
			let releaseSlow!: () => void;
			const el = open(async () => ({
				self: URI.file('/cur/CUR-39'), pathForSharedIds: true,
				current: { name: 'Current', code: 'CUR', loadTickets: async () => ({ tickets: local }) },
				others: [
					{ name: 'Fast', code: 'FST', loadTickets: async () => { othersAsked++; return { tickets: [src('FST-1', 'fast', 1), src('FST-2', 'fast', 2)] }; } },
					{ name: 'Slow', code: 'SLW', loadTickets: () => { othersAsked++; return new Promise(resolve => { releaseSlow = () => resolve({ tickets: [src('SLW-1', 'slow')], partial: true }); }); } }
				]
			}));
			await ticks();
			assert.deepStrictEqual(ids(el), Array.from({ length: 30 }, (_, i) => `CUR-${String(38 - i).padStart(2, '0')}`), 'newest first, not itself');
			assert.strictEqual(othersAsked, 0, 'no other workspace is read');
			assert.strictEqual(el.querySelectorAll('.ticket-relation-picker-group').length, 0);
			assert.strictEqual(statusOf(el), 'Showing the 30 most recently updated tickets. Search to find others.');
			assert.strictEqual(othersBtn(el).textContent, 'Show tickets from other workspaces');
			othersBtn(el).click();
			await ticks();
			assert.strictEqual(othersAsked, 2);
			assert.deepStrictEqual(ids(el).slice(30), ['FST-2', 'FST-1'], 'the fast workspace is listed while the slow one still loads');
			assert.ok(/Loading tickets of other workspaces \(1 of 2 done\)/.test(statusOf(el)), statusOf(el));
			assert.strictEqual(othersBtn(el).style.display, 'none');
			releaseSlow();
			await ticks();
			assert.deepStrictEqual([...el.querySelectorAll('.ticket-relation-picker-group')].map(g => g.textContent), ['Current (CUR)', 'Fast (FST)', 'Slow (SLW)']);
			assert.ok(!/Loading/.test(statusOf(el)) && /Slow \(SLW\): not every ticket could be listed/.test(statusOf(el)), statusOf(el));
		});

		test('a search loads the other workspaces and finds their tickets; this workspace is searched in full', async () => {
			let othersAsked = 0;
			const el = open(async () => ({
				self: undefined, pathForSharedIds: false,
				current: { name: 'Current', code: 'CUR', loadTickets: async () => ({ tickets: Array.from({ length: 100 }, (_, i) => src(`CUR-${i}`, 'cur', 1000 - i)) }) },
				others: [{ name: 'Other', code: 'OTH', loadTickets: async () => { othersAsked++; return { tickets: [src('OTH-1', 'oth', 1, { title: 'Unique target' })] }; } }]
			}));
			await ticks();
			type(el, 'CUR-99');
			await ticks();
			assert.deepStrictEqual(ids(el), ['CUR-99'], 'an old ticket of this workspace is found');
			assert.strictEqual(othersAsked, 1, 'the search also loads the other workspaces');
			type(el, 'unique target');
			assert.deepStrictEqual(ids(el), ['OTH-1']);
		});

		test('CI-135: tickets that would make tickets wait for each other are not offered; a line says how many and why', async () => {
			let release!: () => void;
			const el = open(async () => ({
				self: URI.file('/cur/CUR-1'), pathForSharedIds: false,
				current: { name: 'Current', code: 'CUR', loadTickets: async () => ({ tickets: [src('CUR-2', 'cur', 3), src('CUR-3', 'cur', 2), src('CUR-4', 'cur', 1)] }) },
				others: [{ name: 'Other', code: 'OTH', loadTickets: async () => ({ tickets: [src('OTH-1', 'oth', 1), src('OTH-2', 'oth', 2)] }) }],
				hidden: { kind: 'cycle', load: () => new Promise<readonly URI[]>(resolve => { release = () => resolve([URI.file('/cur/CUR-3'), URI.file('/oth/OTH-2')]); }) }
			}));
			await ticks();
			assert.deepStrictEqual(ids(el), ['CUR-2', 'CUR-3', 'CUR-4'], 'listed at once; nothing hidden before the list of hidden tickets arrives');
			release();
			await ticks();
			assert.deepStrictEqual(ids(el), ['CUR-2', 'CUR-4']);
			assert.ok(statusOf(el).includes('2 tickets are not shown: picking them would make tickets wait for each other.'), statusOf(el));
			othersBtn(el).click();
			await ticks();
			assert.deepStrictEqual(ids(el), ['CUR-2', 'CUR-4', 'OTH-1']);
			popover!.close();
			const el2 = open(async () => ({
				self: URI.file('/cur/CUR-1'), pathForSharedIds: false,
				current: { name: 'Current', code: 'CUR', loadTickets: async () => ({ tickets: [src('CUR-2', 'cur', 3), src('CUR-3', 'cur', 2)] }) },
				others: [],
				hidden: { kind: 'mutual', load: async () => [URI.file('/cur/CUR-2')] }
			}));
			await ticks();
			await ticks();
			assert.deepStrictEqual(ids(el2), ['CUR-3']);
			assert.ok(statusOf(el2).includes('1 ticket is not shown: it already links to this ticket.'), statusOf(el2));
		});

		test('errors are plain messages, never an endless Loading', async () => {
			let el = open(async () => { throw new Error('disk gone'); });
			await ticks();
			assert.strictEqual(statusOf(el), 'Could not load the tickets: disk gone');
			popover!.close();
			el = open(async () => ({
				self: undefined, pathForSharedIds: false,
				current: { name: 'Current', code: 'CUR', loadTickets: async () => { throw new Error('unreadable folder'); } },
				others: [{ name: 'Other', code: 'OTH', loadTickets: async () => { throw new Error('no access'); } }]
			}));
			await ticks();
			assert.ok(/Could not load this workspace's tickets: unreadable folder/.test(statusOf(el)), statusOf(el));
			type(el, 'x');
			await ticks();
			assert.ok(/Could not load the tickets of Other \(OTH\) \(no access\)\./.test(statusOf(el)) && !/Loading/.test(statusOf(el)), statusOf(el));
		});
	});
});
