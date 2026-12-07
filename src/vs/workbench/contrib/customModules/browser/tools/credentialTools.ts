/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICredentialNameSummary, ICredentialVaultService } from '../../common/credentialVault.js';

export const ListCredentialsToolId = 'anyagent_list_credentials';

/**
 * The credentials as an AI tool sees them: titles, notes, item names, kinds and the reference to write into a
 * component setting. Never a value (the tool only calls `listNames`).
 */
export async function buildCredentialListForAi(vault: Pick<ICredentialVaultService, 'listNames'>): Promise<{ credentials: readonly ICredentialNameSummary[]; usage: string }> {
	return {
		credentials: await vault.listNames(),
		usage: 'Write the "reference" text, e.g. {{credential:Title/item}}, into a secret component setting (httpAuthToken, httpApiKeyValue, httpAuthPassword, httpAuthUsername, sshPassword, sshUser, a browser credentials value, a shellEnv value such as API_TOKEN={{credential:Title/item}}, an httpHeaders / httpParams value). Values are resolved only when the component runs and are never available to AI tools. To add or change a credential, ask the user to open Settings → Credentials.'
	};
}

// -------------------------------------------------------------
// anyagent_list_credentials (CI-34)
// -------------------------------------------------------------
export class ListCredentialsTool implements IToolImpl {

	constructor(private readonly vault: ICredentialVaultService) { }

	getToolData(): IToolData {
		return {
			id: ListCredentialsToolId,
			toolReferenceName: 'listCredentials',
			displayName: localize('customModules.tool.listCredentials.displayName', "List Credentials"),
			userDescription: localize('customModules.tool.listCredentials.userDescription', "List credential titles and item names (never values) from Settings → Credentials"),
			modelDescription: 'List the user\'s credentials from Settings → Credentials: each entry\'s Title, note and item names with their kind (Username, Password, Token, API Key, Custom) and the reference text {{credential:Title/item}} to put into a secret component setting (HTTP Request token / API key / basic auth, SSH user / password, browser credential values). Values are never returned: you cannot read secrets, only reference them.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.lock,
			inputSchema: { type: 'object', properties: {} }
		};
	}

	async invoke(_invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const data = await buildCredentialListForAi(this.vault);
			return {
				content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }],
				toolResultMessage: `Found ${data.credentials.length} credential(s) (names only).`
			};
		} catch (err) {
			// CI-136: a failure is an {error} result like every other tool, never a thrown exception
			const error = `Failed to list credentials: ${(err as Error)?.message || err}`;
			return {
				content: [{ kind: 'text', value: JSON.stringify({ error }, undefined, 2) }],
				toolResultError: error,
				toolResultMessage: `Error: ${error}`
			};
		}
	}

	async prepareToolInvocation?(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		return undefined;
	}
}
