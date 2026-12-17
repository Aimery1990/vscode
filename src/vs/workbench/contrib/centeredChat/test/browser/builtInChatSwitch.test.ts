/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { ANYAGENT_BUILTIN_CHAT_ENABLED_SETTING, ChatEntitlementContext, isAnyAgentBuiltInChatAvailable } from '../../../../services/chat/common/chatEntitlementService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { BUILTIN_CHAT_VIEW_CONTAINER_ID, shouldReplaceRememberedAuxiliaryContainer } from '../../browser/builtInChatSwitch.js';
import { AGENT_CENTRAL_SIDE_CONTAINER_ID } from '../../browser/agentCentralSideView.js';

/*
 * UI-141: the built-in AI chat is hidden by one switch (`anyagent.builtInChat.enabled`, default off); a layout that
 * remembers the built-in chat as the secondary side bar's container is rewritten to Agent Central.
 */
suite('UI-141 built-in chat switch', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function hiddenWith(value: boolean | undefined): { hidden: boolean; contextKey: unknown } {
		const configurationService = new TestConfigurationService(value === undefined ? {} : { [ANYAGENT_BUILTIN_CHAT_ENABLED_SETTING]: value });
		const contextKeyService = store.add(new MockContextKeyService());
		const storageService = store.add(new TestStorageService());
		const context = store.add(new ChatEntitlementContext(contextKeyService, storageService, new NullLogService(), configurationService, NullTelemetryService));
		return { hidden: !!context.state.hidden, contextKey: contextKeyService.getContextKeyValue('chatSetupHidden') };
	}

	test('switch off hides the built-in chat (chatSetupHidden = true)', () => {
		assert.deepStrictEqual(hiddenWith(false), { hidden: true, contextKey: true });
	});

	test('switch on shows it again; an unregistered setting changes nothing', () => {
		assert.deepStrictEqual(hiddenWith(true), { hidden: false, contextKey: false });
		assert.deepStrictEqual(hiddenWith(undefined), { hidden: false, contextKey: false });
	});

	test('CI-183: a build without the Copilot extension has no built-in chat; source builds and old products keep the switch', () => {
		assert.strictEqual(isAnyAgentBuiltInChatAvailable({ anyagentCopilotBundled: false }), false);
		assert.strictEqual(isAnyAgentBuiltInChatAvailable({ anyagentCopilotBundled: true }), true);
		assert.strictEqual(isAnyAgentBuiltInChatAvailable({}), true);
	});

	test('a remembered built-in chat container is replaced by Agent Central only while the chat is off', () => {
		assert.strictEqual(shouldReplaceRememberedAuxiliaryContainer(BUILTIN_CHAT_VIEW_CONTAINER_ID, false), true);
		assert.strictEqual(shouldReplaceRememberedAuxiliaryContainer(BUILTIN_CHAT_VIEW_CONTAINER_ID, true), false);
		assert.strictEqual(shouldReplaceRememberedAuxiliaryContainer(AGENT_CENTRAL_SIDE_CONTAINER_ID, false), false);
		assert.strictEqual(shouldReplaceRememberedAuxiliaryContainer(undefined, false), false);
	});
});
