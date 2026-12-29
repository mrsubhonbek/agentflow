import type { PoolClient } from 'pg';
import { approvalFor, approvalMask, executeWorkflow } from '@agentflow/engine';
import type { Approval, Decision, ExecutionEvent, StepResult } from '@agentflow/shared';
import { demoWorkflows } from './demo';
import type { Models } from './models';

const day = 86_400_000;
const dailyLoad = [5, 9, 3, 7, 6, 8, 4, 10, 2, 6]; // 60 runs per ten days
const [release, market, support, documents, revenue, planning] = demoWorkflows;
type Slot = { id: string; at: number; index: number; workflow: typeof demoWorkflows[number] };

// Identity is a slot, never a date. Leave room for the last trace to finish
// before a real reviewer can act, including when booting just after midnight.
function schedule(now: number) {
  const end = now - 120_000;
  const midnight = Math.floor(end / day) * day;
  const slots: Slot[] = [];
  for (let d = 0; d < 30; d++) {
    const count = dailyLoad[d % dailyLoad.length];
    const start = midnight - (29 - d) * day;
    const window = Math.min(end - start, 21 * 3_600_000);
    for (let i = 0; i < count; i++) {
      const index = slots.length;
      const id = `af110300-b09a-461b-aece-${String(index + 1).padStart(12, '0')}`;
      const at = start + Math.floor(window * (i + 0.25 + (index * 17 % 49) / 100) / count);
      slots.push({ id, at, index, workflow: demoWorkflows[index % demoWorkflows.length] });
    }
  }
  return slots;
}

// Change inputs on a private copy only. Missing fields exercise actual tool
// failures (not fabricated terminal events); the user's saved graph is never read.
function exampleGraph({ workflow, index, at }: Slot) {
  const graph = structuredClone(workflow.graph);
  const sample = Math.floor(index / demoWorkflows.length);
  const date = new Date(at).toISOString().slice(0, 10);
  const trigger = graph.nodes.find(n => n.type === 'trigger')!.data.config;
  switch (workflow) {
    case release:
      trigger.input = JSON.stringify({ product: 'Atlas', version: `2.${4 + Math.floor(sample / 5)}.${sample % 5}` });
      if (sample % 6 === 1) {
        const plan = graph.nodes.find(n => n.id === 'release')!.data.config;
        plan.text = JSON.stringify({ ...JSON.parse(plan.text), publish: false });
      }
      break;
    case market: {
      const topic = ['Offline maps', 'Transit alerts', 'Cycle routes', 'Trail guides', 'City passes'][sample % 5];
      trigger.input = JSON.stringify({ topic, statusUrl: sample % 11 === 3 ? undefined : 'https://maps.example.test/status' });
      break;
    }
    case support:
      trigger.input = ['CSV export stalls', 'PDF export is blank', 'Export link expired', 'Missing report columns'][sample % 4]
        + ` (report ${1200 + index})`;
      break;
    case documents:
      trigger.input = JSON.stringify({
        checklist: `release-${date}.md`, report: sample % 9 === 4 ? undefined : `quarterly-report-${date}.pdf`,
      });
      break;
    case revenue: {
      const sales = [420 + (index * 37) % 830, 515 + (index * 53) % 940];
      if (sample % 8 === 2) sales.pop();
      trigger.input = JSON.stringify(sales);
      break;
    }
    case planning:
      trigger.input = date;
  }
  return graph;
}

type TraceEvent = {
  time: number; status: ExecutionEvent['status']; nodeId?: string;
  result?: StepResult; message?: string; approval?: Approval;
};

