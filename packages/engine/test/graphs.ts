import type { BlockType, GraphEdge, GraphNode, WorkflowGraph } from '@agentflow/shared';

const settings: Record<BlockType, Record<string, string>> = {
  trigger: { input: '{"review":true,"score":7}' },
  agent: { instructions: 'Research' },
  llm: { prompt: 'Summarize' },
  mcp: { tool: 'notes' },
  condition: { expression: 'review == true' },
  parallel: { branchA: '', branchB: '' },
  merge: { strategy: 'all' },
  context: { text: 'briefing' },
  approval: { request: 'Check {{input.score}}' },
  output: { template: '{{input}}' },
};

export function node(id: string, type: BlockType, config = settings[type]): GraphNode {
  return { id, type, data: { label: id, config: { ...config } }, position: { x: 0, y: 0 } };
}

export function edge(source: string, target: string, sourceHandle = 'out', targetHandle = 'in'): GraphEdge {
  return { id: `${source}-${sourceHandle}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle };
}

export function chain(...tasks: GraphNode[]): WorkflowGraph {
  const nodes = [node('start', 'trigger'), ...tasks, node('end', 'output')];
  return { nodes, edges: nodes.slice(1).map((next, i) => edge(nodes[i].id, next.id)) };
}

export function fork(type: 'parallel' | 'condition', strategy = 'all'): WorkflowGraph {
  return {
    nodes: [
      node('end', 'output'), node('join', 'merge', { strategy }), node('split', type),
      node('left', 'agent'), node('right', 'llm'), node('start', 'trigger'),
    ],
    edges: [
      edge('right', 'join', 'out', 'b'), edge('left', 'join', 'out', 'a'),
      edge('join', 'end'), edge('start', 'split'),
      edge('split', 'left', type === 'parallel' ? 'a' : 'true'),
      edge('split', 'right', type === 'parallel' ? 'b' : 'false'),
    ],
  };
}
