/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CustomFieldType, ICustomField } from '../../entityPersistence/common/entityPersistence.js';

/*
 * UI-164 / UI-165: the USER text of every component type: what it is, how to use it and what it can do, in plain
 * everyday English. This is what people read (Market details, the component detail tab, palette tooltips). The AI
 * reads the technical registry texts (componentRegistry.ts description / props / notes) instead; those never reach
 * these pages.
 *
 * Rules for this file: short, plain sentences; no internal names (no setting keys, no ticket refs); no history.
 * componentUserGuide.test.ts checks every registered type has a guide and that no text names a ticket.
 *
 * `sample` is merged into a new card of the type (as the toolbox creates it) to show the read-only card preview.
 */

export interface IComponentUserGuide {
	/** What it is (one or two sentences). */
	readonly about: string;
	/** How to use it: two to four short steps, in order. */
	readonly howToUse: readonly string[];
	/** What it can do: a short list of features. */
	readonly features: readonly string[];
	/** Sample values for the card preview (merged into a new card of the type). */
	readonly sample?: Partial<ICustomField>;
}

const DATE_STEPS = (what: string) => [
	`Add the card to a template or a workflow node and give it a clear title.`,
	`Pick the ${what} with the picker on the ticket.`,
	'Use its variable, e.g. {due_date}, in later cards.'
];

