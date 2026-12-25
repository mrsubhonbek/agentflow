import { blocks } from '@agentflow/shared';
import { approvalFor } from './approval';
import { render } from './condition';
import type { RunContext, RunOptions, RunResult, StepResult, Task, Value } from './types';
import { prepareWorkflow, WorkflowValidationError, type Step } from './validation';

function sample(text: string): Value {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function demoTask({ node, input, context }: Task, system?: string) {
  const { config } = node.data;
  const prompt = config.instructions ?? config.prompt ?? config.tool;
  return {
    simulated: true,
    text: `[Demo: simulated ${blocks[node.type].title}] ${system ? `${system}\n` : ''}${render(prompt, input, context)}`,
  };
}

type ActiveInput = { port: string; value: Value; context: RunContext };

function combine(active: ActiveInput[], strategy: string) {
  // Both strategies wait for terminal prerequisites. Skips are not data.
  // Keep the two namespaces distinct even if branches write the same context key.
  const entries = strategy === 'any' ? active.slice(0, 1) : active;
  return {
    input: Object.fromEntries(entries.map(item => [item.port, item.value])),
    context: Object.fromEntries(entries.map(item => [item.port, item.context])),
  };
}

async function runStep(step: Step, parents: StepResult[], initial: RunContext, options: RunOptions): Promise<StepResult> {
  const { node, incoming } = step;
  const { id: nodeId, type } = node;
  const active: ActiveInput[] = [];
  for (const [index, result] of parents.entries()) {
    const edge = incoming[index];
    if (result.status === 'skipped') continue;
    if (result.status !== 'completed') return { nodeId, status: 'blocked' };
    if (result.branch && result.branch !== edge.sourceHandle) continue;
    // Each edge transfers a snapshot, including when both branches are built-in
    // blocks rather than tasks. A join never aliases a predecessor's result.
    active.push(structuredClone({ port: edge.targetHandle, value: result.output, context: result.context }));
  }
  if (type !== 'trigger' && !active.length) return { nodeId, status: 'skipped' };

  // A persistence error must interrupt delivery, not turn into a failed Demo task.
  await options.onStart?.(nodeId);
  try {
    if (options.models?.live && (type === 'agent' || type === 'llm') && !options.executeTask) {
      throw new Error('Missing live executor.');
    }
    return await perform(step, active, initial, options.executeTask ?? demoTask);
  } catch {
    const model = options.models?.live && (type === 'agent' || type === 'llm');
    return { nodeId, status: 'failed', message: model
      ? 'Model request failed or was interrupted. Check the provider before retrying.'
      : 'Block execution failed.' };
  }
}

async function perform({ node, condition }: Step, active: ActiveInput[], initial: RunContext,
  executeTask: NonNullable<RunOptions['executeTask']>): Promise<StepResult> {
  const { id: nodeId, type, data: { config } } = node;
  if (type === 'trigger') {
    return { nodeId, status: 'completed', output: sample(config.input), context: initial };
  }
  const { input, context } = type === 'merge'
    ? combine(active, config.strategy)
    : { input: active[0].value, context: active[0].context };
  switch (type) {
    case 'approval':
      return { nodeId, status: 'waiting', request: render(config.request, input, context), input, context };
    case 'condition':
      return { nodeId, status: 'completed', output: input, context, branch: condition!(input, context) ? 'true' : 'false' };
    case 'parallel':
    case 'merge':
      return { nodeId, status: 'completed', output: input, context };
    case 'context':
      return { nodeId, status: 'completed', output: input, context: { ...context, [nodeId]: sample(config.text) } };
    case 'output':
      return { nodeId, status: 'completed', output: render(config.template, input, context), context };
    case 'agent':
    case 'llm':
    case 'mcp': {
      // Do not hand the plan to a task, or publish references a task may retain.
      const task = { node: structuredClone(node), input, context };
      const output = await executeTask(task);
      return structuredClone({ nodeId, status: 'completed', output, context: task.context });
    }
  }
}

export async function executeWorkflow(value: unknown, options: RunOptions = {}): Promise<RunResult> {
  const { order, issues } = prepareWorkflow(value);
  if (issues.length) throw new WorkflowValidationError(issues);

  const initial = structuredClone(options.context ?? {});
  const hooks = { ...options, checkpoints: new Map(options.checkpoints) };
  const approvals = options.approvals && {
    executionId: options.approvals.executionId, decisions: new Map(options.approvals.decisions),
    graph: { nodes: order.map(step => step.node), edges: order.flatMap(step => step.outgoing) },
  };
  const tasks = new Map<string, Promise<StepResult>>();
  for (const step of order) {
    // Await only direct predecessors, not an entire topological level.
    const parents = step.incoming.map(edge => tasks.get(edge.source)!);
    const result = Promise.all(parents).then(async results => {
      const saved = hooks.checkpoints.get(step.node.id);
      // Recheck the gate against the actual parent data, even if it completed
      // just before a crash. A cached output is not itself a permission.
      const recheck = step.node.type === 'approval' && (saved?.status === 'waiting' || saved?.status === 'completed');
      if (saved && saved.status !== 'blocked' && !recheck) return saved;
      let finished = await runStep(step, results, initial, recheck ? { ...hooks, onStart: undefined } : hooks);
      if (finished.status === 'waiting' && approvals) {
        const { executionId, graph, decisions } = approvals;
        const decision = decisions.get(approvalFor(executionId, graph, finished, hooks.models).key);
        const { nodeId, input, context } = finished;
        if (decision === 'approved') finished = { nodeId, status: 'completed', output: input, context };
        if (decision === 'rejected') finished = { nodeId, status: 'failed', message: 'Rejected by reviewer.' };
      }
      if (saved?.status === finished.status) return finished;
      if (hooks.onResult) await hooks.onResult(structuredClone(finished));
      return finished;
    });
    tasks.set(step.node.id, result);
  }
  const steps = await Promise.all(tasks.values());
  const failed = steps.some(step => step.status === 'failed');
  const waiting = steps.some(step => step.status === 'waiting');
  return { status: waiting ? 'waiting' : failed ? 'failed' : 'completed', steps };
}
