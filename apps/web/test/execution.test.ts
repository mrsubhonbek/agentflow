import { expect, test } from 'vitest';
import { canResume, type ExecutionDetail, type ExecutionEvent } from '@agentflow/shared';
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