export const COMPONENT_USER_GUIDES: Partial<Record<CustomFieldType, IComponentUserGuide>> = {
	parameters: {
		about: 'The values a ticket or workflow needs before it runs, like the inputs of a function. Each input becomes a {variable} that later cards can use.',
		howToUse: [
			'Add an Inputs card at the top of a template or the first workflow node.',
			'Add one row per value: a name, and if you like a default value or a list of choices.',
			'Write {name} in later cards to use the value.'
		],
		features: [
			'Default values, so a test run works without typing anything.',
			'Optional list of choices for each input.',
			'Filled by people, by Create Tickets / Run Tickets cards, or by the AI.'
		],
		sample: { parameters: [{ id: 'param_1', name: 'topic', defaultValue: 'Weekly report' }, { id: 'param_2', name: 'language', defaultValue: 'English' }] }
	},
	prompt: {
		about: 'Sends your instruction to an AI model once and keeps the reply. Use it to write, summarize, translate or turn text into data.',
		howToUse: [
			'Write the instruction, and the question or text to work on.',
			'Put {variables} in the text to include values from earlier cards.',
			'Pick a model, or keep the default model.',
			'Run the card. Later cards use the reply through its variable.'
		],
		features: [
			'Works with every model set up in Agent Central.',
			'A JSON reply is turned into data, so later cards can read its fields.',
			'One call, no tools. For an AI that looks things up or changes tickets, use AI Agent.'
		],
		sample: { defaultContent: 'Summarize the text below in three short bullet points.', defaultUserPrompt: '{Description}' }
	},
	ai_agent: {
		about: 'An AI that works toward a goal on its own. It takes several steps, uses only the AnyAgent tools you allow, and then gives you its answer.',
		howToUse: [
			'Write the goal: what the agent should do and when it is done.',
			'Tick what it may do, for example read tickets, create tickets or run tickets.',
			'Choose which tickets it may touch: this ticket, its children, or the whole workspace.',
			'Run the card and follow every step on the card.'
		],
		features: [
			'You see each step, each tool it used and what it really changed.',
			'It can only use the permissions you ticked.',
			'Limits for steps, time and tokens keep a run under control.',
			'Answer as text, or as structured data for later cards.'
		],
		sample: { agentGoal: 'Read the open tickets of this project and list the three most urgent ones with one reason each.' }
	},
	tts: {
		about: 'Turns text into spoken audio with an AI voice and saves the audio file in the ticket.',
		howToUse: [
			'Write the text to read out, or use {variables} from earlier cards.',
			'Pick a voice model and a voice.',
			'Run the card, then play the audio on the ticket.'
		],
		features: [
			'Many languages and voices.',
			'MP3 by default; WAV and other formats are available.',
			'The audio is saved, so opening the ticket again does not call the AI again.'
		],
		sample: { defaultContent: 'Good morning! Here is your daily summary.' }
	},
	media_player: {
		about: 'Plays an audio or video file from your computer right on the ticket.',
		howToUse: [
			'Pick a file, or drag it onto the card.',
			'Play it and change the speed if needed.',
			'Optional: turn on subtitles to get timed captions or practice dictation.'
		],
		features: [
			'MP3, MP4, WAV, M4A, MOV and other common formats.',
			'Speed from 0.25x to 2x.',
			'Timed subtitles and a dictation mode made by a voice model.'
		]
	},
	voice_note: {
		about: 'Records voice clips with your microphone and keeps a written transcript you can edit.',
		howToUse: [
			'Click Record and speak; click again to stop.',
			'Check the transcript and fix words if needed.',
			'Later cards use the transcript text.'
		],
		features: [
			'Several clips per card.',
			'Automatic speech-to-text.',
			'On a workflow node, a speaker icon plays all clips in a row.'
		]
	},
	browser: {
		about: 'Opens a web page and keeps its readable text, so later cards (for example an AI Prompt) can use it.',
		howToUse: [
			'Enter the web address (it may contain {variables}).',
			'If the page needs a key, add it under Credentials and write {key} in the address.',
			'Run the card. Later cards use the page text through its variable.'
		],
		features: [
			'Tries again when a page fails to load.',
			'Credential values are hidden in logs and results.'
		],
		sample: { defaultUrl: 'https://example.com' }
	},
	git: {
		about: 'Runs one git command in a repository on this computer, for example status, pull, commit or push.',
		howToUse: [
			'Pick the command and the repository folder.',
			'Fill in what the command needs, like a branch or a commit message.',
			'Run the card and read the result under it.'
		],
		features: [
			'Clone, checkout, pull, fetch, add, commit, push, log, diff, branch or your own arguments.',
			'Shows the command, exit code, time and output.',
			'Never asks for passwords: log in once in a terminal first.'
		],
		sample: { gitCommand: 'status', gitRepoPath: '~/projects/my-app' }
	},
	shell: {
		about: 'Runs a command or a short script on this computer with zsh, bash or sh.',
		howToUse: [
			'Write the command or script.',
			'Optional: choose the folder it runs in and add environment values.',
			'Run the card and read the output under it.'
		],
		features: [
			'Shows the script, exit code, time and output.',
			'Later cards use the output through its variable.',
			'Commands that wait for typing fail; use options like -y instead.'
		],
		sample: { shellScript: 'echo "Hello from AnyAgent"\nls -la' }
	},
	check: {
		about: 'Checks a value, usually the result of an earlier card. The card passes, or fails and stops the run.',
		howToUse: [
			'Write the value to check, for example {shell_1}.',
			'Choose text or number and add the condition, such as "contains Done".',
			'Run the ticket: a green "Passed" or a red "Expected ..., got ..." shows on the card.'
		],
		features: [
			'Text checks: equals, contains or a simple * pattern.',
			'Number checks: an exact value or a range.',
			'Good for automatic tests of tickets and workflows.'
		],
		sample: { checkValue: '{Title}', checkMode: 'text', checkCriteria: { conditions: [{ op: 'contains', value: 'Release', ignoreCase: true }] } }
	},
	schedule: {
		about: 'Runs its ticket, or the workflow it is in, by itself at the times you set, as if you pressed Run.',
		howToUse: [
			'Add the card to a ticket or a workflow node.',
			'Set the times and how often: once, every day, some weekdays or some days of the month.',
			'Keep AnyAgent open: the runs start at those times.'
		],
		features: [
			'Several times per day.',
			'Pause and resume with one switch.',
			'Times missed while AnyAgent was closed are not made up.'
		]
	},
	quiz: {
		about: 'Practice questions on a ticket. Write them yourself, or let the AI make them from your study material, then answer them and see the score.',
		howToUse: [
			'Add the card to a ticket (Freestyle tickets are the usual choice).',
			'Click "Edit questions". Paste or speak text, or click "Add files" to pick PDF, Word, text, image, audio or video files, and tick what to use.',
			'Click "Make questions" or add questions by hand. Change, delete or reorder them.',
			'Click "Take quiz", answer, and click "Submit answers".'
		],
		features: [
			'One answer, several answers, fill in the blanks, written answers, put in order, matching with lines.',
			'Images, audio and video in any part of a question; a play limit for listening questions.',
			'Written answers scored by the AI against key points; AI questions show where they came from.',
			'Tell the AI what you want in "Instructions for the AI" (type or use the mic), e.g. more scenario questions.',
			'Opening and closing times, a password, how many attempts are allowed, and whether the right answers show after submitting; also on the phone.'
		],
		sample: { quizQuestions: [{ id: 'q1', type: 'single', stem: [{ type: 'text', text: 'At what temperature does water boil at sea level?' }], options: [{ id: 'a', content: [{ type: 'text', text: '100 degrees Celsius' }], correct: true }, { id: 'b', content: [{ type: 'text', text: '90 degrees Celsius' }] }] }] }
	},
	python: {
		about: 'Runs a Python script on this computer and keeps what it returns.',
		howToUse: [
			'Write the script. Values of earlier cards are ready as plain variables.',
			'Set OUTPUT = ... to return a result.',
			'Pick a Python interpreter or virtual environment if needed, then run the card.'
		],
		features: [
			'Use any installed package.',
			'Printed lines are kept apart from the result, for checking.',
			'Can create and run other tickets from the script.'
		]
	},
	http_request: {
		about: 'Calls a web API (REST) and keeps the answer, so later cards can read it.',
		howToUse: [
			'Pick the method (GET, POST ...) and enter the address.',
			'Add parameters, headers, sign-in and a body if the API needs them.',
			'Click Test API to try it, then run the card.'
		],
		features: [
			'GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS.',
			'Bearer token, API key or user name and password; secrets come from Credentials.',
			'A JSON answer is turned into data, e.g. {api.data.id}.'
		],
		sample: { httpUrl: 'https://api.example.com/items', httpMethod: 'GET' }
	},
	table: {
		about: 'A table of rows with typed columns, optionally saved in a SQLite database file.',
		howToUse: [
			'Set up the columns and their types.',
			'Add or edit rows on the ticket, then click Save changes.',
			'Optional: link a database file so the rows are kept there.'
		],
		features: [
			'Text, number, date, JSON and other column types.',
			'Every database change is written to the ticket work log.',
			'Runs and the AI can read and change the rows too.'
		],
		sample: { tableRows: [{ id: 1, name: 'First item', status: 'Open', created_at: '2026-12-01 09:00' }, { id: 2, name: 'Second item', status: 'Done', created_at: '2026-12-02 14:30' }] }
	},
	output: {
		about: 'The result of a ticket, node or workflow: a short list of named values that whoever ran it gets back.',
		howToUse: [
			'Add an Output card at the end of a template or the last workflow node.',
			'Add one item per value and say where it comes from, e.g. {summary}.',
			'Add a "success" item so the caller can see if it worked.'
		],
		features: [
			'Read by people, by Run Tickets and Get Outputs cards, by parent workflows and by the AI.',
			'Values can be text, numbers, lists or yes / no.'
		]
	},
	create_tickets: {
		about: 'Creates a new ticket from a template while the current ticket or workflow runs.',
		howToUse: [
			'Pick the template of the new ticket.',
			'Give it a title and fill in its inputs (you can use {variables}).',
			'Run the card. Use its variable in a Run Tickets card to run the new ticket.'
		],
		features: [
			'Creates one ticket per run, for example one per report or test.',
			'Fills the new ticket\'s inputs for you.'
		]
	},
	run_tickets: {
		about: 'Runs all cards of another ticket and returns its result.',
		howToUse: [
			'Pick the ticket to run, or use the variable of a Create Tickets card.',
			'Optional: give values for its inputs.',
			'Run the card. Later cards read the other ticket\'s Output.'
		],
		features: [
			'Returns whether the run worked, its Output values and any error.',
			'Give the other template an Output card so the result is useful.'
		]
	},
	get_outputs: {
		about: 'Reads the result (Output values) of a ticket that has already run.',
		howToUse: [
			'Pick the ticket, or use the variable of a Create Tickets card.',
			'Optional: name one item to read only that value.',
			'Run the card. Later cards use the values through its variable.'
		],
		features: [
			'Reads only; it never runs the other ticket.',
			'Returns all values or just one.'
		]
	},
	get_ticket: {
		about: 'Reads one ticket: its fields, status and results.',
		howToUse: [
			'Give the ticket ID, or use the variable of a Create Tickets card.',
			'Optional: name one field to read only that value.',
			'Later cards use the ticket data through its variable.'
		],
		features: [
			'Reads only; it never changes the ticket.',
			'For many tickets at once, use Get Tickets.'
		]
	},
	get_tickets: {
		about: 'Finds several tickets at once, for example all "Done" tickets of a template, so a workflow can go through them.',
		howToUse: [
			'Set one or more filters: template, status, words in the title or a folder.',
			'Run the card. It returns the list of matching tickets.',
			'Loop over the list in a later Python card or workflow step.'
		],
		features: [
			'All filters must match.',
			'Can return only one field per ticket to keep the list short.'
		]
	},
	display: {
		about: 'Shows a value in the Live Output panel while a workflow runs. Handy for following progress or finding problems.',
		howToUse: [
			'Write what to show, for example a variable name.',
			'Run the workflow and watch the Live Output panel.'
		],
		features: [
			'Does not change any value.',
			'Turn it off or remove it when you no longer need it.'
		],
		sample: { wfDisplayValue: 'progress' }
	},
	text: {
		about: 'A one-line text field on the ticket, for short values like a name, a code or a title.',
		howToUse: [
			'Add the card and give it a clear title.',
			'Type the value on the ticket.',
			'Use its variable, e.g. {customer_name}, in later cards.'
		],
		features: ['Can be required.', 'Can start with a default value.'],
		sample: { defaultContent: 'ACME Inc.' }
	},
	textarea: {
		about: 'A large text field for long text such as notes, specifications or logs. Markdown is allowed.',
		howToUse: [
			'Add the card and give it a clear title.',
			'Write the text on the ticket.',
			'Use its variable in later cards, for example in an AI Prompt.'
		],
		features: ['Several lines of text.', 'Markdown formatting.'],
		sample: { defaultContent: 'Meeting notes:\n1. Ship the new release on Friday.\n2. Review the open bugs.' }
	},
	number: {
		about: 'A number field, with an optional unit, number of decimals and allowed range.',
		howToUse: [
			'Add the card and set the unit and decimals if needed.',
			'Optional: set a lowest and highest value.',
			'Type the number on the ticket and use its variable in later cards.'
		],
		features: ['Units such as $, kg, % or hours.', 'Values outside the range are refused.', 'Rounded to the decimals you set.'],
		sample: { defaultContent: '42', unit: 'hours' }
	},
	select: {
		about: 'A dropdown to pick exactly one choice from a list you define.',
		howToUse: [
			'Add the card and type the choices.',
			'Pick a choice on the ticket.',
			'Use its variable in later cards or to choose a workflow path.'
		],
		features: ['Only the listed choices can be picked.', 'Good for clear yes / no or step-by-step decisions.']
	},
	multiselect: {
		about: 'Checkboxes to pick any number of choices from a list you define.',
		howToUse: [
			'Add the card and type the choices.',
			'Tick the choices on the ticket.',
			'Later cards get the ticked choices as a list.'
		],
		features: ['Zero, one or many choices.', 'In Python the value is already a list.']
	},
	switch: {
		about: 'An on / off switch for yes-or-no values.',
		howToUse: [
			'Add the card and give it a clear title, e.g. "Send email".',
			'Turn it on or off on the ticket.',
			'Later cards and workflow paths can check it.'
		],
		features: ['Gives true or false.', 'Good for skipping or turning on steps.']
	},
	date: {
		about: 'A date picker. The value looks like 2026-11-25.',
		howToUse: DATE_STEPS('date'),
		features: ['Calendar picker.', 'Same format everywhere: year-month-day.']
	},
	time: {
		about: 'A time picker. The value looks like 09:30 (24-hour clock).',
		howToUse: DATE_STEPS('time'),
		features: ['Time picker.', '24-hour format.']
	},
	datetime: {
		about: 'A date and time picker. The value looks like 2026-11-25T09:30.',
		howToUse: DATE_STEPS('date and time'),
		features: ['Date and time in one field.', 'Same format everywhere.']
	},
	date_range: {
		about: 'A start date and an end date. The value looks like 2026-11-25 ~ 2026-11-30.',
		howToUse: DATE_STEPS('start and end dates'),
		features: ['Start and end in one field.', 'Good for trips, sprints and reports.']
	},
	time_range: {
		about: 'A start time and an end time. The value looks like 09:00 ~ 18:00.',
		howToUse: DATE_STEPS('start and end times'),
		features: ['Start and end in one field.', 'Good for working hours or time slots.']
	},
	datetime_range: {
		about: 'A start and end, each with date and time. The value looks like 2026-11-25T09:00 ~ 2026-11-25T18:00.',
		howToUse: DATE_STEPS('start and end'),
		features: ['Start and end in one field.', 'Good for events and maintenance windows.']
	},
	dynamic_list: {
		about: 'A list of repeating entries, each with the same small set of fields, like the lines of an expense report.',
		howToUse: [
			'Add the card and set up the fields of one entry.',
			'Add, remove and reorder entries on the ticket.',
			'Later cards get all entries as a list.'
		],
		features: ['Any number of entries.', 'Each entry can have its own title.', 'Can reuse a saved group of fields (a Reusable Class).']
	},
	attachment: {
		about: 'Attaches files to the ticket. The files are copied into the ticket\'s folder.',
		howToUse: [
			'Add the card to a template.',
			'Pick files or drag them onto the card on the ticket.',
			'Open or remove them from the card.'
		],
		features: ['Documents, images and any other file.', 'Kept next to the ticket on this computer.']
	},
	reader: {
		about: 'A reading room: your study material on the left, your notes and the AI chat on the right. Read a PDF, Markdown or text file, select a passage and ask the AI about it, save a note, listen to it, or turn it into a ticket.',
		howToUse: [
			'Add the card to a ticket; its "..." menu, "Component settings..." picks the speech model, the voice and the ticket type.',
			'Pick a PDF, Markdown (.md) or text (.txt) file on the card, or drag the file onto it. The file is copied into the ticket\'s attachments.',
			'Select a passage in the document and right-click: Ask AI, Make note, Read aloud or Make ticket.',
			'Notes and tickets you make stay under this ticket; the same menu works in the notes and in the chat.'
		],
		features: [
			'PDF pages with selectable text, Markdown and plain text.',
			'Ask AI takes the selected text into the chat as a quote.',
			'Make note creates a Note ticket under this ticket.',
			'Read aloud uses the speech model and voice of the card settings; without a pick it uses the Speech Model you set up in Settings.',
			'Make ticket builds the type the card settings picked (Task by default); every card keeps its own settings, also after a re-start.'
		],
		sample: { readerFileName: 'chapter-1.pdf', readerKind: 'pdf' }
	},
	button_group: {
		about: 'Buttons such as Approve and Reject. A run that reaches them waits until a person clicks one.',
		howToUse: [
			'Add the card and set up the buttons and their colors.',
			'Optional: let a button change the ticket status.',
			'When a run waits, click a button on the ticket, on the workflow or in the notification.'
		],
		features: ['A human check in the middle of a workflow.', 'The clicked button is the card\'s value.', 'The AI may only press them when you allow it.']
	},
	ssh: {
		about: 'Connects to a remote Linux server and runs commands on it.',
		howToUse: [
			'Enter the server address, port and user. Keep the password in Credentials.',
			'Add one or more commands.',
			'Run them one by one or all together, and read the output.'
		],
		features: ['Built-in terminal panel.', 'Quick commands for common tasks.', 'Can open a full terminal session.'],
		sample: { sshHost: 'server.example.com', sshCommands: ['uptime', 'df -h'] }
	},
	sub_workflow: {
		about: 'Runs a saved sub-workflow (a reusable piece of a workflow) and passes its results on.',
		howToUse: [
			'Pick the sub-workflow.',
			'Fill in its inputs.',
			'Run the card. Later cards use its outputs.'
		],
		features: ['Reuse the same steps in many workflows and templates.', 'Loops that call themselves are blocked.']
	}
};

