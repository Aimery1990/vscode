/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-189 (ANYAG-0837): every component (Shell, SSH, Python, HTTP Request, Git, Browser, TTS ...) as an AI tool, for the
 * AI Agent card and Agent Central alike:
 * - anyagent_list_components: what there is and whether it can run directly;
 * - anyagent_get_component_spec: its settings, outputs and an example (from the component registry);
 * - anyagent_run_component: runs one component with the same runtime as a workflow node (no ticket is made).
 * This file holds the pure parts: the tool definitions, which components run directly and which permissions each one
 * needs, and the short "how to work in AnyAgent" guide both agents get.
 */

export const LIST_COMPONENTS_TOOL = 'anyagent_list_components';
export const GET_COMPONENT_SPEC_TOOL = 'anyagent_get_component_spec';
export const RUN_COMPONENT_TOOL = 'anyagent_run_component';
/** CI-31 (ANYAG-0882): checks a component's settings without running or saving anything. */
export const VALIDATE_COMPONENT_CONFIG_TOOL = 'anyagent_validate_component_config';
/** CI-31 (ANYAG-0882): adds / changes / removes one card of a template or a Freestyle ticket (a ticket / template tool). */
export const EDIT_COMPONENTS_TOOL = 'anyagent_edit_components';

export interface IComponentToolDef {
	readonly id: string;
	readonly displayName: string;
	readonly permissions: readonly string[];
	readonly description: string;
	readonly use: string;
	readonly inputSchema: object;
}

export const COMPONENT_TOOL_DEFS: readonly IComponentToolDef[] = [
	{
		id: LIST_COMPONENTS_TOOL, displayName: 'List Components', permissions: ['templates.read', 'components.run'],
		description: 'Lists every component type (card) of AnyAgent: type, name, one-line use, whether anyagent_run_component can run it directly and which permission that needs (or why not).',
		use: 'List the component types (cards) with what each is for and whether it can run directly.',
		inputSchema: { type: 'object', properties: {} }
	},
	{
		id: GET_COMPONENT_SPEC_TOOL, displayName: 'Get Component Spec', permissions: ['templates.read', 'components.run'],
		description: 'Returns one component type\'s settings (name, kind, default, description), its outputs, an example and its notes, as used on cards, in templates and in anyagent_run_component.',
		use: 'Read one component type\'s settings, outputs and example before you use it.',
		inputSchema: { type: 'object', properties: { type: { type: 'string', description: 'The component type, e.g. "shell", "http_request", "python".' } }, required: ['type'] }
	},
	{
		// CI-31: the check anyagent_run_component, anyagent_edit_components and the template tool make, on its own
		id: VALIDATE_COMPONENT_CONFIG_TOOL, displayName: 'Validate Component Config', permissions: ['templates.read', 'components.run'],
		description: 'Checks one component\'s settings (config) against its type without running or saving anything: unknown settings, wrong value kinds, values outside the allowed list, plain-text secrets, and (with check_required) missing required settings. Returns valid: true, or valid: false with one problem per line. Use it before you put a card into a template or ticket when you are not sure of its settings.',
		use: 'Check one component\'s settings (unknown or wrong settings, missing required ones) without running or saving it.',
		inputSchema: {
			type: 'object',
			properties: {
				type: { type: 'string', description: 'The component type, e.g. "shell".' },
				config: { type: 'object', description: 'The settings to check, e.g. {"shellScript": "ls"}.' },
				check_required: { type: 'boolean', description: 'Also report required settings that are missing (as anyagent_run_component does). Default true.' }
			},
			required: ['type', 'config']
		}
	},
	{
		// CI-202: also with "Read tickets": the read-only components (Get Ticket(s), Get Outputs, AI Prompt, HTTP GET) need no "Run components"
		id: RUN_COMPONENT_TOOL, displayName: 'Run Component', permissions: ['components.run', 'tickets.read'],
		description: 'Runs ONE component directly, with the same runtime as a card in a workflow node, without creating a ticket. Returns its output, log and status. config = the component\'s settings (see anyagent_get_component_spec); inputs = values for the {variables} in it. Credentials only by reference ({{credential:Title/item}}), never values. Its own timeout applies. Use a ticket instead when the user may want to see or rerun the result.',
		use: 'Run one component (Shell, Python, HTTP Request, Git, SSH, AI Prompt, ...) once, without a ticket; returns its output.',
		inputSchema: {
			type: 'object',
			properties: {
				type: { type: 'string', description: 'The component type, e.g. "shell".' },
				config: { type: 'object', description: 'The component\'s settings, e.g. {"shellScript": "wc -l data.txt"} or {"httpUrl": "...", "httpMethod": "GET"}.' },
				inputs: { type: 'object', description: 'Optional values for the {variables} used in config, e.g. {"name": "x"}.' },
				label: { type: 'string', description: 'Optional title of the card (its output variable name comes from it).' }
			},
			required: ['type', 'config']
		}
	}
];

