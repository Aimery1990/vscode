/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { McpCommand, parseMcpCommand, parseMcpCommandText, parsePasted, splitCommandLine } from '../../common/anyagentMcpCommand.js';
import { importPath, readImportFile, readServersJson, readToml, toClaudeVariables, toClientVariables } from '../../common/anyagentMcpFormats.js';
import { destinationId, isSecretName, isSecretValue, maskSecrets, takeOutSecrets } from '../../common/anyagentMcpSecrets.js';
import { createMcpLink, parseMcpLink } from '../../common/anyagentMcpLink.js';
import { changeProjectFile, describeImport, describeList, describeServer, describeTarget, explainError, explainRegistrationError, helpText, projectProblem, toUserConfig } from '../../common/anyagentMcpText.js';
import { AnyAgentMcpState, IAnyAgentMcpServerInfo, IMcpServerSpec } from '../../common/anyagentMcpTypes.js';

const KEY = 'sk-test0123456789abcdefXYZ';

function added(command: McpCommand): IMcpServerSpec {
	assert.strictEqual(command.kind, 'add', command.kind === 'error' ? command.message : command.kind);
	return (command as Extract<McpCommand, { kind: 'add' }>).servers[0];
}

function message(command: McpCommand): string {
	assert.strictEqual(command.kind, 'error');
	return (command as Extract<McpCommand, { kind: 'error' }>).message;
}

