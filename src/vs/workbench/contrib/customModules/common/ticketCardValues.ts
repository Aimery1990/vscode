/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { parseThinkingStrength } from '../../aiAgent/common/thinkingLevels.js';
import { parseSingleCredentialRef } from './credentialVault.js';
import { GIT_COMMANDS, GIT_CONFIG_KEYS, IGitComponentConfig, validateGitConfig } from './gitComponent.js';
import { IShellComponentConfig, SHELL_TYPES, validateShellConfig } from './shellComponent.js';
import { AI_AGENT_OTHER_RUN_KEYS, AI_AGENT_RUN_KEYS, aiAgentConfigProblems } from '../../aiAgent/common/aiAgentConfig.js';
import { PERMISSION_IDS_FOR_AI } from '../../aiAgent/common/aiAgentToolGroups.js';

/*
 * ANYAG-0384: the JSON a ticket stores for a runnable card (AI Prompt, Python, Shell, HTTP Request, Browser, Check,
 * Git, SSH, TTS, MP3 / MP4 Player, Voice Note), i.e. what anyagent_update_ticket ('/Custom/<card>') and
 * anyagent_create_ticket (custom_values) may write. The keys are the ones the ticket page (entityDetailEditor.ts and
 * the component views) and the ticket runtime (ticketWorkflowRuntime.ts) read; a key they do not read, or a value of a
 * type they would ignore, used to be stored and silently ignored. It is now an error listing the card's keys.
 * Keys a run or the page writes (results, older names) are accepted as they are, so a value read with
 * anyagent_get_ticket_data can be written back after a change.
 */

type KeyKind = 'text' | 'number' | 'boolean' | 'textList' | 'enum' | 'object' | 'list';

interface IKeySpec {
	readonly kind: KeyKind;
	/** enum: the allowed values (case ignored). */
	readonly values?: readonly string[];
	/** CI-273: a thinking strength: quick / standard / deep are accepted too and stored as low / medium / high. */
	readonly thinking?: boolean;
	/** Short meaning shown in the key list. */
	readonly note?: string;
	/** Only a credential reference {{credential:Title/item}} or a {variable}: never a plain secret. */
	readonly secret?: boolean;
	/** Extra check of a value of the right kind: the problem, or undefined. */
	readonly check?: (value: unknown) => string | undefined;
}

interface ICardValueSpec {
	/** Settings of the ticket (they win over the template) that the AI writes. */
	readonly keys: Readonly<Record<string, IKeySpec>>;
	/** Keys written by runs or by the page (results, state); accepted as they are. */
	readonly runKeys: readonly string[];
	/** Older names still read by the page / runtime; accepted as they are (write the current name instead). */
	readonly olderKeys?: readonly string[];
	/** CI-176: records the app writes into the value (e.g. limitsSetBy); accepted as they are, not described. */
	readonly recordKeys?: readonly string[];
	/** What a plain text value means; undefined: a plain text is not read (an error). */
	readonly plainText?: string;
	/** What a JSON list value means; undefined: a list is not read (an error). */
	readonly list?: string;
	/** Problems that involve several keys. */
	readonly checkAll?: (value: Readonly<Record<string, unknown>>) => string[];
}

const VARIABLE_REFERENCE = /\{[^{}]+\}/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** A list of objects whose keys are `allowed`; `required` keys must be text. */
function objectListCheck(allowed: Readonly<Record<string, 'text' | 'boolean' | 'number'>>, required: readonly string[], itemCheck?: (item: Record<string, unknown>) => string | undefined) {
	return (value: unknown): string | undefined => {
		const list = value as unknown[];
		for (let i = 0; i < list.length; i++) {
			const item = list[i];
			if (!isRecord(item)) {
				return `item ${i} must be an object {${Object.keys(allowed).join(', ')}}`;
			}
			const unknown = Object.keys(item).filter(k => !Object.prototype.hasOwnProperty.call(allowed, k));
			if (unknown.length > 0) {
				return `item ${i} has unknown key(s) ${unknown.map(k => `'${k}'`).join(', ')} (keys: ${Object.keys(allowed).join(', ')})`;
			}
			for (const key of required) {
				if (typeof item[key] !== 'string') {
					return `item ${i} needs '${key}' as text`;
				}
			}
			for (const [key, kind] of Object.entries(allowed)) {
				const v = item[key];
				if (v === undefined || v === null) {
					continue;
				}
				if ((kind === 'text' && typeof v !== 'string') || (kind === 'boolean' && typeof v !== 'boolean') || (kind === 'number' && typeof v !== 'number')) {
					return `item ${i}: '${key}' must be ${kind === 'text' ? 'text' : `a ${kind}`}`;
				}
			}
			const problem = itemCheck?.(item);
			if (problem) {
				return `item ${i}: ${problem}`;
			}
		}
		return undefined;
	};
}

