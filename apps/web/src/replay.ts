import {
  canResume, historyRun, type Decision, type ExecutionDetail, type ExecutionEvent, type ExecutionStatus,
  type GraphEdge, type GraphNode, type HistoryFacts, type Value,
} from '@agentflow/shared';
import { stepEvents, type StepEvent } from './execution.js';

export const replaySpeeds = [0.5, 1, 2, 4] as const;
export type ReplaySpeed = typeof replaySpeeds[number];

export type ReplayNode = {
  status: StepEvent['status'] | 'pending';
  step?: StepEvent;
  input?: Value;
  stream?: string;
  decision?: Decision;
  durationMs?: number;
  waitingMs?: number;
};

function visible(value: Value | undefined) {
  return value !== undefined && !JSON.stringify(value).includes('[redacted]') ? value : undefined;
}

// false = known skip, undefined = insufficient evidence (including a masked route).
function carries(edge: GraphEdge, source?: StepEvent) {
  if (source?.status === 'skipped') return false;
  if (source?.status !== 'completed') return;
  if (edge.sourceHandle !== 'true' && edge.sourceHandle !== 'false') return true;
  if (source.result?.status === 'completed' && source.result.branch) return source.result.branch === edge.sourceHandle;
}

// Only project values already present in the preview. Never evaluate a template,
// condition or trigger, or substitute streamed text for a withheld result.
function incomingValue(node: GraphNode, incoming: GraphEdge[], steps: Map<string, StepEvent>) {
  const inputs: [string, Value][] = [];
  for (const edge of incoming) {
    const source = steps.get(edge.source);
    const active = carries(edge, source);
    if (active === false) continue;
    if (!active || source?.result?.status !== 'completed') return;
    const output = visible(source.result.output);
    if (output === undefined) return;
    inputs.push([edge.targetHandle, output]);
  }
  if (!inputs.length) return;
  if (node.type !== 'merge') return inputs.length === 1 ? inputs[0][1] : undefined;
  // Don't select a winner for an "any" join with competing inputs.
  if (node.data.config.strategy === 'all' || inputs.length === 1) return Object.fromEntries(inputs);
}

export function prepareReplay(run: ExecutionDetail) {
  const { graph } = run;
  const origin = Date.parse(run.createdAt);
  const incoming = new Map(graph.nodes.map(node => [node.id, [] as GraphEdge[]]));
  for (const edge of graph.edges) incoming.get(edge.target)?.push(edge);

  // Journal order is authoritative, even if the clock moves backwards. The
  // public timeline contains no results or future decisions.
  const events: ExecutionEvent[] = [];
  const moments: { seq: number; offsetMs: number }[] = [];
  let durationMs = 0;
  for (const event of [...run.events].sort((a, b) => a.seq - b.seq)) {
    if (event.seq === events.at(-1)?.seq) continue;
    durationMs = Math.max(durationMs, Date.parse(event.at) - origin);
    if (!Number.isFinite(durationMs)) throw new Error('Invalid execution timestamp');
    moments.push({ seq: event.seq, offsetMs: durationMs });
    events.push(event);
  }
  const clamp = (ms: number) => Math.min(durationMs, Math.max(0, ms));
  function advance(positionMs: number, elapsedMs: number, speed: ReplaySpeed) {
    return clamp(positionMs + elapsedMs * speed);
  }

  // Inclusive cursor. Supply seq to inspect individual commits in the same ms.
  function frameAt(ms: number, throughSeq = Infinity) {
    const positionMs = clamp(ms);
    let count = 0;
    for (const { offsetMs, seq } of moments) {
      if (offsetMs > positionMs || (offsetMs === positionMs && seq > throughSeq)) break;
      count++;
    }
    const prefix = events.slice(0, count);
    const steps = stepEvents({ events: prefix });
    const phases: HistoryFacts['phases'] = [];
    const nodes = new Map<string, ReplayNode>();
    for (const { id } of graph.nodes) {
      const step = steps.get(id);
      nodes.set(id, { step, status: step?.status ?? 'pending' });
    }

    const waits = new Map<string, StepEvent>();
    let status: ExecutionStatus = 'queued';
    let message: string | null | undefined;
    for (const [i, event] of prefix.entries()) {
      const { nodeId } = event;
      const { offsetMs } = moments[i];
      if (nodeId === null) {
        status = event.status;
        message = event.message;
        phases.push({ at: new Date(origin + offsetMs).toISOString(), status });
        continue;
      }
      const node = nodes.get(nodeId);
      if (!node) continue;
      const remaining = positionMs - offsetMs;
      switch (event.status) {
        case 'running':
          node.durationMs = remaining;
          break;
        case 'delta':
          if (node.status === 'running' || node.status === 'calling') node.stream = (node.stream ?? '') + event.message;
          break;
        case 'waiting':
          waits.set(nodeId, event);
          node.waitingMs = remaining;
          break;
        case 'approved':
        case 'rejected':
          node.decision = event.status;
          if (node.waitingMs !== undefined) node.waitingMs -= remaining;
          break;
        case 'completed':
        case 'failed':
          if (node.durationMs !== undefined) node.durationMs -= remaining;
          if (node.waitingMs !== undefined && !node.decision) node.waitingMs -= remaining;
          break;
      }
    }
    const { activeMs, waitingMs } = historyRun(run, {
      phases, attempts: [], lastEventAt: new Date(origin + positionMs).toISOString(),
    });
    const activeEdgeIds = new Set<string>();
    for (const node of graph.nodes) {
      const state = nodes.get(node.id)!;
      if (state.status === 'pending' || state.status === 'blocked' || state.status === 'skipped') continue;
      const edges = incoming.get(node.id)!;
      const wait = waits.get(node.id);
      if (wait) {
        if (wait.result?.status === 'waiting') state.input = visible(wait.result.input);
      } else {
        state.input = incomingValue(node, edges, steps);
      }
      if (!canResume(status) || (state.status !== 'running' && state.status !== 'calling')) continue;
      for (const edge of edges) {
        if (carries(edge, steps.get(edge.source))) activeEdgeIds.add(edge.id);
      }
    }
    return { positionMs, status, message, activeMs, waitingMs, nodes, activeEdgeIds, events: prefix };
  }
  return { graph, durationMs, moments, advance, frameAt };
}
