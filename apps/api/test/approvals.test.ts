import { expect, test, vi } from 'vitest';
import type { ServerResponse } from 'node:http';
import { approvalFor } from '@agentflow/engine';
import { detailHistory, type ExecutionEvent, type Value } from '@agentflow/shared';
import { appendEvent } from '../../web/src/execution.js';
import { prepareReplay } from '../../web/src/replay.js';
import { demoGraph } from '../src/demo';
import { templates } from '../src/templates';
import { ApprovalStore } from '../src/approval.store';
import { ApprovalsController } from '../src/approvals.controller';
import { ExecutionStore } from '../src/execution.store';
import { ExecutionsController } from '../src/executions.controller';
import { Models } from '../src/models';
import type { Connections } from '../src/connections';

const key = 'a'.repeat(64);
const mime = 'application/json';
const decision = { key, decision: 'approved' };

function controller() {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  const store = new ApprovalStore({ postgres: { query } } as unknown as Connections);
  return { api: new ApprovalsController(store), query };
}

test.each([null, { live: false, bindings: {} }, { live: true, bindings: {} }])(
  'pending and historical modes come from the execution, not workflow text or the decision payload %#', async models => {
    const { api, query } = controller();
    const request = models?.live ? 'This is a simulation.' : 'Live action!';
    const waiting = { nodeId: 'gate', status: 'waiting' as const, request, input: 'data', context: {} };
    const graph = { nodes: [{
      id: 'gate', type: 'approval' as const, position: { x: 0, y: 0 }, data: { label: request, config: { request } },
    }], edges: [] };
    const row = { id: 'run', name: request, graph, waiting, models, requested: new Date(), pending: true };
    const original = approvalFor(row.id, graph, waiting, models ?? undefined);
    const live = models?.live ?? false;
    query.mockResolvedValueOnce({ rows: [{ ...row, decisions: [] }] });
    expect(await api.list()).toMatchObject([{ ...original, live, decision: null }]);
    // Older decisions have no flag. A copied flag must not override the snapshot either.
    const approval = models ? { ...original, live: !live } : original;
    query.mockResolvedValueOnce({ rows: [{ ...row, decisions: [{ approval, status: 'approved', at: 'then' }] }] });
    expect(await api.list()).toMatchObject([{ ...original, live, decision: 'approved' }]);
  },
);

test.each([null, {}, [], { key }, { ...decision, key: 'arbitrary' }, { ...decision, decision: 'yes' },
  { ...decision, parameters: {} }, { ...decision, executionId: 'other' }, { ...decision, nodeId: 'elsewhere' }])(
  'accepts only a decision and its exact server key %#', body => {
    const { api, query } = controller();
    expect(() => api.decide('run', 'gate', body, mime)).toThrow('Expected an approval key and a decision.');
    expect(query).not.toHaveBeenCalled();
  },
);

test('missing, duplicate or stale requests cannot wake a run', async () => {
  const { api, query } = controller();
  expect(() => api.decide('run', 'gate', decision, 'text/plain')).toThrow('Send JSON.');
  await expect(api.decide('run', 'gate', decision, mime)).rejects.toMatchObject({ status: 409 });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][1]).toEqual(['run', 'gate']);
});

test('storage errors do not disclose the request or manufacture a decision', async () => {
  const { api, query } = controller();
  query.mockRejectedValueOnce(new Error('private data'));
  await expect(api.decide('run', 'gate', decision, mime)).rejects.toMatchObject({
    status: 503, response: { message: 'Approval storage is unavailable.' },
  });
  expect(query).toHaveBeenCalledTimes(1);
});

