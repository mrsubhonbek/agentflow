import { expect, test, vi } from 'vitest';
import { parseGraph } from '@agentflow/shared';
import type { Connections } from '../src/connections';
import { Models } from '../src/models';
import { ModelsController } from '../src/models.controller';
import { ExecutionStore } from '../src/execution.store';

const providerId = '93e23241-3b01-4645-9318-b064ba8015b1';
const provider = { name: 'Local', kind: 'openai', model: 'example' };
const json = 'application/json';
const graph = { nodes: [
  { id: 'start', type: 'trigger' as const, data: { label: 'Start', config: { input: 'hello' } }, position: { x: 0, y: 0 } },
  { id: 'ask', type: 'llm' as const, data: { label: 'Ask', config: { prompt: 'Summarize', providerId } }, position: { x: 1, y: 0 } },
  { id: 'end', type: 'output' as const, data: { label: 'End', config: { template: '{{input}}' } }, position: { x: 2, y: 0 } },
], edges: ['start','ask'].map((source, i) => ({
  source, target: i ? 'end' : 'ask', id: `e${i}`, sourceHandle: 'out', targetHandle: 'in',
})) };

function setup() {
  const query = vi.fn();
  const connections = { postgres: { query } } as unknown as Connections;
  const models = new Models(connections);
  return { models, api: new ModelsController(models), executions: new ExecutionStore(connections, models), query };
}

test.each([{ endpoint: 'https://other.invalid' }, { apiKey: 'short' }, { model: 'x?key=foo' }, { kind: 'unknown' },
  { name: 'Bearer credential' }, { kind: 'ollama', apiKey: 'invalid-key' }, { revision: providerId }])(
  'configuration attempts cannot supply destinations, invalid credentials or revisions %#', async extra => {
    const { api, query } = setup();
    await expect(api.addProvider({ ...provider, ...extra }, json)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

test('only the write-only provider field accepts keys, and only over JSON', async () => {
  const { api, query } = setup();
  expect(() => api.addProvider(provider, 'text/plain')).toThrow('Send JSON.');
  await expect(api.addAgent({ name: 'Research', providerId, system: 'API_KEY=not-an-instruction' }, json))
    .rejects.toMatchObject({ status: 400 });
  expect(query).not.toHaveBeenCalled();
  expect(parseGraph(graph)).toEqual(graph);
  for (const extra of [{ apiKey: 'credential' }, { endpoint: 'http://example.test' }, { agentId: providerId }, { providerId: 'bad' }]) {
    const copy = structuredClone(graph);
    Object.assign(copy.nodes[1].data.config, extra);
    expect(parseGraph(copy)).toHaveProperty('error');
  }
});

test('missing bindings and implicit live reruns fail before insertion', async () => {
  const { executions, query } = setup();
  query.mockResolvedValueOnce({ rows: [{ graph, matches: true }] })
    .mockResolvedValueOnce({ rows: [{ providers: [], agents: [] }] });
  await expect(executions.create('wf', false)).rejects.toMatchObject({ status: 400 });
  query.mockResolvedValueOnce({ rows: [{ graph, matches: true, models: { live: true } }] });
  await expect(executions.create('run', true)).rejects.toMatchObject({ status: 409 });
  query.mockResolvedValueOnce({ rows: [{ graph, matches: true, models: null }] });
  await expect(executions.create('run', true, undefined, true)).rejects.toMatchObject({ status: 409 });
  expect(query).toHaveBeenCalledTimes(4);
});

test('catalog queries never select encrypted material or leak database diagnostics', async () => {
  const { api, query } = setup();
  query.mockRejectedValueOnce(new Error('sensitive value'));
  await expect(api.catalog()).rejects.toThrow('Configuration storage unavailable.');
  expect(query.mock.calls[0][0]).toContain('encrypted IS NOT NULL');
  expect(query.mock.calls[0][0]).not.toContain('SELECT *');
});

test('only the operator defines tools; connection and agent forms cannot supply policy', async () => {
  const { api, query } = setup();
  for (const extra of [{ endpoint: 'https://other.invalid' }, { readOnly: true }, { command: 'run' }, { inputSchema: {} }]) {
    await expect(api.connect('test', { connected: true, ...extra }, json)).rejects.toMatchObject({ status: 400 });
  }
  const agent = { name: 'Research', providerId, system: 'Read notes' };
  await expect(api.addAgent({ ...agent, toolIds: ['test','test'] }, json)).rejects.toMatchObject({ status: 400 });
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValueOnce({ rows: [] });
  await expect(api.addAgent({ ...agent, toolIds: ['disconnected'] }, json)).rejects.toMatchObject({ status: 400 });
  expect(query).toHaveBeenCalledTimes(1);
});

test.each([{}, [], { input: 1 }, { input: '2', output: 2 }, { input: 0, output: -1 },
  { input: 1e-7, output: 0 }, { input: 2, output: 4, extra: true }])('invalid price %# never reaches storage', async rates => {
  const { api, query } = setup();
  await expect(api.rates(providerId, { model: provider.model, rates }, json)).rejects.toMatchObject({ status: 400 });
  expect(query).not.toHaveBeenCalled();
});

test('rate changes are scoped to one configuration and expected model, not to the current name', async () => {
  const { api, query } = setup();
  const rates = { input: 0, output: 0.000001 };
  query.mockResolvedValueOnce({ rows: [] });
  await expect(api.rates(providerId, { model: 'stale', rates }, json)).rejects.toMatchObject({ status: 409 });
  expect(query.mock.calls[0][1]).toEqual([providerId, 'stale', rates]);
  query.mockResolvedValueOnce({ rows: [{ ...provider, rates: null }] });
  await expect(api.rates(providerId, { model: provider.model, rates: null }, json)).resolves.toMatchObject({ rates: null });
});
