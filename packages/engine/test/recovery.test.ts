import { expect, test, vi } from 'vitest';
import { executeWorkflow, type StepResult, type Task } from '../src';
import { chain, fork, node } from './graphs';

test('validation runs before persistence callbacks, even on recovery', async () => {
  const graph = chain(node('draft', 'agent', { instructions: '' }));
  const hook = vi.fn();
  await expect(executeWorkflow(graph, { onStart: hook, onResult: hook })).rejects.toMatchObject({
    issues: [expect.objectContaining({ nodeId: 'draft' })],
  });
  expect(hook).not.toHaveBeenCalled();
});

test('does not release dependents before durable results; resumes only unfinished Demo steps', async () => {
  const graph = chain(node('research', 'agent'), node('summary', 'llm'));
  const checkpoints = new Map<string, StepResult>();
  const executeTask = vi.fn(({ node, input }: Task) => ({ id: node.id, input }));
  const starts: string[] = [];
  const options = {
    executeTask, checkpoints,
    async onStart(id: string) { starts.push(id); },
    async onResult(result: StepResult) {
      checkpoints.set(result.nodeId, result);
      if (result.nodeId === 'research') throw new Error('lost commit acknowledgement');
    },
  };
  await expect(executeWorkflow(graph, options)).rejects.toThrow('lost commit acknowledgement');
  expect(starts).toEqual(['start', 'research']);
  const resumed = await executeWorkflow(graph, options);
  expect(resumed.status).toBe('completed');
  expect(starts).toEqual(['start', 'research', 'summary', 'end']);
  expect(executeTask).toHaveBeenCalledTimes(2);
  expect(executeTask.mock.calls[1][0].input).toMatchObject({ id: 'research' });
  expect(await executeWorkflow(graph, options)).toEqual(resumed);
  expect(executeTask).toHaveBeenCalledTimes(2);
});

test('inactive nodes never start; a saved waiting step still blocks a recovered join', async () => {
  const graph = fork('condition', 'any');
  graph.nodes = graph.nodes.map(n => n.id === 'left' ? node('left', 'approval') : n);
  const starts: string[] = [];
  const checkpoints = new Map<string, StepResult>();
  const first = await executeWorkflow(graph, {
    async onStart(id) { starts.push(id); },
    async onResult(result) {
      if (result.nodeId !== 'end' && result.nodeId !== 'join') checkpoints.set(result.nodeId, result);
    },
  });
  expect(starts).toEqual(['start', 'split', 'left']);
  expect(first.status).toBe('waiting');
  const onStart = vi.fn();
  expect(await executeWorkflow(graph, { checkpoints, onStart })).toEqual(first);
  expect(onStart).not.toHaveBeenCalled();
});
