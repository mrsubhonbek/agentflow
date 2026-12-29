import {
  BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { approvalMask, runtimePolicy, validateWorkflow } from '@agentflow/engine';
import {
  hasDemoBindings, historyRun, type DashboardEvent, type DashboardScope, type Execution, type ExecutionDetail, type ExecutionEvent,
  type ExecutionNotification,
  type HistoryFacts, type HistoryRun, type ModelPlan, type StepResult, type WorkflowGraph,
} from '@agentflow/shared';
import { Connections } from './connections';
import { dashboardPeriod, dashboardSummary } from './dashboard';
import { Models } from './models';

// Installed after workflows, including on volumes created before live execution.
export const executionSchema = `
  CREATE TABLE IF NOT EXISTS executions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id uuid NOT NULL REFERENCES workflows(id),
    name text NOT NULL,
    graph jsonb NOT NULL,
    rerun_of uuid REFERENCES executions(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','waiting')),
    attempts integer NOT NULL DEFAULT 0,
    seq integer NOT NULL DEFAULT 1
  );
  ALTER TABLE executions ADD COLUMN IF NOT EXISTS example boolean NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS executions_pending ON executions(created_at)
    WHERE status IN ('queued','running');
  CREATE TABLE IF NOT EXISTS execution_events (
    execution_id uuid NOT NULL REFERENCES executions(id),
    seq integer NOT NULL,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    node_id text,
    status text NOT NULL,
    result json,
    message text,
    PRIMARY KEY (execution_id, seq)
  );
  ALTER TABLE execution_events ADD COLUMN IF NOT EXISTS approval json;
  ALTER TABLE execution_events ADD COLUMN IF NOT EXISTS usage jsonb;
  -- NULL identifies rows already present on upgrade. Later events on the
  -- very same examples (including real approval decisions) are not seeds.
  ALTER TABLE execution_events ADD COLUMN IF NOT EXISTS seeded boolean;
  ALTER TABLE execution_events ALTER COLUMN seeded SET DEFAULT false;
  CREATE UNIQUE INDEX IF NOT EXISTS execution_usage ON execution_events(execution_id, node_id)
    WHERE status='usage';
  -- AF-05 treated waiting/blocked as final. Preserve those events, but allow
  -- a later start and exactly one terminal result when a dependency is released.
  CREATE UNIQUE INDEX IF NOT EXISTS execution_node_terminal ON execution_events(execution_id, node_id)
    WHERE node_id IS NOT NULL AND status IN ('completed','skipped','failed');
  CREATE UNIQUE INDEX IF NOT EXISTS execution_node_progress ON execution_events(execution_id, node_id, status)
    WHERE node_id IS NOT NULL AND status IN ('running','waiting','blocked');
  CREATE UNIQUE INDEX IF NOT EXISTS execution_decision
    ON execution_events(execution_id, node_id, (approval->>'key')) WHERE approval IS NOT NULL;
  DROP INDEX IF EXISTS execution_node_phase;
`;

const liveMode = `coalesce((models->>'live')::boolean,false) AS live`;
const summary = `id, workflow_id AS "workflowId", name, rerun_of AS "rerunOf", created_at AS "createdAt", status,
  example, ${liveMode}`;
const events = `SELECT seq, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
  node_id AS "nodeId", status, result, message, usage FROM execution_events`;
type Snapshot = { workflowId: string; name: string; graph: WorkflowGraph; matches: boolean; models: ModelPlan | null };
type HistoryRow = Omit<Execution, 'createdAt'> & { createdAt: Date | string; lastEventAt: Date | string } &
  Pick<HistoryFacts, 'phases' | 'attempts'>;
type NotificationRow = {
  executionId: string; seq: number; at: Date; status: ExecutionEvent['status'];
  example: boolean; live: boolean; historical: boolean; node: boolean; connectionFailed: boolean;
};

function projectHistory({ phases, attempts, lastEventAt, createdAt, ...run }: HistoryRow) {
  return historyRun({ ...run, createdAt: new Date(createdAt).toISOString() },
    { phases, attempts, lastEventAt: new Date(lastEventAt).toISOString() });
}

// Decide visibility before projecting any frame: a seek to an earlier delta
// must not recover a withheld checkpoint. Parallel nodes have separate streams.
function tracePreview(mask: ReturnType<typeof approvalMask>, live: boolean, batch: ExecutionEvent[], context = batch) {
  function hideResult(result: StepResult) {
    // Check nested strings before JSON escaping obscures fields in embedded JSON.
    let sensitive = false;
    const text = JSON.stringify(result, (_, value: unknown) => {
      if (typeof value === 'string' && mask(value) !== value) sensitive = true;
      return value;
    });
    return sensitive || mask(text) !== text || text.includes('[redacted]');
  }

  const streams = new Map<string, string>();
  const hidden = new Set<string>();
  const completed = new Set<string>();
  for (const event of context) {
    if (event.nodeId === null) continue;
    const { nodeId, status } = event;
    if (status === 'delta') streams.set(nodeId, (streams.get(nodeId) ?? '') + event.message);
    if (status === 'completed') completed.add(nodeId);
    if (event.result) {
      if (hideResult(event.result)) hidden.add(nodeId);
    } else if (status === 'completed' || status === 'failed' || status === 'waiting') {
      hidden.add(nodeId);
    }
  }
  for (const [id, text] of streams) {
    if (mask(text, !completed.has(id)) !== text) hidden.add(id);
  }
  return batch.map((event): ExecutionEvent => {
    if ('message' in event && event.message) {
      const message = event.status === 'delta' && hidden.has(event.nodeId) ? '[redacted]' : mask(event.message);
      if (!live && event.status === 'delta' && message !== event.message) {
        return { ...event, message, characters: [...event.message].length };
      }
      event = { ...event, message };
    }
    if (event.nodeId !== null && event.result && hideResult(event.result)) {
      return { ...event, result: null };
    }
    return event;
  });
}

@Injectable()
export class ExecutionStore {
  constructor(private readonly connections: Connections, private readonly models: Models) {}

  private async query<T extends object>(sql: string, values: unknown[] = []) {
    try {
      return (await this.connections.postgres.query<T>(sql, values)).rows;
    } catch {
      throw new ServiceUnavailableException('Execution storage is unavailable.');
    }
  }

  async create(id: string, rerun: boolean, expected?: WorkflowGraph, live = false) {
    // The trigger input and context settings are part of the persisted AF-03 graph.
    // Never use graph data from the request as a source of steps or prior decisions.
    const [snapshot] = rerun
      ? await this.query<Snapshot>(`SELECT workflow_id AS "workflowId", name, graph, models, true AS matches
          FROM executions WHERE id = $1`, [id])
      : await this.query<Snapshot>(`SELECT id AS "workflowId", name, graph,
          ($2::jsonb IS NULL OR graph = $2::jsonb) AS matches FROM workflows WHERE id = $1`,
          [id, expected && JSON.stringify(expected)]);
    if (!snapshot) throw new NotFoundException(rerun ? 'Execution not found.' : 'Workflow not found.');
    if (!snapshot.matches) throw new ConflictException('Saved workflow changed. Reload before running.');
    const issues = validateWorkflow(snapshot.graph);
    if (issues.length) throw new BadRequestException({ message: 'Workflow is not runnable.', issues });
    if (rerun && (Boolean(snapshot.models?.live) !== live || (live && !runtimePolicy.externalCalls))) {
      throw new ConflictException('Rerun requires the original execution mode and explicit live consent.');
    }
    const models = rerun ? snapshot.models : await this.models.snapshot(snapshot.graph, live);
    if (rerun && models?.live) {
      if (hasDemoBindings(snapshot.graph, models)) throw new BadRequestException('Demo bindings cannot run live.');
      await this.models.refreshRates(models);
    }

    // The queued row IS the outbox entry. No Redis operation in the HTTP request.
    const [created] = await this.query<Execution>(`
      WITH run AS (
        INSERT INTO executions(workflow_id, name, graph, rerun_of, models) VALUES ($1, $2, $3, $4, $5) RETURNING *
      ), initial AS (
        INSERT INTO execution_events(execution_id, seq, status) SELECT id, seq, status FROM run
      )
      SELECT ${summary} FROM run
    `, [snapshot.workflowId, snapshot.name, JSON.stringify(snapshot.graph), rerun ? id : null, models]);
    return created;
  }

  // One row per run. Only phase boundaries and started models leave the
  // database; no prompts, responses, credentials or checkpoints.
  private static readonly history = `SELECT ${summary},
      (SELECT at FROM execution_events WHERE execution_id=x.id AND seq=x.seq) AS "lastEventAt",
      ARRAY(SELECT json_build_object('at', at, 'status', status) FROM execution_events
        WHERE execution_id=x.id AND node_id IS NULL ORDER BY seq) AS phases,
      ARRAY(SELECT json_build_object('nodeId', s.node_id, 'type', n.block->>'type', 'receipt', u.usage,
        'startedAt', s.at, 'waitingAt', a.waiting, 'endedAt', a.ended, 'outcome', a.outcome,
        'characters', coalesce(a.characters, 0),
        'agentId', CASE WHEN n.block->>'type'='agent' THEN x.models->'bindings'->s.node_id->>'agentId' END,
        'provider', x.models->'bindings'->s.node_id->>'provider',
        'model', x.models->'bindings'->s.node_id->>'model',
        'kind', x.models->'bindings'->s.node_id->>'kind')
      FROM jsonb_array_elements(x.graph->'nodes') WITH ORDINALITY AS n(block, position)
      JOIN execution_events s ON s.execution_id=x.id AND s.node_id=n.block->>'id' AND s.status='running'
      LEFT JOIN execution_events u ON u.execution_id=x.id AND u.node_id=s.node_id AND u.status='usage'
      CROSS JOIN LATERAL (
        SELECT max(at) FILTER (WHERE status='waiting') AS waiting,
          max(at) FILTER (WHERE status IN ('completed','failed')) AS ended,
          max(status) FILTER (WHERE status IN ('completed','failed')) AS outcome,
          sum(char_length(message)) FILTER (WHERE status='delta') AS characters
        FROM execution_events WHERE execution_id=x.id AND node_id=s.node_id AND seq>s.seq
      ) a
      WHERE n.block->>'type' IN ('llm','agent') ORDER BY n.position
    ) AS attempts FROM executions x`;

  async list(examples = false): Promise<HistoryRun[]> {
    const rows = await this.query<HistoryRow>(`${ExecutionStore.history}
      WHERE x.example=$1 ORDER BY created_at DESC, id DESC`, [examples]);
    return rows.map(projectHistory);
  }

  async dashboard(scope: DashboardScope) {
    const period = dashboardPeriod(new Date());
    // One statement: an approval cannot change the queue between the history
    // and feed reads. Older runs can still be active or receive a decision.
    const [snapshot] = await this.query<{
      history: HistoryRow[]; events: DashboardEvent[]; waiting: number; queued: number; running: number;
    }>(`
      WITH scoped AS (
        SELECT id, workflow_id, created_at, status FROM executions
        WHERE example=$1 AND coalesce((models->>'live')::boolean,false)=$2
          AND created_at < $4
      )
      SELECT count(*) FILTER (WHERE status='waiting')::int AS waiting,
        count(*) FILTER (WHERE status='queued')::int AS queued,
        count(*) FILTER (WHERE status='running')::int AS running,
        ARRAY(SELECT row_to_json(h) FROM (
          ${ExecutionStore.history} WHERE x.id IN (SELECT id FROM scoped WHERE created_at >= $3)
        ) h) AS history,
        ARRAY(SELECT json_build_object('executionId', x.id, 'workflowId', x.workflow_id,
          'seq', e.seq, 'at', e.at, 'status', e.status)
          FROM execution_events e JOIN scoped x ON x.id=e.execution_id
          WHERE e.at >= $3 AND e.at < $4 AND (e.node_id IS NULL OR e.status IN ('approved','rejected'))
          ORDER BY e.at DESC, e.execution_id DESC, e.seq DESC LIMIT 10) AS events
      FROM scoped`, [scope === 'examples', scope === 'live', period.from, period.toExclusive]);
    return dashboardSummary(scope, period, snapshot.history.map(projectHistory), snapshot, snapshot.events);
  }

  async notifications(): Promise<ExecutionNotification[]> {
    // Read only transition metadata. Neither event text nor model/approval
    // payloads nor workflow names belong in the notification feed.
    const rows = await this.query<NotificationRow>(`
      SELECT x.id AS "executionId", e.seq, e.at, e.status, x.example,
        coalesce((x.models->>'live')::boolean,false) AS live,
        x.example AND coalesce(e.seeded,true) AS historical, e.node_id IS NOT NULL AS node,
        e.status='failed' AND e.result->>'code'='provider_connection_failed' AS "connectionFailed"
      FROM execution_events e JOIN executions x ON x.id=e.execution_id
      WHERE (e.node_id IS NULL AND e.status IN ('completed','failed','running'))
         OR (e.node_id IS NOT NULL AND e.status IN ('waiting','approved','failed'))
      ORDER BY e.execution_id, e.seq`);
    const notifications: ExecutionNotification[] = [];
    const approved = new Set<string>();
    for (const { executionId, seq, at, status, example, live, historical, node, connectionFailed } of rows) {
      let type: ExecutionNotification['type'];
      if (node) {
        if (status === 'approved') {
          approved.add(executionId);
          continue;
        }
        if (status === 'waiting') type = 'approval_required';
        else if (status === 'failed' && live && !example && connectionFailed) type = 'provider_connection_failed';
        else continue;
      } else if (status === 'completed' || status === 'failed') type = status;
      // Rejection also requeues a run to close blocked nodes. It is not
      // a resumption, and neither is a decision before the worker starts.
      else if (status === 'running' && approved.delete(executionId)) type = 'resumed';
      else continue;
      notifications.push({
        id: `${executionId}:${seq}`, executionId, seq, at: at.toISOString(), type,
        source: example ? 'examples' : live ? 'live' : 'demo', historical,
      });
    }
    return notifications.sort((a, b) => b.at.localeCompare(a.at) || a.executionId.localeCompare(b.executionId) || b.seq - a.seq);
  }

  async detail(id: string) {
    const [run] = await this.query<ExecutionDetail>(`
      SELECT ${summary}, graph, models, (SELECT json_agg(e ORDER BY e.seq)
        FROM (${events} WHERE execution_id = $1) e) AS events
      FROM executions WHERE id = $1`, [id]);
    if (!run) throw new NotFoundException('Execution not found.');
    const mask = approvalMask(run.graph);
    const graph = structuredClone(run.graph);
    for (const { data } of graph.nodes) {
      data.label = mask(data.label);
      for (const [name, text] of Object.entries(data.config)) data.config[name] = mask(text);
    }
    return { ...run, graph, events: tracePreview(mask, !!run.live, run.events) };
  }

  async cursor(id: string, after: number) {
    const [run] = await this.query<{ seq: number; status: Execution['status']; graph: WorkflowGraph; live: boolean }>(
      `SELECT seq, status, graph, ${liveMode} FROM executions WHERE id = $1`, [id]);
    if (!run) throw new NotFoundException('Execution not found.');
    if (after > run.seq) throw new BadRequestException('Unknown event ID.');
    const mask = approvalMask(run.graph);
    const read = async (seq: number) => {
      const batch = await this.query<ExecutionEvent>(
        `${events} WHERE execution_id = $1 AND seq > $2 ORDER BY seq LIMIT 64`, [id, seq]);
      const nodes = new Set(batch.flatMap(e => e.status === 'delta' ? [e.nodeId] : []));
      // A cursor or a batch boundary can bisect a secret. Inspect the complete
      // recorded streams for these nodes, but deliver only the requested page.
      const context = nodes.size ? await this.query<ExecutionEvent>(
        `${events} WHERE execution_id = $1 AND node_id = ANY($2)
          AND (status IN ('delta','completed','failed','waiting') OR result IS NOT NULL) ORDER BY seq`,
        [id, [...nodes]]) : batch;
      return tracePreview(mask, run.live, batch, context);
    };
    return { seq: run.seq, status: run.status, read };
  }
}
