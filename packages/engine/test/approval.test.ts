import { expect, test, vi } from 'vitest';
import { approvalFor, approvalMask, executeWorkflow, type StepResult, type Task } from '../src';
import { chain, edge, fork, node } from './graphs';

const waiting = {
  nodeId: 'gate', status: 'waiting' as const, request: 'Check 7',
  input: { review: true, score: 7 }, context: { workspace: 'Demo' },
};
const review = () => chain(node('gate', 'approval'), node('send', 'mcp', { tool: 'send:{{input.score}}' }));

test('one identity per run, gate and concrete operation, independent of JSON key order or layout', () => {
  const graph = review();
  const request = approvalFor('run', graph, waiting);
  expect(request.actions).toEqual([
    { id: 'send', label: 'send', type: 'mcp', port: 'in', parameters: { tool: 'send:7' } },
  ]);
  expect(request.request).toBe('Check 7');
  graph.nodes.reverse();
  graph.nodes[0].position.x = 50;
  expect(approvalFor('run', graph, { ...waiting, input: { score: 7, review: true } }).key).toBe(request.key);
  expect(approvalFor('another', graph, waiting).key).not.toBe(request.key);
  expect(approvalFor('run', graph, { ...waiting, context: { workspace: 'Other' } }).key).not.toBe(request.key);
  expect(approvalFor('run', graph, { ...waiting, input: { score: 8 } }).key).not.toBe(request.key);
  graph.nodes.find(n => n.id === 'send')!.data.config.tool = 'send:7';
  expect(approvalFor('run', graph, waiting).key).toBe(request.key);
  graph.nodes.find(n => n.id === 'send')!.data.config.tool = 'publish:{{input.score}}';
  expect(approvalFor('run', graph, waiting).key).not.toBe(request.key);
});

test('redacts nested credentials before rendering request and action; hidden changes still invalidate the grant', () => {
  const graph = chain(node('gate', 'approval', { request: 'Check {{input.clientSecret}}' }),
    node('send', 'llm', { prompt: '{{input.clientSecret}} in {{context.profile.password}}' }));
  const data = {
    ...waiting, input: { clientSecret: 'example-private-value', channel: 'demo' },
    context: { profile: { password: 'private-pass' }, headers: [{ value: 'Bearer private-test' }] },
  };
  const first = approvalFor('run', graph, data);
  expect(JSON.stringify(first)).not.toContain('private');
  expect(first.input).toMatchObject({ channel: 'demo', clientSecret: '[redacted]' });
  expect(first.actions[0].parameters.prompt).toBe('[redacted] in [redacted]');
  data.input.clientSecret = 'other-private-value';
  expect(approvalFor('run', graph, data).key).not.toBe(first.key);
});

test('masks private values already interpolated by an earlier Demo task', async () => {
  const graph = chain(node('draft', 'agent', { instructions: 'Draft {{input.clientSecret}}' }),
    node('gate', 'approval', { request: 'Send {{input.text}}?' }),
    node('send', 'mcp', { tool: 'send {{input.text}}' }));
  graph.nodes[0].data.config.input = '{"clientSecret":"not-for-display"}';
  const gate = (await executeWorkflow(graph)).steps[2];
  if (gate.status !== 'waiting') throw new Error('Expected waiting');
  expect(gate.request).toContain('not-for-display');
  expect(JSON.stringify(approvalFor('run', graph, gate))).not.toContain('not-for-display');
});

test('embedded JSON in trigger and context arrays protects raw, escaped and partially streamed values', () => {
  const secret = 'fixture-"quoted"\\line\nend';
  const metadata = JSON.stringify([{ password: secret, title: 'Release notes' }]);
  const input = JSON.stringify({ metadata });
  const text = JSON.stringify([JSON.stringify({ records: [JSON.stringify({ api_key: 'context-only' })] })]);
  const graph = chain(node('profile', 'context', { text }));
  graph.nodes[0].data.config.input = input;
  const mask = approvalMask(graph);
  const escaped = (value: string) => JSON.stringify(value).slice(1, -1);
  for (const value of [secret, escaped(secret), escaped(escaped(secret)), 'context-only']) {
    expect(mask(`Echo ${value}`)).toBe('[redacted]');
    expect(mask(`Echo ${value.slice(0, -1)}`, true)).toBe('[redacted]');
  }
  for (const value of [input, text, `Summary: ${input}`]) expect(mask(value)).toBe('[redacted]');
  expect(mask('Release notes')).toBe('Release notes');
  const safe = JSON.stringify({ metadata: JSON.stringify([{ title: 'Release notes' }]) });
  expect(mask(safe)).toBe(safe);
});

test('embedded JSON stops at ordinary scalars and malformed text without skipping deep siblings', () => {
  const graph = chain(node('clientSecret', 'context', { text: '1.2e4' }));
  const record = JSON.stringify({ clientSecret: 'deep-value' });
  const data = JSON.stringify(['', 'null', 'true', '42', '"label"', '{not JSON', '{"password":"truncated"', JSON.stringify(record)]);
  graph.nodes[0].data.config.input = '['.repeat(900) + data + ']'.repeat(900);
  const mask = approvalMask(graph);
  expect(mask('Echo 12000')).toBe('[redacted]');
  expect(mask('Echo deep-value')).toBe('[redacted]');
  expect(mask('Echo ' + JSON.stringify('{"password":"truncated"'))).toBe('[redacted]');
  expect(mask('label 42 true null {not JSON')).toBe('label 42 true null {not JSON');
});

