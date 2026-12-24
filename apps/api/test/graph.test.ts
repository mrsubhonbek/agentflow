import { expect, test } from 'vitest';
import { configLimit, parseGraph, type WorkflowGraph } from '@agentflow/shared';

const graph: WorkflowGraph = {
  nodes: [
    { id: 'if', type: 'condition', position: { x: -30.5, y: 0 }, data: { label: 'Gate', config: { expression: 'ok' } } },
    { id: 'join', type: 'merge', position: { x: 220, y: 18 }, data: { label: 'Join', config: { strategy: 'any' } } },
  ],
  edges: [
    { id: 'yes', source: 'if', sourceHandle: 'true', target: 'join', targetHandle: 'a' },
    { id: 'no', source: 'if', sourceHandle: 'false', target: 'join', targetHandle: 'b' },
  ],
};

test('preserves fractional coordinates, typed settings and distinct branches between the same blocks', () => {
  expect(parseGraph(graph)).toEqual(graph);
  expect(parseGraph({ nodes: [], edges: [] })).toEqual({ nodes: [], edges: [] });
});

const [gate, join] = graph.nodes;
const [yes, no] = graph.edges;
test.each([
  null, {}, { nodes: {}, edges: [] }, { ...graph, metadata: 'extra' },
  { ...graph, nodes: [gate, join, gate] },
  ...[
    { id: '' }, { type: 'unknown' }, { type: 'constructor' },
    { position: { x: NaN, y: 0 } }, { position: { x: '5', y: 1 } }, { position: { x: 1 } },
    { data: { ...gate.data, label: ' ' } }, { data: { ...gate.data, label: 'x\0y' } },
    { data: { ...gate.data, config: { prompt: 'wrong field' } } },
    { data: { ...gate.data, config: { expression: 12 } } },
    { data: { ...gate.data, config: { expression: 'x'.repeat(configLimit + 1) } } },
    { data: { ...gate.data, config: { expression: 'ok', apiKey: 'not-a-key' } } },
    { data: { ...gate.data, config: { expression: 'Bearer example' } } },
  ].map(patch => ({ ...graph, nodes: [{ ...gate, ...patch }, join] })),
  { ...graph, nodes: [gate, { ...join, data: { ...join.data, config: { strategy: 'invalid' } } }] },
  ...[
    { id: yes.id }, { source: 'missing' }, { target: 'missing' }, { targetHandle: 'in' },
    { sourceHandle: null }, { sourceHandle: 'out' }, { ...yes, id: 'duplicate' }, { token: 'unexpected' },
  ].map(patch => ({ ...graph, edges: [yes, { ...no, ...patch }] })),
])('rejects malformed or unsafe graph %#', value => {
  expect(parseGraph(value)).toHaveProperty('error');
});