suite('AnyAgent MCP - commands', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Claude Code spellings of add', () => {
		assert.deepStrictEqual(added(parseMcpCommandText('claude mcp add --transport http notion https://mcp.example.com/mcp')),
			{ name: 'notion', transport: 'http', url: 'https://mcp.example.com/mcp', headers: {} });
		assert.deepStrictEqual(added(parseMcpCommandText('claude mcp add --transport sse asana https://mcp.example.com/sse --header "X-Team: a b"')),
			{ name: 'asana', transport: 'http', url: 'https://mcp.example.com/sse', headers: { 'X-Team': 'a b' } });
		assert.deepStrictEqual(added(parseMcpCommandText('claude mcp add --env A=1 B=2 --transport stdio airtable -- npx -y airtable-mcp-server --port 3')),
			{ name: 'airtable', transport: 'stdio', command: 'npx', args: ['-y', 'airtable-mcp-server', '--port', '3'], env: { A: '1', B: '2' } });
		assert.deepStrictEqual(added(parseMcpCommandText('claude mcp add files npx -y server-files /tmp -s user')),
			{ name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'server-files', '/tmp'], env: {} });
	});

	test('Codex spellings of add', () => {
		assert.deepStrictEqual(added(parseMcpCommandText('codex mcp add docs --url https://mcp.example.com/mcp --bearer-token-env-var DOCS_TOKEN')),
			{ name: 'docs', transport: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${env:DOCS_TOKEN}' } });
		assert.deepStrictEqual(added(parseMcpCommandText('codex mcp add ctx --env K=v -- npx -y ctx-mcp')),
			{ name: 'ctx', transport: 'stdio', command: 'npx', args: ['-y', 'ctx-mcp'], env: { K: 'v' } });
	});

	test('a pasted line over several lines, with quotes and variables', () => {
		assert.deepStrictEqual(added(parseMcpCommandText('$ claude mcp add \\\n  --header "Authorization: Bearer $MY_KEY" \\\n  gh https://api.example.com/mcp/')),
			{ name: 'gh', transport: 'http', url: 'https://api.example.com/mcp/', headers: { Authorization: 'Bearer ${env:MY_KEY}' } });
		assert.deepStrictEqual(splitCommandLine(`a 'b $X c' "d \\"e\\"" f\\ g`), ['a', 'b $X c', 'd "e"', 'f g']);
	});

	test('nothing in a pasted text is run', () => {
		for (const text of ['claude mcp add a https://x.example/$(whoami)', 'claude mcp add a `id`', 'claude mcp add a https://x.example; rm -rf ~', 'claude mcp add a https://x.example && ls', 'claude mcp add a https://x.example\nls', 'claude mcp add "a']) {
			assert.strictEqual(parseMcpCommandText(text).kind, 'error', text);
		}
	});

	test('scopes', () => {
		const scope = (text: string) => { const c = parseMcpCommandText(text); return c.kind === 'add' ? [c.scope, c.notes.length] : c.kind; };
		assert.deepStrictEqual([
			scope('mcp add a https://x.example'), scope('mcp add a -s project https://x.example'), scope('mcp add a --scope=local https://x.example'), scope('mcp add a --scope everyone https://x.example'),
		], [['user', 0], ['project', 0], ['user', 1], 'error']);
	});

	test('commands about one server, other names and help', () => {
		assert.deepStrictEqual(parseMcpCommandText('/mcp remove docs -s project'), { kind: 'remove', name: 'docs', scope: 'project' });
		assert.deepStrictEqual(['get', 'login', 'logout', 'enable', 'disable', 'start', 'stop'].map(k => parseMcpCommand([k, 'x']).kind), ['get', 'login', 'logout', 'enable', 'disable', 'start', 'stop']);
		assert.deepStrictEqual([[], ['ls'], ['help'], ['add', '--help'], ['rm', 'x'], ['add-from-claude-desktop']].map(w => parseMcpCommand(w).kind), ['list', 'list', 'help', 'help', 'remove', 'import']);
		assert.strictEqual(parseMcpCommand(['add', 'x', '--', 'tool', '--help']).kind, 'add');
		assert.deepStrictEqual(parseMcpCommand(['import', 'codex', 'a', 'b']), { kind: 'import', source: 'codex', names: ['a', 'b'], all: false, scope: 'user' });
	});

	test('what is not supported says so', () => {
		assert.match(message(parseMcpCommand(['serve'])), /not supported/);
		assert.match(message(parseMcpCommand(['constructor'])), /not known/);
		assert.match(message(parseMcpCommand(['add', 'x', 'wss://a.example'])), /WebSocket/);
		assert.match(message(parseMcpCommand(['add', '-t', 'ws', 'x', 'y'])), /not supported/);
		assert.match(message(parseMcpCommand(['add', '--client-secret', 'x', 'https://a.example'])), /secure storage/);
		assert.match(message(parseMcpCommand(['add', 'x', '--url', 'https://a.example', '--', 'node'])), /not both/);
		assert.match(message(parseMcpCommand(['add', 'x', 'https://me:pw@a.example'])), /user name or password/);
		assert.match(message(parseMcpCommand(['add', 'x', '--header', 'A: b', '--', 'node'])), /only work for a web address/);
		assert.match(message(parseMcpCommand(['add', '../x', 'https://a.example'])), /cannot be used/);
		assert.strictEqual(parseMcpCommand(['add']).kind, 'error');
		assert.strictEqual(parseMcpCommand(['add', 'x']).kind, 'error');
	});

	test('messages never repeat a key', () => {
		for (const words of [['add', 'x', '--bearer-token-env-var', KEY + '!', 'https://a.example'], ['add', 'x', '--header', KEY, 'https://a.example'], ['add', 'x', '--env', KEY, '--', 'n'], ['add-json', 'x', `{"env":{"K":"${KEY}"`]]) {
			assert.ok(!message(parseMcpCommand(words)).includes(KEY));
		}
	});

	test('pasted text in Settings', () => {
		assert.strictEqual(added(parsePasted('https://mcp.linear.example/sse')).name, 'linear');
		assert.strictEqual(added(parsePasted('{"mcpServers":{"a":{"command":"npx","args":["x"]}}}')).command, 'npx');
		assert.strictEqual(added(parsePasted('"a": {"url":"https://a.example/mcp"},')).url, 'https://a.example/mcp');
		assert.strictEqual(added(parsePasted(`claude mcp add-json w '{"type":"http","url":"https://a.example"}'`)).name, 'w');
		assert.strictEqual(parsePasted('claude mcp remove a').kind, 'error');
		assert.strictEqual(parsePasted('ls -la').kind, 'error');
		assert.strictEqual(parsePasted('  ').kind, 'error');
	});
});