const KEY_VALUE_ITEM = { id: 'text', key: 'text', value: 'text', enabled: 'boolean', description: 'text' } as const;

function checkCriteriaCheck(value: unknown): string | undefined {
	const criteria = value as Record<string, unknown>;
	const allowed = ['conditions', 'equals', 'min', 'minInclusive', 'max', 'maxInclusive'];
	const unknown = Object.keys(criteria).filter(k => !allowed.includes(k));
	if (unknown.length > 0) {
		return `has unknown key(s) ${unknown.map(k => `'${k}'`).join(', ')} (text mode: {conditions: [{op, value, ignoreCase}]}; number mode: {equals} or {min, minInclusive, max, maxInclusive})`;
	}
	for (const key of ['equals', 'min', 'max']) {
		if (criteria[key] !== undefined && criteria[key] !== null && typeof criteria[key] !== 'number') {
			return `'${key}' must be a number`;
		}
	}
	for (const key of ['minInclusive', 'maxInclusive']) {
		if (criteria[key] !== undefined && criteria[key] !== null && typeof criteria[key] !== 'boolean') {
			return `'${key}' must be true or false`;
		}
	}
	if (criteria.conditions !== undefined) {
		if (!Array.isArray(criteria.conditions)) {
			return `'conditions' must be a list [{op, value, ignoreCase}]`;
		}
		const problem = objectListCheck({ op: 'text', value: 'text', ignoreCase: 'boolean' }, ['op', 'value'], item =>
			['equals', 'contains', 'like'].includes(String(item.op)) ? undefined : `'op' must be equals, contains or like`)(criteria.conditions);
		if (problem) {
			return `conditions ${problem}`;
		}
	}
	return undefined;
}

const HTTP_OLDER_KEYS = ['url', 'method', 'authType', 'authToken', 'apiKeyName', 'apiKeyValue', 'apiKeyLocation', 'authUsername', 'authPassword', 'bodyType', 'bodyContent', 'timeoutMs', 'params', 'headers', 'body', 'responseStatus', 'responseStatusText', 'responseHeaders', 'responseBody', 'responseData', 'lastExecuted', 'durationMs', 'status', 'statusText', 'ok', 'data', 'rawText'];
const SSH_OLDER_KEYS = ['host', 'port', 'user', 'password', 'cwd', 'command', 'commands', 'output', 'lastRawOutput', 'lastRawEntries', 'lastNOutput', 'outputLines', 'quickCommands', 'lastExecuted'];

const GIT_KEY_NOTES: Readonly<Record<string, string>> = {
	gitRepoPath: 'working directory: absolute, ~/..., or relative to the workspace folder (every command but clone)',
	gitRemoteUrl: 'clone: repository URL',
	gitCloneDir: 'clone: target folder (default: repo name in the workspace folder)',
	gitBranch: 'clone / checkout / pull / push / branch',
	gitRemote: 'pull / fetch / push (default origin)',
	gitCreateBranch: 'checkout -b',
	gitPaths: 'add: ONE text of space-separated paths (quote a path with spaces: "my file.txt"); default "."',
	gitMessage: 'commit message',
	gitAll: 'add -A (gitPaths not used)',
	gitAddAll: 'deprecated, never run',
	gitLogCount: 'log: number of commits (default 10)',
	gitDiffTarget: 'diff: target / paths, e.g. "HEAD~1 --stat"',
	gitSetUpstream: 'push -u',
	gitCustomArgs: 'custom: the arguments after "git", e.g. "stash list"'
};

