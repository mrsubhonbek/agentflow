import type { WorkflowGraph } from './graph';
import type { ModelPlan, ProviderKind } from './models';

// Neither UUIDs nor operator-defined MCP IDs can contain a colon.
const providers = [
  { id: 'demo:provider:openai', name: 'OpenAI', kind: 'openai', model: 'Demo GPT' },
  { id: 'demo:provider:anthropic', name: 'Anthropic', kind: 'anthropic', model: 'Demo Claude' },
  { id: 'demo:provider:gemini', name: 'Google Gemini', kind: 'gemini', model: 'Demo Gemini' },
  { id: 'demo:provider:ollama', name: 'Ollama', kind: 'ollama', model: 'Demo Llama' },
  { id: 'demo:provider:compatible', name: 'OpenAI-compatible', kind: 'compatible', model: 'Demo Chat' },
] as const;

function agent<I extends string>(slug: string, name: string, kind: ProviderKind, icon: I, color: string, description: string, system: string) {
  const provider = providers.find(p => p.kind === kind)!;
  return {
    id: `demo:agent:${slug}`, name, icon, color, description, system,
    providerId: provider.id, model: provider.model,
  } as const;
}

const agents = [
  agent('atlas', 'Atlas', 'openai', 'flow', '#9085FF', 'Strategy and planning',
    'Identify the objective, compare alternatives and recommend a measurable next step.'),
  agent('nova', 'Nova', 'gemini', 'spark', '#56C7FE', 'Research and discovery',
    'Turn the question into a research brief. Separate evidence from assumptions and flag gaps.'),
  agent('orion', 'Orion', 'ollama', 'data', '#24C5AC', 'Data analysis',
    'Inspect the supplied observations, summarize trends and highlight missing data.'),
  agent('luna', 'Luna', 'anthropic', 'context', '#E987CE', 'Content writing',
    'Draft concise copy for the intended audience. Preserve product names and avoid unsupported claims.'),
  agent('forge', 'Forge', 'compatible', 'terminal', '#F6A756', 'Software development',
    'Break down the requested change into implementation steps and identify the affected interfaces.'),
  agent('sentinel', 'Sentinel', 'openai', 'approval', '#FB7887', 'Quality assurance',
    'Build a test plan covering expected behavior, failure cases and regression risks.'),
  agent('echo', 'Echo', 'anthropic', 'agent', '#AE96FF', 'Customer support',
    'Acknowledge the reported problem and suggest a practical next step without promising a resolution.'),
  agent('sage', 'Sage', 'gemini', 'layers', '#96CF72', 'Document analysis',
    'Summarize the document, distinguish requirements from recommendations and list open questions.'),
  agent('pulse', 'Pulse', 'ollama', 'trigger', '#4DCFD8', 'Service monitoring',
    'Review the provided service signals and suggest checks for a possible incident.'),
  agent('iris', 'Iris', 'compatible', 'output', '#F18F66', 'Structured data extraction',
    'Extract named fields from the supplied data. Leave missing fields unknown rather than inventing values.'),
  agent('nexus', 'Nexus', 'openai', 'merge', '#789EFA', 'Team coordination',
    'Consolidate workstreams, identify dependencies and define the next handoff.'),
  agent('ledger', 'Ledger', 'anthropic', 'dashboard', '#64CB9B', 'Financial analysis',
    'Review amounts and cost drivers. Distinguish observed values from forecasts and note missing units.'),
] as const;

const text = { type: 'string', minLength: 1 };
function tool<T extends string>(slug: T, name: string, description: string, properties: Record<string, unknown>) {
  return {
    id: `demo:tool:${slug}`, name, description,
    inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  } as const;
}

const tools = [
  tool('web-search', 'Web Search', 'Preview search results for a topic.', { query: text }),
  tool('github-issues', 'GitHub Issues', 'Preview a repository issue.', { repository: text, title: text }),
  tool('send-email', 'Send Email', 'Draft an outgoing email.', { to: text, subject: text, body: text }),
  tool('slack-message', 'Slack Message', 'Preview a channel post.', { channel: text, message: text }),
  tool('postgresql-query', 'PostgreSQL Query', 'Preview a query with sample rows.', { query: text }),
  tool('file-reader', 'File Reader', 'Return sample content for a file name.', { path: text }),
  tool('http-request', 'HTTP Request', 'Preview an HTTP response.', { method: text, url: text }),
  tool('pdf-extractor', 'PDF Extractor', 'Preview text from a sample PDF.', { file: text }),
  tool('calendar-events', 'Calendar Events', 'List a sample agenda for a date.', { date: text }),
  tool('notion-search', 'Notion Search', 'Find sample workspace pages.', { query: text }),
  tool('jira-tasks', 'Jira Tasks', 'Preview a task in a project.', { project: text, summary: text }),
  tool('calculator', 'Calculator', 'Calculate with two numbers.', {
    left: { type: 'number' }, operator: { enum: ['+', '-', '*', '/'] }, right: { type: 'number' },
  }),
] as const;

export const demoCatalog = { readOnly: true, providers, agents, tools } as const;
export type DemoTool = typeof tools[number];

export function isDemoId(id?: string) {
  return id?.startsWith('demo:') === true;
}

// AF10 stored a free-form description in tool, even when it started with "demo:".
export function isDemoToolBinding(config: Record<string, string>) {
  return Object.hasOwn(config, 'arguments') && isDemoId(config.tool);
}

export function hasDemoBindings(graph: WorkflowGraph, models?: ModelPlan) {
  return graph.nodes.some(({ data: { config } }) =>
    isDemoId(config.agentId) || isDemoId(config.providerId) || isDemoToolBinding(config)) ||
    !!models?.demoTools || Object.values(models?.bindings ?? {}).some(binding =>
      isDemoId(binding.providerId) || isDemoId(binding.agentId)) ||
    Object.values(models?.tools ?? {}).some(list => list.some(tool => isDemoId(tool.id)));
}
