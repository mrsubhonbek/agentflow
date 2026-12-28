import { expect, test, vi } from 'vitest';
import { historyRun, type ExecutionStatus, type HistoryFacts, type ProviderKind, type Receipt } from '@agentflow/shared';
import type { Connections } from '../src/connections';
import { dashboardPeriod, dashboardSummary } from '../src/dashboard';
import { ExecutionStore } from '../src/execution.store';
import { ExecutionsController } from '../src/executions.controller';
import { Models } from '../src/models';

const period = dashboardPeriod(new Date('2024-03-01T01:00:00+02:00'));
const idle = { waiting: 0, queued: 0, running: 0 };

function run(id: string, createdAt: string, status: ExecutionStatus, duration: number,
  attempts: HistoryFacts['attempts'] = [], live = false) {
  const lastEventAt = new Date(Date.parse(createdAt) + duration).toISOString();
  return historyRun({ id, workflowId: 'w', createdAt, name: 'private name', status, rerunOf: null, live },
    { attempts, lastEventAt, phases: [{ at: createdAt, status: 'queued' }, { at: lastEventAt, status }] });
}

function step(agentId: string | null, kind: ProviderKind | null, receipt: Receipt | null = null): HistoryFacts['attempts'][number] {
  return {
    agentId, nodeId: 'private node', type: agentId ? 'agent' : 'llm', provider: 'private provider',
    kind, model: 'private model', receipt, characters: 5, startedAt: period.from, outcome: 'completed',
  };
}

test('30 UTC dates across leap day, zero buckets, and no fabricated rates or queue on an empty scope', () => {
  expect(period).toEqual({ timeZone: 'UTC', from: '2024-01-31T00:00:00.000Z', toExclusive: '2024-02-29T23:00:00.001Z' });
  const empty = dashboardSummary('live', period, [], idle, []);
  expect(empty).toMatchObject({
    runs: 0, successRate: null, averageDurationMs: null, waiting: 0, queue: { queued: 0, running: 0 },
    simulated: false, costs: { cost: null, coverage: 'empty' }, agents: [], providers: [], events: [],
  });
  expect(empty.activity).toHaveLength(30);
  expect(empty.activity.every(d => !d.runs && d.hours.length === 24 && d.hours.every(n => n === 0))).toBe(true);
  expect(empty.activity.at(-1)?.date).toBe('2024-02-29');
});

test('terminal metrics exclude queue and waiting; current counts also include older runs', () => {
  const history = [
    run('a', period.from, 'completed', 10), run('b', '2024-01-31T23:59:59.999Z', 'failed', 90),
    run('c', '2024-02-01T00:00:00.000Z', 'queued', 0), run('d', '2024-02-01T00:01:00.000Z', 'waiting', 4000),
    run('e', '2024-02-29T23:00:00.000Z', 'running', 0),
  ];
  const current = { queued: 1, running: 2, waiting: 3 };
  const summary = dashboardSummary('demo', period, history, current, []);
  expect(summary).toMatchObject({
    runs: 5, completed: 1, failed: 1, successRate: 0.5, averageDurationMs: 50, waiting: 3,
    queue: { queued: 1, running: 2 },
  });
  expect(summary.activity.map(d => d.runs)).toEqual([2, 2, ...Array(27).fill(0), 1]);
  expect(summary.activity[0].hours[0]).toBe(1);
  expect(summary.activity[0].hours[23]).toBe(1);
  expect(summary.activity[1].hours[0]).toBe(2);
  expect(summary.activity[29].hours[23]).toBe(1);
  expect(dashboardSummary('demo', period, history.slice(2), current, [])).toMatchObject({
    successRate: null, averageDurationMs: null,
  });
});

test('live provider groups preserve zero, partial and unknown; demo uses only synthetic units', () => {
  const zero: Receipt = { input: 0, output: 0, total: 0, cost: '0.00', source: 'provider' };
  const attempts = [
    step(null, 'openai', zero), step(null, 'openai'), step(null, 'ollama'),
    step(null, 'gemini', { ...zero, cost: '0.000004', source: 'estimate' }),
  ];
  const live = dashboardSummary('live', period, [run('a', period.from, 'failed', 0, attempts, true)], idle, []);
  expect(live).toMatchObject({
    averageDurationMs: 0, successRate: 0, simulated: false,
    costs: { steps: 4, cost: '0.000004', unpriced: 2, coverage: 'partial' },
    providers: [
      { kind: 'gemini', cost: '0.000004', coverage: 'complete' },
      { kind: 'ollama', cost: null, coverage: 'unknown' },
      { kind: 'openai', cost: '0.00', unpriced: 1, coverage: 'partial' },
    ],
  });
  const demo = dashboardSummary('demo', period, [run('b', period.from, 'completed', 500, [step(null, null)])], idle, []);
  expect(demo).toMatchObject({
    simulated: true, costs: { cost: '0.00007', coverage: 'complete' },
    providers: [{ kind: null, steps: 1, cost: '0.00007', unpriced: 0 }],
  });
});

test('top agents count distinct runs, not blocks or names, and break ties deterministically', () => {
  const steps = Array.from({ length: 12 }, (_, i) => step(`demo:agent:${11 - i}`, 'openai'));
  const target = step('demo:agent:z', 'gemini');
  const summary = dashboardSummary('demo', period, [
    run('a', period.from, 'completed', 1, [...steps, target, target]),
    run('b', period.from, 'completed', 2, [target]),
  ], idle, []);
  expect(summary.agents).toHaveLength(10);
  expect(summary.agents[0]).toMatchObject({ agentId: 'demo:agent:z', runs: 2, completed: 3 });
  expect(summary.agents[1].agentId).toBe('demo:agent:0');
  expect(JSON.stringify(summary)).not.toContain('private');
});

test('dashboard validates the scope, selects a single snapshot, and never forwards event payloads or DB errors', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [{
    ...idle, history: [], events: [{
      executionId: 'older', workflowId: 'workflow', seq: 42, status: 'approved', at: '2024-02-01T03:00:00+03:00',
      message: 'private', approval: { key: 'secret' }, result: 'private',
    }],
  }] });
  const db = { postgres: { query } } as unknown as Connections;
  const api = new ExecutionsController(new ExecutionStore(db, new Models(db)));
  for (const value of ['', 'all', 'LIVE', 'unknown']) expect(() => api.dashboard(value)).toThrow('Expected dashboard scope');
  expect(query).not.toHaveBeenCalled();
  expect((await api.dashboard()).events).toEqual([{
    executionId: 'older', workflowId: 'workflow', seq: 42, status: 'approved', at: '2024-02-01T00:00:00.000Z',
  }]);
  await api.dashboard('demo');
  await api.dashboard('live');
  expect(query.mock.calls.map(([, args]) => args.slice(0, 2))).toEqual([[true, false], [false, false], [false, true]]);
  query.mockRejectedValueOnce(new Error('secret'));
  await expect(api.dashboard('examples')).rejects.toMatchObject({
    status: 503, response: { message: 'Execution storage is unavailable.' },
  });
});
