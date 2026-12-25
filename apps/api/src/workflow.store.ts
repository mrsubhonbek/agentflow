import { Injectable, NotFoundException, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import type { Workflow, WorkflowGraph, WorkflowInput } from '@agentflow/shared';
import { Connections } from './connections';
import { executionSchema } from './execution.store';
import { modelSchema } from './models';
import { demoGraph } from './demo';

const columns = 'id, name, description, created_at AS "createdAt"';
type WorkflowRow = Omit<Workflow, 'createdAt'> & { createdAt: Date; graph?: WorkflowGraph };

@Injectable()
export class WorkflowStore implements OnModuleInit {
  constructor(private readonly connections: Connections) {}

  async onModuleInit() {
    // Docker init scripts only run on a new volume. Upgrade existing Demo databases too.
    await this.connections.postgres.query(`
      CREATE TABLE IF NOT EXISTS workflows (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
        description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await this.connections.postgres.query(`
      ALTER TABLE workflows ADD COLUMN IF NOT EXISTS graph jsonb
      NOT NULL DEFAULT '{"nodes":[],"edges":[]}'::jsonb
    `);
    await this.connections.postgres.query(executionSchema);
    await this.connections.postgres.query(modelSchema);
    // Use identity, not a mutable name or an empty-workspace check. Preserve
    // edits and same-name workflows across upgrades and concurrent starts.
    await this.connections.postgres.query(`
      INSERT INTO workflows(id, name, description, graph)
      VALUES ('8cbe880a-5ec0-4b6f-92e7-d5333812ed37', 'Release brief · Demo',
        'Draft a release update in parallel, review it and simulate a post. No keys required.', $1)
      ON CONFLICT (id) DO NOTHING`, [JSON.stringify(demoGraph)]);
  }

  list() {
    return this.query(`SELECT ${columns} FROM workflows ORDER BY created_at DESC, id DESC`);
  }

  async create(input: WorkflowInput) {
    const [workflow] = await this.query(
      `INSERT INTO workflows (name, description) VALUES ($1, $2) RETURNING ${columns}`,
      [input.name, input.description],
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
