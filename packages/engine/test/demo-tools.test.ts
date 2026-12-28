import { afterEach, expect, test, vi } from 'vitest';
import { demoCatalog, type Decision, type ModelPlan } from '@agentflow/shared';
import { approvalFor, executeWorkflow } from '../src';
import { chain, node } from './graphs';

function fixture(slug: string, args: object, gate = false) {
  const tool = demoCatalog.tools.find(t => t.id === `demo:tool:${slug}`)!;
  const graph = chain(...(gate ? [node('gate', 'approval')] : []),
    node('preview', 'mcp', { tool: tool.id, arguments: JSON.stringify(args) }));
  const models: ModelPlan = { live: false, bindings: {}, demoTools: { preview: tool } };
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const options = { models, executeTask: vi.fn(), invokeTool: vi.fn() };
  return { graph, options, fetch };
}

afterEach(() => vi.unstubAllGlobals());

test.each([
  ['web-search', { query: 'Energy {{input.score}}' }, 'Energy 7 overview'],
  ['github-issues', { repository: 'sample/repo', title: 'Bug {{input.score}}' }, 'sample/repo: Bug 7'],
  ['send-email', { to: 'a@example.test', subject: 'Status', body: 'Score {{input.score}}' }, 'Score 7'],
  ['slack-message', { channel: '#updates', message: 'Score {{input.score}}' }, '#updates: Score 7'],
  ['postgresql-query', { query: 'SELECT {{input.score}}' }, 'SELECT 7\nSample rows'],
  ['file-reader', { path: '/not-a-real-file-{{input.score}}' }, '/not-a-real-file-7\nSample file'],
  ['http-request', { method: 'POST', url: 'https://example.invalid/{{input.score}}' }, 'POST https://example.invalid/7'],
  ['pdf-extractor', { file: 'brief-{{input.score}}.pdf' }, 'brief-7.pdf · Sample page'],
  ['calendar-events', { date: '2026-03-0{{input.score}}' }, '2026-03-07: 09:00'],
  ['notion-search', { query: 'Sprint {{input.score}}' }, 'Sprint 7 roadmap'],
  ['jira-tasks', { project: 'TEST', summary: 'Task {{input.score}}' }, 'Task draft: Task 7'],
  ['calculator', { left: '{{input.score}}', operator: '*', right: 3 }, '7 * 3 = 21'],
] as const)('simulates %s locally, including typed placeholders', async (slug, args, expected) => {
  const { graph, options, fetch } = fixture(slug, args);
  const run = await executeWorkflow(graph, options);
  expect(run.status).toBe('completed');
  expect(run.steps[1]).toMatchObject({ output: { simulated: true, text: expect.stringContaining(expected) } });
  expect(fetch).not.toHaveBeenCalled();
  expect(options.invokeTool).not.toHaveBeenCalled();
  expect(options.executeTask).not.toHaveBeenCalled();
});

test('one gate previews the exact resolved calculation and does not authorize changed arguments', async () => {
  const args = { left: '{{input.score}}', operator: '+', right: '{{context.amount}}' };
  const { graph, options, fetch } = fixture('calculator', args, true);
  const approvals = { executionId: 'run', decisions: new Map<string, Decision>() };
  const run = (amount: number) => executeWorkflow(graph, { ...options, approvals, context: { amount } });
  const first = await run(9);
  expect(first.steps[2].status).toBe('blocked');
  const step = first.steps[1];
  if (step.status !== 'waiting') throw new Error('Expected review');
  const request = approvalFor('run', graph, step, options.models);
  expect(request.actions[0].parameters).toMatchObject({
    tool: 'Calculator', id: 'demo:tool:calculator', destination: 'Local simulation',
  });
  expect(JSON.parse(request.actions[0].parameters.arguments)).toEqual({ left: 7, operator: '+', right: 9 });
  approvals.decisions.set(request.key, 'approved');
  expect((await run(9)).steps[2]).toMatchObject({ output: { simulated: true, result: 16 } });
  graph.nodes[2].data.config.arguments = JSON.stringify({ ...args, operator: '-' });
  expect((await run(9)).status).toBe('waiting');
  graph.nodes[2].data.config.arguments = JSON.stringify(args);
  approvals.decisions.set(request.key, 'rejected');
  expect((await run(9)).steps[2].status).toBe('blocked');
  expect(options.invokeTool).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([{ operator: '/', right: 0 }, { operator: 'unknown' }, { left: '1 + 1' },
  { right: '{{input.missing}}' }, { right: '7' }, { extra: 'unexpected' }])(
  'invalid calculation %# fails without dispatch', async extra => {
    const { graph, options, fetch } = fixture('calculator', { left: 1, operator: '+', right: 2, ...extra });
    expect((await executeWorkflow(graph, options)).status).toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
  },
);

test.each([true, false])('a sensitive argument cannot become a preview or a permission (gate: %s)', async gate => {
  const { graph, options } = fixture('web-search', { query: '{{input.clientSecret}}' }, gate);
  graph.nodes[0].data.config.input = '{"clientSecret":"not-for-display"}';
  const run = await executeWorkflow(graph, options);
  expect(run.steps[1].status).toBe('failed');
  expect(run.steps[2].status).toBe('blocked');
});

test('live mode fails before callbacks even with a mismatched persisted plan', async () => {
  const { graph, options, fetch } = fixture('web-search', { query: 'test' });
  options.models.live = true;
  const onStart = vi.fn();
  await expect(executeWorkflow(graph, { ...options, onStart })).rejects.toThrow('Demo bindings cannot run live.');
  await expect(executeWorkflow(chain(node('preview','mcp')), { ...options, onStart })).rejects.toThrow('Demo bindings cannot run live.');
  expect(onStart).not.toHaveBeenCalled();
  expect(options.invokeTool).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test('a malformed local snapshot cannot opt into external dispatch', async () => {
  const { graph, options } = fixture('web-search', { query: 'demo' });
  options.models.demoTools = structuredClone(options.models.demoTools);
  Object.assign(options.models.demoTools!.preview, { endpoint: 'https://example.invalid', readOnly: true });
  expect((await executeWorkflow(graph, options)).status).toBe('failed');
  expect(options.invokeTool).not.toHaveBeenCalled();
});
