import { expect, test } from 'vitest';
import { detailHistory, type ExecutionDetail, type ExecutionEvent, type Value } from '@agentflow/shared';
import { demoGraph } from '../../api/src/demo.js';
import { prepareReplay, replaySpeeds } from '../src/replay.js';

type Entry<T = ExecutionEvent> = T extends ExecutionEvent ? Omit<T, 'seq' | 'at'> : never;
const at = (ms: number) => new Date(ms).toISOString();
function trace(...rows: [number, Entry][]): ExecutionDetail {
  return {
    id: 'run', workflowId: 'old', name: 'Snapshot', createdAt: at(0), rerunOf: null,
    graph: structuredClone(demoGraph), status: 'completed',
    events: rows.map(([ms, event], i) => ({ ...event, seq: i + 1, at: at(ms) })),
  };
}
function done(nodeId: string, output: Value, branch?: 'true' | 'false'): Entry {
  return { nodeId, status: 'completed', result: { nodeId, status: 'completed', output, context: {}, branch } };
}

test('empty and zero-duration snapshots do not inherit the final run status before its event', () => {
  const empty = prepareReplay(trace());
  expect(empty.durationMs).toBe(0);
  expect(empty.frameAt(10)).toMatchObject({ status: 'queued', positionMs: 0, activeMs: 0, waitingMs: 0, events: [] });
  const instant = prepareReplay(trace([0, { nodeId: null, status: 'running' }], [0, { nodeId: null, status: 'completed' }]));
  expect(instant.frameAt(0, 1).status).toBe('running');
  expect(instant.frameAt(0).status).toBe('completed');
});

