/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-157: when a node's variable operations (the "Operation / Assignment" of the node's variable editor, e.g.
 * `counter` with `+= 1`; the counter `add_loop` puts on a loop's first node) run.
 *
 * They run after the node's cards. On a node WITH cards, a variable the cards already set is left to the cards: the
 * Python sync and "Sync to node" copy each card assignment into the node's variable list (same name, same
 * expression), so running that copy again would apply it twice (`counter += 1` would add 2).
 *
 * History: until 2026-11-09 the operations ran on every node, skipping the variables a card assigns. The notebook sync
 * commit (e8a2c4068af) stopped running them on any node with cards (only reading the values back), which also dropped
 * operations the user wrote that no card performs: on a loop node with cards the counter never moved and the loop ran
 * until the 100000-step limit.
 */

export interface INodeVariableLike {
	readonly name: string;
	readonly expression?: string;
	readonly initialValue?: string;
}

export interface IPipelineStepLike {
	readonly type?: string;
	readonly targetVariable?: string;
	readonly expression?: string;
	readonly disabled?: boolean;
	readonly component?: { readonly outputVariableName?: string } | unknown;
}

const cleanName = (n: string | undefined) => (n || '').replace(/^@/, '').trim();
const normalizeCode = (s: string | undefined) => (s || '').replace(/\r\n/g, '\n').replace(/(^|[^a-zA-Z0-9_])@([a-zA-Z_][a-zA-Z0-9_]*)/g, '$1$2').replace(/\s+/g, ' ').trim();

/** Names a piece of Python code assigns at the start of a line (`x = ..`, `x += ..`, `a, b = ..`). */
export function assignedNamesInCode(code: string | undefined): string[] {
	const out: string[] = [];
	const re = /(?:^|\n)[ \t]*@?([a-zA-Z_][a-zA-Z0-9_]*(?:[ \t]*,[ \t]*@?[a-zA-Z_][a-zA-Z0-9_]*)*)[ \t]*(?:\+|-|\*|\/|\/\/|%)?=(?!=)/g;
	for (const m of (code || '').matchAll(re)) {
		for (const part of m[1].split(',')) {
			const n = cleanName(part);
			if (n && !out.includes(n)) {
				out.push(n);
			}
		}
	}
	return out;
}

/** Variables a node's cards set: each card's output variable and every name its Python code assigns. */
export function variablesSetByCards(pipeline: readonly IPipelineStepLike[] | undefined): Set<string> {
	const names = new Set<string>();
	for (const step of pipeline || []) {
		const target = cleanName(step.targetVariable);
		if (target) {
			names.add(target);
		}
		const comp = step.component as { outputVariableName?: string } | undefined;
		if (comp && typeof comp === 'object' && typeof comp.outputVariableName === 'string' && cleanName(comp.outputVariableName)) {
			names.add(cleanName(comp.outputVariableName));
		}
		for (const n of assignedNamesInCode(step.expression)) {
			names.add(n);
		}
	}
	return names;
}

/**
 * The node variables whose operation runs after the node's cards. Without cards: every variable (as always). With cards:
 * the variables with an operation that no card sets and that are not a copy of a card's code.
 */
export function nodeVariablesToApplyAfterCards<T extends INodeVariableLike>(pipeline: readonly IPipelineStepLike[] | undefined, vars: readonly T[]): T[] {
	if (!pipeline || pipeline.length === 0) {
		return [...vars];
	}
	const setByCards = variablesSetByCards(pipeline);
	return vars.filter(v => {
		const name = cleanName(v.name);
		const expr = (v.expression || '').trim();
		if (!name || !expr || setByCards.has(name)) {
			return false;
		}
		// a copy of a card's Python code (Python sync / "Sync to node"), or multi-line code: the card runs it
		return !isCopyOfCardCode(pipeline, v);
	});
}

/** True when `v` is the node's copy of one of its cards' code (Python sync / "Sync to node"), not an operation of its own. */
export function isCopyOfCardCode(pipeline: readonly IPipelineStepLike[] | undefined, v: INodeVariableLike): boolean {
	const expr = (v.expression || '').trim();
	if (!pipeline || pipeline.length === 0 || !expr) {
		return false;
	}
	if (expr.includes('\n')) {
		return true;
	}
	const norm = normalizeCode(expr);
	return pipeline.some(s => {
		const code = normalizeCode(s.expression);
		return !!code && (code === norm || code === normalizeCode(`${cleanName(v.name)} = ${expr}`));
	});
}

/**
 * For the node's variable editor and the run log: why an operation the user gave this variable will NOT run after the
 * cards (undefined when it runs, or when the variable is only the node's copy of a card's code).
 */
export function nodeVariableSkipReason(pipeline: readonly IPipelineStepLike[] | undefined, v: INodeVariableLike): string | undefined {
	if (!pipeline || pipeline.length === 0 || !(v.expression || '').trim() || isCopyOfCardCode(pipeline, v)) {
		return undefined;
	}
	if (nodeVariablesToApplyAfterCards(pipeline, [v]).length === 1) {
		return undefined;
	}
	return `A card on this node already sets ${cleanName(v.name)}, so this operation does not run after the cards (it would apply twice). Change ${cleanName(v.name)} in the card instead.`;
}
