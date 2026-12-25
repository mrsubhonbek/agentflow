import {
  BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { validateWorkflow } from '@agentflow/engine';
import type { Execution, ExecutionDetail, ExecutionEvent, WorkflowGraph } from '@agentflow/shared';
import { Connections } from './connections';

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
  CREATE UNIQUE INDEX IF NOT EXISTS execution_node_phase
    ON execution_events(execution_id, node_id, (status = 'running')) WHERE node_id IS NOT NULL;
`;

const summary = `id, workflow_id AS "workflowId", name, rerun_of AS "rerunOf", created_at AS "createdAt", status`;
const events = `SELECT seq, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
  node_id AS "nodeId", status, result, message FROM execution_events`;
type Snapshot = { workflowId: string; name: string; graph: WorkflowGraph; matches: boolean };

@Injectable()
export class ExecutionStore {
  constructor(private readonly connections: Connections) {}

  private async query<T extends object>(sql: string, values: unknown[] = []) {
    try {
      return (await this.connections.postgres.query<T>(sql, values)).rows;
    } catch {
      throw new ServiceUnavailableException('Execution storage is unavailable.');
    }
  }

  async create(id: string, rerun: boolean, expected?: WorkflowGraph) {
    // The trigger input and context settings are part of the persisted AF-03 graph.
    // Never use graph data from the request as a source of steps or prior decisions.
    const [snapshot] = rerun
      ? await this.query<Snapshot>(`SELECT workflow_id AS "workflowId", name, graph, true AS matches
          FROM executions WHERE id = $1`, [id])
      : await this.query<Snapshot>(`SELECT id AS "workflowId", name, graph,
          ($2::jsonb IS NULL OR graph = $2::jsonb) AS matches FROM workflows WHERE id = $1`,
          [id, expected && JSON.stringify(expected)]);
    if (!snapshot) throw new NotFoundException(rerun ? 'Execution not found.' : 'Workflow not found.');
    if (!snapshot.matches) throw new ConflictException('Saved workflow changed. Reload before running.');
    const issues = validateWorkflow(snapshot.graph);
    if (issues.length) throw new BadRequestException({ message: 'Workflow is not runnable.', issues });

    // The queued row IS the outbox entry. No Redis operation in the HTTP request.
    const [created] = await this.query<Execution>(`
      WITH run AS (
        INSERT INTO executions(workflow_id, name, graph, rerun_of) VALUES ($1, $2, $3, $4) RETURNING *
      ), initial AS (
        INSERT INTO execution_events(execution_id, seq, status) SELECT id, seq, status FROM run
      )
      SELECT ${summary} FROM run
    `, [snapshot.workflowId, snapshot.name, JSON.stringify(snapshot.graph), rerun ? id : null]);
    return created;
  }

  list() {
    return this.query<Execution>(`SELECT ${summary} FROM executions ORDER BY created_at DESC, id DESC`);
  }

  async detail(id: string) {
    const [run] = await this.query<ExecutionDetail>(`
      SELECT ${summary}, graph, (SELECT json_agg(e ORDER BY e.seq)
        FROM (${events} WHERE execution_id = $1) e) AS events
      FROM executions WHERE id = $1`, [id]);
    if (!run) throw new NotFoundException('Execution not found.');
    return run;
  }

  async cursor(id: string, after: number) {
    const [run] = await this.query<{ seq: number; status: Execution['status'] }>(
      'SELECT seq, status FROM executions WHERE id = $1', [id]);
    if (!run) throw new NotFoundException('Execution not found.');
    if (after > run.seq) throw new BadRequestException('Unknown event ID.');
    return run;
  }

  read(id: string, after: number) {
    return this.query<ExecutionEvent>(
      `${events} WHERE execution_id = $1 AND seq > $2 ORDER BY seq LIMIT 64`, [id, after]);
  }
}