test('a stale decision cannot authorize changed action parameters; identical delivery reuses durable results', async () => {
  const graph = review();
  const checkpoints = new Map<string, StepResult>();
  const decisions = new Map<string, 'approved'>();
  const executeTask = vi.fn(({ node }: Task) => node.data.config.tool);
  const options = {
    checkpoints, executeTask, approvals: { executionId: 'one', decisions },
    async onResult(step: StepResult) { checkpoints.set(step.nodeId, step); },
  };
  const first = await executeWorkflow(graph, options);
  const gate = first.steps[1];
  if (gate.status !== 'waiting') throw new Error('Expected waiting');
  decisions.set(approvalFor('one', graph, gate).key, 'approved');
  graph.nodes[2].data.config.tool = 'publish';
  expect((await executeWorkflow(graph, options)).status).toBe('waiting');
  expect(executeTask).not.toHaveBeenCalled();
  decisions.set(approvalFor('one', graph, gate).key, 'approved');
  const resumed = await executeWorkflow(graph, options);
  expect(resumed.status).toBe('completed');
  expect(await executeWorkflow(graph, options)).toEqual(resumed);
  expect(executeTask).toHaveBeenCalledTimes(1);
  expect((await executeWorkflow(graph, { ...options, checkpoints: new Map(), approvals: { executionId: 'two', decisions } })).status)
    .toBe('waiting');
  expect(executeTask).toHaveBeenCalledTimes(1);
});

test('a completed gate checkpoint is not a transferable permission for a pending action', async () => {
  const graph = review();
  const task = vi.fn(() => 'sent');
  const approvals = { executionId: 'original', decisions: new Map<string, 'approved'>() };
  const previous = await executeWorkflow(graph);
  const wait = previous.steps[1];
  if (wait.status !== 'waiting') throw new Error('Expected waiting');
  approvals.decisions.set(approvalFor('original', graph, wait).key, 'approved');
  const completed = await executeWorkflow(graph, { approvals });
  const checkpoints = new Map(completed.steps.slice(0, 2).map(step => [step.nodeId, step]));
  const options = { checkpoints, approvals, executeTask: task };
  expect((await executeWorkflow(graph, { checkpoints, executeTask: task })).status).toBe('waiting');
  const changed = structuredClone(graph);
  changed.nodes[2].data.config.tool = 'publish';
  expect((await executeWorkflow(changed, options)).status).toBe('waiting');
  expect((await executeWorkflow(graph, { ...options, approvals: { ...approvals, executionId: 'new' } })).status)
    .toBe('waiting');
  expect(task).not.toHaveBeenCalled();
  expect((await executeWorkflow(graph, options)).status).toBe('completed');
  expect(task).toHaveBeenCalledTimes(1);
});

test('changed parent data is presented again instead of forwarding stale gate output', async () => {
  const graph = review();
  const approvals = { executionId: 'original', decisions: new Map<string, 'approved'>() };
  const checkpoints = new Map<string, StepResult>([
    ['start', { nodeId: 'start', status: 'completed', output: { score: 8 }, context: waiting.context }],
    ['gate', { nodeId: 'gate', status: 'completed', output: waiting.input, context: waiting.context }],
  ]);
  approvals.decisions.set(approvalFor('original', graph, waiting).key, 'approved');
  const task = vi.fn(({ input }: Task) => input);
  const options = { checkpoints, approvals, executeTask: task };
  const gate = (await executeWorkflow(graph, options)).steps[1];
  if (gate.status !== 'waiting') throw new Error('Expected waiting');
  expect(task).not.toHaveBeenCalled();
  expect(gate.request).toBe('Check 8');
  approvals.decisions.set(approvalFor('original', graph, gate).key, 'approved');
  expect((await executeWorkflow(graph, options)).steps[2]).toMatchObject({ status: 'completed', output: { score: 8 } });
  expect(task).toHaveBeenCalledTimes(1);
});

test('reject only blocks its descendants, leaving a separate approval actionable without bypassing Merge any', async () => {
  const graph = fork('parallel', 'any');
  const checkpoints = new Map<string, StepResult>();
  const decisions = new Map<string, 'approved' | 'rejected'>();
  for (const [task, port] of [['left', 'a'], ['right', 'b']]) {
    const gate = `${task}-gate`;
    graph.nodes.push(node(gate, 'approval'));
    graph.edges = graph.edges.filter(e => e.target !== task);
    graph.edges.push(edge('split', gate, port), edge(gate, task));
  }
  const calls: string[] = [];
  const options = {
    checkpoints, approvals: { executionId: 'run', decisions },
    executeTask({ node }: Task) { calls.push(node.id); return node.id; },
    async onResult(step: StepResult) { checkpoints.set(step.nodeId, step); },
  };
  const first = await executeWorkflow(graph, options);
  const keys = new Map(first.steps.flatMap(step => step.status === 'waiting'
    ? [[step.nodeId, approvalFor('run', graph, step).key] as const] : []));
  expect(keys.size).toBe(2);
  decisions.set(keys.get('left-gate')!, 'rejected');
  expect((await executeWorkflow(graph, options)).status).toBe('waiting');
  expect(calls).toEqual([]);
  decisions.set(keys.get('right-gate')!, 'approved');
  const done = await executeWorkflow(graph, options);
  expect(done.status).toBe('failed');
  expect(calls).toEqual(['right']);
  expect(done.steps).toContainEqual({ nodeId: 'join', status: 'blocked' });
});
