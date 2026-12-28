import { expect, test, vi } from 'vitest';
import { approvalFor, executeWorkflow, validateWorkflow } from '@agentflow/engine';
import { hasDemoBindings, parseWorkflow, type Decision } from '@agentflow/shared';
import type { Connections } from '../src/connections';
import { demoWorkflows } from '../src/demo';
import { Models } from '../src/models';
import { templates } from '../src/templates';
import { WorkflowStore } from '../src/workflow.store';
import { WorkflowsController } from '../src/workflows.controller';

function setup() {
  const query = vi.fn();
  const db = { postgres: { query } } as unknown as Connections;
  const models = new Models(db);
  const api = new WorkflowsController(new WorkflowStore(db, models));
  return { api, query, models };
}

const json = 'application/json';
const cases: [string, string, RegExp, string?][] = [
  ['Marketing', 'SEO Article Generator', /Offline trail maps for first-time hikers/],
  ['Marketing', 'Social Media Manager', /#social.*offline sketching.*#PocketStudio/s, 'slack-message'],
  ['Development', 'Code Review', /Forge.*item.price.*Sentinel.*\$10/s],
  ['Development', 'Pull Request Summary', /PR #42.*Cache product thumbnails.*Reload twice/s],
  ['Business', 'Invoice Processing', /Reviewed: USD 1140.*INV-204/s, 'result'],
  ['Business', 'Sales Report', /USD 2950 change.*Ledger.*total 39750/s],
  ['Research', 'Market Analysis', /Nova.*Bike rentals.*Atlas.*weekday pass/s],
  ['Research', 'Competitor Research', /seat limits.*Quill Basic vs Sparrow Plus/s],
  ['Support', 'Ticket Classification', /urgent.*Pulse.*shared boards/s],
  ['Support', 'Email Assistant', /alex@example\.test.*Your missing receipt.*Echo.*checkout/s, 'send-email'],
  ['Productivity', 'Meeting Summary', /Sage.*May 12.*Nexus.*May 6.*May 9/s],
  ['Productivity', 'Daily Planner', /Prototype review.*2026-05-04.*Team sync/s],
  ['Data', 'Data Analysis', /70 ms above target.*mean 160/s],
  ['Data', 'CSV Processing', /^sku,units\nA17,24\nB23,16\nTotal,40$/],
  ['HR', 'Resume Screening', /human review only.*data quality checks.*Inventory dashboard/s, 'result'],
  ['HR', 'Interview Preparation', /Product designer.*accessible navigation.*keyboard-friendly menu/s],
];

test('catalog metadata is separate from the six seeds and previews cannot mutate the source', () => {
  const { api, query } = setup();
  const list = api.templates();
  expect(list.map(t => [t.category, t.name])).toEqual(cases.map(([category, name]) => [category, name]));
  expect(new Set(list.map(t => t.id)).size).toBe(16);
  expect(demoWorkflows).toHaveLength(6);
  for (const item of list) {
    expect(item.id).toMatch(/^[a-z0-9-]+$/);
    expect(item.description.trim()).not.toBe('');
    expect(item).not.toHaveProperty('graph');
    expect(parseWorkflow(item)).toEqual({ name: item.name, description: item.description });
    const preview = api.template(item.id);
    expect(preview).toMatchObject(item);
    expect(demoWorkflows.some(w => w.id === item.id || w.name === item.name)).toBe(false);
    preview.graph.nodes.splice(0);
    expect(api.template(item.id).graph.nodes.length).toBeGreaterThan(0);
  }
  expect(query).not.toHaveBeenCalled();
});

test.each(cases)('%s / %s produces its own result offline and rejects Live', async (_, name, output, target) => {
  const { models, query } = setup();
  const { graph } = templates.find(t => t.name === name)!;
  const original = structuredClone(graph);
  expect(validateWorkflow(graph)).toEqual([]);
  expect(hasDemoBindings(graph)).toBe(true);
  await expect(models.snapshot(graph, true)).rejects.toThrow('Demo bindings cannot run live.');
  const plan = (await models.snapshot(graph, false))!;
  expect(plan.live).toBe(false);
  for (const { id, type } of graph.nodes) {
    if (type === 'agent' || type === 'llm') expect(plan.bindings[id].providerId).toMatch(/^demo:provider:/);
    if (type === 'mcp') expect(plan.demoTools?.[id].id).toMatch(/^demo:tool:/);
  }
  const decisions = new Map<string, Decision>();
  const invokeTool = vi.fn();
  const options = { models: plan, approvals: { executionId: 'copy', decisions }, invokeTool };
  let run = await executeWorkflow(graph, options);
  if (target) {
    expect(run.status).toBe('waiting');
    const gate = run.steps.find(step => step.status === 'waiting');
    if (!gate || gate.status !== 'waiting') throw new Error('Missing approval');
    const review = approvalFor('copy', graph, gate, plan);
    expect(review.actions.map(a => a.id)).toEqual([target]);
    expect(run.steps.find(step => step.nodeId === target)?.status).toBe('blocked');
    const checkpoints = new Map(run.steps.map(s => [s.nodeId, s]));
    decisions.set(review.key, 'rejected');
    const denied = await executeWorkflow(graph, { ...options, checkpoints });
    expect(denied.status).toBe('failed');
    expect(denied.steps.find(step => step.nodeId === target)?.status).toBe('blocked');
    decisions.set(review.key, 'approved');
    run = await executeWorkflow(graph, { ...options, checkpoints });
  }
  expect(run.status).toBe('completed');
  expect(run.steps.find(step => step.nodeId === 'result')).toMatchObject({
    status: 'completed', output: expect.stringMatching(output),
  });
  expect(graph).toEqual(original);
  expect(invokeTool).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

test.each([
  ['invoice-processing', '{"invoice":"INV-205","units":1,"unitPrice":95,"currency":"USD"}', 'small', /Below review limit: USD 95/],
  ['ticket-classification', '{"impact":"minor","issue":"Missing icon"}', 'reply', /standard.*Echo.*Missing icon/s],
  ['data-analysis', '[10,20,30,40,250]', 'normal', /within target.*mean 70/s],
] as const)('edited %s follows the alternative branch', async (id, input, nodeId, output) => {
  const { api, models } = setup();
  const { graph } = api.template(id);
  graph.nodes[0].data.config.input = input;
  const run = await executeWorkflow(graph, { models: (await models.snapshot(graph, false))! });
  expect(run.status).toBe('completed');
  expect(run.steps.find(s => s.nodeId === nodeId)).toMatchObject({ output: expect.stringMatching(output) });
  expect(run.steps.find(s => s.nodeId === 'result')?.status).toBe('skipped');
});

test('each use inserts the canonical graph with metadata once and returns the generated identity', async () => {
  const { api, query } = setup();
  const { id, name, description, graph } = templates[0];
  const preview = api.template(id);
  preview.graph.nodes[0].data.config.input = 'edited';
  const createdAt = new Date();
  for (const copy of ['first', 'second']) {
    query.mockResolvedValueOnce({ rows: [{ id: copy, name, description, createdAt }] });
    expect(await api.useTemplate(id, {}, json)).toEqual({ id: copy, name, description, createdAt: createdAt.toISOString() });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO workflows (name, description, graph)'),
      [name, description, JSON.stringify(graph)]);
  }
  expect(query).toHaveBeenCalledTimes(2);
  expect(graph).not.toEqual(preview.graph);
});

test('invalid template requests never write; a failed insert is not retried as a blank workflow', async () => {
  const { api, query } = setup();
  const { id } = templates[0];
  expect(() => api.template('missing')).toThrow('Template not found.');
  expect(() => api.useTemplate('missing', {}, json)).toThrow('Template not found.');
  expect(() => api.useTemplate(id, {}, 'text/plain')).toThrow('Send JSON.');
  for (const body of [null, [], { graph: {} }, { id }, { name: 'override' }, { live: true }]) {
    expect(() => api.useTemplate(id, body, json)).toThrow('Expected an empty JSON object.');
  }
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValue(new Error('internal database details'));
  await expect(api.useTemplate(id, {}, json)).rejects.toMatchObject({
    status: 503, message: 'Workflow storage is unavailable.',
  });
  expect(query).toHaveBeenCalledTimes(1);
});
