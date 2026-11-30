/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-59: the ticket page was drawn for dark themes (dark translucent panels, pastel text, pastel chips, the dark
 * Python syntax colors). In a light theme (`vs` / `hc-light` workbench) that gave blue on dark grey JSON, white on
 * white interpreter chips, pastel on grey code. This stylesheet remaps those colors to theme tokens in light themes
 * only, so dark themes look exactly as before:
 *   - dark translucent panels            -> --vscode-textCodeBlock-background
 *   - pastel / white-ish text            -> --vscode-editor-foreground (slate grey -> --vscode-descriptionForeground)
 *   - accent text (chips, links, JSON)   -> --vscode-textLink-foreground, --vscode-debugTokenExpression-name,
 *                                           --vscode-charts-green, --vscode-errorForeground, --vscode-editorWarning-foreground
 *   - Python syntax colors               -> the debug-expression / symbol tokens of the theme
 * The page sets most colors inline, so the rules match those inline declarations (verbatim `#hex` as written, and
 * the `rgb()` form a style set through `cssText` is serialized to) and need `!important`.
 */

const LIGHT_SCOPES = ['.monaco-workbench.vs .entity-detail-editor', '.monaco-workbench.hc-light .entity-detail-editor'];

function hexToRgb(hex: string): string | undefined {
	let h = hex.replace('#', '');
	if (h.length === 3) {
		h = h.split('').map(c => c + c).join('');
	}
	if (h.length !== 6) {
		return undefined;
	}
	const n = parseInt(h, 16);
	return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** Selectors for elements whose inline style sets the text color to one of `colors` (not border- / background-color). */
function inlineColorSelectors(colors: readonly string[]): string[] {
	const sels: string[] = [];
	for (const c of colors) {
		const forms = [c, ...(c.startsWith('#') ? [hexToRgb(c)].filter((x): x is string => !!x) : [])];
		for (const f of forms) {
			for (const prefix of ['color: ', 'color:']) {
				const decl = `${prefix}${f}`;
				sels.push(`[style^="${decl}" i]`, `[style*="; ${decl}" i]`, `[style*=";${decl}" i]`);
			}
		}
	}
	return sels;
}

function scoped(selectors: readonly string[], inner = ''): string {
	return LIGHT_SCOPES.flatMap(scope => selectors.map(s => `${scope} ${inner}${s}`)).join(',\n');
}

/** [colors, replacement] groups of inline text colors remapped in light themes. */
const COLOR_GROUPS: ReadonlyArray<readonly [readonly string[], string]> = [
	// any translucent white text (the specific near-white alphas below map to the main text color instead)
	[['rgba(255,255,255,0.', 'rgba(255, 255, 255, 0.'], 'var(--vscode-descriptionForeground)'],
	// near-white / pale text
	[['#cbd5e1', '#e2e8f0', '#f8fafc', '#f1f5f9', '#f4f4f5', '#d4d4d4', '#ccc', '#e0f2fe', 'rgba(255,255,255,0.7)', 'rgba(255, 255, 255, 0.7)', 'rgba(255,255,255,0.85)', 'rgba(255, 255, 255, 0.85)', 'rgba(255,255,255,0.75)', 'rgba(255, 255, 255, 0.75)'], 'var(--vscode-editor-foreground)'],
	// slate / faint text
	[['#94a3b8', '#a1a1aa', '#888888', 'rgba(255,255,255,0.5)', 'rgba(255, 255, 255, 0.5)', 'rgba(255,255,255,0.55)', 'rgba(255, 255, 255, 0.55)', 'rgba(255,255,255,0.6)', 'rgba(255, 255, 255, 0.6)', 'rgba(255, 255, 255, 0.3)'], 'var(--vscode-descriptionForeground)'],
	// blue / sky / cyan / teal accents
	[['#38bdf8', '#7dd3fc', '#60a5fa', '#93c5fd', '#bae6fd', '#a5f3fc', '#2dd4bf', '#5eead4', '#a5b4fc', '#06b6d4', '#67e8f9', '#99f6e4'], 'var(--vscode-textLink-foreground)'],
	// indigo / violet / pink accents
	[['#818cf8', '#a78bfa', '#c084fc', '#d8b4fe', '#e9d5ff', '#f472b6', '#f9a8d4'], 'var(--vscode-debugTokenExpression-name)'],
	// green accents
	[['#34d399', '#4ade80', '#6ee7b7', '#10b981', '#a7f3d0', '#ecfdf5', '#a3e635', '#d1fae5'], 'var(--vscode-charts-green)'],
	// red accents
	[['#f87171', '#ef4444', '#fca5a5', '#fda4af', '#ff3b30'], 'var(--vscode-errorForeground)'],
	// amber accents (the warning token is light on white: mixed with the text color to stay readable)
	[['#fbbf24', '#facc15', '#f59e0b', '#fcd34d'], 'color-mix(in srgb, var(--vscode-editorWarning-foreground) 65%, var(--vscode-editor-foreground))'],
];

/** Python syntax colors of pythonSyntaxHighlighter (dark+ palette) -> theme tokens. */
const PYTHON_SYNTAX: ReadonlyArray<readonly [string, string]> = [
	['#6a9955', 'var(--vscode-descriptionForeground)'],
	['#ce9178', 'var(--vscode-debugTokenExpression-string)'],
	['#c586c0', 'var(--vscode-debugTokenExpression-name)'],
	['#569cd6', 'var(--vscode-debugTokenExpression-boolean)'],
	['#4ec9b0', 'var(--vscode-textLink-foreground)'],
	['#dcdcaa', 'var(--vscode-symbolIcon-functionForeground)'],
	['#b5cea8', 'color-mix(in srgb, var(--vscode-debugTokenExpression-number) 80%, var(--vscode-editor-foreground))'],
];

/**
 * Dark panel backgrounds: translucent black below 0.4 alpha, and the solid / navy dark fills of inputs, terminals and
 * SQL / SSH sections (as written and as `cssText` serializes them). Black at 0.4+ alpha and pure black are overlays,
 * media bars and the video stage: they stay dark (see DARK_ISLANDS).
 */
const DARK_PANEL_PREFIXES = [
	'rgba(0,0,0,0.1', 'rgba(0,0,0,0.2', 'rgba(0,0,0,0.3', 'rgba(0, 0, 0, 0.1', 'rgba(0, 0, 0, 0.2', 'rgba(0, 0, 0, 0.3',
	'#141c24', '#1a1a1a', '#1e1e1e', '#1e1e2e', '#090d16', 'rgb(20, 28, 36)', 'rgb(26, 26, 26)', 'rgb(30, 30, 30)', 'rgb(30, 30, 46)', 'rgb(9, 13, 22)',
	'rgba(15,23,42,', 'rgba(15, 23, 42,', 'rgba(17, 24, 39,', 'rgba(9, 13, 22,', 'rgba(5, 8, 15,'
];

/** Backgrounds that stay dark in light themes; their text keeps a light color. */
const DARK_ISLANDS = ['rgba(0,0,0,0.4', 'rgba(0,0,0,0.5', 'rgba(0,0,0,0.6', 'rgba(0,0,0,0.7', 'rgba(0, 0, 0, 0.4', 'rgba(0, 0, 0, 0.5', 'rgba(0, 0, 0, 0.6', 'rgba(0, 0, 0, 0.7', '#000000', 'rgb(0, 0, 0)'];

export const TICKET_PAGE_LIGHT_THEME_CSS = [
	`${scoped(DARK_PANEL_PREFIXES.flatMap(p => [`[style*="background: ${p}"]`, `[style*="background:${p}"]`, `[style*="background-color: ${p}"]`]))} {\n\tbackground: var(--vscode-textCodeBlock-background) !important;\n}`,
	...COLOR_GROUPS.map(([colors, token]) => `${scoped(inlineColorSelectors(colors))} {\n\tcolor: ${token} !important;\n}`),
	...PYTHON_SYNTAX.map(([c, token]) => `${scoped(inlineColorSelectors([c]))} {\n\tcolor: ${token} !important;\n}`),
	// overlays, media bars and the video stage stay dark: their text stays light
	`${scoped(DARK_ISLANDS.flatMap(p => [`[style*="background: ${p}"] [style*="color"]`]))} {\n\tcolor: #f1f5f9 !important;\n}`,
	// selects and the model pickers / dropdowns look like the theme's dropdowns
	`${scoped(['select', 'select option', '.prompt-model-picker-btn', '.tts-model-picker-btn', '.prompt-model-dropdown', '.tts-model-dropdown'])} {\n\tbackground: var(--vscode-dropdown-background) !important;\n\tcolor: var(--vscode-dropdown-foreground) !important;\n\tborder-color: var(--vscode-dropdown-border, var(--vscode-widget-border)) !important;\n}`,
	// the Python interpreter chip and the code / JSON viewers (class based, whatever their inline colors)
	`${scoped(['.python-env-badge'])} {\n\tbackground: var(--vscode-textPreformat-background) !important;\n\tcolor: var(--vscode-textPreformat-foreground) !important;\n}`,
	// the page stylesheet's own dark-only classes (description / text boxes, workflow step code and I/O)
	`${scoped(['.desc-content-box', '.wf-step-code'])} {\n\tbackground: var(--vscode-textCodeBlock-background) !important;\n}`,
	`${scoped(['.wf-step-code', '.wf-io-title', '.wf-value-copy-btn', '.wf-step-io-table td:first-child'])} {\n\tcolor: var(--vscode-editor-foreground) !important;\n}`,
	`${scoped(['.wf-step-io-table code', '.wf-io-sub code'])} {\n\tcolor: var(--vscode-textLink-foreground) !important;\n}`,
	`${scoped(['.wf-value-head'])} {\n\tcolor: var(--vscode-debugTokenExpression-name) !important;\n}`,
	`${scoped(['.python-line-numbers-gutter'])} {\n\tcolor: var(--vscode-editorLineNumber-foreground) !important;\n}`,
	`${scoped(['.python-code-display'])} {\n\tcolor: var(--vscode-editor-foreground) !important;\n}`,
	`${scoped(['.anyag-json-view'])} {\n\tcolor: var(--vscode-debugTokenExpression-name) !important;\n\tbackground: var(--vscode-textCodeBlock-background) !important;\n\tborder-color: var(--vscode-widget-border, var(--vscode-editorWidget-border)) !important;\n}`,
].join('\n');
