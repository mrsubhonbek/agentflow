import type { Execution, ExecutionDetail, ExecutionStatus, HistoryRun } from './execution';
import type { ModelBinding } from './models';

// USD per million tokens, with up to six decimal places. Monetary amounts
// travel as decimal strings so even a single token need not round to $0.00.
export type Rates = { input: number; output: number };
export type Receipt = {
  input: number | null;
  output: number | null;
  total: number | null;
  cost: string | null;
  source: 'provider' | 'estimate' | 'unknown';
};
type ModelStep = {
  nodeId: string;
  agentId: string | null;
  provider: string | null;
  model: string | null;
  kind: ModelBinding['kind'] | null;
  receipt: Receipt | null;
};

// Synthetic units, never provider metadata or an estimate from a saved rate.
type DemoUsage = { input: number; output: number; total: number; cost: string };
export type UsageStep = ModelStep & {
  status: 'running' | 'waiting' | 'completed' | 'failed';
  startedAt: string;
  durationMs: number;
  demo: DemoUsage | null;
};

// Compact journal projection used by both the list query and detail/SSE.
type Attempt = ModelStep & {
  type: 'agent' | 'llm';
  startedAt: string;
  waitingAt?: string | null;
  endedAt?: string | null;
  outcome?: 'completed' | 'failed' | null;
  characters: number;
};
export type HistoryFacts = {
  phases: { at: string; status: ExecutionStatus }[];
  lastEventAt: string;
  attempts: Attempt[];
};

function simulation({ type, characters }: Attempt): DemoUsage {
  // A fixed synthetic prompt budget per start and one output unit per four
  // streamed code points. Round once per response, never per chunk.
  const input = type === 'agent' ? 128 : 64;
  const output = Math.ceil(characters / 4);
  const cost = dollars(BigInt(input + 3 * output) * 1_000_000n);
  return { input, output, total: input + output, cost };
}

function elapsed(start: string, end: string) {
  return Math.max(0, new Date(end).getTime() - new Date(start).getTime());
}

export function historyRun(run: Execution, { phases, lastEventAt, attempts }: HistoryFacts): HistoryRun {
  // Stop open intervals at the journal cursor, not the current wall clock.
  // Parallel branches share a running interval; review and queue time do not.
  let activeMs = 0, waitingMs = 0;
  for (const [i, phase] of phases.entries()) {
    const ms = elapsed(phase.at, phases[i + 1]?.at ?? lastEventAt);
    if (phase.status === 'running') activeMs += ms;
    if (phase.status === 'waiting') waitingMs += ms;
  }
  const usage = attempts.map((step): UsageStep => {
    const { nodeId, agentId, provider, model, kind, startedAt, waitingAt, endedAt, outcome } = step;
    return {
      nodeId, agentId, provider, model, kind, startedAt: new Date(startedAt).toISOString(),
      status: outcome ?? (waitingAt ? 'waiting' : 'running'),
      // An agent proposal ends at the gate. Its later tool action is not a second model call.
      durationMs: elapsed(startedAt, waitingAt ?? endedAt ?? lastEventAt),
      receipt: run.live ? step.receipt : null, demo: run.live ? null : simulation(step),
    };
  });
  return { ...run, usage, lastEventAt, durationMs: elapsed(run.createdAt, lastEventAt), activeMs, waitingMs };
}

export function detailHistory({ graph, models, events, ...run }: ExecutionDetail): HistoryRun {
  const phases: HistoryFacts['phases'] = [];
  const started = new Map<string, Attempt>();
  const nodes = new Map(graph.nodes.map(n => [n.id, n.type]));
  for (const event of events) {
    const { nodeId, status, at } = event;
    if (nodeId === null) {
      phases.push({ at, status });
      continue;
    }
    const type = nodes.get(nodeId);
    if (type !== 'agent' && type !== 'llm') continue;
    if (status === 'running' && !started.has(nodeId)) {
      const binding = models && Object.hasOwn(models.bindings, nodeId) ? models.bindings[nodeId] : undefined;
      started.set(nodeId, {
        nodeId, type, startedAt: at, characters: 0, receipt: null,
        agentId: type === 'agent' ? binding?.agentId ?? null : null,
        provider: binding?.provider ?? null, model: binding?.model ?? null, kind: binding?.kind ?? null,
      });
    }
    const step = started.get(nodeId);
    if (!step) continue;
    if (status === 'usage') step.receipt = event.usage;
    // Masked Demo deltas carry the journal's code point count, not the placeholder length.
    if (status === 'delta' && !run.live) step.characters += event.characters ?? [...event.message].length;
    if (status === 'waiting') step.waitingAt = at;
    if (status === 'completed' || status === 'failed') {
      step.endedAt = at;
      step.outcome = status;
    }
  }
  return historyRun(run, {
    phases, lastEventAt: events.at(-1)?.at ?? run.createdAt,
    attempts: graph.nodes.flatMap(n => started.get(n.id) ?? []),
  });
}