export function isComponentTool(id: string): boolean {
	return COMPONENT_TOOL_DEFS.some(t => t.id === id);
}

/** Whether a component runs directly, and what it needs. */
export type ComponentRunPolicy =
	| { readonly runnable: false; readonly why: string }
	| {
		readonly runnable: true;
		/** Permissions needed besides "Run components" (all of them). */
		readonly needs: readonly string[];
		/** CI-202: it only reads (tickets, outputs, a GET request, an AI answer): "Run components" is not needed. */
		readonly readOnly?: boolean;
		/** Settings that name folders: resolved inside the allowed folders. */
		readonly folderKeys?: readonly string[];
	};

const NOT_RUNNABLE: Readonly<Record<string, string>> = {
	parameters: 'it only holds input values of a ticket or workflow; give values with "inputs" instead',
	text: 'it is an input field a person fills in', textarea: 'it is an input field a person fills in', number: 'it is an input field a person fills in',
	select: 'it is an input field a person fills in', multiselect: 'it is an input field a person fills in', switch: 'it is an input field a person fills in',
	dynamic_list: 'it is a container of input fields', attachment: 'it holds files of a ticket; use anyagent_manage_attachments',
	button_group: 'it waits for a person to click a button', schedule: 'it is a timer of a ticket', voice_note: 'it records a person\'s voice',
	media_player: 'it plays media for a person on a ticket', output: 'it shows a ticket\'s results', display: 'it shows values on a ticket',
	check: 'it judges a ticket\'s values after a ticket run', table: 'it keeps rows on a ticket; use anyagent_operate_ticket_table or a ticket',
	sub_workflow: 'it calls a workflow; use anyagent_execute_workflow', ai_agent: 'an AI Agent does not run another AI Agent directly; put it on a ticket and run the ticket'
};

/** Which components run directly and what they need (CI-189). Types not listed here are not known. */
export function componentRunPolicy(type: string, config: Readonly<Record<string, unknown>> = {}): ComponentRunPolicy {
	const t = String(type || '').trim().toLowerCase();
	if (NOT_RUNNABLE[t]) {
		return { runnable: false, why: NOT_RUNNABLE[t] };
	}
	switch (t) {
		case 'shell': return { runnable: true, needs: ['commands.run'], folderKeys: ['shellCwd'] };
		case 'python': return { runnable: true, needs: ['commands.run'] };
		case 'git': return { runnable: true, needs: ['commands.run'], folderKeys: ['gitRepoPath', 'gitCloneDir'] };
		case 'ssh': return { runnable: true, needs: ['ssh.run'] };
		case 'browser': return { runnable: true, needs: ['web.request'] };
		case 'http_request': {
			const method = String(config.httpMethod ?? 'GET').trim().toUpperCase() || 'GET';
			const reads = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
			return { runnable: true, needs: reads ? [] : ['web.request'], ...(reads ? { readOnly: true } : {}) };
		}
		case 'prompt': return { runnable: true, needs: [], readOnly: true };
		case 'tts': return { runnable: true, needs: [] };
		case 'create_tickets': return { runnable: true, needs: ['tickets.create'] };
		case 'run_tickets': return { runnable: true, needs: ['tickets.run'] };
		case 'get_outputs': case 'get_ticket': case 'get_tickets': return { runnable: true, needs: ['tickets.read'], readOnly: true };
		default: return { runnable: false, why: `"${type}" is not a component type (anyagent_list_components lists them)` };
	}
}

/** CI-202: every permission a run needs: "Run components" (not for a read-only component) and its own. */
export function componentRunNeeds(p: ComponentRunPolicy): string[] {
	return p.runnable ? [...(p.readOnly ? [] : ['components.run']), ...p.needs] : [];
}

/** Plain words for a permission in a refusal ("Run commands"). */
const PERMISSION_WORDS: Readonly<Record<string, string>> = {
	'commands.run': '"Run commands"', 'ssh.run': '"Remote computers (SSH)"', 'web.request': '"Web requests"', 'components.run': '"Run components"',
	'tickets.create': '"Create tickets"', 'tickets.run': '"Run tickets and workflows"', 'tickets.read': '"Read tickets"'
};

