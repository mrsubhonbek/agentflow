import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { approvalFor, approvalText } from '@agentflow/engine';
import type { Approval, ApprovalEntry, Decision, ModelPlan, StepResult, WorkflowGraph } from '@agentflow/shared';
import { Connections } from './connections';

type RequestRow = {
  id: string;
  example: boolean;
  name: string;
  graph: WorkflowGraph;
  models: ModelPlan | null;
  waiting: Extract<StepResult, { status: 'waiting' }>;
  requested: Date;
  decisions: { approval: Approval; status: Decision; at: string }[];
  pending: boolean;
};

@Injectable()
export class ApprovalStore {
  constructor(private readonly connections: Connections) {}

  // The original waiting event is the durable request, including for AF-05 volumes.
  // Never look up the mutable workflow or accept action parameters from the client.
  async list(scope: boolean | { id: string; nodeId: string } = false): Promise<ApprovalEntry[]> {
    // A decision addresses the exact execution in either collection.
    const targeted = typeof scope !== 'boolean';
    const { rows } = await this.connections.postgres.query<RequestRow>(`
      SELECT x.id, x.example, x.name, x.graph, x.models, w.result AS waiting, w.at AS requested,
        x.status IN ('waiting','queued','running') AND NOT EXISTS (
          SELECT 1 FROM execution_events t WHERE t.execution_id=x.id AND t.node_id=w.node_id
            AND t.status IN ('completed','failed','skipped')
        ) AS pending,
        ARRAY(SELECT json_build_object('approval',d.approval,'status',d.status,'at',d.at)
          FROM execution_events d WHERE d.execution_id=x.id AND d.node_id=w.node_id
            AND d.approval IS NOT NULL ORDER BY d.seq DESC) AS decisions
      FROM execution_events w JOIN executions x ON x.id=w.execution_id
      WHERE w.status='waiting' AND w.node_id IS NOT NULL
        AND ${targeted ? 'x.id=$1 AND w.node_id=$2' : 'x.example=$1'}
      ORDER BY w.at DESC`, targeted ? [scope.id, scope.nodeId] : [scope]).catch(() => {
      throw new ServiceUnavailableException('Approval storage is unavailable.');
    });
    const entries: ApprovalEntry[] = [];
    for (const row of rows) {
      // The execution snapshot owns the mode, even for historical decisions.
      // Runs predating model snapshots could only run in Demo.
      const base = {
        workflow: approvalText(row.name), requestedAt: row.requested.toISOString(),
        live: row.models?.live === true, example: row.example,
      };
      for (const { approval, status, at } of row.decisions) {
        entries.push({ ...approval, ...base, decision: status, decidedAt: at });
      }
      if (!row.pending) continue;
      const current = approvalFor(row.id, row.graph, row.waiting, row.models ?? undefined);
      if (!row.decisions.some(d => d.approval.key === current.key)) {
        entries.push({ ...current, ...base, decision: null, decidedAt: null });
      }
    }
    return entries;
  }

  async decide(id: string, nodeId: string, key: string, decision: Decision) {
    const pending = (await this.list({ id, nodeId })).find(item => !item.decision && item.key === key);
    if (!pending) throw new ConflictException('This approval is no longer pending.');
    // Both events and the outbox transition commit together. The unique decision
    // index rolls back the complete statement if two clients race on the same key.
    const { rows } = await this.connections.postgres.query<{ seq: number }>(`
      WITH resumed AS (
        UPDATE executions SET seq=seq+2, status='queued', attempts=0
        WHERE id=$1 AND status IN ('waiting','queued','running') RETURNING id, seq
      )
      INSERT INTO execution_events(execution_id,seq,node_id,status,approval)
        SELECT id,seq-1,$2::text,$3::text,$4::json FROM resumed
        UNION ALL SELECT id,seq,NULL,'queued',NULL FROM resumed
      RETURNING seq`, [id, nodeId, decision, JSON.stringify(pending)]).catch(error => {
      if (error.code === '23505') throw new ConflictException('This approval was already decided.');
      throw new ServiceUnavailableException('Approval storage is unavailable.');
    });
    if (!rows.length) throw new ConflictException('Execution is no longer active.');
    return { executionId: id, nodeId, key, decision };
  }
}
