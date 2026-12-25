import { expect, test, vi } from 'vitest';
import type { Connections } from '../src/connections';
import { ExecutionStore } from '../src/execution.store';
import { Models } from '../src/models';
import { ExecutionsController } from '../src/executions.controller';

const draft = {
  nodes: [{ id: 'start', type: 'trigger', data: { label: 'Start', config: { input: '' } }, position: { x: 0, y: 0 } }],
  edges: [],
};
const json = 'application/json';

function controller(matches = true) {
  const query = vi.fn(async () => ({ rows: [{ graph: draft, matches }] }));
  const connections = { postgres: { query } } as unknown as Connections;
  return { api: new ExecutionsController(new ExecutionStore(connections, new Models(connections))), query };
}

test('preflight rejects a stored draft before any insert, with a block-specific issue', async () => {
  const { api, query } = controller();
  await expect(api.start('workflow', {}, json)).rejects.toMatchObject({
    status: 400, response: {
      issues: expect.arrayContaining([expect.objectContaining({ code: 'setting', nodeId: 'start' })]),
    },
  });
  expect(query).toHaveBeenCalledTimes(1);
});

test('stale editor snapshots are not substituted for the saved workflow', async () => {
  const { api, query } = controller(false);
  await expect(api.start('workflow', { graph: draft }, json)).rejects.toMatchObject({ status: 409 });
  expect(query).toHaveBeenCalledTimes(1);
});

test('launch accepts neither decisions nor checkpoints, and reruns accept no replacement graph', () => {
  const { api, query } = controller();
  for (const body of [{ approved: true }, { checkpoints: [] }, { graph: draft, permissions: ['allowed'] }]) {
    expect(() => api.start('workflow', body, json)).toThrow('Invalid execution request.');
    expect(() => api.rerun('execution', body, json)).toThrow('Invalid execution request.');
  }
  expect(() => api.rerun('execution', { graph: draft }, json)).toThrow('Invalid execution request.');
  expect(() => api.start('workflow', {}, 'text/plain')).toThrow('Send JSON.');
  expect(query).not.toHaveBeenCalled();
});

test('database failure is not presented as a queued execution or exposed in the response', async () => {
  const { api, query } = controller();
  query.mockRejectedValueOnce(new Error('private database details'));
  await expect(api.rerun('execution', {}, json)).rejects.toMatchObject({
    status: 503, response: { message: 'Execution storage is unavailable.' },
  });
  expect(query).toHaveBeenCalledTimes(1);
});