function gitKeys(): Record<string, IKeySpec> {
	const out: Record<string, IKeySpec> = {};
	for (const key of GIT_CONFIG_KEYS) {
		if (key === 'gitCommand') {
			out[key] = { kind: 'enum', values: GIT_COMMANDS, note: 'default status' };
		} else if (key === 'gitCreateBranch' || key === 'gitAll' || key === 'gitAddAll' || key === 'gitSetUpstream') {
			out[key] = { kind: 'boolean', note: GIT_KEY_NOTES[key] };
		} else if (key === 'gitLogCount') {
			out[key] = { kind: 'number', note: GIT_KEY_NOTES[key] };
		} else {
			out[key] = { kind: 'text', note: GIT_KEY_NOTES[key] };
		}
	}
	return out;
}

/** The ticket value of each runnable card type (keys in the order they are described). */
const CARD_VALUE_SPECS: Readonly<Record<string, ICardValueSpec>> = {
	prompt: {
		keys: {
			userPrompts: { kind: 'textList', note: 'the user prompt(s), sent in order; the page and runs use this list when present' },
			userPrompt: { kind: 'text', note: 'one user prompt; used only when there is no userPrompts list (on the ticket or the template\'s defaultUserPrompts)' },
			targetProvider: { kind: 'text', note: 'e.g. openai, gemini, anthropic; this ticket\'s own choice (provider, model and key always together; the page and runs use them)' },
			targetModel: { kind: 'text' },
			targetCredentialId: { kind: 'text', note: 'the key of this ticket\'s own provider / model (empty: the provider\'s key)' },
			userCustomizedTarget: { kind: 'boolean', note: 'true (set when a provider / model / key is written): this ticket\'s targetProvider / targetModel / targetCredentialId are used and shown; false or absent: the template\'s' },
			promptThinking: { kind: 'enum', values: ['default', 'low', 'medium', 'high'], thinking: true, note: 'thinking strength of this ticket: quick / standard / deep, stored as low / medium / high; default = the model decides; absent: the template\'s' },
			preInjectedPrompt: { kind: 'text', note: 'this ticket\'s own pre-injected prompt (shown on the page and used by runs) instead of the template\'s' },
			preInjectedCustomized: { kind: 'boolean', note: 'true (set when preInjectedPrompt is written): preInjectedPrompt is used; false or absent: the template\'s' },
			userPromptsLocked: { kind: 'list', note: 'true / false per user prompt (page lock)', check: v => (v as unknown[]).every(x => x === null || typeof x === 'boolean') ? undefined : 'must be a list of true / false' },
			preInjectedLocked: { kind: 'boolean', note: 'page lock' }
		},
		runKeys: ['output', 'lastExecuted', 'executedAt', 'lastSentPayload', 'prompt', 'interpolatedPrompt', 'note', 'turns', 'check', 'runStartedAt', 'runFinishedAt'],
		plainText: 'read as the user prompt (the page shows it only when the template has no pre-injected prompt); write {userPrompts: [...]} instead'
	},
	ai_agent: {
		keys: {
			agentGoal: { kind: 'text', note: 'what it should do and when it is done; {variables} allowed ({card title} gives an earlier card\'s value), no credential references' },
			agentInstructions: { kind: 'text', note: 'optional rules' },
			targetProvider: { kind: 'text', note: 'e.g. openai, gemini, anthropic, aliyun, custom-openai' },
			targetModel: { kind: 'text' },
			targetCredentialId: { kind: 'text', note: 'wins over targetProvider' },
			agentEffort: { kind: 'enum', values: ['default', 'low', 'medium', 'high', 'thorough', 'one'], thinking: true, note: 'thinking strength: quick / standard / deep, stored as low / medium / high; thorough = like deep, in tasks with checks, slow; one = like standard, one AI does all of it (Beta); default = the model\'s own' },
			agentTools: { kind: 'textList', note: `permission IDs: ${PERMISSION_IDS_FOR_AI.join(', ')}` },
			agentScope: { kind: 'enum', values: ['ticket', 'children', 'workspace'], note: 'where changes are allowed' },
			agentMaxSteps: { kind: 'number', note: '0 = no limit (default), else at least 1' },
			agentTimeLimitSec: { kind: 'number', note: '0 = no limit, else 10-86400; unset: no limit on the user\'s own server, else 7200' },
			agentMaxTokens: { kind: 'number', note: '0 = no limit (default), else at least 10000' },
			agentConcurrentTasks: { kind: 'number', note: 'how many tasks it may work on at the same time: 1 or more, default 2' },
			agentContextTokens: { kind: 'number', note: 'context size in tokens: 0 = Default (200000), else at least 50000' },
			agentOtherProblems: { kind: 'text', note: '"this" (this ticket, the default), "none" (do not create) or a ticket ID: where tickets for problems that are not the task are created' },
			agentFixNewIssues: { kind: 'boolean', note: '"Fix new issues automatically": true (default) runs the tickets of new issues that the card caused one after another when the run is over; false: they stay for a person' },
			agentSkills: { kind: 'textList', note: 'skills by name; only when the user asks for one, never on your own' },
			agentAnswerFormat: { kind: 'enum', values: ['text', 'json'] },
			agentAnswerSchema: { kind: 'text', note: 'json only: the JSON Schema text the answer must match (checked)' },
			useWorkspaceMemory: { kind: 'boolean', note: 'old setting, do not use: memory is memory.read in agentTools (true ticks it, false unticks it)' },
			agentAutoModel: { kind: 'boolean', note: '"Choose the model automatically by task": true (default) sends look-ups and notes to the key\'s Fast model; false: everything uses the card\'s model' },
			// ANYAG-0882: the card reads these from the ticket value too (they used to be refused here)
			agentFolders: { kind: 'textList', note: 'folders (full paths) the file and command tools may use besides the workspace folder' },
			agentReadOnlyFolders: { kind: 'textList', note: 'those of agentFolders it may only read (the others it can change)' },
			agentUseWorkspaceFolder: { kind: 'boolean', note: 'true (default): it may read and change files in the workspace folder; false: it may only read it' },
			agentKeepEnv: { kind: 'textList', note: 'environment variable names passed to commands although they look like secrets' }
		},
		runKeys: [...AI_AGENT_RUN_KEYS],
		recordKeys: ['limitsSetBy', 'agentToolsVersion', 'agentToolsGrantedBy', 'agentGoalBy', ...AI_AGENT_OTHER_RUN_KEYS],
		// CI-209: the old "Cards the agent can read" list (now {card title} in agentGoal); read and turned into references
		olderKeys: ['agentContextCards'],
		checkAll: value => aiAgentConfigProblems(value)
	},
	python: {
		keys: {
			code: { kind: 'text', note: 'the script (read TICKET_CONTEXT, assign OUTPUT)' },
			pythonPath: { kind: 'text', note: 'interpreter, e.g. .venv/bin/python; empty: system python3' },
			pythonTimeoutSec: { kind: 'number', note: 'Time limit in seconds, 0 = no limit; empty: 120 s (600 s for scripts calling the app)', check: v => Number(v) >= 0 || VARIABLE_REFERENCE.test(String(v)) ? undefined : 'must be 0 or more seconds' },
			externalScripts: { kind: 'textList', note: 'extra script files' },
			locked: { kind: 'boolean', note: 'page lock of the code box' }
		},
		runKeys: ['output', 'result', 'exitCode', 'durationMs', 'lastExecuted', 'interpolatedCode'],
		olderKeys: ['pythonCode'],
		plainText: 'the code',
		checkAll: v => v.code !== undefined && v.pythonCode !== undefined && String(v.code) !== String(v.pythonCode)
			? ['\'code\' and \'pythonCode\' differ (pythonCode is an older name of code; the page and runs use code): write only \'code\'']
			: []
	},
	shell: {
		keys: {
			shellScript: { kind: 'text', note: 'the command or script; {variables} are passed as environment variables. A script the AI writes runs only after the user confirms it on the ticket page' },
			shellCwd: { kind: 'text', note: 'working directory (absolute, ~/..., or relative to the workspace folder)' },
			shellType: { kind: 'enum', values: SHELL_TYPES, note: 'default zsh on macOS, bash elsewhere' },
			shellEnv: { kind: 'text', note: 'KEY=VALUE lines; a secret as KEY={{credential:Title/item}}' },
			shellTimeoutSec: { kind: 'number', note: '1 - 3600 seconds, default 120' }
		},
		runKeys: ['shellConfirmedHash', 'shellLastResult'],
		checkAll: v => validateShellConfig(v as IShellComponentConfig, false).map(p => p.message)
	},
	http_request: {
		keys: {
			httpMethod: { kind: 'enum', values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], note: 'default GET' },
			httpUrl: { kind: 'text', note: 'http(s) URL; {variables} allowed; an empty one keeps the template\'s' },
			httpParams: { kind: 'list', note: 'query parameters [{key, value, enabled?, description?, id?}]; enabled false skips one', check: objectListCheck(KEY_VALUE_ITEM, ['key']) },
			httpHeaders: { kind: 'list', note: 'request headers, same item shape as httpParams', check: objectListCheck(KEY_VALUE_ITEM, ['key']) },
			httpAuthType: { kind: 'enum', values: ['none', 'bearer', 'api_key', 'basic', 'custom'], note: 'bearer: httpAuthToken -> "Authorization: Bearer <token>"; api_key: httpApiKeyName (default X-API-Key) + httpApiKeyValue, sent as a header or query parameter (httpApiKeyLocation); basic: httpAuthUsername + httpAuthPassword; none / custom: nothing added (put your own auth header in httpHeaders)' },
			httpAuthToken: { kind: 'text', secret: true, note: 'bearer token' },
			httpApiKeyName: { kind: 'text', note: 'api_key: header / parameter name' },
			httpApiKeyValue: { kind: 'text', secret: true, note: 'api_key: the key' },
			httpApiKeyLocation: { kind: 'enum', values: ['header', 'query'], note: 'api_key: default header' },
			httpAuthUsername: { kind: 'text', note: 'basic' },
			httpAuthPassword: { kind: 'text', secret: true, note: 'basic' },
			httpBodyType: { kind: 'enum', values: ['none', 'json', 'raw', 'x-www-form-urlencoded'], note: 'json / x-www-form-urlencoded set Content-Type unless a header does; no body is sent for GET / HEAD' },
			httpBodyContent: { kind: 'text', note: 'the body as text: JSON text, raw text, or a=1&b=2' },
			httpTimeoutMs: { kind: 'number', note: 'default 30000' }
		},
		runKeys: ['httpResponseStatus', 'httpResponseStatusText', 'httpResponseHeaders', 'httpResponseBody', 'httpResponseData', 'httpLastExecutionTime', 'httpLastDurationMs'],
		olderKeys: HTTP_OLDER_KEYS
	},
	browser: {
		keys: {
			url: { kind: 'text', note: 'URL to open; {variables} and {name} of a variable allowed' },
			variables: { kind: 'list', note: 'this ticket\'s variable table [{key, value, id?}], replaces the template\'s (template setting credentials); a secret value as {{credential:Title/item}}', check: objectListCheck({ id: 'text', key: 'text', value: 'text' }, ['key']) },
			loginCredentials: { kind: 'list', note: 'login credentials [{key: "username" | "password", value: "{{credential:Title/item}}"}]; they replace a template variable of the same name', check: objectListCheck({ id: 'text', key: 'text', value: 'text' }, ['key', 'value'], item => parseSingleCredentialRef(String(item.value)) ? undefined : `'value' must be exactly one credential reference {{credential:Title/item}}`) }
		},
		runKeys: ['content', 'lastFetched', 'resolvedUrl', 'runStartedAt', 'runFinishedAt'],
		olderKeys: ['credentials'],
		plainText: 'the URL'
	},
	check: {
		keys: {
			checkValue: { kind: 'text', note: 'the value to check, e.g. "{build_output}"' },
			checkMode: { kind: 'enum', values: ['text', 'number'], note: 'default text' },
			checkCriteria: { kind: 'object', note: 'text: {conditions: [{op: equals | contains | like, value, ignoreCase?: true}]} (passes when any matches; like: * and ?); number: {equals: N} or {min?, minInclusive?: true, max?, maxInclusive?: true}', check: checkCriteriaCheck }
		},
		runKeys: ['checkLastResult']
	},
	git: {
		keys: gitKeys(),
		runKeys: ['gitLastResult'],
		checkAll: v => validateGitConfig(v as IGitComponentConfig, false).map(p => p.message)
	},
	ssh: {
		keys: {
			sshHost: { kind: 'text', note: 'host or IP' },
			sshPort: { kind: 'number', note: 'default 22' },
			sshUser: { kind: 'text', note: 'default root; may be {{credential:Title/item}}' },
			sshPassword: { kind: 'text', secret: true, note: 'password' },
			sshCwd: { kind: 'text', note: 'remote working directory, default ~' },
			sshCommands: { kind: 'textList', note: 'commands run in order, one text each' },
			sshOutputLines: { kind: 'number', note: 'last lines kept per command, default 50', check: v => Number(v) > 0 || VARIABLE_REFERENCE.test(String(v)) ? undefined : 'must be more than 0' },
			sshQuickCommands: { kind: 'list', note: 'the card\'s quick command buttons [{label, command, category?, description?, id?}]; empty: the default set', check: objectListCheck({ id: 'text', label: 'text', command: 'text', category: 'text', description: 'text' }, ['label', 'command']) }
		},
		runKeys: ['sshCommand', 'sshOutput', 'sshLastOutput', 'sshLastRawOutput', 'sshLastRawEntries', 'sshLastExecuted', 'sshLastError', 'exitCode', 'durationMs', 'history'],
		olderKeys: SSH_OLDER_KEYS,
		plainText: 'one command',
		list: 'the commands'
	},
	tts: {
		keys: {
			text: { kind: 'text', note: 'the text spoken; {variables} allowed' },
			displayText: { kind: 'text', note: 'text shown on the page instead (empty: text)' },
			ttsVoice: { kind: 'text', note: 'a voice of the provider, e.g. Kore (gemini), alloy (openai), Cherry (aliyun)' },
			ttsFormat: { kind: 'enum', values: ['mp3', 'wav', 'opus', 'aac'], note: 'gemini and aliyun give wav' },
			ttsLanguage: { kind: 'text', note: 'aliyun only: Auto, Chinese, English, ...' },
			targetProvider: { kind: 'enum', values: ['gemini', 'openai', 'aliyun'] },
			targetModel: { kind: 'text' },
			targetCredentialId: { kind: 'text' },
			ttsAutoPlay: { kind: 'boolean' },
			ttsPlaybackRate: { kind: 'number', note: '0.25 - 2.5' },
			ttsShowSpeechTextInTicket: { kind: 'boolean' },
			ttsCustomized: { kind: 'boolean', note: 'true (set when a setting is written): the settings in this value are this ticket\'s own (key, provider, model and voice together); false: the template\'s apply' }
		},
		runKeys: ['audioFileName', 'audioRelativePath', 'lastGenerated', 'lastSynthesizedText'],
		olderKeys: ['ttsDisplayText'],
		plainText: 'the display text on the page and in a run (spoken only when there is no text); write {text} for the spoken text'
	},
	media_player: {
		keys: {
			mediaFilePath: { kind: 'text', note: 'absolute path, or relative to the ticket folder' },
			mediaFileName: { kind: 'text', note: 'default: from the path' },
			mediaKind: { kind: 'enum', values: ['audio', 'video'], note: 'page only; runs detect it from the file name' },
			mediaMimeType: { kind: 'text' },
			mediaPlaybackRate: { kind: 'number', note: '0.25 - 2' },
			mediaAutoPlay: { kind: 'boolean' }
		},
		runKeys: ['subtitlesFile', 'subtitleDisplayMode', 'dictationUnit', 'dictationSeconds', 'dictationAutoPause', 'dictation'],
		olderKeys: ['filePath', 'fileName'],
		plainText: 'the file path'
	},
	// UI-178 Reader: the ticket value the reader card keeps (contrib/reader/common/reader.ts, IReaderCardValue): the
	// document the card shows (Import copies it into the ticket's attachments/ folder), the page and zoom it last showed
	// and the read aloud clips it made. The page writes and reads these keys; a tool may write them back as read.
	reader: {
		keys: {
			filePath: { kind: 'text', note: 'the document the card shows: absolute path, or relative to the ticket folder (Import copies a file into attachments/)' },
			fileName: { kind: 'text', note: 'name shown in the card header; default: from the path' },
			kind: { kind: 'enum', values: ['pdf', 'markdown', 'text'], note: 'page only; the card reads it from the file name' },
			page: { kind: 'number', note: '1-based PDF page the card last showed; default 1' },
			zoom: { kind: 'number', note: 'zoom of the PDF view in percent; default 100' }
		},
		runKeys: ['audioClips'],
		list: 'the stored reader value [{filePath, fileName, kind, page, zoom, audioClips}]',
		plainText: 'the document path'
	},
	voice_note: {
		keys: {
			voiceClips: { kind: 'list', note: 'shown on the page only (a run plays the template\'s clips); [{id, createdAt (ms), audioFile?, audioDataUrl?, transcript?, title?, mimeType?, durationSeconds?, audioBytes?}]; this tool cannot record or add audio files', check: objectListCheck({ id: 'text', title: 'text', audioDataUrl: 'text', audioFile: 'text', audioBytes: 'number', mimeType: 'text', durationSeconds: 'number', transcript: 'text', createdAt: 'number' }, ['id']) },
			voiceTranscript: { kind: 'text', note: 'shown only when there are no clips' }
		},
		runKeys: []
	}
};

