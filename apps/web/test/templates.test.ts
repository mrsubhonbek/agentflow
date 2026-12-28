import { expect, test } from 'vitest';
import { templates } from '../../api/src/templates.js';
import { filterTemplates, previewLayout } from '../src/templates.js';

test('search combines trimmed names, descriptions and categories with the active category', () => {
  const items = [...templates];
  expect(filterTemplates(items, '  ', 'All')).toEqual(items);
  expect(filterTemplates(items, '  ReViEw ', 'Development').map(t => t.name))
    .toEqual(['Code Review', 'Pull Request Summary']);
  expect(filterTemplates(items, 'SKU not in the catalog', 'Data')).toEqual([]);
  expect(filterTemplates(items, 'latency', 'Data').map(t => t.name)).toEqual(['Data Analysis']);
  expect(filterTemplates(items, 'latency', 'HR')).toEqual([]);
  for (const category of new Set(items.map(t => t.category))) {
    expect(filterTemplates(items, category, category)).toHaveLength(2);
  }
});

test.each(templates)('$name keeps all blocks separate and connected in reading order without editing the graph', ({ graph }) => {
  const original = structuredClone(graph);
  for (const width of [284, 370, 735, 960, 1278]) {
    const { nodes, height, vertical } = previewLayout(graph, width);
    if (width <= 370) expect(vertical).toBe(true);
    if (width === 1278) expect(vertical).toBe(false);
    expect(nodes.map(n => n.id)).toEqual(graph.nodes.map(n => n.id));
    for (const [i, node] of nodes.entries()) {
      const { x, y } = node.position;
      expect(x >= 0 && x + node.style.width <= width && y >= 0 && y + 84 <= height).toBe(true);
      for (const other of nodes.slice(i + 1)) {
        expect(Math.abs(other.position.x - x) >= node.style.width || Math.abs(other.position.y - y) >= 84).toBe(true);
      }
    }
    for (const edge of graph.edges) {
      const axis = vertical ? 'y' : 'x';
      const at = (id: string) => nodes.find(n => n.id === id)!.position[axis];
      expect(at(edge.target)).toBeGreaterThan(at(edge.source));
    }
  }
  expect(graph).toEqual(original);
});
