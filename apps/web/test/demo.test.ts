import { expect, test } from 'vitest';
import { demoCatalog, hasDemoBindings, parseGraph, type UsageStep } from '@agentflow/shared';
import { demoWorkflows } from '../../api/src/demo.js';
import { checkedTool } from '../../../packages/engine/src/mcp.js';
import { demoWorkflowIds, sampleArguments } from '../src/demo.js';
import { createEditor, graphOf } from '../src/editor/store.js';
import { shortId } from '../src/history.js';
import { usageLine } from '../src/usage.js';

test('editable Demo workflows are recognized by ID and round-trip with the original bindings', () => {
  expect(demoWorkflowIds).toEqual(new Set(demoWorkflows.map(w => w.id)));
  for (const [index, workflow] of demoWorkflows.entries()) {
    const graph = graphOf(createEditor(structuredClone(workflow.graph)).getState());
    expect(parseGraph(graph)).toEqual(workflow.graph);
    expect(hasDemoBindings(graph)).toBe(index !== 0);
  }
});

test('every MCP selection starts with valid local arguments and blocks live mode', () => {
  for (const tool of demoCatalog.tools) {
    const args = sampleArguments(tool);
    expect(checkedTool([tool], { tool: tool.id, arguments: JSON.parse(args) })).toBe(tool);
    const store = createEditor({ nodes: [], edges: [] });
    store.getState().add('mcp');
    const node = store.getState().nodes[0];
    store.getState().update(node.id, { ...node.data, config: { tool: tool.id, arguments: args } });
    const graph = graphOf(store.getState());
    expect(parseGraph(graph)).toEqual(graph);
    expect(hasDemoBindings(graph)).toBe(true);
  }
});

test('short labels distinguish the example slots and retain the prefix for user runs', () => {
  const slots = Array.from({ length: 180 }, (_, i) => `af110300-b09a-461b-aece-${String(i + 1).padStart(12, '0')}`);
  expect(new Set(slots.map(shortId)).size).toBe(180);
  expect(shortId('48d57fa7-33f7-4450-9bab-fe448ef468f0')).toBe('48d57fa7');
});

test('usage labels distinguish simulated amounts, unknown and partial Live receipts', () => {
  const step: UsageStep = {
    nodeId: 'n', model: null, agentId: null, kind: null, provider: null, durationMs: 100,
    startedAt: '', status: 'completed', receipt: null, demo: null,
  };
  const demo = { input: 128, output: 1, total: 129, cost: '0.000131' };
  expect(usageLine({ live: false, usage: [{ ...step, demo }] })).toBe('129 tokens · $0.000131 simulated');
  expect(usageLine({ live: true, usage: [step] })).toBe('Unknown tokens · Cost unknown');
  expect(usageLine({ live: true, usage: [step, { ...step,
    receipt: { source: 'provider', input: 1, output: 0, total: 1, cost: '0.00' },
  }] })).toBe('1 partial tokens · $0.00 partial · reported');
});
