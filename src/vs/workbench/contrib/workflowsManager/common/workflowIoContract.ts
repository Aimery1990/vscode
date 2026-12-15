/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { generateSmartPythonVarName } from '../../entityPersistence/common/entityPersistence.js';
import { IWorkflowInputParamDef, IWorkflowIOContract, IWorkflowOutputDef } from './workflowExecutionModel.js';

/*
 * CI-146 (ANYAG-0632): the Workflow I/O contract (the one Input node and the one Output node of a workflow), moved here
 * from WorkflowExecutionService.resolveWorkflowIOContract unchanged so the run engine and the AI canvas tools
 * (anyagent_edit_workflow / anyagent_get_workflow warnings) use the SAME check. A full run refuses to start when the
 * contract has an error and the workflow has an Inputs or Output card (ioContractBlocksRun); it then says so in a
 * plain sentence with the original error (UI-144: the canvas' I/O CONTRACT panel was removed).
 */

/** A step of a node as the contract reads it. */
export interface IIoContractStep {
	id: string;
	component?: {
		id?: string;
		type?: string;
		label?: string;
		parameters?: { name?: string; label?: string; defaultValue?: unknown; options?: string[]; description?: string }[];
		outputSpecs?: { enabled?: boolean; label?: string; varName?: string; fieldKey?: string; defaultFormat?: string; sourceExpression?: string; isCustom?: boolean }[];
	};
}

export interface IIoContractNode {
	id: string;
	type: string;
	label: string;
	pipeline?: IIoContractStep[];
}

export interface IIoContractCanvas {
	nodes: IIoContractNode[];
	links?: { from: string; to: string }[];
}

/** A node the run engine treats as the end of a run (its title is End, Stop, Exit, Finish or Quit). */
export function isRunEndNode(node: { type?: string; label?: string }): boolean {
	const label = (node.label || '').trim().toLowerCase();
	return (node.type === 'circle' && (label === 'end' || label === 'stop' || label === 'exit' || label === 'finish')) ||
		label === 'end' || label === 'stop' || label === 'finish' || label === 'exit' || label === 'quit';
}

/** Whether the workflow has an Inputs or Output card (then a contract error stops a full run before it starts). */
export function hasIoComponents(data: IIoContractCanvas): boolean {
	return (data.nodes || []).some(n => (n.pipeline || []).some(s => {
		const t = s?.component?.type;
		return t === 'parameters' || t === 'output';
	}));
}

/** The contract errors that stop a full run before it starts (the run engine's rule), or none. */
export function ioContractBlocksRun(data: IIoContractCanvas, contract: IWorkflowIOContract = resolveWorkflowIoContract(data)): boolean {
	return !contract.isValid && contract.errors.length > 0 && hasIoComponents(data);
}