export function detailUsage(run: ExecutionDetail) {
  return detailHistory(run).usage;
}

export function dollars(units: bigint) {
  const digits = units.toString().padStart(13, '0');
  return `${digits.slice(0, -12)}.${digits.slice(-12).replace(/0+$/, '').padEnd(2, '0')}`;
}

function units(amount: string) {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole + fraction.padEnd(12, '0'));
}

// Only live steps enter monetary and token totals. Missing fields are counted
// separately: a known subtotal (even $0) is not a complete total.
export function summarize(items: { receipt: Receipt | null; demo?: DemoUsage | null }[]) {
  const steps = items.filter(step => !step.demo);
  function tokens(key: 'input' | 'output' | 'total') {
    let known = 0, sum = 0n;
    for (const { receipt } of steps) {
      const value = receipt?.[key];
      if (value != null) { known++; sum += BigInt(value); }
    }
    return { value: known ? sum.toString() : null, missing: steps.length - known };
  }
  let actual = 0n, estimate = 0n, reported = 0, estimated = 0;
  for (const { receipt } of steps) {
    if (receipt?.cost == null) continue;
    if (receipt.source === 'provider') { actual += units(receipt.cost); reported++; }
    if (receipt.source === 'estimate') { estimate += units(receipt.cost); estimated++; }
  }
  return {
    steps: steps.length, input: tokens('input'), output: tokens('output'), total: tokens('total'),
    cost: reported + estimated ? dollars(actual + estimate) : null,
    actual: reported ? dollars(actual) : null, estimate: estimated ? dollars(estimate) : null,
    unpriced: steps.length - reported - estimated,
  };
}

export function summarizeDemo(steps: UsageStep[]) {
  let count = 0, input = 0, output = 0, cost = 0n;
  for (const { demo } of steps) {
    if (!demo) continue;
    count++;
    input += demo.input;
    output += demo.output;
    cost += units(demo.cost);
  }
  return { steps: count, input, output, total: input + output, cost: dollars(cost) };
}

// Scope is explicit even when the caller has merged both API collections.
// Manual Demo and reruns are user runs; rerunOf remains available on each row.
export function summarizeHistory(history: HistoryRun[], scope: 'live' | 'demo' | 'examples') {
  const runs = history.filter(r => r.example ? scope === 'examples' : scope === (r.live ? 'live' : 'demo'));
  const statuses = { queued: 0, running: 0, completed: 0, failed: 0, waiting: 0 };
  const activity = new Map<string, number>();
  const agents = new Map<string, { runs: Set<string>; steps: UsageStep[] }>();
  let durationMs = 0, activeMs = 0, waitingMs = 0;
  for (const run of runs) {
    statuses[run.status]++;
    durationMs += run.durationMs;
    activeMs += run.activeMs;
    waitingMs += run.waitingMs;
    const date = run.createdAt.slice(0, 10);
    activity.set(date, (activity.get(date) ?? 0) + 1);
    for (const step of run.usage) {
      if (!step.agentId) continue;
      const agent = agents.get(step.agentId) ?? { runs: new Set<string>(), steps: [] };
      agent.runs.add(run.id);
      agent.steps.push(step);
      agents.set(step.agentId, agent);
    }
  }
  const totals = (steps: UsageStep[]) => scope === 'live'
    ? { live: summarize(steps), demo: null } : { live: null, demo: summarizeDemo(steps) };
  return {
    runs: runs.length, statuses, durationMs, activeMs, waitingMs,
    ...totals(runs.flatMap(r => r.usage)),
    activity: Array.from(activity, ([date, runs]) => ({ date, runs })).sort((a, b) => a.date.localeCompare(b.date)),
    agents: Array.from(agents, ([agentId, { runs, steps }]) => ({
      agentId, runs: runs.size, ...totals(steps),
      completed: steps.filter(s => s.status === 'completed').length,
      failed: steps.filter(s => s.status === 'failed').length,
      durationMs: steps.reduce((sum, s) => sum + s.durationMs, 0),
      lastStartedAt: steps.reduce((last, s) => s.startedAt > last ? s.startedAt : last, ''),
    })),
  };
}
