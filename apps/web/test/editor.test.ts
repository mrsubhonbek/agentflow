import { EdgeChangeset, NodeChangeset } from '@xyflow/react';
import { blocks, parseGraph, type BlockType } from '@agentflow/shared';
import { expect, test } from 'vitest';
import { createEditor, graphOf } from '../src/editor/store.js';

function editor() {
  return createEditor({ nodes: [], edges: [] }).getState;
}

test('all ten palette types round-trip without selection or measurement fields', () => {
  const state = editor();
  for (const type of Object.keys(blocks) as BlockType[]) state().add(type);
  expect(state().nodes).toHaveLength(10);
  expect(state().nodes.filter(n => n.selected)).toHaveLength(1);
  const graph = graphOf(state());
  expect(parseGraph(graph)).toEqual(graph);
  expect(graphOf(createEditor(graph).getState())).toEqual(graph);
});

test('edits are isolated, movement persists and removal clears only incident edges', () => {
  const state = editor();
  state().add('trigger');
  state().add('agent');
  state().add('output');
  const initial = structuredClone(graphOf(state()));
  const other = createEditor(graphOf(state()));
  const [start, agent, end] = state().nodes;
  const first = { source: start.id, target: agent.id, sourceHandle: 'out', targetHandle: 'in' };
  state().connect(first);
  state().connect(first);
  state().connect({ ...first, source: agent.id, target: end.id });
  expect(state().edges).toHaveLength(2);
  const position = { x: -21, y: 36.5 };
  state().onNodesChange(new NodeChangeset([{ type: 'position', id: agent.id, position }]));
  state().update(agent.id, { label: 'Research', config: { instructions: 'Summarize' } });
  expect(graphOf(state()).nodes[1]).toMatchObject({ position, data: { label: 'Research' } });
  expect(graphOf(other.getState())).toEqual(initial);
  state().removeNode(start.id);
  expect(state().edges).toHaveLength(1);
  state().onEdgesChange(new EdgeChangeset([{ id: state().edges[0].id, type: 'remove' }]));
  expect(state().edges).toHaveLength(0);
  state().connect({ ...first, source: agent.id, target: end.id });
  state().onNodesChange(new NodeChangeset([{ id: agent.id, type: 'remove' }]));
  expect(state().edges).toHaveLength(0);
  expect(state().nodes).toEqual([end]);
});
