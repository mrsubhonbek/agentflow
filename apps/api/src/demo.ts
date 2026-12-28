import { demoCatalog, type BlockType, type GraphNode, type WorkflowGraph } from '@agentflow/shared';

export function block(id: string, type: BlockType, label: string, x: number, y: number, config: Record<string, string>): GraphNode {
  return { id, type, position: { x, y }, data: { label, config } };
}

export function link(source: string, target: string, sourceHandle = 'out', targetHandle = 'in') {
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

export function agent(id: string, task: string, x: number, y: number, instructions: string) {
  const profile = demoCatalog.agents.find(a => a.id === `demo:agent:${id}`)!;
  return block(id, 'agent', `${profile.name} · ${task}`, x, y, { agentId: profile.id, instructions });
}

export function tool(id: string, x: number, y: number, args: Record<string, string | number>) {
  const entry = demoCatalog.tools.find(t => t.id === `demo:tool:${id}`)!;
  return block(id, 'mcp', entry.name, x, y, { tool: entry.id, arguments: JSON.stringify(args, null, 2) });
}

const market: WorkflowGraph = {
  nodes: [
    block('start', 'trigger', 'Market question', 0, 180, {
      input: '{"topic":"Offline maps","statusUrl":"https://maps.example.test/status"}',
    }),
    tool('web-search', 275, 0, { query: '{{input.topic}} demand' }),
    agent('nova', 'Study demand', 550, 0, 'What evidence supports a pilot?'),
    tool('notion-search', 275, 180, { query: '{{input.topic}}' }),
    agent('atlas', 'Plan a pilot', 550, 180, 'Use the internal roadmap to define a pilot.'),
    tool('http-request', 275, 360, { method: 'GET', url: '{{input.statusUrl}}' }),
    agent('pulse', 'Check readiness', 550, 360, 'Check service health before onboarding pilot users.'),
    block('research', 'merge', 'Demand and strategy', 825, 90, { strategy: 'all' }),
    block('assessment', 'merge', 'Include service health', 1100, 200, { strategy: 'all' }),
    block('result', 'output', 'Pilot recommendation', 1375, 200, {
      template: 'Demand\n{{input.a.a.text}}\n\nPilot\n{{input.a.b.text}}\n\nReadiness\n{{input.b.text}}',
    }),
  ],
  edges: [
    link('start', 'web-search'), link('web-search', 'nova'), link('nova', 'research', 'out', 'a'),
    link('start', 'notion-search'), link('notion-search', 'atlas'), link('atlas', 'research', 'out', 'b'),
    link('start', 'http-request'), link('http-request', 'pulse'),
    link('research', 'assessment', 'out', 'a'), link('pulse', 'assessment', 'out', 'b'),
    link('assessment', 'result'),
  ],
};

const support: WorkflowGraph = {
  nodes: [
    block('start', 'trigger', 'Customer report', 0, 180, { input: 'CSV export stalls at 90%' }),
    tool('github-issues', 275, 0, { repository: 'sample/reports', title: '{{input}}' }),
    agent('forge', 'Plan a fix', 550, 0, 'Isolate the export handler and plan a fix.'),
    tool('jira-tasks', 275, 180, { project: 'QA', summary: 'Reproduce: {{input}}' }),
    agent('sentinel', 'Test the fix', 550, 180, 'Verify the export on small and large reports'),
    agent('echo', 'Draft reply', 275, 360, 'recovering the export'),
    block('internal', 'merge', 'Engineering and QA', 825, 90, { strategy: 'all' }),
    block('case', 'merge', 'Case and reply', 1100, 200, { strategy: 'all' }),
    block('review', 'approval', 'Review reply', 1375, 200, {
      request: 'Send the customer reply without the internal engineering and QA notes?',
    }),
    tool('send-email', 1650, 200, { to: 'sam@example.test', subject: 'Your export request', body: '{{input.b.text}}' }),
    block('result', 'output', 'Email preview', 1925, 200, { template: '{{input.text}}' }),
  ],
  edges: [
    link('start', 'github-issues'), link('github-issues', 'forge'), link('forge', 'internal', 'out', 'a'),
    link('start', 'jira-tasks'), link('jira-tasks', 'sentinel'), link('sentinel', 'internal', 'out', 'b'),
    link('start', 'echo'), link('internal', 'case', 'out', 'a'), link('echo', 'case', 'out', 'b'),
    link('case', 'review'), link('review', 'send-email'), link('send-email', 'result'),
  ],
};

const documents: WorkflowGraph = {
  nodes: [
    block('start', 'trigger', 'Review packet', 0, 90, {
      input: '{"checklist":"release-checklist.md","report":"quarterly-report.pdf"}',
    }),
    tool('file-reader', 275, 0, { path: '{{input.checklist}}' }),
    agent('sage', 'Review checklist', 550, 0, 'Identify sign-off requirements before publishing.'),
    tool('pdf-extractor', 275, 180, { file: '{{input.report}}' }),
    agent('iris', 'Extract figures', 550, 180, 'Extract the reported change and comparison period.'),
    block('packet', 'merge', 'Combine findings', 825, 90, { strategy: 'all' }),
    block('result', 'output', 'Publication review', 1100, 90, {
      template: 'Sign-off checklist\n{{input.a.text}}\n\nFigures to verify\n{{input.b.text}}',
    }),
  ],
  edges: [
    link('start', 'file-reader'), link('file-reader', 'sage'), link('sage', 'packet', 'out', 'a'),
    link('start', 'pdf-extractor'), link('pdf-extractor', 'iris'), link('iris', 'packet', 'out', 'b'),
    link('packet', 'result'),
  ],
};

const revenue: WorkflowGraph = {
  nodes: [
    block('start', 'trigger', 'West and East sales (USD)', 0, 270, { input: '[450,625]' }),
    agent('orion', 'Compare regions', 275, 0, 'Compare West and East sales in USD'),
    agent('ledger', 'Audit sales', 275, 180, 'Review regional sales for the quarter'),
    block('analysis', 'merge', 'Regional analysis', 825, 90, { strategy: 'all' }),
    tool('calculator', 275, 360, { left: '{{input.0}}', operator: '+', right: '{{input.1}}' }),
    tool('postgresql-query', 275, 540, { query: 'SELECT region, count(*) AS orders FROM orders GROUP BY region' }),
    block('orders', 'llm', 'Summarize orders', 550, 540, {
      providerId: 'demo:provider:gemini', prompt: 'Compare order volume by region with the sales report.',
    }),
    block('figures', 'merge', 'Sales and orders', 825, 450, { strategy: 'all' }),
    block('report', 'merge', 'Assemble report', 1100, 270, { strategy: 'all' }),
    block('result', 'output', 'Revenue report', 1375, 270, {
      template: 'Total sales: USD {{input.b.a.result}}\n{{input.b.b.text}}\n\n{{input.a.a.text}}\n{{input.a.b.text}}',
    }),
  ],
  edges: [
    link('start', 'orion'), link('orion', 'analysis', 'out', 'a'),
    link('start', 'ledger'), link('ledger', 'analysis', 'out', 'b'),
    link('start', 'calculator'), link('calculator', 'figures', 'out', 'a'),
    link('start', 'postgresql-query'), link('postgresql-query', 'orders'), link('orders', 'figures', 'out', 'b'),
    link('analysis', 'report', 'out', 'a'), link('figures', 'report', 'out', 'b'), link('report', 'result'),
  ],
};

const planning: WorkflowGraph = {
  nodes: [
    block('start', 'trigger', 'Planning date', 0, 90, { input: '2026-04-13' }),
    tool('calendar-events', 275, 90, { date: '{{input}}' }),
    agent('nexus', 'Plan handoffs', 550, 0, 'Coordinate the team sync and project review'),
    agent('luna', 'Write update', 550, 180, 'Today’s team agenda'),
    block('agenda', 'merge', 'Agenda and owners', 825, 90, { strategy: 'all' }),
    block('review', 'approval', 'Review team post', 1100, 90, { request: 'Share the agenda and handoffs in #planning?' }),
    tool('slack-message', 1375, 90, { channel: '#planning', message: '{{input.b.text}}\n\n{{input.a.text}}' }),
    block('result', 'output', 'Slack preview', 1650, 90, { template: '{{input.text}}' }),
  ],
  edges: [
    link('start', 'calendar-events'), link('calendar-events', 'nexus'), link('calendar-events', 'luna'),
    link('nexus', 'agenda', 'out', 'a'), link('luna', 'agenda', 'out', 'b'),
    link('agenda', 'review'), link('review', 'slack-message'), link('slack-message', 'result'),
  ],
};

// Canonical inputs, independent of the editable copies in the workspace.
export const demoWorkflows = [
  {
    id: '8cbe880a-5ec0-4b6f-92e7-d5333812ed37', name: 'Release brief · Demo', graph: demoGraph,
    description: 'Draft a release update in parallel, review it and simulate a post. No keys required.',
  },
  {
    id: 'e85bfdfb-ebfe-4db5-8990-0ec421a59715', name: 'Market research · Demo', graph: market,
    description: 'Assess demand, internal plans and service health before a pilot.',
  },
  {
    id: '36a4dd6d-7df2-4366-91e4-6ec220b7803c', name: 'Support triage · Demo', graph: support,
    description: 'Prepare engineering and QA tasks, then approve a simulated customer email.',
  },
  {
    id: 'adcc7969-3a22-41de-99e6-17ca0072f77e', name: 'Document review · Demo', graph: documents,
    description: 'Review a release checklist alongside figures extracted from a quarterly PDF.',
  },
  {
    id: '3d1c6a7d-7c78-4bed-b2ee-806f2adf1ee5', name: 'Revenue report · Demo', graph: revenue,
    description: 'Total regional sales and compare the results with sample order volumes.',
  },
  {
    id: '52ef0dd1-7f22-4dff-b8a8-8b87f67f46e7', name: 'Team planning · Demo', graph: planning,
    description: 'Turn calendar events into a daily plan and review a simulated Slack post.',
  },
] as const;
