import { expect, test } from 'vitest';
import { canResume, detailUsage, summarize, type ExecutionDetail, type ExecutionEvent } from '@agentflow/shared';
import { appendEvent, eventText, stepEvents } from '../src/execution.js';

const initial: ExecutionDetail = {
  id: 'run', workflowId: 'workflow', createdAt: '', name: 'Reports', rerunOf: null,
  status: 'running', graph: { nodes: [], edges: [] },
  events: [{ seq: 1, at: '', status: 'queued', nodeId: null }, { seq: 2, at: '', status: 'running', nodeId: null }],
};

test('partial model output replays once without replacing the running node status', () => {
  const start = appendEvent(initial, { seq: 3, at: '', status: 'running', nodeId: 'ask' });
  const delta: ExecutionEvent = { seq: 4, at: '', status: 'delta', nodeId: 'ask', message: 'Hello' };
  const run = appendEvent(start, delta);
  expect(eventText(delta)).toBe('Hello');
  expect(appendEvent(run, delta)).toBe(run);
  expect(stepEvents(run).get('ask')?.status).toBe('running');
  expect(run.status).toBe('running');
});

test('the MCP intent and text are visible once in the active stream until the terminal result', () => {
  const calling: ExecutionEvent = { seq: 3, at: '', status: 'calling', nodeId: 'send', message: 'post' };
  const delta: ExecutionEvent = { seq: 4, at: '', status: 'delta', nodeId: 'send', message: 'Published' };
  const run = appendEvent(appendEvent(initial, calling), delta);
  expect(appendEvent(run, calling)).toBe(run);
  expect(stepEvents(run).get('send')).toBe(calling);
  expect(run.events.slice(2).map(eventText)).toEqual(['post','Published']);
  const done = appendEvent(run, { seq: 5, at: '', status: 'completed', nodeId: 'send' });
  expect(stepEvents(done).get('send')?.status).toBe('completed');
});

test('a receipt does not change step status; SSE replay, approvals and tool dispatch do not multiply usage', () => {
  const graph = { nodes: ['agent','mcp','llm'].map((type, i) => ({
    id: `step${i}`, type: type as 'agent' | 'llm' | 'mcp', data: { label: type, config: {} }, position: { x: 0, y: 0 },
  })), edges: [] };
  const started = appendEvent({ ...initial, graph, live: true },
    { seq: 3, nodeId: 'step0', status: 'running', at: '2026-03-01T10:00:00Z' });
  const event: ExecutionEvent = { seq: 4, nodeId: 'step0', status: 'usage', at: '',
    usage: { input: 3, output: 1, total: 4, cost: '0.000001', source: 'estimate' } };
  let run = appendEvent(appendEvent(started, event), event);
  expect(stepEvents(run).get('step0')?.status).toBe('running');
  for (const status of ['waiting','approved','calling'] as const) {
    run = appendEvent(run, { seq: run.events.length + 1, nodeId: 'step0', status, at: '', message: 'tool' });
  }
  run = appendEvent(run, { seq: 8, nodeId: 'step1', status: 'running', at: '' });
  expect(summarize(detailUsage(run))).toMatchObject({ steps: 1, total: { value: '4', missing: 0 }, cost: '0.000001' });
});

test('unknowns remain missing beside genuine zeroes and exact reported and estimated subtotals', () => {
  const step = { nodeId: 'n', model: 'm', kind: 'openai' as const, provider: 'p' };
  const data = { input: 1, output: 0, total: 1 };
  expect(summarize([{ ...step, receipt: null }])).toMatchObject({ cost: null, total: { value: null, missing: 1 } });
  expect(summarize([
    { ...step, receipt: null },
    { ...step, receipt: { ...data, cost: '0.00', source: 'provider' } },
    { ...step, receipt: { ...data, cost: '0.1', source: 'provider' } },
    { ...step, receipt: { ...data, cost: '0.2', source: 'estimate' } },
  ])).toMatchObject({ steps: 4, cost: '0.30', actual: '0.10', estimate: '0.20', unpriced: 1,
    total: { value: '3', missing: 1 }, output: { value: '0', missing: 1 } });
});

test('replay ignores duplicate IDs, rejects gaps and only run events close the stream', () => {
  const event: ExecutionEvent = { seq: 3, at: '', nodeId: 'out', status: 'running' };
  const live = appendEvent(initial, event);
  expect(appendEvent(live, event)).toBe(live);
  expect(() => appendEvent(live, { ...event, seq: 5 })).toThrow('Missing execution event');
  const updated = appendEvent(live, { ...event, seq: 4, status: 'completed' });
  expect(updated.status).toBe('running');
  expect(stepEvents(updated).get('out')?.status).toBe('completed');
  expect(appendEvent(updated, { seq: 5, at: '', status: 'completed', nodeId: null }).status).toBe('completed');
  expect(initial.events).toHaveLength(2);
});

test('waiting stays subscribed; decision history survives the transition back to queued and running', () => {
  const events: ExecutionEvent[] = [
    { seq: 3, at: '', nodeId: 'gate', status: 'waiting' },
    { seq: 4, at: '', nodeId: null, status: 'waiting' },
    { seq: 5, at: '', nodeId: 'gate', status: 'approved' },
    { seq: 6, at: '', nodeId: null, status: 'queued' },
    { seq: 7, at: '', nodeId: null, status: 'running' },
    { seq: 8, at: '', nodeId: 'gate', status: 'completed' },
  ];
  let run = initial;
  for (const event of events) {
    run = appendEvent(run, event);
    expect(canResume(run.status)).toBe(true);
    expect(appendEvent(run, event)).toBe(run);
  }
  expect(stepEvents(run).get('gate')?.status).toBe('completed');
  expect(run.events.filter(e => e.status === 'approved')).toHaveLength(1);
  expect(canResume('failed')).toBe(false);
  expect(canResume('completed')).toBe(false);
});