/** ANYAG-0384: card types whose ticket value is a checked JSON object (see CARD_VALUE_SPECS). */
export function isRunnableCardValueType(type: unknown): boolean {
	return typeof type === 'string' && Object.prototype.hasOwnProperty.call(CARD_VALUE_SPECS, type);
}

function kindText(spec: IKeySpec): string {
	switch (spec.kind) {
		case 'text': return spec.secret ? 'text, a credential reference {{credential:Title/item}} or {variable} only' : 'text';
		case 'number': return 'number';
		case 'boolean': return 'true / false';
		case 'textList': return 'list of texts';
		case 'enum': return (spec.values ?? []).join(' | ');
		case 'object': return 'object';
		case 'list': return 'list';
	}
}

/** The writable keys of a card type, `key (type)` each, for the tool description and error messages. */
export function describeRunnableCardKeys(type: string, withNotes = false): string {
	const spec = CARD_VALUE_SPECS[type];
	if (!spec) {
		return '';
	}
	const keys = Object.entries(spec.keys).map(([key, k]) => `${key} (${kindText(k)}${withNotes && k.note ? `; ${k.note}` : ''})`).join(', ');
	const extra = [
		spec.runKeys.length > 0 ? `written by runs / the page (accepted as they are): ${spec.runKeys.join(', ')}` : '',
		spec.plainText ? `a plain text is ${spec.plainText}` : '',
		spec.list ? `a JSON list is ${spec.list}` : ''
	].filter(Boolean);
	return `${keys}${extra.length > 0 ? `; ${extra.join('; ')}` : ''}`;
}

