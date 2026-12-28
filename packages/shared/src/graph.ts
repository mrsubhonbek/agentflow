import { demoCatalog } from './demo';

// Port IDs are persisted, independently of the editable labels shown on the canvas.
export const blocks = {
  trigger: { title: 'Trigger', inputs: [], outputs: ['out'], fields: { input: 'Sample input' } },
  agent: { title: 'AI Agent', inputs: ['in'], outputs: ['out'], fields: { instructions: 'Instructions' } },
  llm: { title: 'LLM', inputs: ['in'], outputs: ['out'], fields: { prompt: 'Prompt' } },
  mcp: { title: 'MCP Tool', inputs: ['in'], outputs: ['out'], fields: { tool: 'Tool name' } },
  condition: { title: 'Condition', inputs: ['in'], outputs: ['true', 'false'], fields: { expression: 'Condition expression' } },
  parallel: { title: 'Parallel', inputs: ['in'], outputs: ['a', 'b'], fields: { branchA: 'Branch A label', branchB: 'Branch B label' } },
  merge: { title: 'Merge', inputs: ['a', 'b'], outputs: ['out'], fields: { strategy: 'Merge strategy' } },
  context: { title: 'Context', inputs: ['in'], outputs: ['out'], fields: { text: 'Context content' } },
  approval: { title: 'Human Approval', inputs: ['in'], outputs: ['out'], fields: { request: 'Approval request' } },
  output: { title: 'Output', inputs: ['in'], outputs: [], fields: { template: 'Output template' } },
};

export type BlockType = keyof typeof blocks;
export type BlockData = { label: string; config: Record<string, string> };
export type GraphNode = {
  id: string;
  type: BlockType;
  position: { x: number; y: number };
  data: BlockData;
};
export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
};
export type WorkflowGraph = { nodes: GraphNode[]; edges: GraphEdge[] };

export const blockLabelLimit = 64;
export const configLimit = 2000;

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// Only known, non-credential fields are accepted. Reject recognizable pasted credentials too.
const credential = /(?:\b(?:api[_ -]?key|password|secret|(?:access[_ -]?)?token|authorization)\s*["']?\s*[:=]\s*\S|bearer\s+\S+|-----BEGIN [\w ]*PRIVATE KEY|(?:sk-|ghp_|github_pat_)[\w-]{12,}|:\/\/[^/\s:]+:[^/\s]+@)/i;
export function containsCredential(value: string) {
  return credential.test(value);
}
function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit &&
    !/[\0\uD800-\uDFFF]/u.test(value) && !credential.test(value);
}

function identifier(value: unknown): value is string {
  return text(value, 80) && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value);
}

function coordinate(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
}

type GraphError = { error: string; nodeId?: string; edgeId?: string };

export function parseGraph(value: unknown): WorkflowGraph | GraphError {
  if (!exact(value, ['nodes', 'edges']) || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    return { error: 'Expected a graph with blocks and connections.' };
  }
  const nodes = new Map<string, BlockType>();
  for (const node of value.nodes) {
    if (!exact(node, ['id', 'type', 'position', 'data']) || !identifier(node.id) || nodes.has(node.id) ||
        typeof node.type !== 'string' || !Object.hasOwn(blocks, node.type) ||
        !exact(node.position, ['x', 'y']) || !coordinate(node.position.x) || !coordinate(node.position.y)) {
      return { error: 'Check the block types, IDs and positions.', nodeId: identifier(node?.id) ? node.id : undefined };
    }
    const type = node.type as BlockType;
    const data = node.data;
    const fields = Object.keys(blocks[type].fields);
    const binding = type === 'agent' ? 'agentId' : type === 'llm' ? 'providerId' : undefined;
    const config = (data as BlockData | null)?.config;
    if (type === 'mcp' && config && Object.hasOwn(config, 'arguments')) fields.push('arguments');
    if (binding && config && Object.hasOwn(config, binding)) {
      const id = config[binding];
      const builtins = binding === 'agentId' ? demoCatalog.agents : demoCatalog.providers;
      if (typeof id !== 'string' || (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
          !builtins.some(item => item.id === id))) {
        return { error: 'Invalid model configuration reference.', nodeId: node.id };
      }
      fields.push(binding);
    }
    if (!exact(data, ['label', 'config']) || !text(data.label, blockLabelLimit) || !data.label.trim() ||
        !exact(data.config, fields) ||
        !Object.values(data.config).every(field => text(field, configLimit)) ||
        (type === 'merge' && !['all', 'any'].includes(String(data.config.strategy)))) {
      return { error: 'Check block names and settings. Do not include credentials.', nodeId: node.id };
    }
    nodes.set(node.id, type);
  }

  const ids = new Set<string>();
  const connections = new Set<string>();
  for (const edge of value.edges) {
    if (!exact(edge, ['id', 'source', 'target', 'sourceHandle', 'targetHandle']) ||
        !identifier(edge.id) || ids.has(edge.id) || !identifier(edge.source) || !identifier(edge.target) ||
        typeof edge.sourceHandle !== 'string' || typeof edge.targetHandle !== 'string') {
      return {
        error: 'Invalid connection fields or duplicate ID.',
        edgeId: identifier(edge?.id) ? edge.id : undefined,
        nodeId: identifier(edge?.source) && typeof edge.sourceHandle !== 'string'
          ? edge.source : identifier(edge?.target) ? edge.target : undefined,
      };
    }
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    const key = `${edge.source}:${edge.sourceHandle}:${edge.target}:${edge.targetHandle}`;
    if (!source || !target) {
      return { error: 'Connection references a missing block.', edgeId: edge.id, nodeId: source ? edge.source : edge.target };
    }
    if (!(blocks[source].outputs as string[]).includes(edge.sourceHandle)) {
      return { error: 'Invalid output port.', edgeId: edge.id, nodeId: edge.source };
    }
    if (!(blocks[target].inputs as string[]).includes(edge.targetHandle)) {
      return { error: 'Invalid input port.', edgeId: edge.id, nodeId: edge.target };
    }
    if (edge.source === edge.target || connections.has(key)) {
      return { error: 'Duplicate connection or self-reference.', edgeId: edge.id, nodeId: edge.target };
    }
    ids.add(edge.id);
    connections.add(key);
  }
  return value as WorkflowGraph;
}
