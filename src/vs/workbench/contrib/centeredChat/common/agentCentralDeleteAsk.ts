/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-203 (ANYAG-0879, D4): Agent Central deletes a ticket without asking only when the user's own message asked to
 * delete (or trash / remove) something: their words are the OK (a decision kept from before). When the AI decides to
 * delete on its own, the chat shows a permission request first (Allow once / Don't allow).
 */

/** Words that ask to delete, in English and Chinese (the user's own message, incl. its Action tag from a menu). */
// allow-any-unicode-next-line
const DELETE_WORDS = /\b(?:delete[sd]?|deleting|remov(?:e|es|ed|ing)|trash(?:es|ed|ing)?|eras(?:e|es|ed|ing)|discard(?:s|ed|ing)?|get rid of|clean(?:ing)? up)\b|删|移除|清除|清理|丢弃|垃圾/i;

/** Whether the user's message asks to delete something (then deleting a ticket needs no request). */
export function userAskedToDelete(userWords: string | undefined): boolean {
	return !!userWords && DELETE_WORDS.test(userWords);
}

/** The tool that deletes tickets. */
export const DELETE_TICKET_TOOL = 'anyagent_delete_ticket';