function checkKey(key: string, spec: IKeySpec, value: unknown): string | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}
	const isVar = typeof value === 'string' && VARIABLE_REFERENCE.test(value);
	let wrong = false;
	switch (spec.kind) {
		case 'text':
			wrong = typeof value !== 'string';
			break;
		case 'number':
			wrong = !(typeof value === 'number' && Number.isFinite(value)) && !(typeof value === 'string' && (isVar || (value.trim() !== '' && Number.isFinite(Number(value.trim())))));
			break;
		case 'boolean':
			wrong = typeof value !== 'boolean' && value !== 'true' && value !== 'false';
			break;
		case 'textList':
			wrong = !Array.isArray(value) || value.some(v => typeof v !== 'string');
			break;
		case 'enum':
			wrong = !(spec.thinking && parseThinkingStrength(value)) && (typeof value !== 'string' || !(spec.values ?? []).some(v => v.toLowerCase() === value.trim().toLowerCase()));
			break;
		case 'object':
			wrong = !isRecord(value);
			break;
		case 'list':
			wrong = !Array.isArray(value);
			break;
	}
	if (wrong) {
		return `'${key}' must be ${spec.kind === 'enum' ? `one of ${kindText(spec)}` : kindText(spec)} (got ${JSON.stringify(value)?.slice(0, 80)})`;
	}
	if (spec.secret && typeof value === 'string' && value.trim() !== '' && !isVar) {
		return `'${key}' must be a credential reference such as {{credential:Title/item}} (Settings > Credentials) or a {variable}, never the secret itself`;
	}
	const extra = spec.check?.(value);
	return extra ? `'${key}' ${extra}` : undefined;
}

