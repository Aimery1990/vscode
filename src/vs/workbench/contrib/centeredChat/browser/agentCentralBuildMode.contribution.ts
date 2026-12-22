/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { BUILD_WORKFLOWS_BY_SETTING } from '../common/agentCentralBuildMode.js';

// CI-219 (ANYAG-0933): "Build workflows by" (also shown in Settings > Agent Customizations)
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'anyagentAgentCentralBuildMode',
	title: localize('anyagentAgentCentralBuildMode.title', "Agent Central: Building Workflows"),
	type: 'object',
	properties: {
		[BUILD_WORKFLOWS_BY_SETTING]: {
			type: 'string',
			enum: ['canvas', 'code'],
			enumItemLabels: [localize('anyagentBuildMode.canvasLabel', "Canvas edits"), localize('anyagentBuildMode.codeLabel', "Code")],
			enumDescriptions: [
				localize('anyagentBuildMode.canvas', "The AI builds a workflow with edits of the canvas (nodes, links and cards, a few at a time)."),
				localize('anyagentBuildMode.code', "The AI writes the whole workflow as short code (states, cards, if / else) and saves it in one step; AnyAgent turns the code into the canvas.")
			],
			default: 'canvas',
			scope: ConfigurationScope.APPLICATION,
			description: localize('anyagentBuildMode.description', "How Agent Central builds workflows.")
		}
	}
});
