import { createStore } from 'zustand/vanilla';
import type { Connection, Edge, Node, OnEdgesChange, OnNodesChange } from '@xyflow/react';
import {
  blocks, type BlockData, type BlockType, type GraphEdge, type GraphNode, type WorkflowGraph,
} from '@agentflow/shared';

export type CanvasNode = Node<BlockData, BlockType> & GraphNode;
type CanvasEdge = Edge & GraphEdge;
export type EditorState = {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  onNodesChange: OnNodesChange<CanvasNode>;
  onEdgesChange: OnEdgesChange<CanvasEdge>;
  add: (type: BlockType) => void;
  update: (id: string, data: BlockData) => void;
  removeNode: (id: string) => void;
  removeEdge: (id: string) => void;
  connect: (connection: Connection) => void;
};

// Keep React Flow selection, measurements and dragging state out of storage.
export function graphOf({ nodes, edges }: WorkflowGraph): WorkflowGraph {
  return {
    nodes: nodes.map(({ id, type, position, data }) => ({
      id, type, position, data: { label: data.label, config: Object.fromEntries(Object.entries(data.config).sort()) },
    })),
    edges: edges.map(({ id, source, target, sourceHandle, targetHandle }) => (
      { id, source, target, sourceHandle, targetHandle }
    )),
  };
}

function nextPosition(nodes: CanvasNode[]) {
  for (let slot = 0; ; slot++) {
    const x = (slot % 3) * 280;
    const y = Math.floor(slot / 3) * 160;
    if (!nodes.some(n => Math.abs(n.position.x - x) < 225 && Math.abs(n.position.y - y) < 100)) {
      return { x, y };
    }
  }
}

function withoutDanglingEdges(nodes: CanvasNode[], edges: CanvasEdge[]) {
  const ids = new Set(nodes.map(node => node.id));
  return { nodes, edges: edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) };
}

export function canConnect(edges: GraphEdge[], link: Connection) {
  return link.source !== link.target && !edges.some(edge =>
    edge.source === link.source && edge.target === link.target &&
    edge.sourceHandle === link.sourceHandle && edge.targetHandle === link.targetHandle);
}

export function createEditor(graph: WorkflowGraph) {
  return createStore<EditorState>()(set => ({
    ...graph,
    onNodesChange: changes => set(state => {
      const nodes = changes.applyTo(state.nodes);
      return changes.getByType('remove').length ? withoutDanglingEdges(nodes, state.edges) : { nodes };
    }),
    onEdgesChange: changes => set(state => ({ edges: changes.applyTo(state.edges) })),
    add: type => set(({ nodes, edges }) => {
      const { fields, title } = blocks[type];
      const config = Object.fromEntries(Object.keys(fields).map(key => [key, key === 'strategy' ? 'all' : '']));
      let label = title;
      for (let i = 2; nodes.some(node => node.data.label === label); i++) label = `${title} ${i}`;
      const node = {
        id: crypto.randomUUID(), type, position: nextPosition(nodes), data: { label, config }, selected: true,
      };
      return {
        nodes: [...nodes.map(n => n.selected ? { ...n, selected: false } : n), node],
        edges: edges.map(e => e.selected ? { ...e, selected: false } : e),
      };
    }),
    update: (id, data) => set(({ nodes }) => ({
      nodes: nodes.map(node => node.id === id ? { ...node, data } : node),
    })),
    removeNode: id => set(({ nodes, edges }) => withoutDanglingEdges(nodes.filter(n => n.id !== id), edges)),
    removeEdge: id => set(({ edges }) => ({ edges: edges.filter(edge => edge.id !== id) })),
    connect: link => set(({ edges }) => {
      const { source, target, sourceHandle, targetHandle } = link;
      if (!sourceHandle || !targetHandle || !canConnect(edges, link)) return {};
      return { edges: [...edges, { id: crypto.randomUUID(), source, target, sourceHandle, targetHandle }] };
    }),
  }));
}
