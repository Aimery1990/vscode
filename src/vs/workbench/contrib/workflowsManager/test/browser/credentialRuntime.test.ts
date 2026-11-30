/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import type { IFileService } from '../../../../../platform/files/common/files.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { CREDENTIAL_MASK, credentialNotFoundMessage, formatCredentialRef, ICredentialResolvedValue, ICredentialVaultService } from '../../../customModules/common/credentialVault.js';
import { IRuntimeCustomField, TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

const FAKE_TOKEN = 'fake-ci34-token-0001';
const FAKE_PASS = 'fake-ci34-pass-0002';

/** A vault stub: resolveValue only (what the runner uses). */
function vault(values: Record<string, ICredentialResolvedValue>): ICredentialVaultService {
	return { resolveValue: async (title: string, item: string) => values[`${title}/${item}`] } as unknown as ICredentialVaultService;
}

function runtime(v: ICredentialVaultService): TicketWorkflowRuntime {
	const inst = { invokeFunction: <R>(fn: (accessor: ServicesAccessor) => R) => fn({ get: () => v } as unknown as ServicesAccessor) } as unknown as IInstantiationService;
	return new TicketWorkflowRuntime({} as IEntityPersistenceService, {} as ICustomModulesService, {} as IFileService, inst, new NullLogService(), {} as IWorkspacesExplorerService, {} as ITerminalService);
}

suite('CI-34 credentials in the component runner', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const realFetch = globalThis.fetch;
	let seen: { url: string; headers: Record<string, string> }[] = [];
	setup(() => {
		seen = [];
		// local echo: the "server" receives the real values and echoes them back in its response
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const headers = { ...(init?.headers as Record<string, string>) };
			seen.push({ url: String(input), headers });
			return new Response(JSON.stringify({ echoAuthorization: headers['Authorization'], echoUrl: String(input) }), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
	});
	teardown(() => { globalThis.fetch = realFetch; });

	const values = {
		'aimery.link API/token': { value: FAKE_TOKEN, secret: true },
		'aimery.link API/username': { value: 'aimery', secret: false },
		'Server/password': { value: FAKE_PASS, secret: true }
	};

	test('HTTP bearer: the request carries the real token; the result (url, body, data) only shows ••••', async () => {
		const rt = runtime(vault(values));
		const field = { id: 'h', label: 'Call', type: 'http_request', httpMethod: 'GET', httpUrl: 'http://127.0.0.1:9/echo?q={q}', httpAuthType: 'bearer', httpAuthToken: formatCredentialRef('aimery.link API', 'token') } as IRuntimeCustomField;
		const res = await rt.executeHttpRequest(field, { q: 'x' });
		assert.strictEqual(seen.length, 1);
		assert.strictEqual(seen[0].headers['Authorization'], `Bearer ${FAKE_TOKEN}`, 'the server receives the token');
		assert.strictEqual(seen[0].url, 'http://127.0.0.1:9/echo?q=x');
		assert.strictEqual(res.ok, true);
		const shown = JSON.stringify(res);
		assert.ok(!shown.includes(FAKE_TOKEN), 'the token never appears in the result');
		assert.strictEqual((res.data as { echoAuthorization: string }).echoAuthorization, `Bearer ${CREDENTIAL_MASK}`);
		assert.strictEqual(field.httpAuthToken, formatCredentialRef('aimery.link API', 'token'), 'the setting keeps the reference');
	});

	test('HTTP API key in the query and basic auth: resolved for the request, masked in the result', async () => {
		const rt = runtime(vault(values));
		const q = await rt.executeHttpRequest({ id: 'h', label: 'Q', type: 'http_request', httpUrl: 'http://127.0.0.1:9/q', httpAuthType: 'api_key', httpApiKeyName: 'key', httpApiKeyLocation: 'query', httpApiKeyValue: formatCredentialRef('Server', 'password') } as IRuntimeCustomField, {});
		assert.ok(seen[0].url.endsWith(`key=${encodeURIComponent(FAKE_PASS)}`));
		assert.ok(!JSON.stringify(q).includes(FAKE_PASS) && q.url.endsWith(`key=${CREDENTIAL_MASK}`), q.url);
		const b = await rt.executeHttpRequest({ id: 'h', label: 'B', type: 'http_request', httpUrl: 'http://127.0.0.1:9/b', httpAuthType: 'basic', httpAuthUsername: formatCredentialRef('aimery.link API', 'username'), httpAuthPassword: formatCredentialRef('Server', 'password') } as IRuntimeCustomField, {});
		const basic = `Basic ${btoa(`aimery:${FAKE_PASS}`)}`;
		assert.strictEqual(seen[1].headers['Authorization'], basic);
		assert.ok(!JSON.stringify(b).includes(btoa(`aimery:${FAKE_PASS}`)), 'the derived Basic header value is masked as well');
	});

	test('a missing credential fails the request before anything is sent, with the Settings hint', async () => {
		const rt = runtime(vault(values));
		const res = await rt.executeHttpRequest({ id: 'h', label: 'M', type: 'http_request', httpUrl: 'http://127.0.0.1:9/m', httpAuthType: 'bearer', httpAuthToken: formatCredentialRef('Gone', 'token') } as IRuntimeCustomField, {});
		assert.strictEqual(seen.length, 0, 'nothing was sent');
		assert.strictEqual(res.ok, false);
		assert.strictEqual(res.error, credentialNotFoundMessage('Gone', 'token'));
		const ssh = await rt.executeSshBatchCommands({ host: '127.0.0.1', user: 'root', password: formatCredentialRef('Gone', 'password'), commands: ['true'] });
		assert.strictEqual(ssh.success, false);
		assert.strictEqual(ssh.error, credentialNotFoundMessage('Gone', 'password'));
	});

	test('plain text still works (backward compatibility)', async () => {
		const rt = runtime(vault({}));
		const res = await rt.executeHttpRequest({ id: 'h', label: 'P', type: 'http_request', httpUrl: 'http://127.0.0.1:9/p', httpAuthType: 'bearer', httpAuthToken: 'legacy-plain' } as IRuntimeCustomField, {});
		assert.strictEqual(seen[0].headers['Authorization'], 'Bearer legacy-plain');
		assert.strictEqual(res.ok, true);
	});
});