suite('AnyAgent MCP - secrets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('names and values that are keys', () => {
		assert.deepStrictEqual(['Authorization', 'X-Api-Key', 'GITHUB_TOKEN', 'DB_PASSWORD', 'OPENAI_KEY', 'CLIENT_SECRET', 'Cookie', 'SSH_PASS'].filter(n => !isSecretName(n)), []);
		assert.deepStrictEqual(['MAX_TOKENS', 'TOKEN_LIMIT', 'KEY_PATH', 'LOG_LEVEL', 'KEYBOARD', 'client_id', 'PORT', 'monkey'].filter(isSecretName), []);
		assert.deepStrictEqual([KEY, 'Bearer abc123', 'ghp_0123456789abcdefghij', 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6'].filter(v => !isSecretValue(v)), []);
		assert.deepStrictEqual(['Bearer ${env:X}', '/Users/me/projects/some/long/folder/name/2026', '@modelcontextprotocol/server-everything', 'hello'].filter(isSecretValue), []);
	});

	test('every place of a definition is cleaned', () => {
		const taken = takeOutSecrets({ name: 'My Srv', transport: 'stdio', command: 'npx', env: { API_KEY: 'abc', MODE: 'fast' }, args: ['--token', 'tok1', '--api-key=tok2', '-e', 'DB_PASSWORD=tok3', '--header', 'Authorization: Bearer tok4', KEY, 'https://a.example/mcp?key=tok5&v=1', '--verbose'] });
		const id = taken.secrets[0].inputId.split('-').at(-1);
		const saved = JSON.stringify([taken.spec, taken.inputs]);
		assert.deepStrictEqual(taken.secrets.map(s => s.value), ['abc', 'tok1', 'tok2', 'tok3', 'Bearer tok4', KEY, 'tok5']);
		assert.ok(!/tok\d|abc|sk-test/.test(saved), saved);
		assert.strictEqual(new Set(taken.inputs.map(i => i.id)).size, 7);
		assert.ok(taken.inputs.every(i => i.password));
		assert.deepStrictEqual(taken.spec.env, { API_KEY: `\${input:mcp-my-srv-api-key-${id}}`, MODE: 'fast' });
		assert.strictEqual(taken.spec.args?.at(-2), `https://a.example/mcp?key=\${input:mcp-my-srv-key-${id}}&v=1`);
	});

	test('a web address and its headers', () => {
		const taken = takeOutSecrets({ name: 'z', transport: 'http', url: 'https://a.example/s/a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6/mcp', headers: { Authorization: 'Bearer x1', 'X-Ref': 'Bearer ${env:T}', Accept: 'text/plain' } });
		const id = destinationId({ url: 'https://a.example' });
		assert.strictEqual(taken.spec.url, `https://a.example/s/\${input:mcp-z-address-key-${id}}/mcp`);
		assert.deepStrictEqual(taken.spec.headers, { Authorization: `\${input:mcp-z-authorization-${id}}`, 'X-Ref': 'Bearer ${env:T}', Accept: 'text/plain' });
		assert.strictEqual(describeTarget(taken.spec), 'https://a.example/s/••••/mcp');
	});

	test('a saved key belongs to one destination', () => {
		const idFor = (url: string) => takeOutSecrets({ name: 'a', transport: 'http', url, headers: { Authorization: 'Bearer x1' } }).secrets[0].inputId;
		assert.strictEqual(idFor('https://a.example/mcp'), idFor('https://A.example/other'));
		assert.notStrictEqual(idFor('https://a.example/mcp'), idFor('https://b.example/mcp'));
	});

	test('links name a saved server and nothing else', () => {
		assert.deepStrictEqual(parseMcpLink(URI.parse(createMcpLink('anyagent', 'login', 'my srv&x'))), { action: 'login', name: 'my srv&x' });
		for (const link of ['anyagent://anyagent-mcp/add?name=a', 'anyagent://anyagent-mcp/remove?name=a', 'anyagent://anyagent-mcp/login', 'anyagent://anyagent-mcp/login?url=b&name=a', 'anyagent://other/login?name=a']) {
			assert.strictEqual(parseMcpLink(URI.parse(link)), undefined, link);
		}
	});

	test('texts are masked and stay readable', () => {
		assert.strictEqual(maskSecrets('401 from https://a.example/?api_key=zzz1&x=2 with Authorization: Bearer abc123def'), '401 from https://a.example/?api_key=••••&x=2 with Authorization: Bearer ••••');
		assert.strictEqual(maskSecrets('{"access_token":"q1w2","n":1}'), '{"access_token":"••••","n":1}');
		assert.strictEqual(maskSecrets('value hunter22 failed', ['hunter22']), 'value •••• failed');
		assert.strictEqual(maskSecrets('Error spawn npx ENOENT'), 'Error spawn npx ENOENT');
		assert.strictEqual(maskSecrets('Bearer token missing'), 'Bearer token missing');
		assert.ok(!maskSecrets(`bad ${KEY}.`).includes(KEY));
	});
});

