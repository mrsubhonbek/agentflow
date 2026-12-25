import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { executeWorkflow } from '@agentflow/engine';
import type { Decision, ExecutionStatus, StepResult, WorkflowGraph } from '@agentflow/shared';

type Pending = { graph: WorkflowGraph; attempts: number; status: 'queued' | 'running' };
type Checkpoint = { node_id: string; status: string; result: StepResult | null; key: string | null };
const maxAttempts = 3;

export async function processExecution(client: PoolClient, id: string) {
  // The caller destroys this session on exit. Losing the connection also loses
  // the lock and prevents a stale worker from committing any more checkpoints.
  const lock = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [id]);
  if (!lock.rows[0].acquired) return;
  const { rows: [run] } = await client.query<Pending>(`
    UPDATE executions SET attempts = attempts + 1
    WHERE id = $1 AND status IN ('queued','running') RETURNING graph, attempts, status`, [id]);
  if (!run) return;

  // Serialize only commits, not the independent tasks. Each event and its run
  // version become visible in the same statement, in gap-free cursor order.
  let writes = Promise.resolve();
  function record(status: ExecutionStatus | StepResult['status'], nodeId?: string, result?: StepResult, message?: string) {
    writes = writes.then(async () => {
      await client.query(`
        WITH changed AS (
          UPDATE executions SET seq = seq + 1, status = CASE WHEN $2::text IS NULL THEN $3 ELSE status END
          WHERE id = $1 AND ($2::text IS NOT NULL OR $3::text = 'running' OR status = 'running') RETURNING seq
        )
        INSERT INTO execution_events(execution_id, seq, node_id, status, result, message)
          SELECT $1, seq, $2, $3, $4, $5 FROM changed`,
        [id, nodeId, status, result && JSON.stringify(result), message]);
    });
    return writes;
  }

  // Claim queued before reading decisions. A decision after that read puts the
  // run back in queued; the guarded final write above cannot erase that wakeup.
  if (run.status === 'queued') await record('running');
  const { rows } = await client.query<Checkpoint>(`
    SELECT node_id, status, result, approval->>'key' AS key FROM execution_events
    WHERE execution_id = $1 AND node_id IS NOT NULL ORDER BY seq`, [id]);
  const started = new Set<string>();
  const checkpoints = new Map<string, StepResult>();
  const decisions = new Map<string, Decision>();
  for (const row of rows) {
    if (row.status === 'running') started.add(row.node_id);
    if (row.result) checkpoints.set(row.node_id, row.result);
    if (row.key && (row.status === 'approved' || row.status === 'rejected')) decisions.set(row.key, row.status);
  }
  if (run.attempts > maxAttempts && (checkpoints.size < run.graph.nodes.length ||
    [...checkpoints.values()].some(step => step.status === 'waiting' || step.status === 'blocked'))) {
    for (const { id: nodeId } of run.graph.nodes) {
      const saved = checkpoints.get(nodeId);
      if (saved && saved.status !== 'waiting' && !(saved.status === 'blocked' && started.has(nodeId))) continue;
      const step: StepResult = started.has(nodeId)
        ? { nodeId, status: 'failed', message: 'Execution interrupted.' }
        : { nodeId, status: 'blocked' };
      await record(step.status, nodeId, step);
    }
    await record('failed', undefined, undefined, 'Demo recovery limit reached.');
    return;
  }

  const result = await executeWorkflow(run.graph, {
    checkpoints, approvals: { executionId: id, decisions },
    async onStart(nodeId) {
      if (!started.has(nodeId)) await record('running', nodeId);
      // Simulated service latency belongs to the offline Demo, not the browser.
      await delay(350);
    },
    onResult: step => record(step.status, step.nodeId, step),
  });
  await record(result.status);
}
