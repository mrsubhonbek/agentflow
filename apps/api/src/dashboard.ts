import {
  summarize, summarizeDemo, summarizeHistory, type DashboardCost, type DashboardEvent, type DashboardScope,
  type DashboardSummary, type HistoryRun, type UsageStep,
} from '@agentflow/shared';

const day = 86_400_000;

export function dashboardPeriod(now: Date): DashboardSummary['period'] {
  const midnight = Math.floor(now.getTime() / day) * day;
  return {
    timeZone: 'UTC',
    from: new Date(midnight - 29 * day).toISOString(),
    // Include the current millisecond, not future starts later today.
    toExclusive: new Date(now.getTime() + 1).toISOString(),
  };
}

function cost(summary: ReturnType<typeof summarize | typeof summarizeDemo>): DashboardCost {
  const { steps, cost } = summary;
  const unpriced = 'unpriced' in summary ? summary.unpriced : 0;
  return {
    steps, cost, unpriced,
    coverage: !steps ? 'empty' : cost === null ? 'unknown' : unpriced ? 'partial' : 'complete',
  };
}

// The store selects the scope and period in the same snapshot as the current
// counts and recent events. Never expose a row, binding or event payload here.
export function dashboardSummary(
  scope: DashboardScope, period: DashboardSummary['period'], history: HistoryRun[],
  current: { waiting: number; queued: number; running: number }, events: DashboardEvent[],
): DashboardSummary {
  const summary = summarizeHistory(history, scope);
  const { completed, failed } = summary.statuses;
  const terminal = completed + failed;
  const simulated = scope !== 'live';
  const start = Date.parse(period.from);
  const activity = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(start + i * day).toISOString().slice(0, 10),
    runs: 0, hours: Array<number>(24).fill(0),
  }));
  const groups = new Map<UsageStep['kind'], UsageStep[]>();
  let elapsed = 0;
  for (const run of history) {
    if (run.status === 'completed' || run.status === 'failed') elapsed += run.durationMs;
    const at = new Date(run.createdAt);
    const bucket = activity[Math.floor((at.getTime() - start) / day)];
    bucket.runs++;
    bucket.hours[at.getUTCHours()]++;
    for (const step of run.usage) {
      const group = groups.get(step.kind) ?? [];
      group.push(step);
      groups.set(step.kind, group);
    }
  }
  const providers = Array.from(groups, ([kind, steps]) => ({
    kind, ...cost(simulated ? summarizeDemo(steps) : summarize(steps)),
  })).sort((a, b) => (a.kind ?? '').localeCompare(b.kind ?? ''));
  const agents = summary.agents
    .sort((a, b) => b.runs - a.runs || a.agentId.localeCompare(b.agentId))
    .slice(0, 10)
    .map(({ agentId, runs, completed, failed, durationMs }) => ({ agentId, runs, completed, failed, durationMs }));
  return {
    scope, period, runs: summary.runs, completed, failed,
    successRate: terminal ? completed / terminal : null,
    averageDurationMs: terminal ? elapsed / terminal : null,
    waiting: current.waiting, queue: { queued: current.queued, running: current.running },
    simulated, costs: cost(summary.live ?? summary.demo!), providers, agents, activity,
    events: events.map(({ executionId, workflowId, seq, at, status }) =>
      ({ executionId, workflowId, seq, at: new Date(at).toISOString(), status })),
  };
}