/** CI-202: shell commands that only look at files (list, read, search); nothing else in the script. */
const READ_ONLY_SHELL_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'ls', 'find', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'file', 'stat', 'tree', 'nl', 'du', 'pwd', 'echo', 'cd', 'type', 'dir', 'get-content', 'gc', 'get-childitem', 'gci', 'select-string']);

/**
 * CI-202 (ANYAG-0873): whether a Shell or Python component evidently only reads, lists or searches files (e.g. `cat
 * /a/b.md`, `ls src`, `open(p).read()`). Reading files needs "Read files" and the file tools, never "Run commands": the
 * refusal of such a run names "Read files" (or the file tools when it is ticked), so the user is not told to allow commands.
 */
export function componentReadsFilesOnly(type: string, config: Readonly<Record<string, unknown>>): boolean {
	const t = String(type || '').trim().toLowerCase();
	if (t === 'shell') {
		const script = String(config.shellScript ?? '').trim();
		if (!script || /[>`]|\$\(/.test(script.replace(/2>\s*\/dev\/null|2>&1/g, ''))) {
			return false;
		}
		const parts = script.split(/\n|;|&&|\|\||\|/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
		return parts.length > 0 && parts.every(s => {
			const words = s.split(/\s+/);
			const cmd = (words[0] ?? '').toLowerCase();
			if (cmd === 'sed') {
				return words.includes('-n') && !words.some(w => w.startsWith('-i'));
			}
			if (cmd === 'find') {
				return !words.some(w => /^-(exec|execdir|delete|ok|fprint)/.test(w));
			}
			return READ_ONLY_SHELL_COMMANDS.has(cmd);
		});
	}
	if (t === 'python') {
		const code = String(config.pythonCode ?? config.pythonScript ?? '');
		const reads = /\bopen\s*\(|\.read_text\s*\(|\.read_bytes\s*\(|\bos\.listdir\s*\(|\bos\.walk\s*\(|\bglob\.glob\s*\(|\.iterdir\s*\(|\.rglob\s*\(/.test(code);
		const writes = /\bopen\s*\([^,)]*,\s*(?:mode\s*=\s*)?['"][rbt]*[wax+]|\.write(_text|_bytes)?\s*\(|\bsubprocess\b|\bos\.(system|popen|remove|unlink|rename|replace|makedirs|mkdir|rmdir)\b|\bshutil\b|\brequests\b|\burllib\b|\bsocket\b/.test(code);
		return reads && !writes;
	}
	return false;
}

/**
 * AI-84: a Shell or Python run is code written in the call, and the command tool runs it just as well. Whoever may run commands
 * needs no "Run components" for it: nobody is asked, and the model is told at once which tool to take. The command then goes
 * through the checks of every command. (A component of a ticket is run with its ticket, never here.)
 */
function isForCommandTool(type: string, permissions: readonly string[]): boolean {
	return /^(?:shell|python)$/i.test(type.trim()) && permissions.includes('commands.run') && !permissions.includes('components.run');
}

/**
 * CI-202: the permission a refused component run is missing, as the refusal names it: "Read files" for a Shell / Python
 * run that only reads files (none when Read files is ticked: the file tools are the way, nothing is missing), else the
 * first permission that is not ticked. Undefined: it is allowed, or nothing to add.
 */
export function componentRunMissingPermission(type: string, config: Readonly<Record<string, unknown>>, permissions: readonly string[]): string | undefined {
	const p = componentRunPolicy(type, config);
	if (!p.runnable || isForCommandTool(type, permissions)) {
		return undefined;
	}
	if (permissions.includes('components.run') && !permissions.includes('commands.run') && p.needs.includes('commands.run') && componentReadsFilesOnly(type, config)) {
		return permissions.includes('files.read') ? undefined : 'files.read';
	}
	return componentRunNeeds(p).find(id => !permissions.includes(id));
}

/** The refusal of a run, or undefined when `permissions` allow it. */
export function componentRunProblem(type: string, config: Readonly<Record<string, unknown>>, permissions: readonly string[], who: string): string | undefined {
	const p = componentRunPolicy(type, config);
	if (!p.runnable) {
		return `Not run: the ${type} component cannot run directly: ${p.why}.`;
	}
	if (isForCommandTool(type, permissions)) {
		return `Not run yet: run this code with anyagent_run_command${/python/i.test(type) ? ' (python3 - <<\'EOF\' ... EOF)' : ''}. ${who} may run commands, so no other permission is needed and nobody has to be asked.`;
	}
	if (permissions.includes('components.run') && !permissions.includes('commands.run') && p.needs.includes('commands.run') && componentReadsFilesOnly(type, config)) {
		// CI-202: reading files never needs "Run commands": name "Read files" / the file tools, not commands
		return permissions.includes('files.read')
			? `Not run: ${who} may not read files with the ${type} component, and does not need to: use anyagent_read_file, anyagent_list_files or anyagent_search_files to read, list or search files ("Run commands" is not allowed and is not needed for reading).`
			: `Not run: ${who} may not read files. Reading a file needs "Read files" (then anyagent_read_file, anyagent_list_files and anyagent_search_files), not the ${type} component and not "Run commands". Do not use Shell, Python or other components to read files.`;
	}
	const missing = componentRunNeeds(p).filter(id => !permissions.includes(id));
	if (missing.length) {
		const what = type === 'http_request' && missing.includes('web.request') ? ` (a ${String(config.httpMethod ?? '').toUpperCase()} request can change things on the web server)` : '';
		return `Not run: ${who} may not run the ${type} component${what}: ${missing.map(m => PERMISSION_WORDS[m] ?? m).join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not allowed.`;
	}
	return undefined;
}

/**
 * CI-189: the short guide both agents get: run directly, a Freestyle ticket, or a template / workflow; how cards pass
 * values; tickets for anything the user may look at later. Kept short (every request carries it).
 */
export const AGENT_WORK_GUIDE = [
	'HOW TO WORK IN ANYAGENT (choose the lightest way that fits):',
	'1. One-off answer or check: run the component directly (anyagent_run_component, or anyagent_run_command / file tools when you have them); nothing is kept.',
	'2. A result the user may want to see, keep or rerun (not a flow or process, see 3): create a Freestyle ticket (anyagent_create_ticket) with the cards in order, then run it (anyagent_run_ticket). A later card uses an earlier card\'s output as {variable} (the card\'s Variable Name).',
	// CI-218: said in the always-sent text (the long tool descriptions that used to say it are only sent on request now)
	'3. A flow, process or pipeline (steps or stages in order, or a process the user will repeat): create a Workflow ticket (anyagent_create_ticket, ticket_type "workflow") and build it on its canvas (anyagent_edit_workflow, or anyagent_workflow_code when you have it); never as Freestyle cards or a chain of linked ordinary tickets. Each step\'s documents or reports come from templates (Create Tickets cards).',
	'Read a component\'s settings with anyagent_get_component_spec before you use it the first time. Prefer tickets for anything the user may want to see later.',
	'Prefer doing it yourself with your tools; only ask the user to do something by hand when no tool can do it or the user asked to do it themselves.'
].join('\n');

/**
 * AI-13: what things are called in AnyAgent, for the roles of the agent engine that plan and check (they do not get the
 * guide above). Without it "design me a flow" was planned, tested and accepted as a folder of documents: 0 of 10 plans of a
 * mid-size model spoke of a workflow. It says how things are, not what to do. The second line is there because without it
 * half of the plans for code ("make an import flow for the web page", "write a pipeline that reads orders.csv") got a
 * Workflow ticket nobody had asked for. Measure both kinds again when a sentence changes (flow_words.mjs, intake_accuracy.py).
 * AI-19: the last line. Nearly every plan of a flow asked that it "can be run", and whoever tested or judged the work then
 * wanted a real run: the AI started the user's flow, and waited at a button that only a person can press.
 */
export const ANYAGENT_TERMS = [
	'- A workspace holds tickets. A flow or process of work (steps that people or AIs go through in order, or that the user will repeat) is a Workflow ticket: its steps stand on a canvas, and the user starts it when it is needed. It is no document, unless the user asks for a document.',
	'- A flow or pipeline that is part of a program (pages of a website, a script, a job of a server) is code of the project: it needs no ticket.',
	'- A form, report or document of a step is a ticket made from a template when the flow runs.',
	'- What a ticket holds (title, fields, cards, canvas) is read, changed and checked with the ticket tools. The files in its folder .agents belong to the program: no result, no test and no list of changes names one of them.',
	'- A flow is finished when its canvas is: every step has its cards, and there are no warnings. A run of it makes tickets, uses the model and waits for people at its buttons. So nobody runs it to try it, and no result, test or decision asks for a run, unless the request itself asks to run or try it. That it was not run yet is no fault; the user is told so. A button for a person is never changed to get a run through.'
].join('\n');

/** The terms for a run with these tools: one that can make no ticket and no flow has no use for them. */
export function anyAgentTermsFor(has: (tool: string) => boolean): string | undefined {
	return ['anyagent_create_ticket', 'anyagent_edit_workflow'].some(has) ? ANYAGENT_TERMS : undefined;
}