suite('AnyAgent MCP - formats', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('JSON of Claude, VS Code and single servers', () => {
		const read = readServersJson('{"servers":{"a":{"type":"http","url":"https://a.example","headers":{"K":"${input:k}"}}},"inputs":[{"id":"k","type":"promptString","description":"The key"}]}').servers;
		assert.deepStrictEqual(JSON.parse(JSON.stringify(read)), [{
			name: 'a', transport: 'http', url: 'https://a.example', headers: { K: `\${input:mcp-a-ask-k-${destinationId({ url: 'https://a.example' })}}` },
			inputs: [{ id: `mcp-a-ask-k-${destinationId({ url: 'https://a.example' })}`, type: 'promptString', description: 'The key', password: true }],
		}]);
		assert.strictEqual(readServersJson('{"command":"x"}').problems.length, 1);
		assert.strictEqual(readServersJson('{"a":{"command":"x","env":{"T":"${TOKEN}"}}}').servers[0].env?.T, '${env:TOKEN}');
		assert.deepStrictEqual(readServersJson('{"mcpServers":{"__proto__":{"command":"x"},"b":{},"c":{"type":"ws","url":"ws://x"}}}').servers, []);
		assert.strictEqual(readServersJson('[1]').problems.length, 1);
	});

	test('a definition cannot read the saved key of another server or run an app command', () => {
		for (const value of ['${input:mcp-other-authorization}', '${command:workbench.action.quit}', '${config:x.y}']) {
			const read = readServersJson(JSON.stringify({ a: { url: 'https://a.example', headers: { K: value } } }));
			assert.deepStrictEqual([read.servers.length, read.problems.length], [0, 1], value);
		}
	});

	test('variables go both ways', () => {
		assert.strictEqual(toClientVariables('a ${B} ${workspaceFolder} ${env:C}'), 'a ${env:B} ${workspaceFolder} ${env:C}');
		assert.strictEqual(toClaudeVariables('a ${env:B}'), 'a ${B}');
	});

	test('the Codex file', () => {
		const text = [
			'model = "x" # comment', 'when = 2026-01-02', '[mcp_servers.ctx]', 'command = "npx"', 'args = [', '  "-y", # first', '  \'ctx\',', ']', 'startup_timeout_sec = 20',
			'[mcp_servers.ctx.env]', 'A = "1\\n2"', '[mcp_servers."my docs"]', 'url = "https://a.example/mcp"', 'bearer_token_env_var = "T"', 'http_headers = { "X-A" = "b", c.d = 1 }',
			'env_http_headers = { "X-E" = "EV" }', '[[other]]', 'a = """', 'x"y"""', '[[other]]', 'b = true',
		].join('\n');
		const source = readImportFile('codex', '~/.codex/config.toml', text);
		assert.deepStrictEqual(source.problems, []);
		assert.deepStrictEqual(source.items.map(i => i.spec), [
			{ name: 'ctx', transport: 'stdio', command: 'npx', args: ['-y', 'ctx'], env: { A: '1\n2' } },
			{ name: 'my docs', transport: 'http', url: 'https://a.example/mcp', headers: { 'X-A': 'b', 'X-E': '${env:EV}', Authorization: 'Bearer ${env:T}' } },
		]);
		assert.throws(() => readToml('a = '));
		assert.throws(() => readToml('[a'));
		assert.throws(() => readToml('a = "x'));
		assert.strictEqual(readImportFile('codex', 'p', `key = "${KEY}`).problems.length, 1);
	});

	test('the Claude files', () => {
		const source = readImportFile('claude-code', '~/.claude.json', JSON.stringify({ mcpServers: { a: { command: 'x' } }, projects: { '/p': { mcpServers: { b: { type: 'http', url: 'https://b.example' } } }, '/q': {} } }));
		assert.deepStrictEqual(source.items.map(i => [i.spec.name, i.detail]), [['a', undefined], ['b', 'used in /p']]);
		assert.deepStrictEqual(importPath('claude-desktop', 'mac').at(-1), 'claude_desktop_config.json');
		const text = describeImport([source], 'anyagent mcp');
		assert.ok(text.includes('Nothing was added yet') && text.includes('anyagent mcp import claude-code a'));
	});
});

