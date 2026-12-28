import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { DashboardSummary } from '@agentflow/shared';
import { bucket, DashboardWidgets } from '../src/dashboard.js';

const empty: DashboardSummary = {
  scope: 'live', simulated: false,
  period: { timeZone: 'UTC', from: '2026-03-01T00:00:00.000Z', toExclusive: '2026-03-30T12:00:00.000Z' },
  runs: 0, completed: 0, failed: 0, averageDurationMs: null, successRate: null,
  waiting: 0, queue: { queued: 0, running: 0 },
  costs: { steps: 0, cost: null, coverage: 'empty', unpriced: 0 },
  providers: [], agents: [], events: [],
  activity: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-03-${String(i + 1).padStart(2, '0')}`, runs: 0, hours: Array(24).fill(0),
  })),
};
const render = (data: Partial<DashboardSummary>) =>
  renderToStaticMarkup(<DashboardWidgets workflows={[]} data={{ ...empty, ...data }} refresh={() => {}} />);

test('empty scope has 30 UTC days and 720 cells, but no invented duration, rate or spend', () => {
  const html = render({});
  expect(html).toContain('Mar 1 – Mar 30 · 30 days UTC');
  expect(html.match(/data-selected=/g)).toHaveLength(720);
  expect(html.match(/<strong>—<\/strong>/g)).toHaveLength(3);
  expect(html).not.toMatch(/NaN|Infinity|0\.0%|\$0/);
  expect(html).toContain('href="#usage/live"');
  expect(html).toContain('No events in this period.');
});

test('explicit zero survives partial totals, unknown providers and zero-duration failures', () => {
  const html = render({
    runs: 1, failed: 1, successRate: 0, averageDurationMs: 0,
    costs: { steps: 2, cost: '0.00', unpriced: 1, coverage: 'partial' },
    providers: [
      { kind: 'openai', steps: 1, cost: '0.00', unpriced: 0, coverage: 'complete' },
      { kind: 'ollama', steps: 1, cost: null, unpriced: 1, coverage: 'unknown' },
    ],
  });
  expect(html).toContain('$0.00 partial');
  expect(html).toContain('1 unpriced');
  expect(html).toContain('<b>Unknown</b>');
  expect(html).toContain('<b>$0.00</b>');
  expect(html).toContain('<strong>0.0%</strong>');
  expect(html).toContain('<strong>0 ms</strong>');
  expect(html).not.toMatch(/NaN|Infinity|Simulated costs/);
});

test('manual Demo keeps scoped usage, current queue and targets even without workflow metadata', () => {
  const html = render({
    scope: 'demo', simulated: true, waiting: 1, queue: { queued: 2, running: 3 },
    events: [{ executionId: 'run-id', workflowId: 'graph-id', at: '2026-03-30T00:00:00Z', seq: 4, status: 'waiting' }],
  });
  for (const href of ['#usage/demo', '#workflows/graph-id', '#executions/run-id', '#approvals/run-id']) {
    expect(html).toContain(`href="${href}"`);
  }
  expect(html).toContain('Demo · Simulated costs');
  expect(html).toContain('2 queued');
  expect(html).toContain('3 running');
  expect(html).toContain('Mar 30 · 00:00:00');
});

test('pointer positions map to all day and hour buckets, including both edges', () => {
  for (const n of [24, 30]) {
    for (let i = 0; i < n; i++) expect(bucket((i + .5) / n, n)).toBe(i);
    expect(bucket(-.001, n)).toBe(0);
    expect(bucket(1, n)).toBe(n - 1);
  }
});
