import { blocks, parseGraph, type GraphEdge, type GraphNode } from '@agentflow/shared';
import { parseCondition } from './condition';
import type { ValidationIssue } from './types';

export class WorkflowValidationError extends Error {
  constructor(readonly issues: ValidationIssue[]) {
    super(issues.map(issue => issue.message).join(' '));
    this.name = 'WorkflowValidationError';
  }
}

export type Step = {
  node: GraphNode;
  incoming: GraphEdge[];
  outgoing: GraphEdge[];
  condition?: ReturnType<typeof parseCondition>;
};

function checkBlock(step: Step, issues: ValidationIssue[]) {
  const { node, incoming, outgoing } = step;
  const { type, id: nodeId, data: { config } } = node;
  const spec = blocks[type];
  // Parallel's display labels are optional: its stable port names are a and b.
  if (type !== 'parallel') {
    for (const [key, title] of Object.entries(spec.fields)) {
      if (!config[key].trim()) issues.push({ code: 'setting', nodeId, message: `${title} is required.` });
    }
  }
  if (type === 'condition' && config.expression.trim()) {
    step.condition = parseCondition(config.expression);
    if (!step.condition) issues.push({ code: 'condition', nodeId, message: 'Invalid condition expression.' });
  }
  for (const port of spec.inputs) {
    const sources = incoming.filter(edge => edge.targetHandle === port);
    if (sources.length !== 1) {
      issues.push({
        code: 'port', nodeId, edgeId: sources[1]?.id,
        message: `Input "${port}" needs exactly one source. Use Merge to combine branches.`,
      });
    }
  }
  for (const port of spec.outputs) {
    if (!outgoing.some(edge => edge.sourceHandle === port)) {
      issues.push({ code: 'port', nodeId, message: `Output "${port}" is not connected.` });
    }
  }
}

// Kahn's algorithm builds a plan without recursion. A residual node may just be
// downstream from a cycle, so trace its unresolved parents to an actual repeat.
function orderSteps(steps: Map<string, Step>, issues: ValidationIssue[]) {
  const pending = new Map<string, number>();
  const order: Step[] = [];
  for (const step of steps.values()) {
    pending.set(step.node.id, step.incoming.length);
    if (!step.incoming.length) order.push(step);
  }
  for (const step of order) {
    for (const { target } of step.outgoing) {
      const count = pending.get(target)! - 1;
      pending.set(target, count);
      if (!count) order.push(steps.get(target)!);
    }
  }
  if (order.length !== steps.size) {
    let nodeId = [...steps.keys()].find(id => pending.get(id))!;
    const seen = new Set<string>();
    while (!seen.has(nodeId)) {
      seen.add(nodeId);
      nodeId = steps.get(nodeId)!.incoming.find(edge => pending.get(edge.source))!.source;
    }
    issues.push({ code: 'cycle', nodeId, message: 'This block belongs to a cycle.' });
  }
  return order;
}

function reachable(steps: Map<string, Step>, start: Step[], reverse: boolean) {
  const visited = new Set(start.map(step => step.node.id));
  for (const id of visited) {
    const step = steps.get(id)!;
    if (reverse) {
      for (const edge of step.incoming) visited.add(edge.source);
    } else {
      for (const edge of step.outgoing) visited.add(edge.target);
    }
  }
  return visited;
}

export function prepareWorkflow(value: unknown): { issues: ValidationIssue[]; order: Step[] } {
  const parsed = parseGraph(value);
  if ('error' in parsed) {
    const { error, ...location } = parsed;
    return { issues: [{ code: 'structure', message: error, ...location }], order: [] };
  }

  const issues: ValidationIssue[] = [];
  const steps = new Map<string, Step>();
  const graph = structuredClone(parsed);
  for (const node of graph.nodes) steps.set(node.id, { node, incoming: [], outgoing: [] });
  for (const edge of graph.edges) {
    steps.get(edge.source)!.outgoing.push(edge);
    steps.get(edge.target)!.incoming.push(edge);
  }
  const all = [...steps.values()];
  const triggers = all.filter(step => step.node.type === 'trigger');
  const outputs = all.filter(step => step.node.type === 'output');
  if (triggers.length !== 1) {
    issues.push({ code: 'trigger', nodeId: triggers[1]?.node.id, message: 'Exactly one Trigger is required.' });
  }
  if (!outputs.length) issues.push({ code: 'output', message: 'At least one Output is required.' });

  const fromTrigger = reachable(steps, triggers, false);
  const toOutput = reachable(steps, outputs, true);
  for (const step of all) {
    const nodeId = step.node.id;
    checkBlock(step, issues);
    if (!fromTrigger.has(nodeId)) {
      issues.push({ code: 'unreachable', nodeId, message: 'This block cannot be reached from Trigger.' });
    } else if (!toOutput.has(nodeId)) {
      issues.push({ code: 'dead-end', nodeId, message: 'This block cannot reach an Output.' });
    }
    // Merge priority is determined by the input ports, never by insertion or completion order.
    step.incoming.sort((a, b) => a.targetHandle.localeCompare(b.targetHandle));
  }
  const order = orderSteps(steps, issues);
  return { issues, order: issues.length ? [] : order };
}

export function validateWorkflow(value: unknown): ValidationIssue[] {
  return prepareWorkflow(value).issues;
}
