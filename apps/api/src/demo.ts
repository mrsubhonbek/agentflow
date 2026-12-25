import type { BlockType, GraphNode, WorkflowGraph } from '@agentflow/shared';

function block(id: string, type: BlockType, label: string, x: number, y: number, config: Record<string, string>): GraphNode {
  return { id, type, position: { x, y }, data: { label, config } };
}

function link(source: string, target: string, sourceHandle = 'out', targetHandle = 'in') {
  return { id: `${source}-${target}`, source, target, sourceHandle, targetHandle };
}

// No provider, agent or tool bindings. A live-enabled workspace cannot turn
// the example into a real integration just by opening or running it.
export const demoGraph: WorkflowGraph = {
  nodes: [
    block('start', 'trigger', 'New release', 0, 100, { input: '{"product":"Atlas","version":"2.4"}' }),
    block('release', 'context', 'Release plan', 275, 100, {
      text: '{"publish":true,"channel":"#releases","feature":"Offline search"}',
    }),
    block('split', 'parallel', 'Split work', 550, 100, { branchA: 'Brief', branchB: 'Checklist' }),
    block('brief', 'agent', 'Write brief', 825, 0, {
      instructions: '{{input.product}} {{input.version}} introduces {{context.release.feature}}. Find saved notes even without a connection.',
    }),
    block('check', 'llm', 'Check rollout', 825, 160, {
      prompt: 'Rollout checklist for {{input.product}}: verify search in airplane mode, then reconnect and sync.',
    }),
    block('join', 'merge', 'Combine drafts', 1100, 190, { strategy: 'all' }),
    block('route', 'condition', 'Publish?', 125, 500, { expression: 'context.a.release.publish == true' }),
    block('review', 'approval', 'Review post', 450, 450, {
      request: 'Share the release brief and checklist in {{context.a.release.channel}}?',
    }),
    block('post', 'mcp', 'Post update', 775, 450, {
      tool: 'post_message to {{context.a.release.channel}}: {{input.a.text}} | {{input.b.text}}',
    }),
    block('sent', 'output', 'Post preview', 1100, 450, { template: '{{input.text}}' }),
    block('draft', 'output', 'Draft only', 450, 620, {
      template: 'Draft only — nothing posted. {{input.a.text}} | {{input.b.text}}',
    }),
  ],
  edges: [
    link('start', 'release'), link('release', 'split'),
    link('split', 'brief', 'a'), link('split', 'check', 'b'),
    link('brief', 'join', 'out', 'a'), link('check', 'join', 'out', 'b'),
    link('join', 'route'), link('route', 'review', 'true'), link('route', 'draft', 'false'),
    link('review', 'post'), link('post', 'sent'),
  ],
};