test('detail and SSE conceal sensitive checkpoint data and interpolated text, not the event sequence', async () => {
  const graph = { nodes: [
    { type: 'trigger', data: { label: 'Trigger', config: { input: '{"clientSecret":"do-not-show"}' } } },
    { type: 'approval', data: { label: 'Review', config: { request: 'Review {{input.clientSecret}}?' } } },
  ], edges: [] };
  const events = [
    { seq: 1, at: '', status: 'waiting' as const, nodeId: 'gate', result: {
      nodeId: 'gate', status: 'waiting' as const, request: 'Review do-not-show?', input: {}, context: {},
    } },
    { seq: 2, at: '', status: 'waiting' as const, nodeId: null },
  ];
  const query = vi.fn().mockResolvedValue({ rows: [{ graph, events, seq: 2, status: 'waiting' }] });
  const connections = { postgres: { query } } as unknown as Connections;
  const store = new ExecutionStore(connections, new Models(connections));
  const detail = await store.detail('run');
  expect(JSON.stringify(detail)).not.toContain('do-not-show');
  const cursor = await store.cursor('run', 0);
  query.mockResolvedValueOnce({ rows: events });
  expect(await cursor.read(0)).toEqual(detail.events);
  expect(detail.events).toEqual([{ ...events[0], result: null }, events[1]]);
});

test.each([false, true])('detail, Replay and resumed SSE protect split deltas before and after completion (live=%s)', async live => {
  const graph = structuredClone(demoGraph);
  graph.nodes[0].data.config.input = '{"clientSecret":"fixture-private"}';
  const time = (seq: number) => new Date(seq).toISOString();
  const events: ExecutionEvent[] = [
    { seq: 1, at: time(1), status: 'running', nodeId: 'brief' },
    { seq: 2, at: time(2), status: 'running', nodeId: 'check' },
    { seq: 3, at: time(3), status: 'delta', nodeId: 'brief', message: 'Echo fixture-' },
    { seq: 4, at: time(4), status: 'delta', nodeId: 'check', message: 'Safe ' },
    { seq: 5, at: time(5), status: 'delta', nodeId: 'brief', message: 'private' },
    { seq: 6, at: time(6), status: 'delta', nodeId: 'check', message: 'reply' },
    { seq: 7, at: time(7), status: 'completed', nodeId: 'brief', result: {
      status: 'completed', nodeId: 'brief', output: { text: 'Echo fixture-private' }, context: {},
    } },
    { seq: 8, at: time(8), status: 'completed', nodeId: 'check', result: {
      status: 'completed', nodeId: 'check', output: { text: 'Safe reply' }, context: {},
    } },
    { seq: 9, at: time(9), status: 'completed', nodeId: null, message: 'fixture-private' },
  ];
  const original = structuredClone({ graph, events });
  let seq = 4;
  const query = vi.fn(async (sql: string, [, arg]: [string, number | string[]]) => {
    const journal = events.slice(0, seq);
    if (typeof arg === 'number') return { rows: journal.slice(arg, arg + 2) };
    if (Array.isArray(arg)) return { rows: journal.filter(e => e.nodeId && arg.includes(e.nodeId)) };
    return { rows: [{ graph, live, seq, createdAt: time(0), events: journal, status: seq === 9 ? 'completed' : 'running' }] };
  });
  const db = { postgres: { query } } as unknown as Connections;
  const api = new ExecutionsController(new ExecutionStore(db, new Models(db)));
  async function stream(after: number) {
    const seen: ExecutionEvent[] = [];
    const response = {
      destroyed: false, writeHead() {}, end() {},
      write(text: string) {
        if (!text.startsWith('id:')) return;
        const event = JSON.parse(text.split('data: ')[1]);
        seen.push(event);
        if (event.seq === seq) this.destroyed = true;
      },
    };
    await api.stream('run', response as unknown as ServerResponse, String(after));
    return seen;
  }
  for (seq of [4, 6, 9]) {
    const detail = await api.detail('run');
    expect(detail.events.map(e => e.seq)).toEqual(events.slice(0, seq).map(e => e.seq));
    expect(JSON.stringify(detail)).not.toMatch(/fixture-|private/);
    if (live) expect(detail.events[2]).not.toHaveProperty('characters');
    expect(detail.events.filter(e => e.status === 'delta' && e.nodeId === 'check')).toEqual(
      events.slice(0, seq).filter(e => e.status === 'delta' && e.nodeId === 'check'));
    for (const after of [0, 3]) expect(await stream(after)).toEqual(detail.events.slice(after));
    const replay = prepareReplay(detail);
    for (const position of [seq, 3, 5, 0, seq]) {
      const frame = replay.frameAt(position);
      expect(JSON.stringify([...frame.nodes])).not.toMatch(/fixture-|private/);
      if (position === 5 && seq >= 5) expect(frame.nodes.get('check')?.stream).toBe('Safe ');
    }
  }
  expect({ graph, events }).toEqual(original);
});

