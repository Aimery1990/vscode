/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellation } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isEqualOrParent } from '../../../../../base/common/extpath.js';
import { basename, dirname, isAbsolute, join, relative } from '../../../../../base/common/path.js';
import { isLinux, isWindows } from '../../../../../base/common/platform.js';
import { env as processEnv } from '../../../../../base/common/process.js';
import { COMMAND_FILES, projectCommands } from '../../../../../platform/projectMap/common/projectMapIndex.js';
import { IReferenceAnswer, IReferenceQuery } from '../../../../../platform/projectMap/common/projectReferences.js';
import { describeCheckCondition, effectiveCheckConfig, isCheckTicketValue, pickCheckConfig } from '../../../customModules/common/checkComponent.js';
import { getTemplateFields } from '../../../customModules/common/templateYaml.js';
import { IAgentToolOutcome } from '../../common/agentLoop.js';
import { parseAccessRefusal } from '../../common/aiAgentAccessRefusal.js';
import { ICodingToolContext, LIST_FILES_TOOL, READ_FILE_TOOL, SEARCH_FILES_TOOL } from '../../common/codingTools.js';
import { coveringTests, coveringTestsSearch, documentsNamedIn, isTestFile } from '../../common/deliveryCheck.js';
import { namesIn } from '../../common/orchestration/jobGraph.js';
import { IJobSource } from '../../common/orchestration/jobPrompts.js';
import { oneLine } from '../../common/orchestration/textParts.js';
import { usersSearch } from '../../common/orchestration/usedElsewhere.js';
import { ICheckCommandDeps, quoted } from './checkCommand.js';
import { IJobHost } from './jobHost.js';

/*
 * AI-07: what a host knows without a model (IJobHost.gather, testsOf, usersOf, readFile): the tickets and files a request names,
 * the project, its tests. Everything is read with the tools of the run, so its folders hold here too. Nobody is ever
 * asked: what may not be read freely stays out, and the Planner is told so, as it is told what is not there at all and
 * what was cut. The form of the texts was measured (docs/agent_engine/tools/intake_accuracy.py, known_text()).
 */

export interface IJobKnowledgeDeps {
	readonly request: string;
	readonly rules?: string;
	/** A card: the values the agent is given beside its goal, as they stand in its message. */
	readonly values?: readonly { readonly label: string; readonly value: string }[];
	/** What things are called where the work is done (anyAgentTermsFor). */
	readonly terms?: string;
	/** The file tools (ICodingToolsService.run) with the context of the run now; undefined: the run has none. */
	readonly files?: Pick<ICheckCommandDeps, 'run' | 'context'>;
	/**
	 * Reads a ticket with the ticket tool (anyagent_get_ticket_data) and its checks. It must not ask the user, and gives the
	 * whole result, not one that was cut for a model. Undefined: the run may not read tickets.
	 */
	readTicket?(args: { readonly ticket_id: string; readonly field_path?: string }, token: CancellationToken): Promise<Pick<IAgentToolOutcome, 'text' | 'isError'>>;
	/** The overview of the run's folders (ICodingToolsService.projectOverview); '' or undefined: there is none. */
	overview?(): Promise<string>;
	/** ICodingToolsService.checkReferences: finds a file that is named without its whole path. */
	findFiles?(query: IReferenceQuery): Promise<readonly IReferenceAnswer[] | undefined>;
}

export function jobKnowledge(deps: IJobKnowledgeDeps): Pick<IJobHost, 'gather' | 'testsOf' | 'readFile'> & Required<Pick<IJobHost, 'usersOf'>> {
	const files = new RunFiles(deps.files);
	return {
		gather: async token => await raceCancellation(gather(deps, files, token), token) ?? [],
		testsOf: async (paths, token) => await raceCancellation(testsOf(files, paths, token), token) ?? { files: [], commands: [] },
		usersOf: async (paths, token) => await raceCancellation(usersOf(files, paths, token), token) ?? [],
		readFile: async (path, token) => (await files.read(files.full(path), token)).text
	};
}