/** The Workflow I/O contract: the unique Input node and its parameters, the unique Output node and its outputs, the errors. */
export function resolveWorkflowIoContract(data: IIoContractCanvas): IWorkflowIOContract {
	const errors: string[] = [];
	const inputs: IWorkflowInputParamDef[] = [];
	const outputs: IWorkflowOutputDef[] = [];

	if (!data || !Array.isArray(data.nodes) || data.nodes.length === 0) {
		const msg = 'Workflow has no nodes; cannot determine unique Input or Output node.';
		return {
			isValid: false,
			inputError: msg,
			outputError: msg,
			inputs,
			outputs,
			errors: [msg]
		};
	}

	const nodes = data.nodes;
	const links = Array.isArray(data.links) ? data.links : [];
	const nodeById = new Map<string, IIoContractNode>();
	for (const n of nodes) {
		nodeById.set(n.id, n);
	}

	const isPureStartCircle = (n: IIoContractNode): boolean => {
		const hasParamComp = (n.pipeline || []).some(s => s?.component?.type === 'parameters');
		return !hasParamComp && n.type === 'circle' && /^\s*(start|begin|entry)\s*$/i.test(n.label || '');
	};
	const isPureEndCircle = (n: IIoContractNode): boolean => {
		const hasOutputComp = (n.pipeline || []).some(s => {
			const t = s?.component?.type;
			return t === 'output';
		});
		return !hasOutputComp && isRunEndNode(n);
	};

	// 1. Resolve Unique Input Node (first execution node of the workflow)
	let inputNode: IIoContractNode | undefined;
	let inputError: string | undefined;

	const incomingTargetIds = new Set(links.map(l => l.to));
	const rootCandidates = nodes.filter(n => !incomingTargetIds.has(n.id) && n.type !== 'diamond' && !isRunEndNode(n));

	let rootNode: IIoContractNode | undefined;
	if (rootCandidates.length === 1) {
		rootNode = rootCandidates[0];
	} else if (rootCandidates.length > 1) {
		const explicitStarts = rootCandidates.filter(isPureStartCircle);
		if (explicitStarts.length === 1) {
			rootNode = explicitStarts[0];
		} else {
			const names = rootCandidates.map(n => `'${n.label || n.id}'`).join(', ');
			inputError = `Ambiguous Workflow Input node: found ${rootCandidates.length} entry nodes (${names}). Ensure there is a single unique starting node.`;
			errors.push(inputError);
		}
	} else {
		inputError = 'Cannot uniquely determine Workflow Input node (no root entry node with 0 incoming links found).';
		errors.push(inputError);
	}

	if (rootNode && !inputError) {
		if (isPureStartCircle(rootNode)) {
			const firstTargets = Array.from(new Set(
				links.filter(l => l.from === rootNode!.id).map(l => l.to)
			))
				.map(id => nodeById.get(id))
				.filter((n): n is IIoContractNode => !!n && !isPureEndCircle(n));

			if (firstTargets.length === 1) {
				inputNode = firstTargets[0];
			} else if (firstTargets.length > 1) {
				const withInputs = firstTargets.filter(n => (n.pipeline || []).some(s => s?.component?.type === 'parameters'));
				if (withInputs.length === 1) {
					inputNode = withInputs[0];
				} else {
					const names = firstTargets.map(n => `'${n.label || n.id}'`).join(', ');
					inputError = `Ambiguous Workflow Input node: Start node branches into ${firstTargets.length} nodes (${names}).`;
					errors.push(inputError);
				}
			} else {
				inputNode = rootNode;
			}
		} else {
			inputNode = rootNode;
		}
	}

	// Accumulate ALL parameters from ALL Inputs ('parameters') components inside the unique Input Node in order
	if (inputNode) {
		for (const step of (inputNode.pipeline || [])) {
			const comp = step?.component;
			if (comp && comp.type === 'parameters' && Array.isArray(comp.parameters)) {
				for (const p of comp.parameters) {
					const pName = (p?.name || '').trim();
					if (!pName) {
						continue;
					}
					inputs.push({
						name: pName,
						label: (p?.label || pName).trim(),
						defaultValue: p?.defaultValue !== undefined && p?.defaultValue !== null ? String(p.defaultValue) : '',
						options: Array.isArray(p?.options) ? [...p.options] : undefined,
						description: p?.description || undefined,
						componentId: comp.id || step.id,
						componentLabel: comp.label || 'Inputs'
					});
				}
			}
		}
	}

	// 2. Resolve Unique Output Node (last executable node of the workflow; anything placed AFTER End is ignored)
	let outputNode: IIoContractNode | undefined;
	let outputError: string | undefined;

	// Compute reachable executable subgraph starting from root(s), strictly stopping at End nodes
	const executableNodeIds = new Set<string>();
	const bfsQueue: string[] = rootNode ? [rootNode.id] : rootCandidates.map(n => n.id);
	for (const seedId of bfsQueue) {
		executableNodeIds.add(seedId);
	}
	while (bfsQueue.length > 0) {
		const currId = bfsQueue.shift()!;
		const currNode = nodeById.get(currId);
		if (!currNode || isRunEndNode(currNode)) {
			// Stop traversal at End node — nodes placed after End are never executed
			continue;
		}
		for (const l of links) {
			if (l.from === currId && !executableNodeIds.has(l.to)) {
				executableNodeIds.add(l.to);
				bfsQueue.push(l.to);
			}
		}
	}

	const activeNodes = executableNodeIds.size > 0
		? nodes.filter(n => executableNodeIds.has(n.id))
		: nodes;
	const activeOutgoingSourceIds = new Set(
		links.filter(l => executableNodeIds.has(l.from) && executableNodeIds.has(l.to)).map(l => l.from)
	);
	const terminalSet = new Map<string, IIoContractNode>();
	for (const n of activeNodes) {
		if (isPureEndCircle(n)) {
			// Trace executable predecessors of End circle as terminal execution nodes
			for (const l of links) {
				if (l.to === n.id && executableNodeIds.has(l.from)) {
					const pred = nodeById.get(l.from);
					if (pred && !isPureStartCircle(pred) && !isPureEndCircle(pred)) {
						terminalSet.set(pred.id, pred);
					}
				}
			}
		} else if (!activeOutgoingSourceIds.has(n.id) && n.type !== 'diamond' && !isPureStartCircle(n)) {
			terminalSet.set(n.id, n);
		}
	}
	const pureEndNodes = activeNodes.filter(isPureEndCircle);
	const terminalNodes = Array.from(terminalSet.values());
	const nodesWithOutputComp = activeNodes.filter(n => !isPureEndCircle(n) && (n.pipeline || []).some(s => {
		const t = s?.component?.type;
		return t === 'output';
	}));

	if (terminalNodes.length === 1) {
		outputNode = terminalNodes[0];
	} else if (terminalNodes.length > 1) {
		const terminalsWithOutput = terminalNodes.filter(n => (n.pipeline || []).some(s => {
			const t = s?.component?.type;
			return t === 'output';
		}));
		if (terminalsWithOutput.length === 1) {
			outputNode = terminalsWithOutput[0];
		} else if (nodesWithOutputComp.length === 1) {
			outputNode = nodesWithOutputComp[0];
		} else if (nodesWithOutputComp.length === 0) {
			// Void workflow/sub-workflow (no Output components): multiple branches converging on End is completely valid
			outputNode = pureEndNodes.length === 1 ? pureEndNodes[0] : undefined;
		} else {
			const names = (terminalsWithOutput.length > 1 ? terminalsWithOutput : nodesWithOutputComp)
				.map(n => `'${n.label || n.id}'`)
				.join(', ');
			outputError = `Ambiguous Workflow Output node: found ${nodesWithOutputComp.length} output nodes (${names}). Ensure there is a single unique final Output node.`;
			errors.push(outputError);
		}
	} else {
		if (nodesWithOutputComp.length === 1) {
			outputNode = nodesWithOutputComp[0];
		} else if (nodesWithOutputComp.length > 1) {
			const names = nodesWithOutputComp.map(n => `'${n.label || n.id}'`).join(', ');
			outputError = `Ambiguous Workflow Output node: found ${nodesWithOutputComp.length} nodes with Output components (${names}).`;
			errors.push(outputError);
		} else if (pureEndNodes.length === 1) {
			outputNode = pureEndNodes[0];
		}
	}

	// Accumulate ALL enabled output specs from ALL Output ('output') components inside the unique Output Node in order
	if (outputNode) {
		for (const step of (outputNode.pipeline || [])) {
			const comp = step?.component;
			if (comp && (comp.type === 'output') && Array.isArray(comp.outputSpecs)) {
				for (const spec of comp.outputSpecs) {
					if (!spec || spec.enabled === false) {
						continue;
					}
					const label = (spec.label || spec.varName || spec.fieldKey || '').trim();
					if (!label) {
						continue;
					}
					const varName = (spec.varName || '').trim() || generateSmartPythonVarName(label);
					outputs.push({
						label,
						fieldKey: spec.fieldKey || label,
						varName,
						defaultFormat: spec.defaultFormat || (spec.isCustom ? 'json' : 'table'),
						sourceExpression: spec.sourceExpression || undefined,
						isCustom: Boolean(spec.isCustom),
						componentId: comp.id || step.id,
						componentLabel: comp.label || 'Output'
					});
				}
			}
		}
	}

	return {
		isValid: errors.length === 0,
		inputNodeId: inputNode?.id,
		inputNodeLabel: inputNode?.label || inputNode?.id,
		inputError,
		inputs,
		outputNodeId: outputNode?.id,
		outputNodeLabel: outputNode?.label || outputNode?.id,
		outputError,
		outputs,
		errors
	};
}
