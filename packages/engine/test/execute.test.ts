import { expect, test, vi } from 'vitest';
import { executeWorkflow, type RunResult, type Task } from '../src';
import { chain, edge, fork, node } from './graphs';

function completed(run: RunResult, id: string) {
  const step = run.steps.find(item => item.nodeId === id);
  if (step?.status !== 'completed') throw new Error(`Expected completed block ${id}`);
  return step;
}

test('real Demo tasks are clearly marked simulations, offline and sequential', async () => {
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'));
  try {
    const graph = chain(
      node('brief', 'context'), node('agent', 'agent', { instructions: 'Read {{context.brief}}' }),
      node('llm', 'llm', { prompt: '{{input.text}}' }), node('tool', 'mcp'),
    );
    graph.nodes.reverse();
    const run = await executeWorkflow(graph);
    expect(run.status).toBe('completed');
    expect(run.steps.map(s => s.nodeId)).toEqual(['start', 'brief', 'agent', 'llm', 'tool', 'end']);
    expect(completed(run, 'agent').output).toEqual({ simulated: true, text: '[Demo: simulated AI Agent] Read briefing' });
    expect(completed(run, 'llm').output).toMatchObject({
      simulated: true, text: '[Demo: simulated LLM] [Demo: simulated AI Agent] Read briefing',
    });
    expect(completed(run, 'tool').output).toEqual({ simulated: true, text: '[Demo: simulated MCP Tool] notes' });
    expect(completed(run, 'end').output).toContain('simulated MCP Tool');
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test.each(['all', 'any'])('executes independent tasks concurrently; %s uses port order, not finish time', async strategy => {
  const graph = fork('parallel', strategy);
  graph.nodes.push(node('next', 'mcp'));
  graph.edges = graph.edges.filter(e => e.source !== 'right');
  graph.edges.push(edge('right', 'next'), edge('next', 'join', 'out', 'b'));
  const calls: string[] = [];
  const inputs: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const run = await executeWorkflow(graph, {
    executeTask: async ({ node, input }) => {
      calls.push(node.id);
      if (node.id === 'left') {
        // A serial executor or a global level barrier cannot pass this gate.
        await gate;
        calls.push('left finished');
      }
      if (node.id === 'next') {
        inputs.push(input);
        release();
      }
      return node.id;
    },
  });
  expect(calls).toEqual(['left', 'right', 'next', 'left finished']);
  expect(inputs).toEqual(['right']);
  const expected = strategy === 'all' ? { a: 'left', b: 'next' } : { a: 'left' };
  expect(completed(run, 'join').output).toEqual(expected);
  expect(completed(run, 'end').output).toBe(JSON.stringify(expected));
});

test('Merge any uses the second port when the first is skipped, including a falsey payload', async () => {
  const graph = fork('condition', 'any');
  graph.nodes.find(n => n.id === 'split')!.data.config.expression = 'false';
  const run = await executeWorkflow(graph, { executeTask: () => false });
  expect(completed(run, 'join').output).toEqual({ b: false });
  expect(completed(run, 'end').output).toBe('{"b":false}');
});

test('built-in blocks and the joined result own separate input and context snapshots', async () => {
  const graph = fork('parallel');
  graph.nodes = graph.nodes.map(n => ['left', 'right'].includes(n.id) ? node(n.id, 'context') : n);
  const run = await executeWorkflow(graph, { context: { shared: { name: 'seed' } } });
  const left = completed(run, 'left');
  (left.context.shared as { name: string }).name = 'changed';
  (left.output as { score: number }).score = 0;
  expect(completed(run, 'right')).toMatchObject({
    context: { shared: { name: 'seed' }, right: 'briefing' }, output: { score: 7 },
  });
  expect(completed(run, 'join')).toMatchObject({
    output: { a: { score: 7 }, b: { score: 7 } },
    context: { a: { shared: { name: 'seed' }, left: 'briefing' }, b: { right: 'briefing' } },
  });
});

test.each([
  ['review == true', 'left'], ['input.score >= 8', 'right'], ['context.mode === "demo"', 'left'],
  ['input.score == "7"', 'right'], ['missing', 'right'], ['true', 'left'], ['false', 'right'],
])('routes %s and propagates skips through dependencies to a terminal Merge', async (expression, selected) => {
  const graph = fork('condition');
  graph.nodes.find(n => n.id === 'split')!.data.config.expression = expression;
  graph.nodes.push(node('afterLeft', 'context'), node('afterRight', 'context'));
  graph.edges = graph.edges.filter(e => e.target !== 'join');
  graph.edges.push(edge('left', 'afterLeft'), edge('right', 'afterRight'),
    edge('afterRight', 'join', 'out', 'b'), edge('afterLeft', 'join', 'out', 'a'));
  const executeTask = vi.fn(({ node }: Task) => node.id);
  const run = await executeWorkflow(graph, { context: { mode: 'demo' }, executeTask });
  expect(run.status).toBe('completed');
  expect(executeTask).toHaveBeenCalledTimes(1);
  const left = selected === 'left';
  expect(completed(run, 'split').branch).toBe(left ? 'true' : 'false');
  expect(run.steps.filter(s => s.status === 'skipped').map(s => s.nodeId)).toEqual(
    left ? ['right', 'afterRight'] : ['left', 'afterLeft'],
  );
  expect(completed(run, 'join').output).toEqual(left ? { a: 'left' } : { b: 'right' });
});

test('skips an entire nested fork including approval and merge when its parent branch is inactive', async () => {
  const graph = fork('parallel');
  graph.nodes.push(node('if', 'condition', { expression: 'false' }), node('other', 'output'));
  graph.nodes = graph.nodes.map(n => n.id === 'left' ? node('left', 'approval') : n);
  graph.edges = graph.edges.filter(e => e.source !== 'start');
  graph.edges.push(edge('start', 'if'), edge('if', 'split', 'true'), edge('if', 'other', 'false'));
  const executeTask = vi.fn();
  const run = await executeWorkflow(graph, { executeTask });
  expect(run.status).toBe('completed');
  expect(executeTask).not.toHaveBeenCalled();
  expect(run.steps.filter(s => s.status === 'skipped').map(s => s.nodeId)).toEqual(
    ['split', 'left', 'right', 'join', 'end'],
  );
  expect(completed(run, 'other').output).toContain('review');
});

test('isolates nested data, retained task references, run snapshots and concurrent executions', async () => {
  const graph = fork('parallel');
  const context = { shared: { name: 'seed' } };
  const start = graph.nodes.find(n => n.id === 'start')!;
  start.data.config.input = '{"data":[1]}';
  const held: Task[] = [];
  const execute = (tag: string) => executeWorkflow(graph, {
    context,
    executeTask: task => {
      const { input, node, context } = task;
      held.push(task);
      const fields = input as { data: number[] };
      fields.data.push(node.id === 'left' ? 2 : 3);
      const shared = context.shared as { name: string };
      shared.name += `-${tag}-${node.id}`;
      node.data.label = 'local edit';
      return { input, prompt: node.data.config.instructions ?? node.data.config.prompt };
    },
  });
  const one = execute('one');
  const two = execute('two');
  graph.edges.length = 0;
  graph.nodes.find(n => n.id === 'left')!.data.config.instructions = 'changed';
  const results = await Promise.all([one, two]);
  expect(context).toEqual({ shared: { name: 'seed' } });
  expect(graph.nodes.find(n => n.id === 'left')!.data.label).toBe('left');
  for (const task of held) {
    (task.input as { data: number[] }).data.length = 0;
    (task.context.shared as { name: string }).name = 'late edit';
  }
  for (const [index, run] of results.entries()) {
    const tag = index ? 'two' : 'one';
    expect(completed(run, 'start').output).toEqual({ data: [1] });
    expect(completed(run, 'join')).toMatchObject({
      output: {
        a: { input: { data: [1, 2] }, prompt: 'Research' },
        b: { input: { data: [1, 3] }, prompt: 'Summarize' },
      },
      context: {
        a: { shared: { name: `seed-${tag}-left` } },
        b: { shared: { name: `seed-${tag}-right` } },
      },
    });
  }
});

test('stops at Human Approval without invoking a task, granting approval or bypassing via Merge any', async () => {
  const graph = fork('parallel', 'any');
  graph.nodes = graph.nodes.map(n => n.id === 'right' ? node('right', 'approval') : n);
  const executeTask = vi.fn(() => 'done');
  const run = await executeWorkflow(graph, { executeTask });
  expect(run.status).toBe('waiting');
  expect(executeTask).toHaveBeenCalledTimes(1);
  expect(run.steps).toContainEqual({
    nodeId: 'right', status: 'waiting', request: 'Check 7', input: { review: true, score: 7 }, context: {},
  });
  expect(run.steps.filter(s => s.status === 'blocked').map(s => s.nodeId)).toEqual(['join', 'end']);
});

test('a synchronous task error prevents all downstream task calls', async () => {
  const executeTask = vi.fn(() => { throw new Error('task error'); });
  const graph = chain(node('first', 'agent'), node('second', 'mcp'));
  const run = await executeWorkflow(graph, { executeTask });
  expect(executeTask).toHaveBeenCalledTimes(1);
  expect(run.steps.map(s => s.status)).toEqual(['completed', 'failed', 'blocked', 'blocked']);
});

test('task failure blocks descendants, settles siblings and does not expose private error details', async () => {
  const graph = fork('parallel');
  const run = await executeWorkflow(graph, {
    executeTask: async ({ node }) => {
      if (node.id === 'left') throw new Error('private details');
      return 'finished';
    },
  });
  expect(run.status).toBe('failed');
  expect(completed(run, 'right').output).toBe('finished');
  expect(run.steps).toContainEqual(expect.objectContaining({ nodeId: 'left', status: 'failed' }));
  expect(run.steps.filter(s => s.status === 'blocked').map(s => s.nodeId)).toEqual(['join', 'end']);
  expect(JSON.stringify(run)).not.toContain('private details');
});
