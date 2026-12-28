import type { WorkflowTemplate } from '@agentflow/shared';
import { agent, block, link, tool } from './demo';

function chain(...ids: string[]) {
  return ids.slice(1).map((id, i) => link(ids[i], id));
}

function join(a: string, b: string) {
  return [link(a, 'join', 'out', 'a'), link(b, 'join', 'out', 'b')];
}

// These slugs identify catalog entries, never rows in the editable workspace.
export const templates: readonly WorkflowTemplate[] = [
  {
    id: 'seo-article-generator', category: 'Marketing', name: 'SEO Article Generator',
    description: 'Explore a keyword with a simulated search and draft an article for a specific audience.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Target keyword', 0, 0, { input: 'Offline trail maps' }),
        block('brief', 'context', 'Reader profile', 275, 0, { text: 'first-time hikers' }),
        tool('web-search', 550, 0, { query: '{{input}} for {{context.brief}}' }),
        agent('luna', 'Draft article', 825, 0, 'Write a practical guide for {{context.brief}}. Cover downloads and route checks.'),
        block('result', 'output', 'Article draft', 1100, 0, { template: 'How to plan a hike without cell service\n\n{{input.text}}' }),
      ],
      edges: chain('start', 'brief', 'web-search', 'luna', 'result'),
    },
  },
  {
    id: 'social-media-manager', category: 'Marketing', name: 'Social Media Manager',
    description: 'Prepare a launch caption and a call to action, then review a simulated post in the social channel.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Launch news', 0, 90, { input: 'Pocket Studio now supports offline sketching' }),
        block('split', 'parallel', 'Plan post', 275, 90, { branchA: 'Caption', branchB: 'CTA' }),
        agent('luna', 'Caption', 550, 0, 'Sketch anywhere, even on a plane'),
        block('cta', 'llm', 'Call to action', 550, 180, {
          providerId: 'demo:provider:openai', prompt: 'Invite artists to share a sketch with #PocketStudio.',
        }),
        block('join', 'merge', 'Compose post', 825, 90, { strategy: 'all' }),
        block('review', 'approval', 'Review post', 1100, 90, { request: 'Share this launch post in #social?' }),
        tool('slack-message', 1375, 90, { channel: '#social', message: '{{input.a.text}}\n{{input.b.text}}' }),
        block('result', 'output', 'Post preview', 1650, 90, { template: '{{input.text}}' }),
      ],
      edges: [
        link('start', 'split'), link('split', 'luna', 'a'), link('split', 'cta', 'b'),
        ...join('luna', 'cta'), ...chain('join', 'review', 'slack-message', 'result'),
      ],
    },
  },
  {
    id: 'code-review', category: 'Development', name: 'Code Review',
    description: 'Review a sample cart calculation from implementation and QA perspectives.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Proposed change', 0, 90, { input: 'const total = items.reduce((sum, item) => sum + item.price, 0);' }),
        agent('forge', 'Check logic', 275, 0, 'Check whether line totals include item quantity'),
        agent('sentinel', 'Test cases', 275, 180, 'Test an empty cart and two units at $5 each; expect $0 and $10'),
        block('join', 'merge', 'Collect feedback', 550, 90, { strategy: 'all' }),
        block('result', 'output', 'Review notes', 825, 90, { template: 'Correctness\n{{input.a.text}}\n\nRegression tests\n{{input.b.text}}' }),
      ],
      edges: [link('start', 'forge'), link('start', 'sentinel'), ...join('forge', 'sentinel'), link('join', 'result')],
    },
  },
  {
    id: 'pull-request-summary', category: 'Development', name: 'Pull Request Summary',
    description: 'Turn a change record into a reviewer brief with a scope statement and verification steps.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Pull request', 0, 0, {
          input: '{"pr":42,"change":"Cache product thumbnails","tests":"Reload twice and verify a single image fetch"}',
        }),
        block('summary', 'llm', 'Summarize PR', 275, 0, {
          providerId: 'demo:provider:anthropic', prompt: 'PR #{{input.pr}} — {{input.change}}\nVerification: {{input.tests}}.',
        }),
        block('result', 'output', 'Reviewer brief', 550, 0, { template: '## Proposed changes\n{{input.text}}' }),
      ],
      edges: chain('start', 'summary', 'result'),
    },
  },
  {
    id: 'invoice-processing', category: 'Business', name: 'Invoice Processing',
    description: 'Extract a sample invoice, calculate the total and require review for amounts of USD 1,000 or more.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Invoice lines', 0, 90, { input: '{"invoice":"INV-204","units":12,"unitPrice":95,"currency":"USD"}' }),
        agent('iris', 'Read fields', 275, 0, 'Identify the invoice reference, units and currency'),
        tool('calculator', 275, 180, { left: '{{input.units}}', operator: '*', right: '{{input.unitPrice}}' }),
        block('join', 'merge', 'Reconcile', 550, 90, { strategy: 'all' }),
        block('limit', 'condition', 'USD 1,000+', 825, 90, { expression: 'input.b.result >= 1000' }),
        block('review', 'approval', 'Verify amount', 1100, 0, { request: 'Confirm the calculated total of USD {{input.b.result}}?' }),
        block('result', 'output', 'Reviewed total', 1375, 0, { template: 'Reviewed: USD {{input.b.result}}\n{{input.a.text}}' }),
        block('small', 'output', 'Below limit', 1100, 180, { template: 'Below review limit: USD {{input.b.result}}\n{{input.a.text}}' }),
      ],
      edges: [
        link('start', 'iris'), link('start', 'calculator'), ...join('iris', 'calculator'), link('join', 'limit'),
        link('limit', 'review', 'true'), link('review', 'result'), link('limit', 'small', 'false'),
      ],
    },
  },
  {
    id: 'sales-report', category: 'Business', name: 'Sales Report',
    description: 'Compare two months of sales, compute the change in dollars and add a financial review.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Jan / Feb sales', 0, 90, { input: '[18400,21350]' }),
        tool('calculator', 275, 0, { left: '{{input.1}}', operator: '-', right: '{{input.0}}' }),
        agent('ledger', 'Audit sales', 275, 180, 'Review January and February sales in USD'),
        block('join', 'merge', 'Combine figures', 550, 90, { strategy: 'all' }),
        block('result', 'output', 'Sales report', 825, 90, { template: 'February vs. January: USD {{input.a.result}} change\n{{input.b.text}}' }),
      ],
      edges: [link('start', 'calculator'), link('start', 'ledger'), ...join('calculator', 'ledger'), link('join', 'result')],
    },
  },
  {
    id: 'market-analysis', category: 'Research', name: 'Market Analysis',
    description: 'Pair simulated market research with a pilot plan for a new customer segment.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Market segment', 0, 90, { input: 'Bike rentals for commuters' }),
        tool('web-search', 275, 0, { query: '{{input}} demand and seasonality' }),
        agent('nova', 'Study demand', 550, 0, 'Which sources can verify weekday demand?'),
        agent('atlas', 'Design pilot', 275, 180, 'Test a weekday pass at one transit hub'),
        block('join', 'merge', 'Market brief', 825, 90, { strategy: 'all' }),
        block('result', 'output', 'Pilot proposal', 1100, 90, { template: 'Evidence gaps\n{{input.a.text}}\n\nExperiment\n{{input.b.text}}' }),
      ],
      edges: [...chain('start', 'web-search', 'nova'), link('start', 'atlas'), ...join('nova', 'atlas'), link('join', 'result')],
    },
  },
  {
    id: 'competitor-research', category: 'Research', name: 'Competitor Research',
    description: 'Compare two fictional plans against internal notes and flag pricing assumptions to verify.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Plan comparison', 0, 0, { input: '{"first":"Quill Basic","second":"Sparrow Plus"}' }),
        tool('notion-search', 275, 0, { query: '{{input.first}} vs {{input.second}}' }),
        agent('nova', 'Compare plans', 550, 0, 'Check seat limits and annual pricing. Mark missing prices as unknown'),
        block('result', 'output', 'Comparison notes', 825, 0, { template: 'Competitive research — internal sources only\n{{input.text}}' }),
      ],
      edges: chain('start', 'notion-search', 'nova', 'result'),
    },
  },
  {
    id: 'ticket-classification', category: 'Support', name: 'Ticket Classification',
    description: 'Route outages to incident review and other requests to a customer support draft.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Incoming ticket', 0, 90, { input: '{"impact":"outage","issue":"All shared boards are unavailable"}' }),
        block('route', 'condition', 'Outage?', 275, 90, { expression: 'input.impact == "outage"' }),
        agent('pulse', 'Investigate', 550, 0, 'Check the boards service and recent deployments'),
        agent('echo', 'Ask for details', 550, 180, 'troubleshooting your board'),
        block('result', 'output', 'Incident queue', 825, 0, { template: 'Priority: urgent\n{{input.text}}' }),
        block('reply', 'output', 'Support queue', 825, 180, { template: 'Priority: standard\n{{input.text}}' }),
      ],
      edges: [
        link('start', 'route'), link('route', 'pulse', 'true'), link('route', 'echo', 'false'),
        link('pulse', 'result'), link('echo', 'reply'),
      ],
    },
  },
  {
    id: 'email-assistant', category: 'Support', name: 'Email Assistant',
    description: 'Draft a customer response and inspect the recipient, subject and message before a simulated email.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Customer email', 0, 0, { input: 'My receipt did not arrive after checkout' }),
        block('mail', 'context', 'Reply details', 275, 0, { text: '{"to":"alex@example.test","subject":"Your missing receipt"}' }),
        agent('echo', 'Draft reply', 550, 0, 'locating the receipt'),
        block('review', 'approval', 'Review email', 825, 0, { request: 'Send this reply to {{context.mail.to}}?' }),
        tool('send-email', 1100, 0, { to: '{{context.mail.to}}', subject: '{{context.mail.subject}}', body: '{{input.text}}' }),
        block('result', 'output', 'Email preview', 1375, 0, { template: '{{input.text}}' }),
      ],
      edges: chain('start', 'mail', 'echo', 'review', 'send-email', 'result'),
    },
  },
  {
    id: 'meeting-summary', category: 'Productivity', name: 'Meeting Summary',
    description: 'Separate decisions from follow-up tasks and combine both into meeting minutes.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Meeting notes', 0, 90, {
          input: '{"decision":"Launch the beta on May 12","design":"Sam: final icons by May 6","QA":"Lee: smoke test by May 9"}',
        }),
        block('split', 'parallel', 'Review notes', 275, 90, { branchA: 'Decisions', branchB: 'Actions' }),
        agent('sage', 'Decision log', 550, 0, 'Record the decision: {{input.decision}}'),
        agent('nexus', 'Action items', 550, 180, 'Confirm deadlines: {{input.design}}; {{input.QA}}'),
        block('join', 'merge', 'Compile minutes', 825, 90, { strategy: 'all' }),
        block('result', 'output', 'Meeting minutes', 1100, 90, { template: 'Decisions\n{{input.a.text}}\n\nOwners\n{{input.b.text}}' }),
      ],
      edges: [
        link('start', 'split'), link('split', 'sage', 'a'), link('split', 'nexus', 'b'),
        ...join('sage', 'nexus'), link('join', 'result'),
      ],
    },
  },
  {
    id: 'daily-planner', category: 'Productivity', name: 'Daily Planner',
    description: 'Build a personal agenda around sample calendar events and a protected focus block.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Planning date', 0, 0, { input: '2026-05-04' }),
        tool('calendar-events', 275, 0, { date: '{{input}}' }),
        block('focus', 'context', 'Focus time', 550, 0, { text: '10:00–11:30 Prototype review' }),
        agent('nexus', 'Plan day', 825, 0, 'Arrange meeting follow-ups around {{context.focus}}'),
        block('result', 'output', 'Daily agenda', 1100, 0, { template: 'Reserved: {{context.focus}}\n{{input.text}}' }),
      ],
      edges: chain('start', 'calendar-events', 'focus', 'nexus', 'result'),
    },
  },
  {
    id: 'data-analysis', category: 'Data', name: 'Data Analysis',
    description: 'Summarize five latency samples and check whether the final reading exceeds a service target.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Latency in ms', 0, 90, { input: '[100,120,110,150,320]' }),
        agent('orion', 'Find mean', 275, 0, 'Calculate the mean latency in milliseconds'),
        tool('calculator', 275, 180, { left: '{{input.4}}', operator: '-', right: 250 }),
        block('join', 'merge', 'Mean and gap', 550, 90, { strategy: 'all' }),
        block('limit', 'condition', 'Above 250 ms?', 825, 90, { expression: 'input.b.result > 0' }),
        block('result', 'output', 'Latency alert', 1100, 0, { template: 'Last sample: {{input.b.result}} ms above target.\n{{input.a.text}}' }),
        block('normal', 'output', 'Within target', 1100, 180, { template: 'Last sample within target.\n{{input.a.text}}' }),
      ],
      edges: [
        link('start', 'orion'), link('start', 'calculator'), ...join('orion', 'calculator'),
        link('join', 'limit'), link('limit', 'result', 'true'), link('limit', 'normal', 'false'),
      ],
    },
  },
  {
    id: 'csv-processing', category: 'Data', name: 'CSV Processing',
    description: 'Format two structured inventory records as CSV and append a calculated total row.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Inventory rows', 0, 90, { input: '[{"sku":"A17","units":24},{"sku":"B23","units":16}]' }),
        tool('calculator', 275, 180, { left: '{{input.0.units}}', operator: '+', right: '{{input.1.units}}' }),
        block('join', 'merge', 'Rows and total', 550, 90, { strategy: 'all' }),
        block('result', 'output', 'Inventory CSV', 825, 90, {
          template: 'sku,units\n{{input.a.0.sku}},{{input.a.0.units}}\n{{input.a.1.sku}},{{input.a.1.units}}\nTotal,{{input.b.result}}',
        }),
      ],
      edges: [link('start', 'calculator'), ...join('start', 'calculator'), link('join', 'result')],
    },
  },
  {
    id: 'resume-screening', category: 'HR', name: 'Resume Screening',
    description: 'Prepare a skills evidence sheet for human review, without scoring or deciding on a candidate.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Sample resume', 0, 0, { input: '{"project":"Inventory dashboard","skills":["SQL","chart design"]}' }),
        block('role', 'context', 'Role criteria', 275, 0, { text: 'SQL, chart design and data quality checks' }),
        agent('iris', 'List evidence', 550, 0, 'List evidence for {{context.role}}. Leave unsupported skills unverified'),
        block('review', 'approval', 'Verify notes', 825, 0, { request: 'Are the notes limited to documented skills and open questions?' }),
        block('result', 'output', 'Evidence sheet', 1100, 0, { template: 'For human review only\nCriteria: {{context.role}}\n{{input.text}}' }),
      ],
      edges: chain('start', 'role', 'iris', 'review', 'result'),
    },
  },
  {
    id: 'interview-preparation', category: 'HR', name: 'Interview Preparation',
    description: 'Pair a role-specific interview question with a practical exercise and discussion prompts.',
    graph: {
      nodes: [
        block('start', 'trigger', 'Role brief', 0, 90, { input: '{"role":"Product designer","topic":"accessible navigation"}' }),
        block('question', 'llm', 'Opening question', 275, 0, {
          providerId: 'demo:provider:gemini', prompt: 'As a {{input.role}}, how would you test {{input.topic}} with users?',
        }),
        block('exercise', 'context', 'Exercise brief', 275, 180, { text: 'Sketch a keyboard-friendly menu in ten minutes.' }),
        agent('sage', 'Follow-ups', 550, 180, '{{context.exercise}} Discuss focus order and how users dismiss the menu'),
        block('join', 'merge', 'Interview guide', 825, 90, { strategy: 'all' }),
        block('result', 'output', 'Question sheet', 1100, 90, { template: 'Opening\n{{input.a.text}}\n\nExercise\n{{input.b.text}}' }),
      ],
      edges: [link('start', 'question'), ...chain('start', 'exercise', 'sage'), ...join('question', 'sage'), link('join', 'result')],
    },
  },
];