const MOST = {
	/** Characters of everything together, with the headings. */
	all: 60_000,
	/** A document or a ticket can be the whole specification: a rule that is cut out of it is a rule nobody does. */
	document: 24_000, ticket: 12_000,
	/** Lines after a ticket's text that stay when it is cut: its children, what it needs. */
	ticketEnd: 2_000,
	file: 6_000,
	tickets: 6, files: 4,
	/** More tickets are told with their titles only, up to this many in all. */
	titles: 20,
	/** Names that are looked up at most: a request can hold a long list of files. */
	names: 20,
	children: 20, dependencies: 6,
	/** Fields of a very large ticket that are read one by one, and the characters of one. */
	fields: 6, field: 200_000,
	projects: 3, tests: 12, commands: 6, changed: 12, users: 30
};

// ---------------------------------------------------------------------------------------------------------------------
// For the plan
// ---------------------------------------------------------------------------------------------------------------------

/** A part of what is known. `end`: lines after the text that stay when it is cut. */
interface IPart extends IJobSource {
	readonly most: number;
	readonly end?: string;
}

/** Reasons of names whose text is not shown: "there is no such file" -> the names. */
type NotShown = Map<string, string[]>;

async function gather(deps: IJobKnowledgeDeps, files: RunFiles, token: CancellationToken): Promise<IJobSource[]> {
	const not: NotShown = new Map();
	const [tickets, named, overview] = await Promise.all([
		namedTickets(deps, not, token), namedFiles(deps, files, not, token), deps.overview?.().catch(() => '')
	]);
	const values = deps.values?.filter(v => v.value.trim()).map(v => `### ${v.label}\n${v.value.trim()}`).join('\n\n');
	return fitted([
		{ kind: 'terms' as const, name: 'Where the work is done: AnyAgent', text: deps.terms ?? '', most: MOST.file },
		...tickets,
		...named,
		{ kind: 'values' as const, name: 'Card values the agent is given', text: values ?? '', most: MOST.document },
		{ kind: 'project' as const, name: 'Named, but not shown here', text: [...not].map(([why, names]) => `- ${names.join(', ')}: ${why}`).join('\n'), most: MOST.ticket },
		{ kind: 'project' as const, name: 'The project', text: projectText(overview ?? ''), most: MOST.all }
	].filter(p => p.text.trim() || p.kind === 'ticket'));
}

/** The overview without the words around it, which are for a system prompt. */
function projectText(overview: string): string {
	return overview.replace(/^=== PROJECT OVERVIEW\b.*===\n/, '').replace(/\nFacts earlier runs learned about this code\b.*$/, '').trim();
}

/** All parts together fit: the short ones stay whole, the long ones get the same share of what is left. */
function fitted(parts: readonly IPart[]): IJobSource[] {
	// ("--- Ticket <name> ---" and the empty line before the next one)
	let room = MOST.all - parts.reduce((sum, p) => sum + p.name.length + 24, 0);
	const wanted = (p: IPart) => Math.min(p.most, p.text.length + (p.end?.length ?? 0));
	const shares = new Map<IPart, number>();
	[...parts].sort((a, b) => wanted(a) - wanted(b)).forEach((p, i) => {
		const share = Math.min(wanted(p), Math.floor(room / (parts.length - i)));
		shares.set(p, share);
		room -= share;
	});
	return parts.map(p => ({ kind: p.kind, name: p.name, text: beginning(p.text, shares.get(p)! - (p.end?.length ?? 0)) + (p.end ?? '') }));
}

/** The beginning of a text that is too long, and what was cut. */
function beginning(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const head = text.slice(0, Math.max(0, max - 80));
	const line = head.lastIndexOf('\n');
	const shown = (line > head.length / 2 ? head.slice(0, line) : head).trimEnd();
	return `${shown}\n... (cut here: the first ${shown.length} of ${text.length} characters)`;
}

function tell(not: NotShown, why: string, name: string): void {
	once(not, why, () => []).push(name);
}