test('seek in either direction uses only the visible seq prefix, even at tied times and after duplicate delivery', () => {
  const run = trace(
    [0, { nodeId: null, status: 'queued' }],
    [10, { nodeId: null, status: 'running' }],
    [15, { nodeId: 'brief', status: 'running' }],
    [20, { nodeId: 'brief', status: 'delta', message: 'A' }],
    [20, { nodeId: 'brief', status: 'delta', message: 'B' }],
    [19, { nodeId: 'brief', status: 'usage', usage: { input: 1, output: 1, total: 2, cost: null, source: 'unknown' } }],
    [30, done('brief', 'future result')],
    [30, { nodeId: null, status: 'completed' }],
  );
  run.events.reverse();
  run.events.push(run.events[4]);
  run.graph.nodes[0].data.label = 'Historical label';
  const original = structuredClone(run);
  const replay = prepareReplay(run);
  expect(replay.graph).toEqual(run.graph);
  expect(replay.moments.map(m => m.offsetMs)).toEqual([0, 10, 15, 20, 20, 20, 30, 30]);
  expect(replay.frameAt(-1)).toMatchObject({ status: 'queued', positionMs: 0 });
  const middle = replay.frameAt(20);
  expect(middle.nodes.get('brief')).toMatchObject({ status: 'running', stream: 'AB', durationMs: 5 });
  expect(middle.events.map(e => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(replay.frameAt(30, 7).status).toBe('running');
  const end = replay.frameAt(100);
  expect(end).toMatchObject({ positionMs: 30, status: 'completed', activeMs: 20 });
  expect(end.nodes.get('brief')?.stream).toBeUndefined();
  expect(end.nodes.get('brief')?.step?.result).toMatchObject({ output: 'future result' });
  expect(replay.frameAt(20, 4).nodes.get('brief')?.stream).toBe('A');
  expect(replay.frameAt(14).nodes.get('brief')).toEqual({ status: 'pending' });
  expect(replay.frameAt(20)).toEqual(middle);
  expect(replay.frameAt(30)).toEqual(end);
  expect(run).toEqual(original);
});

test('a skipped port contributes no data, and competing inputs are not guessed from completion order', () => {
  const run = trace(
    [0, { nodeId: null, status: 'running' }],
    [1, done('check', 'first')],
    [2, done('brief', 'second')],
    [3, { nodeId: 'join', status: 'running' }],
  );
  run.graph.nodes.find(n => n.id === 'join')!.data.config.strategy = 'any';
  expect(prepareReplay(run).frameAt(3).nodes.get('join')?.input).toBeUndefined();
  run.events[2] = { seq: 3, at: at(2), nodeId: 'brief', status: 'skipped' };
  const frame = prepareReplay(run).frameAt(3);
  expect(frame.nodes.get('join')?.input).toEqual({ b: 'first' });
  expect(frame.activeEdgeIds).toEqual(new Set(['check-join']));
});

test('parallel streams, active edges and port inputs depend on recorded time, not playback speed', () => {
  const run = trace(
    [0, { nodeId: null, status: 'running' }],
    [5, done('split', { value: 42 })],
    [8, { nodeId: 'brief', status: 'running' }],
    [10, { nodeId: 'check', status: 'running' }],
    [15, { nodeId: 'check', status: 'delta', message: 'right' }],
    [16, { nodeId: 'brief', status: 'delta', message: 'left' }],
    [24, done('check', null)],
    [30, done('brief', false)],
    [31, { nodeId: 'join', status: 'running' }],
    [39, done('join', { a: false, b: null })],
    [40, { nodeId: null, status: 'completed' }],
  );
  const { frameAt, advance } = prepareReplay(run);
  const both = frameAt(20);
  expect(both.nodes.get('brief')).toMatchObject({ stream: 'left', durationMs: 12, input: { value: 42 } });
  expect(both.nodes.get('check')).toMatchObject({ stream: 'right', durationMs: 10 });
  expect(both.activeEdgeIds).toEqual(new Set(['split-brief', 'split-check']));
  expect(frameAt(24).activeEdgeIds).toEqual(new Set(['split-brief']));
  expect(frameAt(30).nodes.get('join')?.input).toBeUndefined();
  expect(frameAt(31).activeEdgeIds).toEqual(new Set(['brief-join', 'check-join']));
  expect(frameAt(31).nodes.get('join')?.input).toEqual({ a: false, b: null });
  expect(frameAt(40).activeMs).toBe(40);
  expect(frameAt(40).nodes.get('check')?.durationMs).toBe(14);
  expect(replaySpeeds).toEqual([0.5, 1, 2, 4]);
  for (const speed of replaySpeeds) {
    const position = advance(8, 12 / speed, speed);
    expect(frameAt(position)).toEqual(both);
    expect(advance(position, 0, speed)).toBe(position);
    expect(advance(position, 100, speed)).toBe(40);
  }
});

const gate: [number, Entry][] = [
  [0, { nodeId: null, status: 'running' }],
  [10, done('route', 'draft', 'true')],
  [11, { nodeId: 'draft', status: 'skipped' }],
  [12, { nodeId: 'review', status: 'running' }],
  [15, { nodeId: 'review', status: 'waiting',
    result: { status: 'waiting', nodeId: 'review', request: 'Send?', input: 'draft', context: {} } }],
  [16, { nodeId: 'post', status: 'blocked' }],
  [20, { nodeId: null, status: 'waiting' }],
];

test('approval resumes a blocked path without a second gate start; calling and deltas are not new executions', () => {
  const run = trace(...gate,
    [120, { nodeId: 'review', status: 'approved' }],
    [120, { nodeId: null, status: 'queued' }],
    [130, { nodeId: null, status: 'running' }],
    [132, done('review', 'draft')],
    [135, { nodeId: 'post', status: 'running' }],
    [140, { nodeId: 'post', status: 'calling', message: 'post' }],
    [142, { nodeId: 'post', status: 'delta', message: 'ok' }],
    [145, done('post', 'ok')],
    [150, { nodeId: null, status: 'completed' }],
  );
  const { frameAt } = prepareReplay(run);
  expect(frameAt(12).activeEdgeIds).toEqual(new Set(['route-review']));
  expect(frameAt(12).nodes.get('draft')).toMatchObject({ status: 'skipped' });
  const wait = frameAt(70);
  expect(wait).toMatchObject({ status: 'waiting', waitingMs: 50, activeMs: 20 });
  expect(wait.nodes.get('review')).toMatchObject({ input: 'draft', status: 'waiting', waitingMs: 55 });
  expect(wait.nodes.get('review')?.decision).toBeUndefined();
  expect(wait.nodes.get('post')?.status).toBe('blocked');
  expect(wait.activeEdgeIds.size).toBe(0);
  expect(frameAt(120, 8).status).toBe('waiting');
  expect(frameAt(120).status).toBe('queued');
  expect(frameAt(120).nodes.get('review')?.status).toBe('approved');
  expect(frameAt(142).nodes.get('post')).toMatchObject({ status: 'calling', stream: 'ok', input: 'draft' });
  expect(frameAt(142).activeEdgeIds).toEqual(new Set(['review-post']));
  const end = frameAt(150);
  expect(end.nodes.get('review')).toMatchObject({ decision: 'approved', status: 'completed', waitingMs: 105, durationMs: 120 });
  expect(end.activeEdgeIds.size).toBe(0);
  const { status, activeMs, waitingMs } = detailHistory(run);
  expect(end).toMatchObject({ status, activeMs, waitingMs });
  expect(frameAt(70)).toEqual(wait);
});

test('rejection, node failure and run failure are distinct; a waiting history stops at its last event', () => {
  const open = prepareReplay(trace(...gate));
  expect(open.frameAt(Infinity)).toMatchObject({ status: 'waiting', positionMs: 20 });
  const { frameAt } = prepareReplay(trace(...gate,
    [50, { nodeId: 'review', status: 'rejected' }],
    [51, { nodeId: null, status: 'queued' }],
    [52, { nodeId: null, status: 'running' }],
    [53, { nodeId: 'review', status: 'failed',
      result: { nodeId: 'review', status: 'failed', message: 'Rejected by reviewer.' } }],
    [54, { nodeId: null, status: 'failed', message: 'Run stopped' }],
  ));
  expect(frameAt(50).nodes.get('review')?.status).toBe('rejected');
  expect(frameAt(53).status).toBe('running');
  expect(frameAt(53).message).toBeUndefined();
  const end = frameAt(54);
  expect(end).toMatchObject({ status: 'failed', message: 'Run stopped' });
  expect(end.nodes.get('review')).toMatchObject({ status: 'failed', decision: 'rejected', step: { result: { message: 'Rejected by reviewer.' } } });
  expect(end.nodes.get('post')?.status).toBe('blocked');
  expect(frameAt(49).nodes.get('review')?.decision).toBeUndefined();
});

test('never fill masked or missing inputs from graph settings, deltas, later results or hidden routes', () => {
  const { frameAt } = prepareReplay(trace(
    [0, { nodeId: null, status: 'running' }],
    [1, { nodeId: 'start', status: 'completed', result: null }],
    [2, { nodeId: 'release', status: 'running' }],
    [3, done('split', { hidden: ['[redacted]'] })],
    [4, { nodeId: 'brief', status: 'running' }],
    [5, { nodeId: 'brief', status: 'delta', message: 'preview' }],
    [6, { nodeId: 'brief', status: 'completed', result: null }],
    [7, done('check', 'right')],
    [8, { nodeId: 'join', status: 'running' }],
    [9, { nodeId: 'route', status: 'completed', result: null }],
    [10, { nodeId: 'review', status: 'running' }],
    [11, { nodeId: 'review', status: 'waiting', result: null }],
    [12, done('review', 'later')],
  ));
  const frame = frameAt(10);
  for (const id of ['release', 'brief', 'join', 'review']) expect(frame.nodes.get(id)?.input).toBeUndefined();
  expect(frame.activeEdgeIds.has('route-review')).toBe(false);
  expect(frame.nodes.get('brief')?.stream).toBeUndefined();
  expect(frameAt(11).nodes.get('review')?.input).toBeUndefined();
  expect(frameAt(11).nodes.get('post')?.input).toBeUndefined();
  const masked = prepareReplay(trace(...gate.slice(0, 4), [15, { nodeId: 'review', status: 'waiting', result: null }]));
  expect(masked.frameAt(15).nodes.get('review')?.input).toBeUndefined();
});

test('a failed parallel branch neither terminates its sibling nor reveals the failure ahead of time', () => {
  const { frameAt } = prepareReplay(trace(
    [0, { nodeId: null, status: 'running' }],
    [1, done('split', 'request')],
    [2, { nodeId: 'brief', status: 'running' }],
    [2, { nodeId: 'check', status: 'running' }],
    [4, { nodeId: 'brief', status: 'failed', result: { nodeId: 'brief', status: 'failed', message: 'Interrupted' } }],
    [6, done('check', 'ok')],
    [7, { nodeId: 'join', status: 'blocked' }],
    [8, { nodeId: null, status: 'failed' }],
  ));
  expect(frameAt(5).activeEdgeIds).toEqual(new Set(['split-check']));
  expect(frameAt(5).nodes.get('brief')).toMatchObject({ status: 'failed', durationMs: 2 });
  expect(frameAt(8).nodes.get('join')?.input).toBeUndefined();
  expect(frameAt(3).nodes.get('brief')?.step?.result).toBeUndefined();
});
