/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IAgentCredentialService } from '../common/agentsManager.js';
import { AgentCredentialService } from './agentCredentialService.js';

// CI-151: the AI Agents view (agent profiles stored as tickets of type `agent`) was removed. What stays in this module is
// the model credentials (Settings -> AI LLM Providers), the Default Model, model pricing and speech helpers that the
// components (AI Agent card, Prompt, Text to Speech, ...) use.
registerSingleton(IAgentCredentialService, AgentCredentialService, InstantiationType.Delayed);
