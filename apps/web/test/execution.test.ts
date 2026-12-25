import { expect, test } from 'vitest';
import type { ExecutionDetail, ExecutionEvent } from '@agentflow/shared';
import { appendEvent, stepEvents } from '../src/execution.js';

const initial: ExecutionDetail = {
  id: 'run', workflowId: 'workflow', createdAt: '', name: 'Reports', rerunOf: null,
  status: 'running', graph: { nodes: [], edges: [] },
  events: [{ seq: 1, at: '', status: 'queued', nodeId: null }, { seq: 2, at: '', status: 'running', nodeId: null }],
};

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
