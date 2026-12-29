import { afterEach, expect, test, vi } from 'vitest';
import { executeWorkflow } from '@agentflow/engine';
import { demoCatalog, hasDemoBindings, parseGraph, providers, type BlockType, type WorkflowGraph } from '@agentflow/shared';
import type { Connections } from '../src/connections';
import { Models } from '../src/models';
import { ExecutionStore } from '../src/execution.store';
import { ExecutionsController } from '../src/executions.controller';
import { demoGraph } from '../src/demo';

function setup() {
  const query = vi.fn();
  const db = { postgres: { query } } as unknown as Connections;
  const models = new Models(db);
  const api = new ExecutionsController(new ExecutionStore(db, models));
  return { models, api, query };
}

function graph(type: BlockType, config: Record<string, string>): WorkflowGraph {
  const nodes = [
    { type: 'trigger' as const, config: { input: '[12,8]' } }, { type, config },
    { type: 'output' as const, config: { template: '{{input.text}}' } },
  ].map(({ type, config }, i) => ({ id: `n${i}`, type, data: { label: type, config }, position: { x: i, y: 0 } }));
  return { nodes, edges: nodes.slice(1).map((next, i) => ({
    id: `e${i}`, source: nodes[i].id, sourceHandle: 'out', target: next.id, targetHandle: 'in',
  })) };
}

afterEach(() => vi.unstubAllGlobals());