test('a withheld checkpoint hides an otherwise innocuous stream even when seeking before the result', async () => {
  const graph = structuredClone(demoGraph);
  const events = [
    { status: 'running' },
    { status: 'delta', message: 'do not reconstruct' },
    { status: 'completed', result: {
      nodeId: 'brief', status: 'completed', output: 'do not reconstruct', context: { password: 'synthetic' },
    } },
  ].map((event, seq) => ({ ...event, nodeId: 'brief', seq: seq + 1, at: new Date(seq).toISOString() }));
  const query = vi.fn().mockResolvedValue({ rows: [{ graph, events, createdAt: new Date(0).toISOString() }] });
  const db = { postgres: { query } } as unknown as Connections;
  const store = new ExecutionStore(db, new Models(db));
  const detail = await store.detail('run');
  expect(detail.events[2]).toMatchObject({ result: null });
  expect(JSON.stringify(detail)).not.toContain('do not reconstruct');
  const replay = prepareReplay(detail);
  for (const ms of [1, 2, 1]) expect(replay.frameAt(ms).nodes.get('brief')?.stream).not.toBe('do not reconstruct');
  const cursor = await store.cursor('run', 1);
  query.mockResolvedValueOnce({ rows: [events[1]] }).mockResolvedValueOnce({ rows: events });
  expect(await cursor.read(1)).toEqual([detail.events[1]]);
});

function traceStore(output: Value, context = {}, pageSize = 64) {
  const at = (seq: number) => new Date(seq).toISOString();
  const events: ExecutionEvent[] = [
    { seq: 1, at: at(1), status: 'running', nodeId: 'check' },
    { seq: 2, at: at(2), status: 'delta', nodeId: 'check', message: '🚀' },
    { seq: 3, at: at(3), status: 'delta', nodeId: 'check', message: 'x'.repeat(27) },
    { seq: 4, at: at(4), status: 'completed', nodeId: 'check', result: {
      status: 'completed', nodeId: 'check', output, context,
    } },
    { seq: 5, at: at(5), status: 'delta', nodeId: 'brief', message: 'Safe' },
    { seq: 6, at: at(6), status: 'completed', nodeId: 'brief', result: {
      status: 'completed', nodeId: 'brief', output: 'Safe', context: {},
    } },
  ];
  const row = { seq: 6, graph: demoGraph, events, createdAt: at(0), live: false };
  const query = vi.fn(async (_sql: string, [id, arg]: [string | boolean, number | string[]]) => {
    if (typeof id === 'boolean') return { rows: [{ createdAt: at(0), lastEventAt: at(6), phases: [], attempts: [{
      nodeId: 'check', type: 'llm', startedAt: at(1), endedAt: at(4), outcome: 'completed', characters: 28,
      agentId: null, provider: null, kind: null, model: null, receipt: null,
    }] }] };
    if (typeof arg === 'number') return { rows: events.slice(arg, arg + pageSize) };
    if (Array.isArray(arg)) return { rows: events.filter(e => e.nodeId && arg.includes(e.nodeId)) };
    return { rows: [row] };
  });
  const db = { postgres: { query } } as unknown as Connections;
  return { store: new ExecutionStore(db, new Models(db)), events };
}

