/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from '../../../../../base/common/path.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { entityBadgeStyle } from '../../../anyagentWeb/common/anyagentWebWorkflow.js';
import { getComponentSpec } from '../../../customModules/common/componentRegistry.js';
import { getSubWorkflowTicketVisual } from '../../../customModules/common/subWorkflowType.js';
import { CUSTOM_MODULE_ICON_LIBRARY, getDefaultCustomModuleIconId, resolveCustomModuleIcon } from '../../../entityPersistence/common/entityPersistence.js';
import { WORKFLOW_ICON, WORKFLOW_ICON_ID, WORKFLOW_ICON_SVG } from '../../common/workflowIcon.js';

/** The source tree (src/vs/workbench/contrib), next to the compiled out/ folder the tests run from. */
const CONTRIB_SRC = path.join(path.dirname(FileAccess.asFileUri('').fsPath), 'src', 'vs', 'workbench', 'contrib');

function source(rel: string): string {
	return fs.readFileSync(path.join(CONTRIB_SRC, rel), 'utf8');
}

/**
 * The places that show a workflow (UI-130). Each must use WORKFLOW_ICON; `forbidden` are the old icons of that place.
 */
const SITES: { readonly file: string; readonly what: string; readonly forbidden: RegExp }[] = [
	{ file: 'workspacesExplorer/browser/ticketRowVisuals.ts', what: 'Workflow ticket type in the tree / Records', forbidden: /workflow: \{ icon: Codicon\./ },
	{ file: 'workspacesExplorer/browser/ticketMentionChips.ts', what: 'ticket mention chips', forbidden: /workflow: Codicon\./ },
	{ file: 'workspacesExplorer/browser/ticketViewSwitch.ts', what: 'Workflow view switch', forbidden: /workflow: Codicon\./ },
	{ file: 'workspacesExplorer/browser/workspacesExplorerPane.ts', what: 'new-ticket picker / workspace header', forbidden: /Codicon\.githubAction/ },
	{ file: 'workspacesExplorer/browser/entityDetailEditor.ts', what: 'Show flowchart button / workflow node banner', forbidden: /codicon-type-hierarchy-sub/ },
	{ file: 'centeredChat/browser/centeredChatWidget.ts', what: 'chat "Current tab · Workflow" chip', forbidden: /workflow: Codicon\./ },
	{ file: 'entityPersistence/common/entityPersistence.ts', what: 'template icon library / default template icon', forbidden: /Codicon\.githubAction/ },
	{ file: 'customModules/common/subWorkflowType.ts', what: 'Sub-Workflow ticket type', forbidden: /SUB_WORKFLOW_TICKET_ICON: ThemeIcon = Codicon\./ },
	{ file: 'customModules/common/componentRegistry.ts', what: 'Call Sub-Workflow component', forbidden: /displayName: 'Call Sub-Workflow',\s*icon: Codicon\./ },
	{ file: 'workflowsManager/browser/workflowsManager.contribution.ts', what: 'Workflows view container', forbidden: /Codicon\.githubAction/ },
	{ file: 'workflowsManager/browser/workflowEditorInput.ts', what: 'workflow editor tab', forbidden: /Codicon\.githubAction/ },
	{ file: 'workflowsManager/browser/workflowEditor.ts', what: 'workflow capsules / Sub-Workflow capsule / outline library', forbidden: /Codicon\.githubAction|sub_workflow: \{ (label: 'CALL SUB-WORKFLOW', )?icon: Codicon\./ },
	{ file: 'workflowsManager/browser/workflowsManagerPane.ts', what: 'Workflows view rows', forbidden: /Codicon\.githubAction/ },
	{ file: 'workflowsManager/browser/workflowEditorDialog.ts', what: 'workflow dialog title', forbidden: /Codicon\.githubAction/ },
	{ file: 'workflowsManager/browser/workflowPythonSync.ts', what: 'Visual Workflow button', forbidden: /openWfBtn, \$\('span' \+ ThemeIcon\.asCSSSelector\(Codicon\./ },
	{ file: 'workflowsManager/browser/workflowNotebookEditor.ts', what: 'Visual Workflow button', forbidden: /openWfBtn, \$\('span' \+ ThemeIcon\.asCSSSelector\(Codicon\./ },
	{ file: 'workflowsManager/browser/tools/workflowCanvasTools.ts', what: 'Read Workflow Canvas tool', forbidden: /Codicon\.typeHierarchy\b/ },
	{ file: 'anyagentWeb/common/anyagentWebWorkflow.ts', what: 'AnyAgent Web canvas capsules', forbidden: /Codicon\.githubAction|sub_workflow: \{ icon: Codicon\./ },
];

suite('UI-130 the one Workflow icon', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('WORKFLOW_ICON is the registered anyagent-workflow icon', () => {
		assert.strictEqual(WORKFLOW_ICON.id, 'anyagent-workflow');
		assert.strictEqual(WORKFLOW_ICON_ID, WORKFLOW_ICON.id);
	});

	test('workflow types, templates, Sub-Workflow tickets and the Call Sub-Workflow component resolve to it', () => {
		assert.strictEqual(resolveCustomModuleIcon('github-action').id, WORKFLOW_ICON.id, 'stored template icon id github-action');
		assert.strictEqual(resolveCustomModuleIcon(undefined, 'workflow').id, WORKFLOW_ICON.id, 'Workflow template without an icon');
		assert.strictEqual(resolveCustomModuleIcon(WORKFLOW_ICON.id).id, WORKFLOW_ICON.id);
		assert.strictEqual(getDefaultCustomModuleIconId('workflow'), 'github-action', 'the default stays the library id (picker selection)');
		assert.strictEqual(CUSTOM_MODULE_ICON_LIBRARY.find(o => o.label === 'Workflow')?.icon.id, WORKFLOW_ICON.id);
		assert.strictEqual(getSubWorkflowTicketVisual('sub_workflow')?.icon.id, WORKFLOW_ICON.id);
		assert.strictEqual(getComponentSpec('sub_workflow')?.icon?.id, WORKFLOW_ICON.id);
		assert.strictEqual(entityBadgeStyle('workflow').icon, WORKFLOW_ICON.id);
		assert.strictEqual(entityBadgeStyle('sub_workflow').icon, WORKFLOW_ICON.id);
	});

	test('every known workflow icon site uses WORKFLOW_ICON (source scan)', function () {
		if (!fs.existsSync(CONTRIB_SRC)) {
			this.skip();
		}
		const problems: string[] = [];
		for (const site of SITES) {
			const text = source(site.file);
			if (!/\bWORKFLOW_ICON\b/.test(text)) {
				problems.push(`${site.file} (${site.what}) does not use WORKFLOW_ICON`);
			}
			const m = site.forbidden.exec(text);
			if (m) {
				problems.push(`${site.file} (${site.what}) still has an old workflow icon: ${m[0]}`);
			}
		}
		assert.deepStrictEqual(problems, []);
	});

	test('the CSS mask draws exactly WORKFLOW_ICON_SVG', function () {
		if (!fs.existsSync(CONTRIB_SRC)) {
			this.skip();
		}
		const css = source('workflowsManager/browser/media/workflowIcon.css');
		const masks = [...css.matchAll(/mask: url\("data:image\/svg\+xml,([^"]+)"\)/g)].map(m => decodeURIComponent(m[1]).replace(/'/g, '"'));
		assert.strictEqual(masks.length, 2, '-webkit-mask and mask');
		for (const m of masks) {
			assert.strictEqual(m, WORKFLOW_ICON_SVG);
		}
		assert.ok(/\.codicon-anyagent-workflow::before/.test(css));
		// UI-149: the glyph is 1em x 1em in the content box (the size and place of a codicon font glyph), never `contain`
		// over a box a place made bigger (the editor tab's 16px box plus padding drew it 19px)
		const sizes = [...css.matchAll(/mask: url\("[^"]+"\) ([^;]+);/g)].map(m => m[1]);
		assert.deepStrictEqual(sizes, ['no-repeat center / 1em 1em content-box', 'no-repeat center / 1em 1em content-box']);
		// in a label's icon slot (editor tab, resource labels) a font glyph sits at the left of the slot: so does this one
		assert.ok(/\.monaco-icon-label\.codicon-anyagent-workflow::before,\s*\.predefined-file-icon\.codicon-anyagent-workflow::before \{[^}]*mask-position: left center;/.test(css));
		assert.ok(/import '\.\/media\/workflowIcon\.css';/.test(source('workflowsManager/browser/workflowsManager.contribution.ts')), 'the CSS is loaded by the workbench');
	});
});
