import { expect, test, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { approvalFor, executeWorkflow } from '@agentflow/engine';
import {
  demoCatalog, detailHistory, summarizeHistory, type Approval, type ExecutionDetail, type StepResult,
} from '@agentflow/shared';
import type { Connections } from '../src/connections';
import { dashboardPeriod, dashboardSummary } from '../src/dashboard';
import { demoWorkflows } from '../src/demo';
import { seedDemoHistory } from '../src/demo-history';
import { Models } from '../src/models';
import { ExecutionStore } from '../src/execution.store';
import { ExecutionsController } from '../src/executions.controller';
import { ApprovalStore } from '../src/approval.store';
import { ApprovalsController } from '../src/approvals.controller';

type Example = Pick<ExecutionDetail, 'id' | 'workflowId' | 'graph' | 'models' | 'status' | 'createdAt'> & {
  events: { at: string; seq: number; status: string; nodeId?: string; result?: StepResult; message?: string; approval?: Approval }[];
};

test('seed batches contain complete offline journeys, including real checkpoints and decisions', async () => {
  const rows = new Map<string, Example>();
  const write = vi.fn((sql: string, [data]: [string[] | string]) => {
    if (Array.isArray(data)) return { rows: [...rows.keys()].map(id => ({ id })) };
    expect(sql).toContain('INSERT INTO executions');
    expect(sql).toContain('INSERT INTO execution_events');
    const batch: Example[] = JSON.parse(data);
    expect(batch.length).toBeGreaterThan(1);
    for (const run of batch) {
      expect(rows.has(run.id)).toBe(false);
      rows.set(run.id, run);
    }
  });
  const client = { query: write } as unknown as PoolClient;
  const query = vi.fn();
  const models = new Models({ postgres: { query } } as unknown as Connections);
  const original = structuredClone(demoWorkflows);
  const now = Date.parse('2026-03-01T10:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'));
  const snapshots = vi.spyOn(models, 'snapshot');
  try {
    await seedDemoHistory(client, models);
    expect(rows.size).toBe(180);
    const calls = write.mock.calls.length;
    clock.mockReturnValue(now + 45 * 86_400_000);
    await seedDemoHistory(client, models);
    expect(write.mock.calls).toHaveLength(calls + 1);
    expect(snapshots).toHaveBeenCalledTimes(180);
    expect(query).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    network.mockRestore();
  }
  expect(demoWorkflows).toEqual(original);
  const days = new Map<string, number>();
  const durations = new Set<number>();
  const agents = new Set<string>();
  const outcomes = new Set<string>();
  const runs = [...rows.values()];
  const history = runs.map(run => detailHistory({
    ...run, example: true, live: false, name: '', rerunOf: null,
    events: run.events.map(e => ({ ...e, nodeId: e.nodeId ?? null })) as ExecutionDetail['events'],
  }));
  const summary = summarizeHistory(history, 'examples');
  expect(summary.runs).toBe(180);
  expect(summary.activity).toHaveLength(30);
  expect(summary.activity.reduce((total, d) => total + d.runs, 0)).toBe(180);
  expect(new Set(summary.agents.map(a => a.agentId))).toEqual(new Set(demoCatalog.agents.map(a => a.id)));
  expect(summary.demo?.steps).toBe(runs.reduce((count, r) => count + r.events.filter(e =>
    e.status === 'running' && r.graph.nodes.some(n => n.id === e.nodeId && ['llm', 'agent'].includes(n.type))).length, 0));
  expect(summary.live).toBeNull();
  const dashboard = dashboardSummary('examples', dashboardPeriod(new Date(now)), history, summary.statuses, []);
  expect(dashboard).toMatchObject({
    runs: 180, completed: 153, failed: 21, waiting: 6, successRate: 153 / 174,
    costs: { steps: 444, cost: summary.demo?.cost, coverage: 'complete' },
  });
  expect(dashboard.activity.map(({ date, hours }) => ({
    date, runs: hours.reduce((sum, n) => sum + n, 0),
  }))).toEqual(summary.activity);
  expect(dashboard.providers.reduce((sum, p) => sum + p.steps, 0)).toBe(summary.demo?.steps);
  expect(summarizeHistory(history, 'demo').runs).toBe(0);
  expect(new Set(runs.map(r => r.workflowId))).toEqual(new Set(demoWorkflows.map(w => w.id)));
  for (const { id, graph, events, models, createdAt, status } of runs) {
    const date = createdAt.slice(0, 10);
    days.set(date, (days.get(date) ?? 0) + 1);
    expect(Date.parse(createdAt)).toBeGreaterThan(now - 30 * 86_400_000);
    expect(models?.live).not.toBe(true);
    for (const binding of Object.values(models?.bindings ?? {})) {
      if (binding.agent) agents.add(binding.agentId!);
    }
    const last = events.at(-1)!;
    durations.add(Date.parse(last.at) - Date.parse(createdAt));
    expect(events[0]).toMatchObject({ status: 'queued', at: createdAt });
    expect(last.status).toBe(status);
    expect(Date.parse(last.at)).toBeLessThan(now);
    expect(events.every((e, i) => e.seq === i + 1 && (!i || e.at > events[i-1].at))).toBe(true);
    expect(events.some(e => e.status === 'usage' || e.status === 'calling')).toBe(false);
    const decision = events.find(e => e.approval);
    outcomes.add(decision?.status ?? status);
    const gate = events.find(e => e.result?.status === 'waiting')?.result;
    if (gate?.status === 'waiting') {
      const request = approvalFor(id, graph, gate, models ?? undefined);
      const action = request.actions[0].id;
      const start = events.find(e => e.nodeId === action && e.status === 'running');
      if (decision) {
        expect(decision.approval).toEqual(request);
        expect(events.slice(decision.seq, decision.seq + 2).map(e => e.status)).toEqual(['queued', 'running']);
        expect(status).toBe(decision.status === 'approved' ? 'completed' : 'failed');
      } else {
        expect(status).toBe('waiting');
        const checkpoints = new Map(events.flatMap(e => e.result ? [[e.result.nodeId, e.result] as const] : []));
        const resumed = await executeWorkflow(graph, {
          models: models ?? undefined, checkpoints, approvals: { executionId: id, decisions: new Map([[request.key, 'approved']]) },
        });
        expect(resumed.status).toBe('completed');
      }
      if (decision?.status === 'approved') expect(start!.seq).toBeGreaterThan(decision.seq);
      else expect(start).toBeUndefined();
    }
    const starts = events.filter(e => e.nodeId && e.status === 'running');
    expect(new Set(starts.map(e => e.nodeId)).size).toBe(starts.length);
    for (const start of starts) {
      const node = graph.nodes.find(n => n.id === start.nodeId)!;
      for (const edge of graph.edges.filter(e => e.target === node.id)) {
        expect(events.some(e => e.nodeId === edge.source && e.status === 'completed' && e.seq < start.seq)).toBe(true);
      }
      if (node.type !== 'agent' && node.type !== 'llm') continue;
      const end = events.find(e => e.nodeId === node.id && e.status === 'completed')!;
      const chunks = events.filter(e => e.nodeId === node.id && e.status === 'delta');
      expect(chunks.every(e => e.seq > start.seq && e.seq < end.seq)).toBe(true);
      expect(end.result).toMatchObject({ output: { simulated: true, text: chunks.map(e => e.message).join('') } });
    }
    const siblings = graph.edges.filter(e => e.source === 'start');
    if (siblings.length > 1) {
      const branch = events.filter(e => siblings.some(s => s.target === e.nodeId));
      expect(branch.slice(0, siblings.length).every(e => e.status === 'running')).toBe(true);
    }
  }
  expect(agents).toEqual(new Set(demoCatalog.agents.map(a => a.id)));
  expect(days.size).toBe(30);
  expect(new Set(days.values()).size).toBeGreaterThan(3);
  expect(durations.size).toBeGreaterThan(30);
  expect(outcomes).toEqual(new Set(['approved', 'completed', 'rejected', 'failed', 'waiting']));
});

test('both lists default to user data and require explicit opt-in for examples', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const db = { postgres: { query } } as unknown as Connections;
  const runs = new ExecutionsController(new ExecutionStore(db, new Models(db)));
  const approvals = new ApprovalsController(new ApprovalStore(db));
  for (const api of [runs, approvals]) {
    await api.list();
    await api.list('false');
    await api.list('true');
    expect(query.mock.calls.map(([, values]) => values)).toEqual([[false], [false], [true]]);
    expect(query.mock.calls[0][0]).toContain('x.example=$1');
    if (api === runs) expect(query.mock.calls[0][0]).not.toMatch(/json_agg|\.result/);
    query.mockClear();
  }
});
