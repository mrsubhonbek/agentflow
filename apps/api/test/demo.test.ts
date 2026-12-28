import { expect, test, vi } from 'vitest';
import { approvalFor, executeWorkflow, validateWorkflow } from '@agentflow/engine';
import { demoCatalog, type Decision } from '@agentflow/shared';
import type { Connections } from '../src/connections';
import { demoGraph, demoWorkflows } from '../src/demo';
import { Models } from '../src/models';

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

test('the six stable seeds keep the original release graph and cover the entire local tool and agent catalog', () => {
  expect(Object.fromEntries(demoWorkflows.map(w => [w.name, w.id]))).toEqual({
    'Release brief · Demo': '8cbe880a-5ec0-4b6f-92e7-d5333812ed37',
    'Market research · Demo': 'e85bfdfb-ebfe-4db5-8990-0ec421a59715',
    'Support triage · Demo': '36a4dd6d-7df2-4366-91e4-6ec220b7803c',
    'Document review · Demo': 'adcc7969-3a22-41de-99e6-17ca0072f77e',
    'Revenue report · Demo': '3d1c6a7d-7c78-4bed-b2ee-806f2adf1ee5',
    'Team planning · Demo': '52ef0dd1-7f22-4dff-b8a8-8b87f67f46e7',
  });
  expect(demoWorkflows).toHaveLength(6);
  expect(demoWorkflows[0].graph).toBe(demoGraph);
  const nodes = demoWorkflows.slice(1).flatMap(w => w.graph.nodes);
  const refs = (type: string, field: string) => nodes.filter(n => n.type === type).map(n => n.data.config[field]);
  expect(refs('agent', 'agentId').sort()).toEqual(demoCatalog.agents.map(a => a.id).sort());
  expect(refs('mcp', 'tool').sort()).toEqual(demoCatalog.tools.map(t => t.id).sort());
  expect(refs('llm', 'providerId')).toContain('demo:provider:gemini');
});

const outputs = {
  'Release brief · Demo': /#releases.*Atlas 2\.4.*airplane mode/s,
  'Market research · Demo': /Offline maps demand.*Offline maps roadmap.*maps\.example\.test\/status.*200 OK/s,
  'Support triage · Demo': /Email draft to sam@example\.test.*Echo.*CSV export stalls at 90%/s,
  'Document review · Demo': /release-checklist\.md.*Verify build.*quarterly-report\.pdf.*8%/s,
  'Revenue report · Demo': /Total sales: USD 1075.*West.*East.*Orion.*mean 537\.5.*Ledger/s,
  'Team planning · Demo': /Post preview for #planning.*2026-04-13.*Team sync.*Nexus.*Project review/s,
};

test.each(demoWorkflows)('$name runs offline and resumes only after its own approval', async ({ name, graph }) => {
  expect(validateWorkflow(graph)).toEqual([]);
  const query = vi.fn();
  const catalog = new Models({ postgres: { query } } as unknown as Connections);
  const models = await catalog.snapshot(graph, false) ?? undefined;
  expect(query).not.toHaveBeenCalled();
  const decisions = new Map<string, Decision>();
  const invokeTool = vi.fn();
  const options = { models, approvals: { executionId: 'run', decisions }, invokeTool };
  let run = await executeWorkflow(graph, options);
  const target = name === 'Release brief · Demo' ? 'post' : name === 'Support triage · Demo' ? 'send-email'
    : name === 'Team planning · Demo' ? 'slack-message' : undefined;
  if (target) {
    expect(run.status).toBe('waiting');
    expect(run.steps.find(s => s.nodeId === target)?.status).toBe('blocked');
    const gate = run.steps.find(s => s.status === 'waiting');
    if (!gate || gate.status !== 'waiting') throw new Error('Missing approval');
    const review = approvalFor('run', graph, gate, models);
    expect(review.actions.map(a => a.id)).toEqual([target]);
    const { parameters } = review.actions[0];
    if (target === 'send-email') {
      expect(JSON.parse(parameters.arguments)).toEqual({
        to: 'sam@example.test', subject: 'Your export request', body: expect.stringContaining('CSV export stalls'),
      });
      expect(parameters.arguments).not.toMatch(/Forge|Sentinel|GitHub|Jira/);
      expect(JSON.stringify(review.input)).toMatch(/GitHub Issues.*Jira Tasks/);
    }
    if (target === 'slack-message') {
      expect(JSON.parse(parameters.arguments)).toEqual({
        channel: '#planning', message: expect.stringMatching(/Team sync.*Handoff.*Project review/s),
      });
    }
    const checkpoints = new Map(run.steps.map(s => [s.nodeId, s]));
    decisions.set(review.key, 'rejected');
    const denied = await executeWorkflow(graph, { ...options, checkpoints });
    expect(denied.status).toBe('failed');
    expect(denied.steps.find(s => s.nodeId === target)?.status).toBe('blocked');
    decisions.set(review.key, 'approved');
    run = await executeWorkflow(graph, { ...options, checkpoints });
  }
  expect(run.status).toBe('completed');
  expect(run.steps.find(s => s.nodeId === (graph === demoGraph ? 'sent' : 'result')))
    .toMatchObject({ status: 'completed', output: expect.stringMatching(outputs[name]) });
  expect(invokeTool).not.toHaveBeenCalled();
});
