import { Injectable, NotFoundException, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Workflow, WorkflowGraph, WorkflowInput } from '@agentflow/shared';
import { Connections } from './connections';
import { executionSchema } from './execution.store';
import { Models, modelSchema } from './models';
import { demoWorkflows } from './demo';
import { seedDemoHistory } from './demo-history';

const columns = 'id, name, description, created_at AS "createdAt"';
type WorkflowRow = Omit<Workflow, 'createdAt'> & { createdAt: Date; graph?: WorkflowGraph };

@Injectable()
export class WorkflowStore implements OnModuleInit {
  constructor(private readonly connections: Connections, private readonly models: Models) {}

  async onModuleInit() {
    // Serialize schema upgrades and the missing-ID check across API replicas.
    // Use a session lock so DDL locks don't span the offline simulation.
    const client = await this.connections.postgres.connect();
    try {
      const lock = { text: 'SELECT pg_advisory_lock(1103, 1)', query_timeout: 60000 };
      await client.query(lock);
      await this.initialize(client);
      await seedDemoHistory(client, this.models);
    } finally {
      client.release(true);
    }
  }

  private async initialize(client: PoolClient) {
    // Docker init scripts only run on a new volume. Upgrade existing Demo databases too.
    await client.query(`
      CREATE TABLE IF NOT EXISTS workflows (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
        description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await client.query(`
      ALTER TABLE workflows ADD COLUMN IF NOT EXISTS graph jsonb
      NOT NULL DEFAULT '{"nodes":[],"edges":[]}'::jsonb
    `);
    await client.query(executionSchema);
    await client.query(modelSchema);
    // Use identity, not a mutable name or an empty-workspace check. Preserve
    // edits and same-name workflows across upgrades and concurrent starts.
    await client.query(`
      INSERT INTO workflows(id, name, description, graph)
      SELECT id, name, description, graph FROM jsonb_to_recordset($1::jsonb)
        AS demo(id uuid, name text, description text, graph jsonb)
      ON CONFLICT (id) DO NOTHING`, [JSON.stringify(demoWorkflows)]);
  }

  list() {
    return this.query(`SELECT ${columns} FROM workflows ORDER BY created_at DESC, id DESC`);
  }

  async create(input: WorkflowInput, graph: WorkflowGraph = { nodes: [], edges: [] }) {
    const [workflow] = await this.query(
      `INSERT INTO workflows (name, description, graph) VALUES ($1, $2, $3::jsonb) RETURNING ${columns}`,
      [input.name, input.description, JSON.stringify(graph)],
    );
    return workflow;
  }

  async graph(id: string, update?: WorkflowGraph) {
    const [workflow] = update
      ? await this.query(`UPDATE workflows SET graph = $2::jsonb WHERE id = $1 RETURNING ${columns}, graph`,
          [id, JSON.stringify(update)])
      : await this.query(`SELECT ${columns}, graph FROM workflows WHERE id = $1`, [id]);
    if (!workflow) throw new NotFoundException('Workflow not found.');
    return workflow;
  }

  private async query(sql: string, values: string[] = []) {
    try {
      const { rows } = await this.connections.postgres.query<WorkflowRow>(sql, values);
      return rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
    } catch {
      throw new ServiceUnavailableException('Workflow storage is unavailable.');
    }
  }
}
