/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentLoopTool, IAgentToolCall } from '../agentLoop.js';
import { oneLine } from './textParts.js';

/*
 * UI-246: which points of the request the one AI works on, so that the user sees something move before the check at the end. It
 * says so with the calls it makes anyway. That is its own word and no verdict: nothing counts as met because of it.
 */

/** The program takes both out of the call: no tool ever sees them. (A tool of the user may have a "step" of its own.) */
const FOR_POINTS = 'for_points';
export const NEW_PART = 'new_part';
const PART_CHARS = 80;

/** These tools, each with a place for the points a call is for, and for the part of the work that begins with it. */
export function withPoints(tools: readonly IAgentLoopTool[]): IAgentLoopTool[] {
	return tools.map(t => {
		const schema = t.inputSchema as { readonly properties?: object };
		return {
			...t, inputSchema: {
				...schema, properties: {
					...schema.properties,
					[FOR_POINTS]: { type: 'array', items: { type: 'integer' }, description: 'The numbers of the points of the request this call is for' },
					[NEW_PART]: { type: 'string', description: 'Only when a new part of the work begins with this call: what the part is, in a few words' }
				}
			}
		};
	});
}

/** The call as its tool gets it, the points it says it is for, and the part of the work it begins. */
export function pointsSaid(call: IAgentToolCall): { readonly call: IAgentToolCall; readonly points: readonly number[]; readonly part?: string } {
	if (!Object.hasOwn(call.args, FOR_POINTS) && !Object.hasOwn(call.args, NEW_PART)) {
		return { call, points: [] };
	}
	const { [FOR_POINTS]: said, [NEW_PART]: begins, ...args } = call.args;
	const part = typeof begins === 'string' ? oneLine(begins, PART_CHARS) : '';
	return { call: { ...call, args }, points: numbersIn(JSON.stringify(said ?? '')), ...(part ? { part } : {}) };
}

/** UI-272: once for each part that begins without its points, beside the result of its first call: nobody else knows what it is for. */
export const askPoints = (part: string) => `AnyAgent note: you did not say for which points of the request the part "${part}" is. Say it in "${FOR_POINTS}" with your next call of this part, and with the first call of each new part. Make no call only to say it.`;

/** "2.1" is a case of point 2. */
const numbersIn = (text: string) => [...new Set((text.match(/\d+(?:\.\d+)?/g) ?? []).map(n => parseInt(n, 10)))];

/** The cases a command of the look says it is for, by their numbers: it prints what comes out of each on a line that begins with "case" and its number. */
export const casesNamed = (command: string) => [...new Set([...command.matchAll(/\bcase\W{1,3}(\d+\.\d+)/gi)].map(m => m[1]))];

/** What the one who does the work reads when the list is there. */
export function pointsToName(points: readonly { readonly n: number; readonly point: string }[]): string {
	return `These are the points of the request with their numbers, for the page on which the user follows your work:
${points.map(p => `${p.n}. ${oneLine(p.point, 120)}`).join('\n')}
They are only names: the words of the request count, and you work in the order you like. Say with each call from now on which of them it is for, in "${FOR_POINTS}". Make no call only to say it.`;
}