suite('AnyAgent MCP - saving and texts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const http: IMcpServerSpec = { name: 'a', transport: 'http', url: 'https://a.example', headers: { T: '${env:T}' } };

	test('user file entries', () => {
		assert.deepStrictEqual(toUserConfig({ ...http, clientId: 'c' }), { type: 'http', url: 'https://a.example', headers: { T: '${env:T}' }, oauth: { clientId: 'c' } });
		assert.deepStrictEqual(toUserConfig({ name: 'b', transport: 'stdio', command: 'x', args: ['1'], env: {} }), { type: 'stdio', command: 'x', args: ['1'] });
	});

	test('.mcp.json keeps what it had', () => {
		const before = '{"note":1,"mcpServers":{"z":{"command":"z","extra":true}}}';
		const after = JSON.parse(changeProjectFile(before, 'a', http));
		assert.deepStrictEqual(after, { note: 1, mcpServers: { z: { command: 'z', extra: true }, a: { type: 'http', url: 'https://a.example', headers: { T: '${T}' } } } });
		assert.deepStrictEqual(JSON.parse(changeProjectFile(JSON.stringify(after), 'a', undefined)), JSON.parse(before));
		assert.throws(() => changeProjectFile('{oops', 'a', http), /nothing was changed/);
	});

	test('a key never goes into .mcp.json', () => {
		assert.strictEqual(projectProblem(takeOutSecrets(http)), undefined);
		const problem = projectProblem(takeOutSecrets({ ...http, headers: { Authorization: `Bearer ${KEY}` } }));
		assert.ok(problem?.includes('Authorization') && !problem.includes(KEY));
	});

	test('list, one server and help', () => {
		const server: IAnyAgentMcpServerInfo = { id: '1', name: 'a', scope: 'user', source: 'your settings', transport: 'http', target: 'https://a.example', headerNames: ['Authorization'], envNames: [], state: AnyAgentMcpState.Connected, tools: [{ name: 't', description: '' }], account: 'me' };
		assert.strictEqual(describeList([server]), 'a: https://a.example - Connected, 1 tool');
		assert.ok(describeServer({ ...server, state: AnyAgentMcpState.Failed, problem: 'P.', originalError: 'raw' }).includes('P.\n  Original error: raw'));
		assert.ok(helpText('mcp').includes('mcp add-json'));
		assert.match(explainError('spawn foo ENOENT', 'stdio'), /not found/);
		assert.match(explainError('404 status', 'http'), /no MCP server/);
		assert.deepStrictEqual(['403 Forbidden: <HTML>', '500: down', 'fetch failed (connect ECONNREFUSED 127.0.0.1:9)'].map(raw => explainRegistrationError(`Registration to https://a.example/register failed: ${raw}`).replace(/^.*?(refused|problem|reached).*$/, '$1')), ['refused', 'problem', 'reached']);
	});
});