async function simulate(slot: Slot, models: Models) {
  const { id, workflow, index, at } = slot;
  const graph = exampleGraph(slot);
  const plan = await models.snapshot(graph, false) ?? undefined;
  const mask = approvalMask(graph);
  const trace: TraceEvent[] = [{ time: at, status: 'queued' }];
  const checkpoints = new Map<string, StepResult>();
  const decisions = new Map<string, Decision>();
  const finished = new Map<string, number>();
  const started = new Map<string, number>();
  let time = at;

  // The engine owns routing, results, approvals and recovery. Only the clock
  // is synthetic: siblings can overlap, joins wait for their slowest parent.
  async function phase() {
    const running = time + 40 + index * 73 % 450;
    trace.push({ time: running, status: 'running' });
    const ready = (id: string) => Math.max(running, ...graph.edges
      .filter(edge => edge.target === id).map(edge => finished.get(edge.source)!));
    const run = await executeWorkflow(graph, {
      models: plan, checkpoints, approvals: { executionId: id, decisions },
      async onStart(nodeId) {
        const start = ready(nodeId) + 10 + (index + started.size) % 29;
        started.set(nodeId, start);
        trace.push({ time: start, status: 'running', nodeId });
      },
      async onResult(result) {
        const { nodeId, status } = result;
        const node = graph.nodes.find(n => n.id === nodeId)!;
        const task = ['agent', 'llm', 'mcp'].includes(node.type);
        let end = Math.max(ready(nodeId), started.get(nodeId) ?? 0)
          + (task && started.has(nodeId) ? 250 + (index * 137 + finished.size * 251) % 1800 : 20);
        if ((node.type === 'agent' || node.type === 'llm') && status === 'completed') {
          const output = result.output as { text: string };
          for (const message of mask(output.text).match(/.{1,64}/gsu) ?? []) {
            trace.push({ time: end, nodeId, status: 'delta', message });
            end += 60 + index % 90;
          }
        }
        checkpoints.set(nodeId, result);
        finished.set(nodeId, end);
        trace.push({ time: end, status, nodeId, result });
      },
    });
    time = Math.max(running, ...finished.values()) + 15;
    trace.push({ time, status: run.status });
    return run;
  }

  let run = await phase();
  const gate = run.steps.find(step => step.status === 'waiting');
  // Leave the most recent two cycles interactive for the normal API and worker.
  if (gate?.status === 'waiting' && index < 180 - 2 * demoWorkflows.length) {
    const approval = approvalFor(id, graph, gate, plan);
    const decision = index % 7 === 0 ? 'rejected' : 'approved';
    time += 12_000 + index * 7187 % 80_000;
    trace.push({ time, status: decision, nodeId: gate.nodeId, approval });
    trace.push({ time: ++time, status: 'queued' });
    decisions.set(approval.key, decision);
    run = await phase();
  }

  let last = at - 1;
  const events = trace.sort((a, b) => a.time - b.time).map(({ time, ...event }, i) => {
    last = Math.max(time, last + 1);
    return { ...event, seq: i + 1, at: new Date(last).toISOString() };
  });
  return {
    id, workflowId: workflow.id, name: workflow.name, graph, models: plan,
    createdAt: events[0].at, status: run.status, events,
  };
}

// Each batch is one statement. Only successfully inserted executions may
// supply journal rows, even if a concurrent writer won a primary-key conflict.
const insert = `
  WITH batch AS (
    SELECT * FROM json_to_recordset($1::json) AS r(
      id uuid, "workflowId" uuid, name text, graph jsonb, models jsonb,
      "createdAt" timestamptz, status text, events json)
  ), added AS (
    INSERT INTO executions(id, workflow_id, name, graph, models, created_at, status, seq, example)
    SELECT id, "workflowId", name, graph, models, "createdAt", status, json_array_length(events), true
    FROM batch ON CONFLICT (id) DO NOTHING RETURNING id
  )
  INSERT INTO execution_events(execution_id, seq, at, node_id, status, result, message, approval, seeded)
  SELECT b.id, e.seq, e.at, e."nodeId", e.status, e.result, e.message, e.approval, true
  FROM batch b JOIN added USING (id)
  CROSS JOIN LATERAL json_to_recordset(b.events) AS e(
    seq integer, at timestamptz, "nodeId" text, status text, result json, message text, approval json)`;

export async function seedDemoHistory(client: PoolClient, models: Models) {
  const slots = schedule(Date.now());
  const { rows } = await client.query<{ id: string }>('SELECT id FROM executions WHERE id=ANY($1::uuid[])',
    [slots.map(s => s.id)]);
  const existing = new Set(rows.map(row => row.id));
  const missing = slots.filter(s => !existing.has(s.id));
  for (let i = 0; i < missing.length; i += 20) {
    const batch = await Promise.all(missing.slice(i, i + 20).map(slot => simulate(slot, models)));
    await client.query(insert, [JSON.stringify(batch)]);
  }
}