/** The user text of a Reusable Class (a saved group of fields used like a component). */
export const REUSABLE_CLASS_USER_GUIDE: IComponentUserGuide = {
	about: 'A saved group of fields that you can reuse in many templates, like a small form of its own.',
	howToUse: [
		'Create the class once in Custom Modules.',
		'Add it to any template like a component.',
		'Fill in its entries on the ticket; later cards get them as a list.'
	],
	features: ['Change the class once, every template that uses it follows.', 'Good for repeated blocks like "Approval" or "Contact details".']
};

/** The user text of a component type; a short generic text for an unknown type. */
export function getComponentUserGuide(type: string, fallbackAbout?: string): IComponentUserGuide {
	const guide = (COMPONENT_USER_GUIDES as Readonly<Record<string, IComponentUserGuide | undefined>>)[(type || '').trim().toLowerCase()];
	return guide ?? {
		about: fallbackAbout || 'A field of a ticket. Its value can be used by later cards.',
		howToUse: ['Add the card to a template.', 'Fill in its value on the ticket.', 'Use its variable in later cards.'],
		features: []
	};
}

/** Internal reference patterns that must never appear in user text (ticket keys of the development tracker). */
export const INTERNAL_REF_PATTERN = /\b(CI|UI|ANYAG)-\d+/;