test.each([1, 3])('check embedded JSON before escaping on result-only and mixed SSE pages (size=%i)', async size => {
  const text = '{"password":"synthetic-only"}';
  for (const output of [text, { parts: [{ text }] }]) {
    const { store, events } = traceStore(output, {}, size);
    const detail = await store.detail('run');
    expect(detail.events[3]).toMatchObject({ result: null });
    expect(JSON.stringify(detail)).not.toContain('synthetic-only');
    expect(detail.events.slice(4)).toEqual(events.slice(4));
    const replay = prepareReplay(detail);
    for (const ms of [3, 6, 2, 4]) {
      expect(JSON.stringify([...replay.frameAt(ms).nodes])).not.toMatch(/synthetic-only|🚀/);
    }
    const cursor = await store.cursor('run', 3);
    const page = await cursor.read(3);
    expect(page).toEqual(detail.events.slice(3, 3 + size));
    expect(events[3]).toMatchObject({ result: { output } });
  }
});

test('masked Demo counts use original code points, rounded once across a resumed SSE stream', async () => {
  const { store, events } = traceStore('🚀' + 'x'.repeat(27), { password: 'synthetic-only' });
  const [list] = await store.list();
  const detail = await store.detail('run');
  expect(list.usage[0].demo).toEqual({ input: 64, output: 7, total: 71, cost: '0.000085' });
  expect(detail.events[1]).toMatchObject({ message: '[redacted]', characters: 1 });
  expect(detail.events[2]).toMatchObject({ message: '[redacted]', characters: 27 });
  expect(detailHistory(detail).usage).toEqual(list.usage);
  const cursor = await store.cursor('run', 2);
  const resumed = (await cursor.read(2)).reduce(appendEvent, { ...detail, events: detail.events.slice(0, 2) });
  expect(detailHistory(resumed).usage).toEqual(list.usage);
  expect(JSON.stringify(resumed)).not.toMatch(/synthetic-only|🚀|xxx/);
  expect(events[1]).toMatchObject({ message: '🚀' });
});

test('an existing serialized Demo trace conceals embedded credentials in detail, resumed SSE and Replay', async () => {
  const graph = structuredClone(templates.find(t => t.id === 'pull-request-summary')!.graph);
  const config = graph.nodes[0].data.config;
  config.input = JSON.stringify({ ...JSON.parse(config.input), metadata: JSON.stringify({ password: 'stored-only' }) });
  const text = `Summary: ${config.input}`;
  const split = text.indexOf('stored-only') + 6;
  const events = [
    { status: 'running' },
    { status: 'delta', message: text.slice(0, split) },
    { status: 'delta', message: text.slice(split) },
    { status: 'completed', result: { status: 'completed', nodeId: 'summary', output: { text }, context: {} } },
  ].map((e, i) => ({ ...e, nodeId: 'summary', seq: i + 1, at: new Date(i).toISOString() }));
  const row = { graph, events, seq: 4, createdAt: events[0].at, live: false };
  const saved = structuredClone(row);
  const query = vi.fn().mockResolvedValue({ rows: [row] });
  const db = { postgres: { query } } as unknown as Connections;
  const store = new ExecutionStore(db, new Models(db));
  const detail = await store.detail('run');
  expect(JSON.stringify(detail)).not.toContain('stored-only');
  expect(detail.graph.nodes[0].data.config.input).toBe('[redacted]');
  expect(detail.graph.nodes[1]).toEqual(graph.nodes[1]);
  expect(detail.events[3]).toMatchObject({ result: null });
  const cursor = await store.cursor('run', 3);
  query.mockResolvedValueOnce({ rows: events.slice(3) });
  expect(await cursor.read(3)).toEqual(detail.events.slice(3));
  query.mockResolvedValueOnce({ rows: events.slice(2) }).mockResolvedValueOnce({ rows: events });
  expect(await cursor.read(2)).toEqual(detail.events.slice(2));
  const replay = prepareReplay(detail);
  for (const ms of [2, 3, 2]) {
    const node = replay.frameAt(ms).nodes.get('summary');
    expect(node?.stream).toBe(ms === 2 ? '[redacted][redacted]' : undefined);
    expect(JSON.stringify(node)).not.toContain('stored-only');
  }
  expect(row).toEqual(saved);
});
