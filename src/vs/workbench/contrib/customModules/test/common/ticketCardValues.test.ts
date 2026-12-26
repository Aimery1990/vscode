/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { checkRunnableCardValue, describeRunnableCardKeys, isRunnableCardValueType, runnableCardValuesToolText, TICKET_TO_TEMPLATE_KEY_NAMES } from '../../common/ticketCardValues.js';
import { getComponentProps } from '../../common/componentRegistry.js';

/*
 * ANYAG-0384: the JSON a ticket keeps for a runnable card: the keys the ticket page / runtime read, checked when an
 * AI tool writes it (unknown keys and wrong types are errors instead of being stored and ignored).
 */

const check = (type: string, value: unknown) => checkRunnableCardValue(type, value, `Card 'C' (${type})`);

suite('ANYAG-0384 runnable card ticket values', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the runnable card types', () => {
		for (const type of ['prompt', 'python', 'shell', 'http_request', 'browser', 'check', 'git', 'ssh', 'tts', 'media_player', 'voice_note']) {
			assert.ok(isRunnableCardValueType(type), type);
		}
		for (const type of ['text', 'table', 'output', 'dynamic_list', undefined]) {
			assert.ok(!isRunnableCardValueType(type), String(type));
		}
		// UI-178 Reader (T9): the reader card is a runnable card value type
		assert.ok(isRunnableCardValueType('reader'), 'reader');
	});

	test('UI-178 Reader (T9): the reader ticket value keeps its keys, rejects unknown ones and reads a plain path', () => {
		const value = { filePath: 'attachments/doc.pdf', fileName: 'Doc', kind: 'pdf', page: 2, zoom: 100 };
		assert.strictEqual(check('reader', value), value);
		assert.strictEqual(check('reader', JSON.stringify(value)), JSON.stringify(value));
		assert.strictEqual(check('reader', 'attachments/doc.pdf'), 'attachments/doc.pdf', 'a plain text is the document path');
		assert.throws(() => check('reader', { filePath: 'a', pages: 3 }), /unknown key\(s\) 'pages'/);
		assert.throws(() => check('reader', { page: 'two' }), /'page' must be number/);
		assert.deepStrictEqual(check('reader', ['attachments/a.pdf', 'attachments/b.md']), ['attachments/a.pdf', 'attachments/b.md'], 'a list of texts is the stored reader value');
	});

	test('valid full examples pass unchanged (object or JSON text)', () => {
		const examples: [string, unknown][] = [
			['prompt', { userPrompts: ['Summarize {notes}'], targetProvider: 'openai', targetModel: 'gpt-4o', userCustomizedTarget: true }],
			['python', { code: 'OUTPUT = 1', pythonPath: '', pythonTimeoutSec: 60, externalScripts: [], locked: false }],
			['shell', { shellScript: 'ls -la', shellCwd: '~/repo', shellType: 'bash', shellEnv: 'A=1\nTOKEN={{credential:Api/token}}', shellTimeoutSec: 120 }],
			['http_request', {
				httpMethod: 'POST', httpUrl: 'https://api.test/items', httpParams: [{ key: 'q', value: '{query}', enabled: true }],
				httpHeaders: [{ key: 'X-Trace', value: '1' }], httpAuthType: 'api_key', httpApiKeyName: 'X-API-Key',
				httpApiKeyValue: '{{credential:Api/key}}', httpApiKeyLocation: 'query', httpBodyType: 'json', httpBodyContent: '{"a":1}', httpTimeoutMs: 30000
			}],
			['http_request', { httpAuthType: 'basic', httpAuthUsername: 'me', httpAuthPassword: '{PASSWORD}' }],
			['browser', { url: 'https://site.test/{page}', variables: [{ key: 'page', value: 'home' }], loginCredentials: [{ key: 'password', value: '{{credential:Site/password}}' }] }],
			['check', { checkValue: '{out}', checkMode: 'text', checkCriteria: { conditions: [{ op: 'contains', value: 'ok', ignoreCase: true }] } }],
			['check', { checkValue: '{n}', checkMode: 'number', checkCriteria: { min: 0, minInclusive: true, max: 10, maxInclusive: false } }],
			['git', { gitCommand: 'commit', gitRepoPath: '/repo', gitMessage: 'fix', gitLogCount: '5', gitAll: 'true' }],
			['ssh', { sshHost: '10.0.0.1', sshPort: '2222', sshUser: 'root', sshPassword: '{{credential:Box/password}}', sshCwd: '~', sshCommands: ['df -h', 'uptime'], sshOutputLines: 20, sshQuickCommands: [{ label: 'Disk', command: 'df -h' }] }],
			['tts', { text: 'Hello', ttsVoice: 'alloy', ttsFormat: 'mp3', targetProvider: 'openai' }],
			['media_player', { mediaFilePath: 'attachments/a.mp3', mediaKind: 'audio', mediaPlaybackRate: 1.25 }],
			['voice_note', { voiceClips: [{ id: 'c1', audioFile: '.agents/voice_notes/x/c1.webm', transcript: 'hi', createdAt: 1 }], voiceTranscript: '' }]
		];
		for (const [type, value] of examples) {
			assert.strictEqual(check(type, value), value, type);
			const text = JSON.stringify(value);
			assert.strictEqual(check(type, text), text, `${type} as JSON text`);
		}
	});

	test('values written by runs and older names are accepted (a read value can be written back)', () => {
		check('http_request', { httpUrl: 'https://x.test', httpResponseStatus: 200, httpResponseData: { a: 1 }, url: 'https://old.test' });
		check('git', { gitCommand: 'status', gitRepoPath: '/r', gitLastResult: { ok: true } });
		check('shell', { shellScript: 'ls', shellConfirmedHash: 'abc', shellLastResult: { ok: true } });
		check('python', { code: 'x', output: 'log', result: 1, exitCode: 0, durationMs: 3, lastExecuted: 'now' });
		check('ssh', { host: 'h', commands: ['ls'], sshLastExecuted: 'now', history: [] });
		check('prompt', { userPrompt: 'x', output: 'reply', lastSentPayload: { model: 'm' }, prompt: 'p' });
	});

	test('plain text and lists: only where the card reads them', () => {
		assert.strictEqual(check('python', 'print(1)'), 'print(1)');
		assert.strictEqual(check('browser', 'https://x.test'), 'https://x.test');
		assert.strictEqual(check('media_player', '/tmp/a.mp4'), '/tmp/a.mp4');
		assert.deepStrictEqual(check('ssh', ['ls', 'pwd']), ['ls', 'pwd']);
		assert.strictEqual(check('git', ''), '', 'empty clears');
		assert.throws(() => check('git', 'status'), /takes a JSON object, not plain text/);
		assert.throws(() => check('http_request', '{bad json}'), /takes a JSON object, not plain text/);
		assert.throws(() => check('check', ['a']), /takes a JSON object, not a list/);
		assert.throws(() => check('python', 42), /takes a JSON object or a plain text/);
	});

	test('unknown keys and wrong types are errors naming the card keys', () => {
		assert.throws(() => check('git', { gitCommand: 'add', gitPath: 'a' }), function (e: Error) { return /Card 'C' \(git\): unknown key\(s\) 'gitPath' \(the card would ignore them\)/.test(e.message) && /Keys: gitCommand \(status \| clone \| checkout/.test(e.message) && /gitLastResult/.test(e.message); });
		assert.throws(() => check('git', { gitCommand: 'rebase' }), /'gitCommand' must be one of status \| clone/);
		assert.throws(() => check('git', { gitCommand: 'add', gitPaths: ['a'] }), /'gitPaths' must be text/);
		assert.throws(() => check('git', { gitCommand: 'push', gitRepoPath: '/r', gitBranch: '--force' }), /gitBranch may not start with '-'/);
		assert.throws(() => check('git', { gitCommand: 'log', gitRepoPath: '/r', gitLogCount: 'many' }), /'gitLogCount' must be number/);
		assert.throws(() => check('shell', { shellScript: 'ls', shellType: 'fish' }), /'shellType' must be one of zsh \| bash \| sh/);
		assert.throws(() => check('shell', { shellScript: 'ls', shellTimeoutSec: 9000 }), /Timeout must be a number of seconds between 1 and 3600/);
		assert.throws(() => check('shell', { shellScript: 'ls', shellEnv: 'LD_PRELOAD=x' }), /LD_PRELOAD cannot be set/);
		assert.throws(() => check('http_request', { httpHeaders: { 'X-A': '1' } }), /'httpHeaders' must be list/);
		assert.throws(() => check('http_request', { httpParams: [{ name: 'q', value: '1' }] }), /'httpParams' item 0 has unknown key\(s\) 'name'/);
		assert.throws(() => check('http_request', { httpTimeoutMs: 'soon' }), /'httpTimeoutMs' must be number/);
		assert.throws(() => check('http_request', { httpAuthType: 'basic', httpAuthPassword: 'hunter2' }), /'httpAuthPassword' must be a credential reference/);
		assert.throws(() => check('ssh', { sshHost: 'h', sshPassword: 'secret' }), /'sshPassword' must be a credential reference/);
		assert.throws(() => check('ssh', { sshHost: 'h', sshCommands: 'ls' }), /'sshCommands' must be list of texts/);
		assert.throws(() => check('ssh', { sshHost: 'h', sshQuickCommands: [{ label: 'x' }] }), /item 0 needs 'command' as text/);
		assert.throws(() => check('browser', { url: 'x', loginCredentials: [{ key: 'password', value: 'plain' }] }), /exactly one credential reference/);
		assert.throws(() => check('check', { checkCriteria: { conditions: [{ op: 'startsWith', value: 'a' }] } }), /'op' must be equals, contains or like/);
		assert.throws(() => check('check', { checkCriteria: { min: '1' } }), /'min' must be a number/);
		assert.throws(() => check('python', { code: 'a', pythonCode: 'b' }), /write only 'code'/);
		assert.throws(() => check('python', { code: 'a', pythonTimeoutSec: -1 }), /must be 0 or more seconds/);
		assert.throws(() => check('prompt', { userPrompts: 'x' }), /'userPrompts' must be list of texts/);
		assert.throws(() => check('tts', { text: 'x', ttsFormat: 'flac' }), /'ttsFormat' must be one of mp3 \| wav \| opus \| aac/);
		assert.throws(() => check('media_player', { mediaFilePath: 'a', mediaAutoPlay: 'yes' }), /'mediaAutoPlay' must be true \/ false/);
		assert.throws(() => check('voice_note', { voiceClips: [{ id: 'c', text: 'x' }] }), /item 0 has unknown key\(s\) 'text'/);
	});

	test('the ticket keys are the template config names, except the listed ones', () => {
		for (const [type, map] of Object.entries(TICKET_TO_TEMPLATE_KEY_NAMES)) {
			const props = getComponentProps(type).map(p => p.name as string);
			for (const [ticketKey, templateKey] of Object.entries(map)) {
				assert.ok(props.includes(templateKey), `${type}.${templateKey} is a template setting`);
				assert.ok(describeRunnableCardKeys(type).includes(`${ticketKey} (`), `${type}.${ticketKey} is a ticket key`);
			}
		}
		for (const type of ['shell', 'http_request', 'check', 'git', 'ssh']) {
			const props = getComponentProps(type).map(p => p.name as string);
			const keys = describeRunnableCardKeys(type).split('; ')[0].split(/, (?=[a-zA-Z]+ \()/).map(k => k.split(' (')[0]);
			for (const key of keys) {
				assert.ok(props.includes(key), `${type}.${key} has the template config name`);
			}
		}
	});

	test('the tool text lists every runnable card type and the name differences', () => {
		const text = runnableCardValuesToolText();
		for (const type of ['prompt', 'python', 'shell', 'http_request', 'browser', 'check', 'git', 'ssh', 'tts', 'media_player', 'voice_note']) {
			assert.ok(text.includes(`\n- ${type}: `), type);
		}
		assert.ok(text.includes('python code = pythonCode'));
	});
});
