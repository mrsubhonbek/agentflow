import { parseGraph } from '@agentflow/shared';
import { expect, test, vi } from 'vitest';
import { executeWorkflow, validateWorkflow, WorkflowValidationError } from '../src';
import { chain, edge, fork, node } from './graphs';

test('preflight leaves structural draft parsing unchanged', async () => {
  for (const draft of [{ nodes: [], edges: [] }, chain(node('draft', 'agent', { instructions: '  ' }))]) {
    expect(parseGraph(draft)).toEqual(draft);
    expect(validateWorkflow(draft)).not.toHaveLength(0);
    await expect(executeWorkflow(draft)).rejects.toBeInstanceOf(WorkflowValidationError);
  }
  expect(validateWorkflow(chain())).toEqual([]);
  expect(validateWorkflow(fork('parallel'))).toEqual([]);
});

test.each(['trigger', 'agent', 'llm', 'mcp', 'condition', 'context', 'approval', 'output'] as const)(
  'requires meaningful %s settings before calling any task',
  async type => {
    const graph = type === 'condition' ? fork(type) :
      type === 'trigger' || type === 'output' ? chain(node('first', 'llm')) :
        chain(node('first', 'llm'), node('tested', type));
    const target = graph.nodes.find(n => n.id === 'tested') ?? graph.nodes.find(n => n.type === type)!;
    expect(validateWorkflow(graph)).toEqual([]);
    target.data.config[Object.keys(target.data.config)[0]] = '  ';
    expect(validateWorkflow(graph)).toContainEqual(expect.objectContaining({ nodeId: target.id, code: 'setting' }));
    const executeTask = vi.fn();
    await expect(executeWorkflow(graph, { executeTask })).rejects.toBeInstanceOf(WorkflowValidationError);
    expect(executeTask).not.toHaveBeenCalled();
  },
);

test.each([
  'input.score > 5 && true', 'input["key"]', 'input.constructor', 'context.__proto__.value',
  'process.exit()', 'input.flag = true', 'input.score > "3"', 'x == {}', 'x == 1e999',
])('rejects unsafe or ambiguous condition %s even downstream of valid tasks', async expression => {
  const graph = fork('condition');
  graph.nodes.find(n => n.id === 'split')!.data.config.expression = expression;
  graph.nodes.push(node('first', 'agent'));
  graph.edges = graph.edges.filter(e => e.target !== 'split');
  graph.edges.push(edge('start', 'first'), edge('first', 'split'));
  const executeTask = vi.fn();
  const issues = validateWorkflow(graph);
  expect(issues).toEqual([expect.objectContaining({ code: 'condition', nodeId: 'split' })]);
  await expect(executeWorkflow(graph, { executeTask })).rejects.toMatchObject({ issues });
  expect(executeTask).not.toHaveBeenCalled();
});

test.each([
  [edge('missing', 'end'), 'end'],
  [edge('start', 'missing'), 'start'],
  [edge('start', 'end', 'false'), 'start'],
  [edge('start', 'end', 'out', 'b'), 'end'],
  [edge('start', 'start'), 'start'],
  [edge('end', 'start'), 'end'],
  [edge('start', 'end'), 'end'],
] as const)('reports the offending block and link for %o', async (invalid, nodeId) => {
  const graph = chain();
  graph.edges.push(invalid);
  const issues = validateWorkflow(graph);
  expect(issues).toEqual([
    expect.objectContaining({ code: 'structure', nodeId, edgeId: invalid.id }),
  ]);
  await expect(executeWorkflow(graph)).rejects.toMatchObject({ issues });
});

test('invalid strategy and missing branch connection are diagnosed before either branch runs', async () => {
  const graph = fork('parallel', 'unsupported');
  const executeTask = vi.fn();
  expect(validateWorkflow(graph)).toEqual([expect.objectContaining({ code: 'structure', nodeId: 'join' })]);
  await expect(executeWorkflow(graph, { executeTask })).rejects.toBeInstanceOf(WorkflowValidationError);
  graph.nodes.find(n => n.id === 'join')!.data.config.strategy = 'all';
  graph.edges = graph.edges.filter(e => e.sourceHandle !== 'b');
  expect(validateWorkflow(graph)).toContainEqual(expect.objectContaining({ code: 'port', nodeId: 'split' }));
  await expect(executeWorkflow(graph, { executeTask })).rejects.toBeInstanceOf(WorkflowValidationError);
  expect(executeTask).not.toHaveBeenCalled();
});

test('identifies a cycle member rather than its downstream output, and disconnected blocks', async () => {
  const graph = chain(node('ok', 'agent'));
  graph.nodes.unshift(node('downstream', 'output'), node('one', 'agent'), node('two', 'context'));
  graph.edges.push(edge('one', 'two'), edge('two', 'one'), edge('two', 'downstream'));
  expect(parseGraph(graph)).toEqual(graph);
  const issues = validateWorkflow(graph);
  expect(['one', 'two']).toContain(issues.find(issue => issue.code === 'cycle')?.nodeId);
  expect(issues).toContainEqual(expect.objectContaining({ code: 'unreachable', nodeId: 'downstream' }));
  const executeTask = vi.fn();
  await expect(executeWorkflow(graph, { executeTask })).rejects.toMatchObject({ issues });
  expect(executeTask).not.toHaveBeenCalled();
});

test('requires a connected entry, output paths and explicit joins for multiple dependencies', () => {
  const graph = fork('parallel');
  graph.nodes.push(node('stray', 'trigger'), node('dead', 'mcp'));
  graph.edges.push(edge('stray', 'left'), edge('start', 'dead'));
  graph.edges = graph.edges.filter(e => e.targetHandle !== 'b');
  expect(validateWorkflow(graph)).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'trigger' }),
    expect.objectContaining({ code: 'port', nodeId: 'left' }),
    expect.objectContaining({ code: 'port', nodeId: 'join' }),
    expect.objectContaining({ code: 'dead-end', nodeId: 'dead' }),
  ]));
  expect(validateWorkflow({ nodes: [], edges: [] }).map(i => i.code)).toEqual(['trigger', 'output']);
});