/**
 * ANYAG-0384: checks a value an AI tool writes to a runnable card (JSON object, JSON text of one, or the plain text /
 * list the card reads). Throws an error naming the problems and the card's keys; returns the value unchanged (CI-273: only
 * quick / standard / deep become low / medium / high).
 * Empty values (clearing) are accepted.
 */
export function checkRunnableCardValue(type: string, value: unknown, name: string): unknown {
	const spec = CARD_VALUE_SPECS[type];
	if (!spec || value === null || value === undefined) {
		return value;
	}
	let obj: unknown = value;
	if (typeof value === 'string') {
		const text = value.trim();
		if (text === '') {
			return value;
		}
		if (text.startsWith('{') && text.endsWith('}')) {
			try {
				obj = JSON.parse(text);
			} catch {
				obj = undefined;
			}
		} else {
			obj = undefined;
		}
		if (obj === undefined) {
			if (spec.plainText) {
				return value;
			}
			throw new Error(`${name} takes a JSON object, not plain text (it would be ignored). Keys: ${describeRunnableCardKeys(type)}.`);
		}
	}
	if (Array.isArray(obj)) {
		if (spec.list && obj.every(v => typeof v === 'string')) {
			return value;
		}
		throw new Error(`${name} takes a JSON object${spec.list ? ' (or a list of texts)' : ''}, not a list. Keys: ${describeRunnableCardKeys(type)}.`);
	}
	if (!isRecord(obj)) {
		throw new Error(`${name} takes a JSON object${spec.plainText ? ` or a plain text (${spec.plainText})` : ''}, got ${JSON.stringify(value)}. Keys: ${describeRunnableCardKeys(type)}.`);
	}
	const known = new Set<string>([...Object.keys(spec.keys), ...spec.runKeys, ...(spec.olderKeys ?? []), ...(spec.recordKeys ?? [])]);
	const unknown = Object.keys(obj).filter(k => !known.has(k));
	const problems: string[] = [];
	if (unknown.length > 0) {
		problems.push(`unknown key(s) ${unknown.map(k => `'${k}'`).join(', ')} (the card would ignore them)`);
	}
	for (const [key, keySpec] of Object.entries(spec.keys)) {
		const problem = checkKey(key, keySpec, obj[key]);
		if (problem) {
			problems.push(problem);
		}
	}
	if (problems.length === 0 && spec.checkAll) {
		problems.push(...spec.checkAll(obj));
	}
	if (problems.length > 0) {
		throw new Error(`${name}: ${problems.join('; ')}. Keys: ${describeRunnableCardKeys(type)}.`);
	}
	const strengths = Object.entries(spec.keys).filter(([key, k]) => k.thinking && parseThinkingStrength(obj[key]) && parseThinkingStrength(obj[key]) !== obj[key]);
	if (strengths.length) {
		const stored = { ...obj, ...Object.fromEntries(strengths.map(([key]) => [key, parseThinkingStrength(obj[key])])) };
		return typeof value === 'string' ? JSON.stringify(stored) : stored;
	}
	return value;
}

