/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { endpointHost, isLocalEndpoint, isLocalHost, isOwnServerKey, ownServerDefault } from '../../common/ownServer.js';

suite('CI-212 own server key (no per-token cost)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the host of an endpoint address', () => {
		assert.strictEqual(endpointHost('http://127.0.0.1:8000/v1'), '127.0.0.1');
		assert.strictEqual(endpointHost('http://[::1]:11434/v1'), '::1');
		assert.strictEqual(endpointHost('gpu-box.local:8000/v1'), 'gpu-box.local');
		assert.strictEqual(endpointHost('HTTPS://API.DeepSeek.com/v1'), 'api.deepseek.com');
		assert.strictEqual(endpointHost(''), '');
		assert.strictEqual(endpointHost(undefined), '');
		assert.strictEqual(endpointHost('http://'), '');
	});

	test('this computer and the local network are local; anything else is not', () => {
		for (const url of ['http://localhost:11434/v1', 'http://LOCALHOST/v1', 'http://127.0.0.1:8000/v1', 'http://127.5.6.7/v1', 'http://[::1]:8000/v1',
			'http://10.0.0.5:8000/v1', 'http://172.16.0.1/v1', 'http://172.31.255.254/v1', 'http://192.168.1.20:8000/v1', 'http://gpu.local:8000/v1', 'http://[::ffff:192.168.0.9]/v1']) {
			assert.strictEqual(isLocalEndpoint(url), true, url);
		}
		for (const url of ['https://api.openai.com/v1', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', 'http://172.15.0.1/v1', 'http://172.32.0.1/v1',
			'http://192.169.1.1/v1', 'http://11.0.0.1/v1', 'http://8.8.8.8/v1', 'http://my-gpu.example.com/v1', 'http://localhost.evil.com/v1', 'http://local/v1', 'http://300.1.1.1/v1', '']) {
			assert.strictEqual(isLocalEndpoint(url), false, url);
		}
		assert.strictEqual(isLocalHost('box.localhost'), true);
		assert.strictEqual(isLocalHost('::ffff:c0a8:9'), true);
		assert.strictEqual(isLocalHost('::ffff:808:808'), false);
	});

	test('the default: on for a local address, off otherwise and for the known cloud providers', () => {
		assert.strictEqual(ownServerDefault({ providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9999/v1' }), true);
		assert.strictEqual(ownServerDefault({ providerId: 'custom-openai', customUrl: 'http://192.168.1.4:8000/v1' }), true);
		assert.strictEqual(ownServerDefault({ providerId: 'custom-openai', customUrl: 'https://api.deepseek.com/v1' }), false);
		// no address: the custom endpoint default is local Ollama (http://localhost:11434/v1)
		assert.strictEqual(ownServerDefault({ providerId: 'custom-openai' }), true);
		// known cloud providers stay off, even with a local-looking address
		for (const providerId of ['openai', 'anthropic', 'gemini', 'aliyun']) {
			assert.strictEqual(ownServerDefault({ providerId }), false, providerId);
			assert.strictEqual(ownServerDefault({ providerId, customUrl: 'http://127.0.0.1:8000/v1' }), false, providerId);
		}
	});

	test('never from the model or key name (only the address counts)', () => {
		assert.strictEqual(ownServerDefault({ providerId: 'custom-openai', customUrl: 'https://my-own-server-local-gpu.example.com/v1' }), false);
		assert.strictEqual(ownServerDefault({ providerId: 'custom-openai', customUrl: 'https://localhost-gpu.example.com/v1' }), false);
	});

	test('the user\'s choice wins over the default', () => {
		const local = { providerId: 'custom-openai', customUrl: 'http://127.0.0.1:8000/v1' };
		const cloud = { providerId: 'custom-openai', customUrl: 'https://rent-a-gpu.example.com/v1' };
		assert.strictEqual(isOwnServerKey(local), true);
		assert.strictEqual(isOwnServerKey({ ...local, ownServer: false }), false);
		assert.strictEqual(isOwnServerKey(cloud), false);
		assert.strictEqual(isOwnServerKey({ ...cloud, ownServer: true }), true);
		assert.strictEqual(isOwnServerKey({ providerId: 'openai', ownServer: true }), true);
		assert.strictEqual(isOwnServerKey(undefined), false);
	});
});
