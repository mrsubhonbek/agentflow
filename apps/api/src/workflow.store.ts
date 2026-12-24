import { Injectable, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import type { Workflow, WorkflowInput } from '@agentflow/shared';
import { Connections } from './connections';

const columns = 'id, name, description, created_at AS "createdAt"';
type WorkflowRow = Omit<Workflow, 'createdAt'> & { createdAt: Date };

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

  private async query(sql: string, values: string[] = []): Promise<Workflow[]> {
    try {
      const { rows } = await this.connections.postgres.query<WorkflowRow>(sql, values);
      return rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
    } catch {
      throw new ServiceUnavailableException('Workflow storage is unavailable.');
    }
  }
}
