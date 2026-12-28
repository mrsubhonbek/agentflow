import type { Decision, ExecutionStatus } from './execution';
import type { ProviderKind } from './models';

export type DashboardScope = 'examples' | 'demo' | 'live';

export type DashboardCost = {
  steps: number;
  cost: string | null;
  unpriced: number;
  // A known zero is complete or partial, never unknown.
  coverage: 'complete' | 'partial' | 'unknown' | 'empty';
};

export type DashboardEvent = {
  executionId: string;
  workflowId: string;
  seq: number;
  at: string;
  status: ExecutionStatus | Decision;
};

export type DashboardSummary = {
  scope: DashboardScope;
  // Run creation times and feed event times in [from, toExclusive).
  period: { timeZone: 'UTC'; from: string; toExclusive: string };
  runs: number;
  completed: number;
  failed: number;
  // Fraction in [0, 1] and elapsed time, both for completed + failed only.
  successRate: number | null;
  averageDurationMs: number | null;
  // Current counts in this scope, even for runs started before the period.
  waiting: number;
  queue: { queued: number; running: number };
  simulated: boolean;
  costs: DashboardCost;
  providers: (DashboardCost & { kind: ProviderKind | null })[];
  agents: { agentId: string; runs: number; completed: number; failed: number; durationMs: number }[];
  // Oldest first, hours[0..23] in UTC, including days with no starts.
  activity: { date: string; runs: number; hours: number[] }[];
  events: DashboardEvent[];
};
