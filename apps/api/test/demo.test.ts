import { expect, test } from 'vitest';
import { executeWorkflow } from '@agentflow/engine';
import { demoGraph } from '../src/demo';

test('the release example combines two simulated drafts before requesting permission', async () => {
  const { status, steps } = await executeWorkflow(demoGraph);
  expect(status).toBe('waiting');
  expect(steps.find(step => step.nodeId === 'review')).toMatchObject({
    status: 'waiting', request: expect.stringContaining('#releases'),
    input: {
      a: { simulated: true, text: expect.stringContaining('Atlas 2.4 introduces Offline search') },
      b: { simulated: true, text: expect.stringContaining('Rollout checklist for Atlas') },
    },
  });
  expect(steps.find(step => step.nodeId === 'post')?.status).toBe('blocked');
  expect(steps.find(step => step.nodeId === 'draft')?.status).toBe('skipped');
});

test('turning off publication ends in a draft without review or tool execution', async () => {
  const graph = structuredClone(demoGraph);
  const settings = graph.nodes.find(node => node.id === 'release')!.data.config;
  settings.text = JSON.stringify({ ...JSON.parse(settings.text), publish: false });
  const { status, steps } = await executeWorkflow(graph);
  expect(status).toBe('completed');
  expect(steps.filter(step => step.status === 'skipped').map(step => step.nodeId)).toEqual(['review', 'post', 'sent']);
  expect(steps.find(step => step.nodeId === 'draft')).toMatchObject({
    status: 'completed', output: expect.stringMatching(/^Draft only .*Atlas 2\.4.*airplane mode/),
  });
});
