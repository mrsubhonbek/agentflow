import { expect, test, vi } from 'vitest';
import { ApprovalStore } from '../src/approval.store';
import { ApprovalsController } from '../src/approvals.controller';
import { ExecutionStore } from '../src/execution.store';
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
  const query = vi.fn(async () => ({ rows: [{ graph: structuredClone(graph), events, seq: 2, status: 'waiting' }] }));
  const connections = { postgres: { query } } as unknown as Connections;
  const store = new ExecutionStore(connections, new Models(connections));
  const detail = await store.detail('run');
  expect(JSON.stringify(detail)).not.toContain('do-not-show');
  const cursor = await store.cursor('run', 0);
  expect(events.map(cursor.preview)).toEqual(detail.events);
  expect(detail.events).toEqual([{ ...events[0], result: null }, events[1]]);
});