// ----- the tickets it names -----

interface ITicket {
	/** `SHOP-7 "Weather service" (Todo)` */
	readonly name: string;
	readonly data: Readonly<Record<string, unknown>>;
}

async function namedTickets(deps: IJobKnowledgeDeps, not: NotShown, token: CancellationToken): Promise<IPart[]> {
	const ids = [...new Set([deps.request, deps.rules ?? ''].flatMap(namesIn).filter(isTicketId))];
	const read = new Map<string, Promise<ITicket | string>>();
	/** The ticket, or why there is none. */
	const ticket = (id: string) => once(read, id, () => readTicket(deps, id, token));
	const out: IPart[] = [];
	// (one after the other: reading a ticket can repair its links)
	for (const [i, id] of ids.entries()) {
		const t = i < MOST.titles ? await ticket(id) : 'it was not read, because so many tickets are named';
		if (typeof t === 'string') {
			tell(not, t, id);
		} else if (out.length === MOST.tickets) {
			tell(not, `only the title is shown, because more than ${MOST.tickets} tickets are named`, t.name);
		} else {
			out.push({ kind: 'ticket', name: t.name, most: MOST.ticket, ...await ticketText(deps, t.data, ticket, token) });
		}
	}
	return out;
}

const isTicketId = (name: string) => /^[A-Z][A-Z0-9]+-\d+$/.test(name);

const titled = (t: Readonly<Record<string, unknown>>, id: string) => `${id} "${oneLine(textOf(t.title), 200)}"${textOf(t.status) ? ` (${textOf(t.status)})` : ''}`;

async function readTicket(deps: IJobKnowledgeDeps, id: string, token: CancellationToken): Promise<ITicket | string> {
	if (!deps.readTicket) {
		return 'this run may not read tickets';
	}
	const { data, error } = await answerOf(deps.readTicket({ ticket_id: id }, token));
	if (data?.ticket_id) {
		return { name: titled(data, id), data };
	}
	if (parseAccessRefusal(error)) {
		return 'this run may not read tickets';
	}
	const said = textOf(recordOf(error)?.error) || error || '';
	return /\bnot found\b/i.test(said) ? 'there is no such ticket' : `it could not be read (${oneLine(said, 200) || 'the ticket tool gave no reason'})`;
}