test('the separate read-only group does not create credentials or connections or replace user settings', async () => {
  const { models, query } = setup();
  query.mockResolvedValue({ rows: [] });
  const catalog = await models.catalog();
  expect(catalog).toMatchObject({ agents: [], providers: [], tools: [], demo: { readOnly: true } });
  const { agents, providers: modelsList, tools } = catalog.demo;
  expect(agents.map(a => a.name)).toEqual([
    'Atlas','Nova','Orion','Luna','Forge','Sentinel','Echo','Sage','Pulse','Iris','Nexus','Ledger',
  ]);
  expect(modelsList.map(p => p.kind).sort()).toEqual(Object.keys(providers).sort());
  expect(tools.map(t => t.name)).toEqual([
    'Web Search','GitHub Issues','Send Email','Slack Message','PostgreSQL Query','File Reader',
    'HTTP Request','PDF Extractor','Calendar Events','Notion Search','Jira Tasks','Calculator',
  ]);
  expect(new Set([...agents, ...modelsList, ...tools].map(item => item.id)).size).toBe(29);
  expect(JSON.stringify(catalog.demo)).not.toMatch(/"(endpoint|revision|apiKey|connected|encrypted)":/);
  await expect(models.connect(tools[0].id, { connected: true })).rejects.toMatchObject({ status: 400 });
  await expect(models.agent({ name: 'User', system: 'Research', providerId: modelsList[0].id }))
    .rejects.toMatchObject({ status: 400 });
  expect(query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
});

test.each([...demoCatalog.agents, ...demoCatalog.providers])('resolves and runs $id locally from the saved plan', async item => {
  const { models, query } = setup();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const agent = 'system' in item;
  const g = agent ? graph('agent', { agentId: item.id, instructions: 'Review spending' })
    : graph('llm', { providerId: item.id, prompt: 'Review spending' });
  expect(parseGraph(g)).toEqual(g);
  const plan = await models.snapshot(g, false);
  const binding = plan!.bindings.n1;
  expect(binding).toMatchObject({ providerId: agent ? item.providerId : item.id, model: item.model });
  if (agent) {
    expect(binding).toMatchObject({ agentId: item.id, agent: item.name, system: item.system });
    expect(item.color).toMatch(/^#[0-9A-F]{6}$/);
    for (const field of [item.icon, item.description, item.system]) expect(field.length).toBeGreaterThan(0);
  }
  const run = await executeWorkflow(g, { models: plan! });
  expect(run.status).toBe('completed');
  expect(run.steps[1]).toMatchObject({ output: { simulated: true, text: expect.stringContaining(item.name) } });
  for (const part of ['Review spending', '[12,8]']) {
    expect(run.steps[2]).toMatchObject({ output: expect.stringContaining(part) });
  }
  if (item.name === 'Orion' || item.name === 'Ledger') {
    expect(run.steps[2]).toMatchObject({ output: expect.stringContaining('total 20, mean 10') });
  }
  expect(query).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

const bindings = [
  graph('agent', { agentId: 'demo:agent:atlas', instructions: 'Plan' }),
  graph('llm', { providerId: 'demo:provider:openai', prompt: 'Write' }),
  graph('mcp', { tool: 'demo:tool:web-search', arguments: '{"query":"Atlas"}' }),
];

test.each(bindings)('the server rejects a stored Demo binding before a live insert %#', async saved => {
  const { api, query } = setup();
  const mime = 'application/json';
  query.mockResolvedValueOnce({ rows: [{ graph: saved, matches: true }] });
  await expect(api.start('wf', { live: true }, mime)).rejects.toThrow('Demo bindings cannot run live.');
  expect(query).toHaveBeenCalledTimes(1);
  expect(() => api.start('wf', { live: true, models: { bindings: {} } }, mime)).toThrow('Invalid execution request.');
  query.mockResolvedValueOnce({ rows: [{ graph: saved, matches: false }] });
  await expect(api.start('wf', { graph: demoGraph, live: true }, mime)).rejects.toMatchObject({ status: 409 });
  query.mockResolvedValueOnce({ rows: [{ graph: saved, matches: true, models: { live: false, bindings: {} } }] });
  await expect(api.rerun('run', { live: true }, mime)).rejects.toMatchObject({ status: 409 });
  expect(query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
});

test('snapshots distinguish real agents with identical names and preserve unbound blocks', async () => {
  const { query, models } = setup();
  expect(await models.snapshot(demoGraph, false)).toBeNull();
  const id = 'a0b01010-1010-4010-8010-101010101010';
  const providerId = 'c0d01010-1010-4010-8010-101010101010';
  const g = structuredClone(demoGraph);
  g.nodes.find(n => n.type === 'agent')!.data.config.agentId = id;
  g.nodes.find(n => n.type === 'llm')!.data.config.providerId = 'demo:provider:openai';
  query.mockResolvedValueOnce({ rows: [{
    agents: [{ id, name: 'Atlas', system: 'User instructions', providerId, toolIds: [] }],
    providers: [{ id: providerId, kind: 'openai', name: 'OpenAI', model: 'User model' }],
  }] });
  const plan = await models.snapshot(g, false);
  expect(plan?.bindings.brief).toMatchObject({ agentId: id, providerId, system: 'User instructions' });
  expect(plan?.bindings.check.providerId).toBe('demo:provider:openai');
  expect(plan?.demoTools).toBeUndefined();
  await expect(models.snapshot(g, true)).rejects.toThrow('Demo bindings cannot run live.');
  expect(query).toHaveBeenCalledTimes(1);
});

test('model IDs cannot cross categories; unknown tools do not fall back to free text', async () => {
  const { models, query } = setup();
  expect(parseGraph(graph('agent', { instructions: 'Plan', agentId: 'demo:provider:openai' }))).toHaveProperty('error');
  expect(parseGraph(graph('llm', { prompt: 'Plan', providerId: 'demo:agent:atlas' }))).toHaveProperty('error');
  await expect(models.snapshot(graph('mcp', { tool: 'demo:tool:unknown', arguments: '{}' }), false))
    .rejects.toMatchObject({ status: 400 });
  expect(query).not.toHaveBeenCalled();
});

test('AF10 tool descriptions are not bindings, even alongside a bound Demo model', async () => {
  const { models } = setup();
  const legacy = graph('mcp', { tool: 'demo: post update' });
  expect(hasDemoBindings(legacy)).toBe(false);
  expect(await models.snapshot(legacy, false)).toBeNull();
  expect((await executeWorkflow(legacy)).steps[2]).toMatchObject({ output: '[Demo: simulated MCP Tool] demo: post update' });
  const mixed = structuredClone(demoGraph);
  mixed.nodes.find(n => n.id === 'post')!.data.config.tool = 'demo: post update';
  mixed.nodes.find(n => n.id === 'check')!.data.config.providerId = 'demo:provider:openai';
  const plan = await models.snapshot(mixed, false);
  expect(plan?.bindings.check.providerId).toBe('demo:provider:openai');
  expect(plan?.demoTools).toBeUndefined();
  await expect(models.snapshot(legacy, true)).rejects.toMatchObject({ status: 400 });
});

test('the arguments field selects a structured tool even when invalid; never fall back to a description', async () => {
  const { models } = setup();
  const tool = 'demo:tool:web-search';
  for (const config of [{ tool, arguments: '' }, { tool: 'demo: post update', arguments: '{}' }]) {
    const saved = graph('mcp', config);
    expect(hasDemoBindings(saved)).toBe(true);
    await expect(models.snapshot(saved, false)).rejects.toMatchObject({ status: 400 });
    await expect(models.snapshot(saved, true)).rejects.toThrow('Demo bindings cannot run live.');
  }
  for (const args of ['{"query":"Atlas"}', 'not JSON', '{}']) {
    const saved = graph('mcp', { tool, arguments: args });
    const plan = await models.snapshot(saved, false);
    expect(plan?.demoTools?.n1.id).toBe(tool);
    const run = await executeWorkflow(saved, { models: plan! });
    expect(run.status).toBe(args.includes('Atlas') ? 'completed' : 'failed');
    await expect(models.snapshot(saved, true)).rejects.toThrow('Demo bindings cannot run live.');
  }
});

test('a provider-only Demo summary cannot expose private input in the trace', async () => {
  const { query, api, models } = setup();
  const g = graph('llm', { providerId: 'demo:provider:openai', prompt: 'Summarize' });
  g.nodes[0].data.config.input = '{"clientSecret":"private-value"}';
  const run = await executeWorkflow(g, { models: (await models.snapshot(g, false))! });
  expect(run.status).toBe('completed');
  query.mockResolvedValueOnce({ rows: [{
    graph: g, events: run.steps.map(result => ({ nodeId: result.nodeId, result })),
  }] });
  expect(JSON.stringify(await api.detail('run'))).not.toContain('private-value');
});

test('an unbound LLM cannot expose an interpolated trigger secret in the graph or checkpoints', async () => {
  const { query, api } = setup();
  const g = graph('llm', { prompt: 'Echo {{input.clientSecret}}' });
  g.nodes[0].data.config.input = '{"clientSecret":"synthetic-private"}';
  const run = await executeWorkflow(g);
  expect(run.steps[2]).toMatchObject({ output: expect.stringContaining('synthetic-private') });
  const row = { graph: g, events: run.steps.map(result => ({ nodeId: result.nodeId, status: result.status, result })) };
  const saved = structuredClone(row);
  query.mockResolvedValueOnce({ rows: [row] });
  const detail = await api.detail('run');
  expect(JSON.stringify(detail)).not.toContain('synthetic-private');
  expect(detail.events.map(e => 'result' in e && e.result)).toEqual([null, null, null]);
  expect(row).toEqual(saved);
});
