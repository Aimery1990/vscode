/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** UI-239: how much a note of a run asks of the user. (An error of the run stands above the answer, it is no note.) */
export type NoteTone = 'info' | 'warning';

/**
 * The notes that only say what was done: the user has nothing to decide or to look at. A saved run has its notes as text,
 * so they are known by the sentences AnyAgent writes itself. Everything else is a warning, also a sentence that is new.
 */
const ONLY_SAYS: readonly RegExp[] = [
	// the plan (jobGraph.ts)
	/^T[\d.]+ waits for T[\d.]+, because both change /,
	/^These words of R\d+ are not in the request and are left out: /,
	// a long conversation (agentLoopEngine.ts)
	/^The conversation was shortened to fit the model's input limit /,
	/^The earlier steps were summarized into notes for the AI, /,
	// it went on in another way (approachChange.ts, finalAnswer.ts)
	/^The last calls brought nothing new, so the AI was told to change its approach and go on /,
	/^The answer was written again\. /,
	// what the last look leaves out (acceptance.ts)
	/^(?:One slow test is|\d+ slow tests are) not run again after the last repairs: /,
	// an exact copy in place of a retyped text (aiAgentCardRunner.ts)
	/^(?:Copied|Replaced a retyped text at) /,
	// the user answered it (permissionRequest.ts)
	/^Permission: [^]* by you(?: \(also [^)]*\))?\.(?: Answered on AnyAgent Web\.)?$/,
	/^Read outside this project:\n/
];

export const noteTone = (note: string): NoteTone => ONLY_SAYS.some(r => r.test(note)) ? 'info' : 'warning';
