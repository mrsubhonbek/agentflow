import { expect, test } from 'vitest';
import {
  detailHistory, summarize, summarizeDemo, summarizeHistory,
  type ExecutionDetail, type ModelBinding, type Receipt,
} from '../src';

const at = (ms: number) => new Date(Date.UTC(2026, 2, 1) + ms).toISOString();
const binding: ModelBinding = {
  agentId: 'original', agent: 'Same name', providerId: 'p', provider: 'Provider', model: 'model', kind: 'openai',
  rates: { input: 99000, output: 10000 },
};
const run: ExecutionDetail = {
  id: 'example', name: 'Test', workflowId: 'test', createdAt: at(0), status: 'waiting',
  live: false, example: true, rerunOf: null,
  models: { live: false, bindings: { a: binding, b: { ...binding, agent: 'Renamed' }, c: { ...binding, agentId: 'other' } } },
  graph: {
    nodes: (['agent', 'agent', 'agent', 'llm', 'mcp', 'agent'] as const).map((type, i) => ({
      id: 'abcdef'[i], type, position: { x: 0, y: 0 }, data: { label: 'Test', config: {} },
    })), edges: [],
  },
  events: [
    { seq: 1, nodeId: null, status: 'queued', at: at(0) },
    { seq: 2, nodeId: null, status: 'running', at: at(10) },
    { seq: 3, nodeId: 'b', status: 'running', at: at(20) },
    { seq: 4, nodeId: 'a', status: 'running', at: at(30) },
    { seq: 5, nodeId: 'a', status: 'delta', message: 'A🌍', at: at(40) },
    { seq: 6, nodeId: 'a', status: 'delta', message: 'BC', at: at(50) },
    { seq: 7, nodeId: 'a', status: 'completed', at: at(60) },
    { seq: 8, nodeId: 'b', status: 'failed', at: at(70) },
    { seq: 9, nodeId: 'c', status: 'blocked', at: at(80) },
    { seq: 10, nodeId: 'f', status: 'skipped', at: at(90) },
    { seq: 11, nodeId: null, status: 'waiting', at: at(100) },
  ],
};

test('only starts count, independently of rates, output chunking, parallelism and open wait time', () => {
  const row = detailHistory(run);
  expect(row).toMatchObject({ durationMs: 100, activeMs: 90, waitingMs: 0, lastEventAt: at(100) });
  expect(row.usage).toHaveLength(2);
  expect(row.usage).toMatchObject([
    { nodeId: 'a', durationMs: 30, status: 'completed', receipt: null,
      demo: { input: 128, output: 1, total: 129, cost: '0.000131' } },
    { nodeId: 'b', durationMs: 50, status: 'failed', receipt: null,
      demo: { input: 128, output: 0, total: 128, cost: '0.000128' } },
  ]);
  expect(summarize(row.usage)).toMatchObject({ steps: 0, cost: null, unpriced: 0 });
  expect(summarizeDemo(row.usage)).toEqual({ steps: 2, input: 256, output: 1, total: 257, cost: '0.000259' });
  const copy = structuredClone(run);
  delete copy.models!.bindings.a.rates;
  copy.events.splice(4, 2, { seq: 5, nodeId: 'a', status: 'delta', message: 'A🌍BC', at: at(50) });
  expect(detailHistory(copy)).toEqual(row);
});

test('resume counts newly started models once, groups by snapshot ID, and separates user and example activity', () => {
  const resumed = detailHistory({ ...run, status: 'failed', events: [
    ...run.events,
    { seq: 12, nodeId: null, status: 'queued', at: at(1100) },
    { seq: 13, nodeId: null, status: 'running', at: at(1120) },
    { seq: 14, nodeId: 'e', status: 'running', at: at(1130) },
    { seq: 15, nodeId: 'c', status: 'running', at: at(1150) },
    { seq: 16, nodeId: 'c', status: 'completed', at: at(1160) },
    { seq: 17, nodeId: 'd', status: 'running', at: at(1170) },
    { seq: 18, nodeId: 'd', status: 'completed', at: at(1180) },
    { seq: 19, nodeId: null, status: 'failed', at: at(1200) },
  ] });
  const manual = { ...detailHistory(run), id: 'manual', example: false };
  const rerun = { ...manual, id: 'rerun', rerunOf: run.id };
  const history = [manual, resumed, rerun];
  const examples = summarizeHistory(history, 'examples');
  expect(examples).toMatchObject({
    runs: 1, durationMs: 1200, activeMs: 170, waitingMs: 1000, statuses: { failed: 1 },
    activity: [{ date: '2026-03-01', runs: 1 }], live: null, demo: { steps: 4, input: 448, total: 449 },
    agents: [
      { agentId: 'original', runs: 1, demo: { steps: 2 }, completed: 1, failed: 1, lastStartedAt: at(30), durationMs: 80 },
      { agentId: 'other', runs: 1, demo: { steps: 1 }, completed: 1, failed: 0, durationMs: 10 },
    ],
  });
  expect(summarizeHistory(history, 'demo')).toMatchObject({
    runs: 2, statuses: { waiting: 2 }, agents: [{ agentId: 'original', runs: 2, demo: { steps: 4 } }],
  });
  expect(summarizeHistory(history, 'live').runs).toBe(0);
});

test('live proposal, receipt, approval, tool and interrupted attempt retain AF-09 partial totals', () => {
  const usage: Receipt = { input: 0, output: null, total: null, cost: '0.00', source: 'provider' };
  const live = detailHistory({
    ...run, id: 'live', live: true, example: false, status: 'failed',
    models: { live: true, bindings: { a: binding, b: { ...binding, agentId: undefined } } },
    events: [
      ...run.events.slice(0, 4),
      { seq: 5, nodeId: 'a', status: 'usage', usage, at: at(40) },
      { seq: 6, nodeId: 'a', status: 'waiting', at: at(50) },
      { seq: 7, nodeId: 'a', status: 'approved', at: at(800) },
      { seq: 8, nodeId: 'a', status: 'calling', message: 'tool', at: at(820) },
      { seq: 9, nodeId: 'a', status: 'completed', at: at(830) },
      { seq: 10, nodeId: 'b', status: 'failed', at: at(840) },
      { seq: 11, nodeId: null, status: 'failed', at: at(850) },
    ],
  });
  const example = detailHistory(run);
  const history = summarizeHistory([live, example], 'live');
  expect(history).toMatchObject({
    runs: 1, demo: null, agents: [{ agentId: 'original', runs: 1, durationMs: 20, live: { steps: 1 } }],
    live: { steps: 2, input: { value: '0', missing: 1 }, total: { value: null, missing: 2 }, cost: '0.00', unpriced: 1 },
  });
  expect(summarize([...live.usage, ...example.usage])).toEqual(history.live);
  expect(summarizeDemo([...live.usage, ...example.usage])).toEqual(summarizeDemo(example.usage));
});
