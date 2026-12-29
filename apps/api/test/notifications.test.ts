import { expect, test, vi } from 'vitest';
import type { Connections } from '../src/connections';
import { ExecutionStore } from '../src/execution.store';
import { ExecutionsController } from '../src/executions.controller';
import { Models } from '../src/models';

const at = new Date('2026-03-01T10:00:00Z');
function row(executionId: string, seq: number, status: string, node = false) {
  return {
    executionId, seq, at, status, node, example: false, live: false, historical: false, connectionFailed: false,
    name: 'private name', result: { input: 'private input', output: 'private response' },
    approval: { key: 'secret' }, models: { endpoint: 'private endpoint' }, message: 'ECONNREFUSED: private error',
  };
}
function controller(rows: ReturnType<typeof row>[]) {
  const query = vi.fn().mockResolvedValue({ rows });
  const db = { postgres: { query } } as unknown as Connections;
  return { api: new ExecutionsController(new ExecutionStore(db, new Models(db))), query };
}

test('one request per waiting node; only a worker start after approval signals resumption', async () => {
  const rows = [
    row('a', 2, 'running'), row('a', 4, 'waiting', true), row('a', 6, 'waiting', true),
    row('a', 7, 'waiting'), row('a', 8, 'approved', true), row('a', 9, 'queued'),
  ];
  const { api } = controller(rows);
  expect((await api.notifications()).map(n => [n.id, n.type])).toEqual([
    ['a:6', 'approval_required'], ['a:4', 'approval_required'],
  ]);
  rows.push(row('a', 10, 'running'), row('a', 11, 'completed', true), row('a', 12, 'waiting'),
    row('a', 13, 'rejected', true), row('a', 14, 'queued'), row('a', 15, 'running'),
    row('a', 16, 'failed', true), row('a', 17, 'failed'));
  const events = await api.notifications();
  expect(events.map(n => [n.id, n.type])).toEqual([
    ['a:17', 'failed'], ['a:10', 'resumed'], ['a:6', 'approval_required'], ['a:4', 'approval_required'],
  ]);
  expect(await api.notifications()).toEqual(events);
});

test('same timestamps do not merge runs or transfer a decision to a different execution', async () => {
  const { api } = controller([
    { ...row('a', 3, 'waiting', true), example: true, historical: true },
    { ...row('a', 4, 'approved', true), example: true },
    row('b', 2, 'running'), row('b', 3, 'completed'),
    { ...row('c', 3, 'completed'), live: true },
  ]);
  expect(await api.notifications()).toEqual([
    { id: 'a:3', executionId: 'a', seq: 3, type: 'approval_required', at: at.toISOString(), source: 'examples', historical: true },
    { id: 'b:3', executionId: 'b', seq: 3, type: 'completed', at: at.toISOString(), source: 'demo', historical: false },
    { id: 'c:3', executionId: 'c', seq: 3, type: 'completed', at: at.toISOString(), source: 'live', historical: false },
  ]);
});

test('only marked live step failures signal transport loss; no raw journal or provider fields leave the store', async () => {
  const { api, query } = controller([
    { ...row('a', 2, 'failed', true), connectionFailed: true },
    { ...row('b', 3, 'failed', true), live: true },
    { ...row('b', 4, 'failed', true), live: true, connectionFailed: true },
    { ...row('b', 5, 'failed'), live: true },
  ]);
  expect(await api.notifications()).toEqual([
    { id: 'b:5', executionId: 'b', seq: 5, type: 'failed', at: at.toISOString(), source: 'live', historical: false },
    { id: 'b:4', executionId: 'b', seq: 4, type: 'provider_connection_failed', at: at.toISOString(), source: 'live', historical: false },
  ]);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).not.toMatch(/e\.message|e\.approval|x\.graph|json_agg|SELECT \*/);
  query.mockRejectedValueOnce(new Error('private storage diagnosis'));
  await expect(api.notifications()).rejects.toMatchObject({
    status: 503, response: { message: 'Execution storage is unavailable.' },
  });
});