/** ANYAG-0384: ticket value keys whose template config (generateCustomModule) name differs: ticket key -> template setting. */
export const TICKET_TO_TEMPLATE_KEY_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	prompt: { userPrompts: 'defaultUserPrompts', userPrompt: 'defaultUserPrompt', preInjectedPrompt: 'defaultContent' },
	python: { code: 'pythonCode' },
	browser: { url: 'defaultUrl', variables: 'credentials' },
	tts: { text: 'defaultContent', displayText: 'ttsDisplayText' }
};

/** The runnable card part of the anyagent_update_ticket `updates` description (generated from the checked keys). */
export function runnableCardValuesToolText(): string {
	const lines = Object.keys(CARD_VALUE_SPECS).map(type => `- ${type}: ${describeRunnableCardKeys(type, true)}`);
	const renames = Object.entries(TICKET_TO_TEMPLATE_KEY_NAMES)
		.map(([type, map]) => `${type} ${Object.entries(map).map(([t, c]) => `${t} = ${c}`).join(', ')}`).join('; ');
	return 'Runnable cards keep the ticket\'s own settings as one JSON object (each key set wins over the template; omitted keys use the template). '
		+ 'An unknown key, a wrong type or a value outside the allowed ones is an error listing the card\'s keys, and nothing is written. '
		+ 'Keys written by runs / the page may be written back as read. Keys per card type (key (type; meaning)):\n'
		+ lines.join('\n')
		+ `\nKey names equal the template config names (anyagent_generate_custom_module) except (ticket key = template setting): ${renames}.\n`;
}
