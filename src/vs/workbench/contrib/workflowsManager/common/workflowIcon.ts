/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';

/**
 * UI-130 (ANYAG-0674): THE Workflow icon. Every place that shows a workflow (the Workflow ticket type in the tree, the
 * Records, the new-ticket picker and the template icon library, Workflow / Sub-Workflow tickets, the Workflows view,
 * the workflow editor tab, the "Workflow" view switch, the chat's "Current tab · Workflow" chip, the Call Sub-Workflow
 * component, "Open workflow" buttons, the Read Workflow Canvas tool) uses this one constant.
 *
 * The glyph is a thin-line "share" shape: three small hollow circles (left middle, top right, bottom right) joined by
 * two straight lines that open to the right. No codicon has it, so it is drawn as an SVG mask in the current text
 * colour by `browser/media/workflowIcon.css` wherever the class `codicon-anyagent-workflow` is rendered (the web client
 * draws the same SVG under the same class). `type-hierarchy` is only the font fallback the icon registry writes; the
 * CSS replaces it.
 */
export const WORKFLOW_ICON_ID = 'anyagent-workflow';

export const WORKFLOW_ICON: ThemeIcon = registerIcon(WORKFLOW_ICON_ID, Codicon.typeHierarchy, localize('anyagentWorkflowIcon', "The Workflow icon (workflow tickets, the Workflows view, the Workflow view of a ticket)."));

/**
 * The SVG of the Workflow icon (16x16, 1px lines): circles of r 1.75 at (3,8), (13,3), (13,13) and the two lines from
 * the left circle to the right ones, each ending on the circles' edges. `browser/media/workflowIcon.css` (and the web
 * client's app.css) use exactly this text as the mask, with only `<` / `>` escaped and the attribute quotes
 * single (a unit test checks it).
 */
export const WORKFLOW_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round"><circle cx="3" cy="8" r="1.75"/><circle cx="13" cy="3" r="1.75"/><circle cx="13" cy="13" r="1.75"/><path d="M4.57 7.22 11.43 3.78M4.57 8.78 11.43 12.22"/></svg>';
