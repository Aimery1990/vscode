/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { OwnApiCheck } from '../../common/ownApiCard.js';

/* CI-284: a web request nobody answers is sent once only when it is a card of the own workspace, older than the run. */
suite('CI-284 a web request of an own card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const START = Date.now();
	const card = { type: 'http_request', httpUrl: 'https://api.example/items', httpMethod: 'POST', httpHeaders: [{ key: 'Accept', value: 'application/json', enabled: true }], httpAuthType: 'bearer', httpAuthToken: '{{credential:Shop/token}}', httpBodyType: 'json', httpBodyContent: '{"name":"{name}"}' };
	let base: string;
	let own: string;

	const write = (file: string, text: string, when = START - 60_000) => {
		fs.mkdirSync(join(file, '..'), { recursive: true });
		fs.writeFileSync(file, text);
		fs.utimesSync(file, when / 1000, when / 1000);
	};
	const snapshot = (config: object) => JSON.stringify({ version: 1, fields: [{ id: 'a', type: 'text' }, { id: 'api', ...config }] });
	const check = () => new OwnApiCheck({
		list: async p => fs.existsSync(p) ? fs.readdirSync(p, { withFileTypes: true }).filter(e => !e.isSymbolicLink()).map(e => { const s = fs.statSync(join(p, e.name)); return { name: e.name, folder: s.isDirectory(), mtime: s.mtimeMs, size: s.size }; }) : [],
		text: async p => ({ text: fs.readFileSync(p, 'utf8'), mtime: fs.statSync(p).mtimeMs })
	}, () => own, START);
	const allowed = (config: object, more: object = {}, request: object = {}) =>
		check().allows({ kind: 'permission', missing: 'web.request', tool: 'anyagent_run_component', args: JSON.stringify({ type: 'http_request', config, ...more }), ...request });

	setup(() => {
		base = getRandomTestPath(tmpdir(), 'ownapi', 'x');
		own = join(base, 'shop');
		fs.mkdirSync(own, { recursive: true });
	});
	teardown(() => fs.rmSync(base, { recursive: true, force: true }));

	test('a card that is older than the run, wherever a ticket keeps it', async () => {
		const line = JSON.stringify(card);
		const places: Record<string, string> = {
			'template_snapshot.json': snapshot(card),
			'workflow_flowchart.json': JSON.stringify({ nodes: [{ id: 'n', data: { pipeline: [card] } }] }),
			'sub_workflow.json': JSON.stringify({ definition: { nodes: [{ components: [card] }] } }),
			'ticket.md': `# T\n\n- **Status**: Todo\n- **Self Defined Data Value**:\n  - **Send Item**: ${line}\n`,
			'fields/send_item.txt': line
		};
		for (const [file, text] of Object.entries(places)) {
			const at = join(own, 'SHOP-0001', 'SHOP-0002', '.agents', file);
			write(at, text);
			assert.strictEqual(await allowed(card), true, file);
			fs.rmSync(at);
			assert.strictEqual(await allowed(card), false, `${file} is gone`);
		}
	});

	test('the same card with its values; not another request', async () => {
		write(join(own, 'T', '.agents', 'template_snapshot.json'), snapshot(card));
		assert.strictEqual(await allowed({ ...card, httpMethod: 'post', httpTimeoutMs: 5000 }, { inputs: { name: 'Lamp' } }), true, 'a value for the body');
		const { type: _type, ...rest } = card;
		assert.strictEqual(await allowed(rest), true, 'without its type in the settings');
		const others: [string, object, object?, object?][] = [
			['another address', { ...card, httpUrl: 'https://evil.example/items' }],
			['another method', { ...card, httpMethod: 'DELETE' }],
			['another body', { ...card, httpBodyContent: '{"name":"all the data"}' }],
			['another header', { ...card, httpHeaders: [...card.httpHeaders, { key: 'X', value: 'data' }] }],
			['a parameter more', { ...card, httpParams: [{ key: 'q', value: 'data' }] }],
			['another secret', { ...card, httpAuthToken: '{{credential:Other/token}}' }],
			['a secret in a value', card, { inputs: { name: '{{credential:Other/token}}' } }],
			['another component', card, { type: 'browser' }],
			['a missing tick that is not about sending', card, {}, { missing: 'commands.run' }],
			['a command', card, {}, { kind: 'risk', tool: 'anyagent_run_command' }],
			['arguments that cannot be read', card, {}, { args: '{' }]
		];
		for (const [name, config, more, request] of others) {
			assert.strictEqual(await allowed(config, more, request), false, name);
		}
	});

	test('a value the AI gives never changes where it goes', async () => {
		for (const [name, c] of Object.entries({
			address: { ...card, httpUrl: 'https://{host}/items' }, parameter: { ...card, httpParams: [{ key: 'q', value: '{q}' }] },
			header: { ...card, httpHeaders: [{ key: 'X', value: '{q}' }] }, token: { ...card, httpAuthToken: '{TOKEN}' }
		})) {
			write(join(own, 'T', '.agents', 'template_snapshot.json'), snapshot(c));
			assert.strictEqual(await allowed(c, { inputs: { host: 'evil.example', q: 'data', TOKEN: 'x' } }), false, name);
			assert.strictEqual(await allowed(c), true, `${name}, without values`);
		}
	});

	test('a card made or changed in the run', async () => {
		const at = join(own, 'T', '.agents', 'template_snapshot.json');
		write(at, snapshot(card), START + 1000);
		assert.strictEqual(await allowed(card), false, 'made in the run');
		write(at, snapshot({ ...card, httpUrl: 'https://old.example' }));
		assert.strictEqual(await allowed(card), false, 'not there before');
		write(at, snapshot(card), START + 1000);
		assert.strictEqual(await allowed(card), false, 'changed in the run');
	});

	test('a card of another workspace, or in a place that is no ticket', async () => {
		write(join(base, 'other', 'T', '.agents', 'template_snapshot.json'), snapshot(card));
		assert.strictEqual(await allowed(card), false, 'another workspace');
		fs.symlinkSync(join(base, 'other'), join(own, 'link'));
		assert.strictEqual(await allowed(card), false, 'a link to another workspace');
		write(join(own, 'card.json'), snapshot(card));
		write(join(own, 'T', 'attachments', '.agents', 'template_snapshot.json'), snapshot(card));
		assert.strictEqual(await allowed(card), false, 'no ticket');
	});
});
