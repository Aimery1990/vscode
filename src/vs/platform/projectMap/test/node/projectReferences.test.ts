/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { ProjectMapNodeService } from '../../node/projectMapNodeService.js';

/*
 * CI-201 (ANYAG-0871): the reference check in the shared process: the map, then a bounded search of the texts for names
 * that are no symbol (found as a word in code: found; nowhere: missing with the closest symbol), and the file name of a
 * missing path with no similar file ("entityDetailEditor.ts, which has componentPalette"). Documents are not searched.
 */
suite('CI-201 reference check (shared process)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;

	setup(() => {
		root = getRandomTestPath(tmpdir(), 'ci201-refs');
		const write = (rel: string, text: string) => { const p = join(root, rel); fs.mkdirSync(join(p, '..'), { recursive: true }); fs.writeFileSync(p, text); };
		write('src/customModules/browser/customModuleSchemaEditor.ts', 'export class CustomModuleSchemaEditor {\n\trender(): void { }\n}\n');
		write('src/workspacesExplorer/browser/entityDetailEditor.ts', 'export class EntityDetailEditor {\n\trender(): void {\n\t\tconst componentPalette = [];\n\t\tconst isMediaPlayer = true;\n\t}\n}\n');
		write('src/shop/orderService.ts', 'export function submitOrder(): void { }\n');
		write('docs/plan.md', 'The plan names `inventedName` and componentPalette.\n');
	});

	teardown(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	test('names: a symbol, a word in code (a local variable), nowhere (missing, closest symbol); paths: a missing file whose name is only an identifier', async () => {
		const svc = new ProjectMapNodeService(new NullLogService());
		const request = { folder: root, secretFile: '', secretFolder: '' };
		const a = await svc.checkReferences(request, {
			paths: [{ path: 'customModules/browser/componentPalette.ts', line: 197 }, { path: 'shop/orderService.ts', line: 1 }, { path: 'shop/orderService.ts', line: 50 }, { path: 'customModules/panels/componentPalette.ts' }, { path: 'tools/runner/doThings.ts' }],
			names: ['submitOrder', 'isMediaPlayer', 'inventedName', 'submitOrdr']
		});
		assert.deepStrictEqual(a.names.map(n => [n.name, n.state]), [['submitOrder', 'found'], ['isMediaPlayer', 'found'], ['inventedName', 'missing'], ['submitOrdr', 'missing']]);
		assert.strictEqual(a.names[1].where, 'src/workspacesExplorer/browser/entityDetailEditor.ts:4');
		// a name only written in a document is not "found"; the closest symbol of a typo is suggested
		assert.strictEqual(a.names[2].suggestion, undefined);
		assert.strictEqual(a.names[3].suggestion, 'submitOrder (src/shop/orderService.ts:1)');
		assert.deepStrictEqual(a.paths[0], { path: 'customModules/browser/componentPalette.ts', line: 197, state: 'missing', suggestion: 'src/workspacesExplorer/browser/entityDetailEditor.ts, which has componentPalette (line 3)' });
		assert.deepStrictEqual(a.paths.slice(1, 3).map(p => [p.state, p.lineOk]), [['found', true], ['found', false]]);
		// a folder the project does not have: missing only when the file name is a code name used in the code
		assert.deepStrictEqual(a.paths[3], { path: 'customModules/panels/componentPalette.ts', state: 'missing', suggestion: 'src/workspacesExplorer/browser/entityDetailEditor.ts, which has componentPalette (line 3)' });
		assert.deepStrictEqual(a.paths[4], { path: 'tools/runner/doThings.ts', state: 'unchecked' });
	});

	test('CI-214: a made-up relative path that starts at a top folder of the project is missing; other folders and absolute paths stay unchecked', async () => {
		const svc = new ProjectMapNodeService(new NullLogService());
		const a = await svc.checkReferences({ folder: root, secretFile: '', secretFolder: '' }, {
			paths: [{ path: 'src/vs/foo/doesNotExist.ts' }, { path: 'lib/vs/foo/doesNotExist.ts' }, { path: '/elsewhere/src/doesNotExist.ts' }],
			names: []
		});
		assert.deepStrictEqual(a.paths.map(p => [p.path, p.state]), [['src/vs/foo/doesNotExist.ts', 'missing'], ['lib/vs/foo/doesNotExist.ts', 'unchecked'], ['/elsewhere/src/doesNotExist.ts', 'unchecked']]);
	});
});
