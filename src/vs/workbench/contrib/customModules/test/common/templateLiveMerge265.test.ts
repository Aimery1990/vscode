/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { ITemplateTracking, mergeTemplateLive } from '../../common/templateLiveMerge.js';

suite('UI-265: a template that is open in the designer and saved by somebody else', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const field = (id: string, more: Partial<ICustomField> = {}): ICustomField => ({ id, label: id.toUpperCase(), type: 'text', ...more } as ICustomField);
	const mod = (fields: ICustomField[], more: Partial<ICustomModule> = {}): ICustomModule => ({ id: 'tpl', name: 'Tpl', icon: 'package', color: '#111111', fields, ...more } as ICustomModule);
	const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
	const open = (disk: ICustomModule): { tracking: ITemplateTracking; draft: ICustomModule } => ({ draft: copy(disk), tracking: { base: copy(disk), clean: copy(disk) } });
	const settings = (f: ICustomField) => f as unknown as Record<string, unknown>;
	const ids = (m: ICustomModule) => (m.fields ?? []).map(f => f.id).join(' ');
	const start = () => mod([field('title'), field('a'), field('b'), field('c')], { description: 'old', prompt: 'p' });

	test('the same content, other bookkeeping: nothing', () => {
		const { tracking, draft } = open(start());
		const before = copy(draft);
		const r = mergeTemplateLive(tracking, draft, { ...start(), version: 7, updatedAt: 99, versionHash: 'x' } as ICustomModule);
		assert.deepStrictEqual(r, { keys: [], changed: [], added: [], removed: [], reordered: false, kept: [] });
		assert.deepStrictEqual(draft, before);
	});

	test('one card changed: only its settings; the objects stay the same', () => {
		const { tracking, draft } = open(start());
		const [list, a, b] = [draft.fields, draft.fields![1], draft.fields![2]];
		const disk = start();
		disk.fields![1].label = 'New';
		disk.description = 'new';
		settings(disk.fields![2]).showLog = false; // (not set can mean on: this is a change)
		const r = mergeTemplateLive(tracking, draft, disk);
		assert.deepStrictEqual([r.keys, r.changed, r.kept], [['description'], ['a', 'b'], []]);
		assert.strictEqual(draft.fields, list);
		assert.strictEqual(draft.fields![1], a);
		assert.strictEqual(draft.fields![2], b);
		assert.deepStrictEqual([a.label, draft.description], ['New', 'new']);
	});

	test('what the person typed stays; the other settings of the same card are taken over', () => {
		const { tracking, draft } = open(mod([field('title'), field('a', { prompt: 'one', model: 'm1' } as Partial<ICustomField>)]));
		settings(draft.fields![1]).prompt = 'one and mine';
		const disk = mod([field('title'), field('a', { prompt: 'one', model: 'm2' } as Partial<ICustomField>)]);
		assert.deepStrictEqual(mergeTemplateLive(tracking, draft, disk).kept, []);
		assert.deepStrictEqual({ ...draft.fields![1] }, field('a', { prompt: 'one and mine', model: 'm2' } as Partial<ICustomField>));
		// both changed the same setting: the person's text stays, and it is said once
		const later = mod([field('title'), field('a', { prompt: 'theirs', model: 'm2' } as Partial<ICustomField>)]);
		assert.strictEqual(mergeTemplateLive(tracking, draft, later).kept.length, 1);
		assert.strictEqual(mergeTemplateLive(tracking, draft, later).kept.length, 0);
		assert.strictEqual(settings(draft.fields![1]).prompt, 'one and mine');
	});

	test('new, deleted and moved cards; an own new card and an own change survive', () => {
		const { tracking, draft } = open(start());
		draft.fields!.splice(2, 0, field('mine'));
		draft.fields!.find(f => f.id === 'c')!.label = 'My C';
		const r = mergeTemplateLive(tracking, draft, mod([field('title'), field('x'), field('b'), field('a')], { description: 'old', prompt: 'p' }));
		assert.strictEqual(ids(draft), 'title x b c a mine');
		assert.deepStrictEqual([r.added, r.removed, r.reordered, r.kept], [['x'], [], true, ['My C']]);
		const r2 = mergeTemplateLive(tracking, draft, mod([field('title'), field('x'), field('a')], { description: 'old', prompt: 'p' }));
		assert.deepStrictEqual([r2.removed, ids(draft)], [['b'], 'title x c a mine']);
	});

	test('a card deleted here does not come back; an own order stays', () => {
		const { tracking, draft } = open(start());
		draft.fields!.splice(1, 1);
		draft.fields!.reverse();
		const disk = start();
		disk.fields!.splice(1, 2, field('b'), field('a', { label: 'Changed there' }));
		const before = ids(draft);
		assert.strictEqual(mergeTemplateLive(tracking, draft, disk).reordered, false);
		assert.strictEqual(ids(draft), before);
	});

	test('a setting that is held is taken over the next time', () => {
		const { tracking, draft } = open(start());
		const disk = { ...start(), statuses: [{ id: 's', label: 'S', color: '#fff', category: 'Todo' }] } as ICustomModule;
		assert.deepStrictEqual(mergeTemplateLive(tracking, draft, disk, new Set(['statuses'])).keys, []);
		assert.deepStrictEqual(mergeTemplateLive(tracking, draft, disk).keys, ['statuses']);
	});
});
