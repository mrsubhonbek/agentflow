import { createHash } from 'node:crypto';
import { containsCredential, type Approval, type ModelPlan, type RunContext, type StepResult, type Value, type WorkflowGraph } from '@agentflow/shared';
import { render } from './condition';
import { actionTools, blockCall, checkedTool, toolParameters } from './mcp';

type Waiting = Extract<StepResult, { status: 'waiting' }>;
const hidden = '[redacted]';
const privateField = /(?:password|passwd|secret|token|apikey|authorization|cookie|privatekey|credential)/i;

export function safeText(value: string) {
  return containsCredential(value) || /(?:secret|token|passw(?:or)?d|(?:api|private)[ _-]?key|cookie|authorization|credentials?)["']?\s*[:=]/i.test(value)
    ? hidden : value;
}

function sensitive(field: string) {
  return privateField.test(field.replace(/[^a-z]/gi, ''));
}

// A Demo task can interpolate a private input into a plain string, losing its
// original field name. Track those values for previews, never for authorization.
export function approvalMask(graph: WorkflowGraph) {
  const secrets = new Set<string>();
  function collect(value: Value, privateValue: boolean) {
    if (value && typeof value === 'object') {
      for (const [field, item] of Object.entries(value)) collect(item, privateValue || sensitive(field));
    } else if (privateValue && value !== null && value !== '') {
      secrets.add(String(value));
      secrets.add(JSON.stringify(String(value)).slice(1, -1));
    }
  }
  for (const node of graph.nodes) {
    if (node.type !== 'trigger' && node.type !== 'context') continue;
    const config = node.data.config;
    const text = config.input ?? config.text;
    const privateValue = node.type === 'context' && sensitive(node.id);
    try {
      collect(JSON.parse(text), privateValue);
    } catch {
      collect(text, privateValue);
    }
  }
  return (text: string) => {
    for (const secret of secrets) if (text.includes(secret)) return hidden;
    return safeText(text);
  };
}

function redact(value: Value, mask: (text: string) => string): Value {
  if (typeof value === 'string') return mask(value);
  if (Array.isArray(value)) return value.map(item => redact(item, mask));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([field, item]) => [
    field, sensitive(field) ? hidden : redact(item, mask),
  ]));
}

// The same descriptor is used for preview, the server's one-shot decision and
// the worker's final check. The identity covers unredacted data, not UI labels.
export function approvalFor(executionId: string, graph: WorkflowGraph, wait: Waiting, models?: ModelPlan): Approval {
  const gate = graph.nodes.find(n => n.id === wait.nodeId && (wait.call || n.type === 'approval'));
  if (!gate) throw new Error('Missing approval gate.');
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const edges = wait.call ? [{ target: gate.id, targetHandle: 'in' }] : graph.edges.filter(edge => edge.source === gate.id);
  const targets = edges.map(edge => {
    const node = byId.get(edge.target)!;
    const tools = actionTools(models, node.id);
    if (wait.call || (node.type === 'mcp' && tools.length)) {
      const call = wait.call ?? blockCall({ node, input: wait.input, context: wait.context });
      const parameters = toolParameters(checkedTool(tools, call), call);
      return { id: node.id, type: node.type, port: edge.targetHandle, parameters: () => parameters };
    }
    const binding = models && Object.hasOwn(models.bindings, node.id) ? models.bindings[node.id] : undefined;
    const config = binding ? {
      ...node.data.config, mode: models?.live ? 'Live' : 'Demo', provider: binding.provider,
      kind: binding.kind, model: binding.model, system: binding.system ?? '', destination: binding.endpoint ?? 'Offline',
    } : node.data.config;
    const parameters = (input: Value, context: RunContext) => Object.fromEntries(
      Object.entries(config).map(([name, value]) => [
        name, ['instructions', 'prompt', 'tool', 'template', 'request'].includes(name)
          ? render(value, input, context) : value,
      ]),
    );
    return { id: node.id, type: node.type, port: edge.targetHandle, parameters };
  }).sort((a, b) => `${a.id}:${a.port}`.localeCompare(`${b.id}:${b.port}`));
  const identity = JSON.stringify({
    executionId, nodeId: gate.id, request: wait.call ? wait.request : gate.data.config.request, input: wait.input, context: wait.context,
    models,
    targets: targets.map(({ id, type, port, parameters }) => ({
      id, type, port, parameters: parameters(wait.input, wait.context),
    })),
  }, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  const key = createHash('sha256').update(identity).digest('hex');
  const mask = approvalMask(graph);
  const input = redact(wait.input, mask);
  const context = redact(wait.context, mask) as RunContext;
  const actions = targets.map(({ id, type, port, parameters }) => ({
    id, type, port, label: mask(byId.get(id)!.data.label),
    parameters: Object.fromEntries(Object.entries(parameters(input, context)).map(([name, text]) => [name, mask(text)])),
  }));
  return {
    key, executionId, nodeId: gate.id, label: mask(gate.data.label),
    request: wait.call ? wait.request : mask(render(gate.data.config.request, input, context)), actions, input, context,
  };
}
