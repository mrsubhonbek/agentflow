import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { approvalMask, callTool, demoTask, executeWorkflow, nodeTools, openKey, runtimePolicy, streamModel } from '@agentflow/engine';
import type { Decision, ExecutionStatus, ModelPlan, Receipt, StepResult, WorkflowGraph } from '@agentflow/shared';

type Pending = { graph: WorkflowGraph; models: ModelPlan | null; attempts: number; status: 'queued' | 'running' };
type Checkpoint = { node_id: string; status: string; result: StepResult | null; key: string | null; message: string | null };
const maxAttempts = 3;

export async function processExecution(client: PoolClient, id: string) {
  // The caller destroys this session on exit. Losing the connection also loses
  // the lock and prevents a stale worker from committing any more checkpoints.
  const lock = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [id]);
  if (!lock.rows[0].acquired) return;
  const { rows: [run] } = await client.query<Pending>(`
    UPDATE executions SET attempts = attempts + 1
    WHERE id = $1 AND status IN ('queued','running') RETURNING graph, models, attempts, status`, [id]);
  if (!run) return;

  // Serialize only commits, not the independent tasks. Each event and its run
  // version become visible in the same statement, in gap-free cursor order.
  let writes = Promise.resolve();
  function record(status: ExecutionStatus | StepResult['status'] | 'delta' | 'calling' | 'usage',
    nodeId?: string, result?: StepResult, message?: string, usage?: Receipt) {
    writes = writes.then(async () => {
      await client.query(`
        WITH changed AS (
          UPDATE executions SET seq = seq + 1, status = CASE WHEN $2::text IS NULL THEN $3 ELSE status END
          WHERE id = $1 AND ($2::text IS NOT NULL OR $3::text = 'running' OR status = 'running') RETURNING seq
        )
        INSERT INTO execution_events(execution_id, seq, node_id, status, result, message, usage)
          SELECT $1, seq, $2, $3, $4, $5, $6 FROM changed`,
        [id, nodeId, status, result && JSON.stringify(result), message, usage]);
    });
    return writes;
  }

  // Claim queued before reading decisions. A decision after that read puts the
  // run back in queued; the guarded final write above cannot erase that wakeup.
  if (run.status === 'queued') await record('running');
  const { rows } = await client.query<Checkpoint>(`
    SELECT node_id, status, result, message, approval->>'key' AS key FROM execution_events
    WHERE execution_id = $1 AND node_id IS NOT NULL ORDER BY seq`, [id]);
  const started = new Set<string>();
  const dispatched = new Set<string>();
  const checkpoints = new Map<string, StepResult>();
  const decisions = new Map<string, Decision>();
  const streamed = new Map<string, number>();
  for (const row of rows) {
    if (row.status === 'running') started.add(row.node_id);
    if (row.status === 'calling') dispatched.add(row.node_id);
    if (row.status === 'delta' && row.message) {
      streamed.set(row.node_id, (streamed.get(row.node_id) ?? 0) + row.message.length);
    }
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
    await record('failed', undefined, undefined, 'Execution recovery limit reached.');
    return;
  }

  const models = run.models ?? undefined;
  const mask = approvalMask(run.graph);
  const result = await executeWorkflow(run.graph, {
    checkpoints, approvals: { executionId: id, decisions }, models,
    async onStart(nodeId) {
      if (!started.has(nodeId)) await record('running', nodeId);
      // Simulated service latency belongs to the offline Demo, not the browser.
      if (!models?.live) await delay(350);
    },
    async executeTask(task) {
      const { id: nodeId, type } = task.node;
      if (type === 'mcp') return demoTask(task);
      const binding = models && Object.hasOwn(models.bindings, nodeId) ? models.bindings[nodeId] : undefined;
      const emit = (text: string) => record('delta', nodeId, undefined, text);
      if (!models?.live) {
        const output = demoTask(task, binding?.system);
        const remaining = mask(output.text).slice(streamed.get(nodeId) ?? 0);
        for (const chunk of remaining.match(/.{1,64}/gsu) ?? []) {
          await emit(chunk);
          await delay(60);
        }
        return output;
      }
      // The durable 'running' event precedes the HTTP request. After a crash
      // its outcome may be unknown, so fail closed rather than paying twice.
      if (started.has(nodeId) || !binding || !runtimePolicy.externalCalls) throw new Error('Model unavailable.');
      let key = '';
      if (binding.kind !== 'ollama') {
        const { rows: [credential] } = await client.query<{ encrypted: Buffer }>(`
          SELECT encrypted FROM ai_providers WHERE id=$1 AND revision=$2 AND kind=$3 AND destination=$4`,
        [binding.providerId, binding.revision, binding.kind, binding.endpoint]);
        if (!credential || !binding.revision) throw new Error('Credential unavailable.');
        key = openKey(credential.encrypted, binding.revision);
      }
      const tools = nodeTools(models, nodeId);
      const report = (usage: Receipt) => record('usage', nodeId, undefined, undefined, usage);
      if (type === 'agent' && tools.length) {
        const choices = tools.map(({ id, name, inputSchema }) => ({ id, name, inputSchema }));
        const system = `${binding.system}\nChoose one MCP tool. Respond only with JSON ` +
          `{"tool":"id","arguments":{}} matching its schema. Choices: ${JSON.stringify(choices)}`;
        // Do not stream unvalidated model proposals into the journal.
        const proposal = await streamModel({ ...binding, system }, task, key, async () => {}, report);
        if (key) JSON.parse(proposal, (field, value) => {
          if (field.includes(key) || (typeof value === 'string' && value.includes(key))) throw new Error('Unsafe proposal.');
          return value;
        });
        return proposal;
      }
      return { simulated: false, text: await streamModel(binding, task, key, emit, report) };
    },
    async invokeTool(nodeId, tool, call) {
      if (dispatched.has(nodeId) || !runtimePolicy.externalCalls) throw new Error('Uncertain tool outcome.');
      async function connected() {
        const connection = await client.query('SELECT 1 FROM mcp_connections WHERE id=$1 AND descriptor=$2', [tool.id, tool]);
        if (!connection.rowCount) throw new Error('Tool unavailable.');
      }
      await connected();
      const text = await callTool(tool, call, async () => {
        // Discovery may take time. Recheck the connection and commit a unique
        // intent before tools/call. No replay if its outcome is uncertain.
        await connected();
        await record('calling', nodeId, undefined, tool.name);
      });
      if (mask(text) !== text) throw new Error('Unsafe tool result.');
      await record('delta', nodeId, undefined, text);
      return text;
    },
    onResult: step => record(step.status, step.nodeId, step),
  });
  await record(result.status);
}
