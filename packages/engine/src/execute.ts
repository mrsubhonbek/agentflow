import { blocks, hasDemoBindings, isDemoId, simulateModel, type ModelBinding, type ToolCall, type WorkflowGraph } from '@agentflow/shared';
import { approvalFor, approvalMask } from './approval';
import { actionTools, blockCall, checkedTool, nodeTools, toolParameters } from './mcp';
import { simulateTool } from './demo';
import { render } from './condition';
import { ProviderConnectionError } from './providers';
import type { RunContext, RunOptions, RunResult, StepResult, Task, Value } from './types';
import { prepareWorkflow, WorkflowValidationError, type Step } from './validation';

function sample(text: string): Value {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function demoTask({ node, input, context }: Task, binding?: ModelBinding | string) {
  const { config } = node.data;
  const prompt = render(config.instructions ?? config.prompt ?? config.tool, input, context);
  if (typeof binding === 'object' && isDemoId(binding.providerId)) {
    return simulateModel(binding, prompt, input);
  }
  const system = typeof binding === 'string' ? binding : binding?.system;
  return {
    simulated: true,
    text: `[Demo: simulated ${blocks[node.type].title}] ${system ? `${system}\n` : ''}${prompt}`,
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
    return await perform(step, active, initial, options);
  } catch (error) {
    const model = options.models?.live && (type === 'agent' || type === 'llm');
    const tool = options.models?.live && (type === 'mcp' || nodeTools(options.models, nodeId).length);
    const message = tool ? 'Tool or agent failed. Check permissions, arguments and outcome before retrying.'
      : model ? 'Model request failed or was interrupted. Check the provider before retrying.' : 'Block execution failed.';
    const failure: StepResult = { nodeId, status: 'failed', message };
    if (model && error instanceof ProviderConnectionError) failure.code = 'provider_connection_failed';
    return failure;
  }
}

async function perform({ node, condition }: Step, active: ActiveInput[], initial: RunContext, options: RunOptions): Promise<StepResult> {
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
      const tools = nodeTools(options.models, nodeId);
      const saved = options.checkpoints?.get(nodeId);
      if (type === 'mcp' && (options.models?.live ? options.models.tools : actionTools(options.models, nodeId).length)) {
        return { nodeId, status: 'waiting', request: 'Run MCP tool?', input, context, call: blockCall(task) };
      }
      if (type === 'agent' && tools.length) {
        // A proposal is data, never authority. Resume from it rather than paying
        // again or asking the model to reconstruct the approved arguments.
        const call: ToolCall = saved?.status === 'waiting' ? saved.call! :
          JSON.parse(String(await options.executeTask!(task)));
        checkedTool(tools, call);
        return { nodeId, status: 'waiting', request: 'Run agent’s MCP tool?', input, context, call };
      }
      const binding = options.models && Object.hasOwn(options.models.bindings, nodeId) ? options.models.bindings[nodeId] : undefined;
      const output = options.executeTask ? await options.executeTask(task) : demoTask(task, binding);
      return structuredClone({ nodeId, status: 'completed', output, context: task.context });
    }
  }
}

type Waiting = Extract<StepResult, { status: 'waiting' }>;

async function decide(wait: Waiting, graph: WorkflowGraph, options: RunOptions): Promise<StepResult> {
  const { nodeId, input, context, call } = wait;
  const { approvals, models } = options;
  try {
    const mask = approvalMask(graph);
    const decisionFor = (gate: Waiting) => approvals?.decisions.get(
      approvalFor(approvals.executionId, graph, gate, models).key);
    // Validate the actual typed arguments before a preview can reach the journal.
    const validate = (target: string, proposal: ToolCall) => {
      const tool = checkedTool(actionTools(models, target), proposal);
      if (Object.values(toolParameters(tool, proposal)).some(value => mask(value) !== value)) throw new Error();
      return tool;
    };
    if (!call) {
      for (const edge of graph.edges.filter(e => e.source === nodeId)) {
        const node = graph.nodes.find(n => n.id === edge.target)!;
        if (node.type === 'mcp' && actionTools(models, node.id).length) {
          validate(node.id, blockCall({ node, input, context }));
        }
      }
    }
    const tool = call && validate(nodeId, call);
    // A local preview goes through the same argument and privacy checks even
    // without an upstream gate, but never reaches the external dispatcher.
    if (tool && !('endpoint' in tool)) {
      if (!call || models?.live) throw new Error('Invalid local preview.');
      return { nodeId, status: 'completed', output: simulateTool(tool, call.arguments), context };
    }
    if (tool && !models?.live) throw new Error('Live tool in Demo plan.');
    let decision = decisionFor(wait);
    if (tool && !decision && graph.nodes.find(n => n.id === nodeId)?.type === 'mcp') {
      // Only a direct gate previews this very block's resolved arguments. Its
      // key also covers the target ID, destination, policy and execution.
      const parent = graph.edges.find(e => e.target === nodeId)?.source;
      const gate = graph.nodes.find(n => n.id === parent && n.type === 'approval');
      if (gate) decision = decisionFor({ nodeId: gate.id, status: 'waiting', request: gate.data.config.request, input, context });
    }
    if (decision === 'rejected') return { nodeId, status: 'failed', message: 'Rejected by reviewer.' };
    if (!tool?.readOnly && decision !== 'approved') return wait;
    if (!tool || !call) return { nodeId, status: 'completed', output: input, context };
    const text = await options.invokeTool!(nodeId, tool, call);
    return { nodeId, status: 'completed', output: { tool: tool.name, simulated: false, text }, context };
  } catch {
    return { nodeId, status: 'failed', message: 'MCP operation failed. Check arguments and outcome before retrying.' };
  }
}

export async function executeWorkflow(value: unknown, options: RunOptions = {}): Promise<RunResult> {
  const { order, issues } = prepareWorkflow(value);
  if (issues.length) throw new WorkflowValidationError(issues);

  const initial = structuredClone(options.context ?? {});
  const approvals = options.approvals && {
    executionId: options.approvals.executionId, decisions: new Map(options.approvals.decisions),
  };
  const hooks = { ...options, approvals, checkpoints: new Map(options.checkpoints) };
  const graph = { nodes: order.map(step => step.node), edges: order.flatMap(step => step.outgoing) };
  if (options.models?.live && hasDemoBindings(graph, options.models)) {
    throw new Error('Demo bindings cannot run live.');
  }
  const tasks = new Map<string, Promise<StepResult>>();
  for (const step of order) {
    // Await only direct predecessors, not an entire topological level.
    const parents = step.incoming.map(edge => tasks.get(edge.source)!);
    const result = Promise.all(parents).then(async results => {
      const saved = hooks.checkpoints.get(step.node.id);
      // Recheck the gate against the actual parent data, even if it completed
      // just before a crash. A cached output is not itself a permission.
      const recheck = saved?.status === 'waiting' || (step.node.type === 'approval' && saved?.status === 'completed');
      if (saved && saved.status !== 'blocked' && !recheck) return saved;
      let finished = await runStep(step, results, initial, recheck ? { ...hooks, onStart: undefined } : hooks);
      if (finished.status === 'waiting') finished = await decide(finished, graph, hooks);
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