async function ticketText(deps: IJobKnowledgeDeps, data: Readonly<Record<string, unknown>>, ticket: (id: string) => Promise<ITicket | string>, token: CancellationToken): Promise<Pick<IPart, 'text' | 'end'>> {
	const id = textOf(data.ticket_id);
	const field = async (path: string) => (await answerOf(deps.readTicket!({ ticket_id: textOf(data.ticket_path) || id, field_path: path }, token))).data?.value;
	let description = textOf(data.description);
	let cards = Object.entries(recordOf(data.self_defined_data) ?? {});
	const others: string[] = [];
	if (data.overview === true) {
		// a very large ticket: the tool only lists its fields
		description = data.description_field_path ? textOf(await field('/Description')) || description : description;
		cards = [];
		for (const f of listOf(data.fields)) {
			const path = textOf(f.field_path);
			const title = path.replace(/^\/Custom\//, '');
			if (title === path || !f.characters) {
				continue;
			}
			if (cards.length < MOST.fields && Number(f.characters) <= MOST.field) {
				cards.push([title, await field(path)]);
			} else {
				others.push(title);
			}
		}
	}

	const words = [description.trim()];
	const doneWhen: string[] = [];
	// (a card can have its settings in the template only, and then the ticket holds nothing of it, or only its last run)
	const own = new Map(cards);
	const templates = new Map(getTemplateFields(data.schema_definition).map(f => [f.label || f.id, recordOf(f)]));
	for (const title of new Set([...own.keys(), ...templates.keys()])) {
		const settings = recordOf(own.get(title));
		const template = templates.get(title);
		if (template?.type === 'check' || isCheckTicketValue(settings)) {
			const config = effectiveCheckConfig(pickCheckConfig(template), pickCheckConfig(settings));
			const condition = describeCheckCondition(config);
			if (condition) {
				doneWhen.push(`${config.checkValue || 'the value'} ${condition}`);
			}
			continue;
		}
		// (of an AI Agent card its goal: that is the work of such a ticket)
		const text = textOf(settings?.agentGoal).trim() || textOf(template?.agentGoal).trim() || (settings ? '' : textOf(own.get(title)).trim());
		if (text) {
			words.push(`${title}: ${text}`);
		} else if (settings) {
			others.push(title);
		}
	}

	const children = listOf(data.children).map(c => titled(c, textOf(c.ticket_id)));
	const needs: string[] = [];
	for (const on of namesIn(textOf(recordOf(data.links)?.depends_on)).filter(isTicketId)) {
		const t = needs.length < MOST.dependencies ? await ticket(on) : on;
		needs.push(typeof t === 'string' ? on : t.name);
	}
	const text = words.filter(w => w).join('\n');
	const end = [
		...(doneWhen.length ? [`Done when: ${doneWhen.join('; ')}`] : []),
		...(children.length ? [`Child tickets: ${some(children, MOST.children)}`] : []),
		...(needs.length ? [`Depends on: ${needs.join(', ')}`] : []),
		...(others.length ? [`Also in the ticket, not shown here: ${some(others, MOST.children)}`] : [])
	].join('\n');
	return text ? { text, ...(end ? { end: `\n${beginning(end, MOST.ticketEnd)}` } : {}) } : { text: end || '(It has no description.)' };
}

function some(names: readonly string[], max: number): string {
	return names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

// ----- the files it names -----

async function namedFiles(deps: IJobKnowledgeDeps, files: RunFiles, not: NotShown, token: CancellationToken): Promise<IPart[]> {
	const names = [deps.request, deps.rules ?? ''].flatMap(fileNamesIn).filter((n, i, all) => all.indexOf(n) === i);
	const out: IPart[] = [];
	const paths = new Set<string>();
	// AI-39: one look-up for all of them, when the first is not where it is named: each one can wait for the map of a large folder
	let lookUp: Promise<readonly IReferenceAnswer[] | undefined> | undefined;
	const find = () => lookUp ??= deps.findFiles?.({ paths: names.slice(0, MOST.names).filter(n => !isAbsolute(n)).map(n => ({ path: asReference(n) })), names: [], before: true }).catch(() => undefined) ?? Promise.resolve(undefined);
	for (const [i, name] of names.entries()) {
		if (out.length === MOST.files || i >= MOST.names) {
			tell(not, 'it was not read, because so many files are named', name);
			continue;
		}
		const found = await findFile(find, files, name, token);
		if (found.text === undefined) {
			tell(not, found.why, name);
		} else if (!paths.has(found.path)) {
			paths.add(found.path);
			const shown = files.shown(found.path);
			// a document says what has to be done, so the Verifier gets it too. Another file is what the work changes: only the
			// Planner sees how it was, everybody else reads it as it is then
			const document = documentsNamedIn(shown).length > 0;
			out.push({ kind: document ? 'file' : 'project', name: document ? shown : `File ${shown}`, text: found.text || '(The file is empty.)', most: document ? MOST.document : MOST.file });
		}
	}
	return out;
}

/** The documents first: they say what has to be done. */
function fileNamesIn(text: string): string[] {
	const said = text.replace(/\b(?:https?|file):\/\/\S+/gi, ' ');
	const documents = documentsNamedIn(said);
	const files = namesIn(said).filter(n => !isTicketId(n));
	// (in Chinese no space has to stand before a name: "see docs/a.md" is one word there, and "docs/a.md" is found as well)
	return [...documents.filter(d => !files.some(f => d !== f && d.endsWith(f) && !isAscii(d.slice(0, -f.length)))), ...files.filter(f => !documents.includes(f))]
		.sort((a, b) => Number(documentsNamedIn(b).length > 0) - Number(documentsNamedIn(a).length > 0));
}

const isAscii = (text: string) => /^[\x00-\x7f]*$/.test(text);

type Found = { readonly path: string; readonly text: string } | { readonly text?: undefined; readonly why: string };

const asReference = (name: string) => name.replace(/^\.[\\/]/, '').replace(/\\/g, '/');

async function findFile(find: () => Promise<readonly IReferenceAnswer[] | undefined>, files: RunFiles, name: string, token: CancellationToken): Promise<Found> {
	let why = NO_FILE;
	for (const said of namesInWord(name)) {
		for (const path of files.places(said)) {
			const r = await files.read(path, token, true);
			if (r.text !== undefined) {
				return { path, text: r.text.trim() };
			}
			why = r.why === NO_FILE ? why : r.why;
		}
	}
	if (why !== NO_FILE || isAbsolute(name)) {
		return { why };
	}
	const answers = await find();
	const known = answers?.flatMap(a => a.paths.filter(p => p.path === asReference(name)).map(p => ({ folder: a.folder, ...p }))) ?? [];
	const match = known.find(p => p.state === 'found' && p.match);
	if (match) {
		const path = join(match.folder, match.match!);
		const r = await files.read(path, token, true);
		return r.text !== undefined ? { path, text: r.text.trim() } : { why: r.why };
	}
	const near = known.find(p => p.suggestion)?.suggestion;
	const none = answers?.some(a => a.knows) ? NOT_FOUND : NO_FILE;
	return { why: near ? `${none} (the nearest one is ${near})` : none };
}

// allow-any-unicode-next-line
/** The name, and what is left of it without the words that can stand right before it: "看docs/plan.md", "看计划.md". */
function namesInWord(name: string): string[] {
	const before = /^[^\x00-\x7f]+/.exec(name)?.[0] ?? '';
	return [name, ...Array.from({ length: Math.min(before.length, 12) }, (_, i) => name.slice(i + 1)).filter(n => !/^[.\\/]/.test(n))];
}

// ---------------------------------------------------------------------------------------------------------------------
// The tests of a project
// ---------------------------------------------------------------------------------------------------------------------

/** What `projectCommands` looks at, in the top folder of a project. */
const PROJECT_FILES = `{${[
	...COMMAND_FILES, 'pnpm-lock.yaml', 'yarn.lock', 'pytest.ini', 'conftest.py', 'tox.ini', 'setup.py', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'gradlew', '*.sln', '*.csproj'
].join(',')}}`;

async function testsOf(files: RunFiles, paths: readonly string[], token: CancellationToken): Promise<{ readonly files: readonly string[]; readonly commands: readonly string[] }> {
	const changed = [...new Set(paths.map(p => files.full(p)))].filter(p => files.rootOf(p)).slice(0, MOST.changed);
	const [near, naming, commands] = await Promise.all([testsWithTheName(files, changed, token), testsThatName(files, changed, token), declaredTests(files, changed, token)]);
	const tests = [...new Set([...near, ...naming])].filter(t => !changed.some(c => files.same(c, t))).slice(0, MOST.tests);
	return { files: tests.map(t => files.shown(t)), commands: commands.length ? commands : await pythonTests(files, changed, token) };
}

/** The code files that import one of these. */
async function usersOf(files: RunFiles, paths: readonly string[], token: CancellationToken): Promise<string[]> {
	const changed = [...new Set(paths.map(p => files.full(p)))].filter(p => files.rootOf(p)).slice(0, MOST.changed);
	const search = usersSearch(changed);
	const roots = [...new Set(changed.map(p => files.rootOf(p)!))].slice(0, MOST.projects);
	const found = search ? await Promise.all(roots.map(async folder => {
		const r = await files.search({ ...search, folder }, token);
		return textsOf(r.data?.matches).flatMap(m => /^(.+?):\d+: /.exec(m)?.[1] ?? []).map(f => join(folder, f));
	})) : [];
	return [...new Set(found.flat())].filter(f => !isTestFile(f) && !changed.some(c => files.same(c, f))).slice(0, MOST.users).map(f => files.shown(f));
}

async function testsThatName(files: RunFiles, changed: readonly string[], token: CancellationToken): Promise<string[]> {
	const search = coveringTestsSearch(changed);
	const roots = [...new Set(changed.map(p => files.rootOf(p)!))].slice(0, MOST.projects);
	const found = search ? await Promise.all(roots.map(async folder => {
		const r = await files.search({ ...search, folder }, token);
		return coveringTests(textsOf(r.data?.matches), [], MOST.tests).map(f => join(folder, f));
	})) : [];
	return found.flat();
}

const TEST_FOLDERS = ['test', 'tests', 'spec', '__tests__'];

/** `cart.ts` -> `cart.test.ts`, `test_cart.py`, `CartTest.java` ... beside the file or in the folders for tests, the nearest first. */
async function testsWithTheName(files: RunFiles, changed: readonly string[], token: CancellationToken): Promise<string[]> {
	const stems = new Map(changed.filter(p => !documentsNamedIn(p).length).map(p => [p, basename(p).replace(/(?<=.)\.[^.]+$/, '')]));
	const names = [...new Set(stems.values())].filter(s => !/[*?{}[\],!]/.test(s));
	if (!names.length) {
		return [];
	}
	const glob = `**/{${names.flatMap(s => [`test_${s}.*`, ...['.test', '.spec', '_test', '_spec', '-test', '-spec', 'Test', 'Tests'].map(end => `${s}${end}.*`)]).join(',')}}`;
	const looks = new Map<string, Promise<string[]>>();
	const testsIn = (folder: string, depth: number) => once(looks, folder, () => files.list(folder, glob, depth, token));
	const found = await Promise.all([...stems].map(async ([path, stem]) => {
		const root = files.rootOf(path)!;
		const beside = await Promise.all([testsIn(dirname(path), 1), ...TEST_FOLDERS.map(f => testsIn(join(dirname(path), f), 3))]);
		const all = [...beside, ...await Promise.all(TEST_FOLDERS.map(f => testsIn(join(root, f), 12)))].flat();
		return all.filter(t => testNames(stem).test(basename(t))).slice(0, 3);
	}));
	return found.flat();
}

const testNames = (stem: string) => {
	const s = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`^(?:test_${s}\\.|${s}(?:[._-](?:test|spec)|Tests?)\\.)[^.]+$`);
};

/** The commands that test, of the project each file is in: the nearest folder above it that declares one. */
async function declaredTests(files: RunFiles, changed: readonly string[], token: CancellationToken): Promise<string[]> {
	const looks = new Map<string, Promise<string[]>>();
	const testsIn = (folder: string) => once(looks, folder, () => commandsIn(files, folder, token));
	const first = files.folders()[0];
	const from = changed.length ? changed.map(p => ({ folder: dirname(p), root: files.rootOf(p)! })) : first ? [{ folder: first, root: first }] : [];
	const all = await Promise.all(from.map(async ({ folder, root }) => {
		for (let at = folder; ; at = dirname(at)) {
			const commands = await testsIn(at);
			if (commands.length || files.same(at, root) || at === dirname(at)) {
				return commands;
			}
		}
	}));
	return [...new Set(all.flat())].slice(0, MOST.commands);
}

const TESTS = /(?:^|[\s:_.-])(?:test|tests|spec|specs|pytest|tox|e2e)(?=$|[\s:_.-])/i;
/** They do not end by themselves, or are the placeholder of `npm init`. */
const NO_TEST = /\bwatch|--ui\b|[:_-](?:ui|debug|watch|update)\b|--inspect|no test specified/i;

async function commandsIn(files: RunFiles, folder: string, token: CancellationToken): Promise<string[]> {
	const names = (await files.list(folder, PROJECT_FILES, 1, token)).map(p => basename(p));
	if (!names.length) {
		return [];
	}
	const texts = new Map<string, string>();
	for (const name of names.filter(n => COMMAND_FILES.includes(n))) {
		texts.set(name, (await files.read(join(folder, name), token)).text ?? '');
	}
	return projectCommands(texts, names).filter(c => TESTS.test(c.run) && !NO_TEST.test(`${c.run} ${c.what}`)).map(c => files.commandIn(folder, c.run)).slice(0, MOST.commands);
}

/** A Python project can have tests and say nowhere how they run: then the tests themselves say it. */
async function pythonTests(files: RunFiles, changed: readonly string[], token: CancellationToken): Promise<string[]> {
	const folder = changed.length ? files.rootOf(changed.find(p => p.endsWith('.py')) ?? '') : files.folders()[0];
	if (!folder) {
		return [];
	}
	const r = await files.search({ query: '^\\s*(?:import|from)\\s+(?:unittest|pytest)\\b', glob: '**/{test_*.py,*_test.py}', folder }, token);
	const commands = textsOf(r.data?.matches).flatMap(m => {
		const [, file, line] = /^(.+?):\d+: (.*)$/.exec(m) ?? [];
		if (!file) {
			return [];
		}
		// "shop/tests/unit/test_cart.py": the project is in "shop", its tests are in "tests/unit"
		const [, project, tests] = /^(.*?)(?:^|[\\/])(tests?(?:[\\/].*)?)$/.exec(dirname(file)) ?? ['', dirname(file), ''];
		return [files.commandIn(join(folder, project), /\bpytest\b/.test(line) ? 'python -m pytest' : `python -m unittest${tests ? ` discover -s ${quoted(tests)}` : ''}`)];
	});
	const pytest = commands.filter(c => c.endsWith('pytest'));
	return [...new Set(pytest.length ? pytest : commands)].slice(0, MOST.projects);
}

// ---------------------------------------------------------------------------------------------------------------------
// The files of the run
// ---------------------------------------------------------------------------------------------------------------------

const NO_FILE = 'there is no such file';
/** AI-39: a folder without a finished map was not searched for it. */
const NOT_FOUND = 'it is not at the place named, and not every folder could be searched for it';
/** The same words for a place outside the folders and for a protected one: only the window knows which it is. */
const NOT_FREE = 'its text is not shown, because this run cannot read it without the user\'s OK';

type Read = { readonly text: string } | { readonly text?: undefined; readonly why: string };

const SEARCH_MS = 8000;

/** The file tools of the run, with whole paths, and without anything that would ask the user. */
class RunFiles {
	constructor(private readonly tools: IJobKnowledgeDeps['files']) { }

	folders(): readonly string[] {
		return this.tools?.context().allowedFolders ?? [];
	}

	/** The whole path; a relative one begins in the first folder, as for the file tools. */
	full(path: string): string {
		const p = path.trim().replace(/^~(?=[\\/])/, m => processEnv['HOME'] ?? processEnv['USERPROFILE'] ?? m);
		const first = this.folders()[0];
		return isAbsolute(p) || !first ? p : join(first, p);
	}

	/** Where a named file can be: its path, or the path in each folder the run may read. */
	places(name: string): string[] {
		const p = this.full(name);
		const read = this.tools?.context().readFolders ?? [];
		return isAbsolute(name) || p.startsWith(name) || name.startsWith('~') ? [p] : [...new Set([...this.folders(), ...read].map(f => join(f, name)))];
	}

	/** The path as the models write it: from the first folder, where commands run too. */
	shown(path: string): string {
		const first = this.folders()[0];
		return first && this.inside(path, first) ? relative(first, path) || path : path;
	}

	/** The folder of the run a path is in. */
	rootOf(path: string): string | undefined {
		return this.folders().filter(f => this.inside(path, f)).sort((a, b) => b.length - a.length)[0];
	}

	same(a: string, b: string): boolean {
		return relative(a, b) === '' || (!isLinux && a.toLowerCase() === b.toLowerCase());
	}

	private inside(path: string, folder: string): boolean {
		return isEqualOrParent(path, folder.replace(/(?<=.)[\\/]+$/, ''), !isLinux);
	}

	/** A command that has to run in this folder, as it is written for the first one. */
	commandIn(folder: string, command: string): string {
		// (macOS and Linux: a computer without "python" is usual, one without "python3" is not)
		const run = isWindows ? command : command.replace(/^python(?= )/, 'python3');
		const at = this.shown(folder);
		return at === folder && this.same(folder, this.folders()[0] ?? '') ? run : `cd ${quoted(at)} && ${run}`;
	}

	/** `free`: only what needs no grant of the user: a protected place stays out although he allowed it for the work. */
	async read(path: string, token: CancellationToken, free = false): Promise<Read> {
		const { data, error } = await this.call(READ_FILE_TOOL, { path, whole_text: true }, token, free);
		if (typeof data?.text === 'string') {
			return { text: data.text };
		}
		const said = textOf(recordOf(error)?.error);
		if (parseAccessRefusal(error)?.kind === 'folder' || said.startsWith('Refused:')) {
			return { why: NOT_FREE };
		}
		if (!this.tools || parseAccessRefusal(error)?.kind === 'permission') {
			return { why: 'this run may not read files' };
		}
		return { why: said.endsWith('does not exist.') ? NO_FILE : /\bbinary\b/.test(said) ? 'it is there, but it is not a text' : `it could not be read (${oneLine(said || error || 'the file tool gave no reason', 200)})` };
	}

	/** The files in a folder that fit a pattern; none when there is no such folder. */
	async list(folder: string, glob: string, depth: number, token: CancellationToken): Promise<string[]> {
		const { data } = await this.call(LIST_FILES_TOOL, { folder, glob, depth }, token);
		return textsOf(data?.entries).map(e => join(folder, e.replace(/ \(\d+ bytes\)$/, '')));
	}

	/** AI-39: a pattern looked for in a whole folder. It is only a help, so a folder with very many files gives nothing after some seconds. */
	async search(args: { readonly query: string; readonly glob?: string; readonly folder: string }, token: CancellationToken): Promise<IAnswer> {
		const source = new CancellationTokenSource(token);
		const timer = setTimeout(() => source.cancel(), SEARCH_MS);
		try {
			return await raceCancellation(this.call(SEARCH_FILES_TOOL, { ...args, is_regex: true, case_sensitive: true }, source.token), source.token) ?? {};
		} finally {
			clearTimeout(timer);
			source.dispose();
		}
	}

	async call(tool: string, args: Record<string, unknown>, token: CancellationToken, free = false): Promise<IAnswer> {
		if (!this.tools || token.isCancellationRequested) {
			return {};
		}
		const ctx: ICodingToolContext = {
			...this.tools.context(), protectedWaitMs: 0, byProgram: true,
			// what the user allowed for one call was for that call
			changeOnce: undefined, approvedCommands: undefined, approvedProtected: undefined,
			...(free ? { ignoreProtectedGrants: true, protectedCheck: undefined } : {})
		};
		return answerOf(this.tools.run(tool, args, ctx, token));
	}
}


function once<K, V>(map: Map<K, V>, key: K, make: () => V): V {
	let value = map.get(key);
	if (value === undefined) {
		value = make();
		map.set(key, value);
	}
	return value;
}

// ----- the results of tools: anything can be in them -----

interface IAnswer {
	readonly data?: Readonly<Record<string, unknown>>;
	/** The text of a result that is none. */
	readonly error?: string;
}

async function answerOf(call: Promise<Pick<IAgentToolOutcome, 'text' | 'isError'>>): Promise<IAnswer> {
	try {
		const r = await call;
		const data = r.isError ? undefined : recordOf(r.text);
		return data ? { data } : { error: r.text };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
}

/** An object, or the JSON text of one. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
	let v = value;
	if (typeof value === 'string') {
		try {
			v = value.trimStart().startsWith('{') ? JSON.parse(value) : undefined;
		} catch {
			return undefined;
		}
	}
	return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
}

function listOf(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.map(recordOf).filter(v => !!v) : [];
}

function textsOf(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function textOf(value: unknown): string {
	return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}
