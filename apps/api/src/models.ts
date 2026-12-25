import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { endpoint, runtimePolicy, sealKey } from '@agentflow/engine';
import {
  containsCredential, providers, type Agent, type Catalog, type ModelBinding, type ModelPlan,
  type Provider, type ProviderKind, type WorkflowGraph,
} from '@agentflow/shared';
import { Connections } from './connections';

export const modelSchema = `
  CREATE TABLE IF NOT EXISTS ai_providers (
    id uuid PRIMARY KEY, name text NOT NULL, kind text NOT NULL, model text NOT NULL,
    encrypted bytea, revision uuid, destination text
  );
  CREATE TABLE IF NOT EXISTS agents (
    id uuid PRIMARY KEY, name text NOT NULL, system text NOT NULL,
    provider_id uuid NOT NULL REFERENCES ai_providers(id)
  );
  ALTER TABLE executions ADD COLUMN IF NOT EXISTS models jsonb;
`;

const providerFields = 'id, name, kind, model, encrypted IS NOT NULL AS "hasKey"';
const agentFields = 'id, name, system, provider_id AS "providerId"';
type Settings = { providers: (Provider & { revision: string | null; destination: string | null })[]; agents: Agent[] };

function valid(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit &&
    !/[\0\uD800-\uDFFF]/u.test(value) && !containsCredential(value);
}

function fields(body: unknown, allowed: string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) {
    throw new BadRequestException('Unexpected configuration fields.');
  }
  return body as Record<string, unknown>;
}

@Injectable()
export class Models {
  constructor(private readonly connections: Connections) {}

  private async query<T extends object>(sql: string, values: unknown[] = []) {
    try {
      return (await this.connections.postgres.query<T>(sql, values)).rows;
    } catch {
      throw new ServiceUnavailableException('Configuration storage unavailable.');
    }
  }

  async catalog(): Promise<Catalog> {
    return {
      providers: await this.query<Provider>(`SELECT ${providerFields} FROM ai_providers ORDER BY name,id`),
      agents: await this.query<Agent>(`SELECT ${agentFields} FROM agents ORDER BY name,id`),
      live: runtimePolicy.externalCalls,
      enabled: (Object.keys(providers) as ProviderKind[]).filter(kind => endpoint(kind)),
    };
  }

  async provider(body: unknown, id?: string) {
    const { name, kind, model, apiKey } = fields(body, ['name','kind','model','apiKey']);
    if (!valid(name, 80) || typeof kind !== 'string' || !Object.hasOwn(providers, kind) ||
        !valid(model, 120) || !/^[\w][\w.:/-]*$/.test(model) || (kind === 'gemini' && !/^[\w.-]+$/.test(model))) {
      throw new BadRequestException('Check the provider name, type and model.');
    }
    const destination = endpoint(kind as ProviderKind);
    if (apiKey !== undefined && (!destination || kind === 'ollama' || typeof apiKey !== 'string' ||
        !/^[!-~]{8,512}$/.test(apiKey) || name.includes(apiKey) || model.includes(apiKey))) {
      throw new BadRequestException('Check key or server endpoint configuration.');
    }
    const revision = randomUUID();
    let encrypted: Buffer | null = null;
    if (typeof apiKey === 'string') {
      try {
        encrypted = sealKey(apiKey, revision);
      } catch {
        throw new ServiceUnavailableException('Key storage unavailable.');
      }
    }
    // Omission retains the key; changing the provider type never transfers one.
    const [row] = await this.query<Provider>(id ? `
      UPDATE ai_providers SET name=$2, model=$4, encrypted=coalesce($5,encrypted),
        revision=coalesce($6,revision), destination=coalesce($7,destination)
      WHERE id=$1 AND kind=$3 RETURNING ${providerFields}` : `
      INSERT INTO ai_providers(id,name,kind,model,encrypted,revision,destination)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${providerFields}`,
    [id ?? randomUUID(), name.trim(), kind, model, encrypted, encrypted && revision, encrypted && destination]);
    if (!row) throw new ConflictException('Provider not found or type changed.');
    return row;
  }

  async agent(body: unknown, id?: string) {
    const { name, system, providerId } = fields(body, ['name','system','providerId']);
    if (!valid(name, 80) || !valid(system, 4000) || typeof providerId !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(providerId)) {
      throw new BadRequestException('Enter a name, system instructions and provider. Never include secrets.');
    }
    const [row] = await this.query<Agent>(id ? `
      UPDATE agents SET name=$2, system=$3, provider_id=$4
      WHERE id=$1 AND EXISTS (SELECT 1 FROM ai_providers WHERE id=$4) RETURNING ${agentFields}` : `
      INSERT INTO agents(id,name,system,provider_id)
      SELECT $1,$2,$3,id FROM ai_providers WHERE id=$4 RETURNING ${agentFields}`,
    [id ?? randomUUID(), name.trim(), system, providerId]);
    if (!row) throw new ConflictException('Agent or provider no longer available.');
    return row;
  }

  async snapshot(graph: WorkflowGraph, live: boolean): Promise<ModelPlan | null> {
    const tasks = graph.nodes.filter(n => n.type === 'llm' || n.type === 'agent');
    if (!live && !tasks.some(n => n.data.config.agentId || n.data.config.providerId)) return null;
    if (live && (!runtimePolicy.externalCalls || !tasks.length)) throw new BadRequestException('Live models unavailable.');
    // Both sides of the binding must come from the same database snapshot.
    const [settings] = await this.query<Settings>(`
      SELECT ARRAY(SELECT row_to_json(p) FROM (SELECT ${providerFields},revision,destination FROM ai_providers) p) AS providers,
        ARRAY(SELECT row_to_json(a) FROM (SELECT ${agentFields} FROM agents) a) AS agents`);
    const entries: [string, ModelBinding][] = [];
    for (const { id, type, data: { config } } of tasks) {
      if (!live && !config.agentId && !config.providerId) continue;
      const agent = settings.agents.find(a => a.id === config.agentId);
      const provider = settings.providers.find(p => p.id === (type === 'agent' ? agent?.providerId : config.providerId));
      const destination = provider && endpoint(provider.kind);
      if (!provider || (live && (!destination || (provider.kind !== 'ollama' &&
          (!provider.revision || provider.destination !== destination))))) {
        throw new BadRequestException({ message: 'Model unavailable.', issues: [
          { nodeId: id, message: 'Choose a configuration and check its server endpoint and API key.' },
        ] });
      }
      entries.push([id, {
        providerId: provider.id, provider: provider.name, kind: provider.kind, model: provider.model,
        agent: agent?.name, system: agent?.system, endpoint: live ? destination : undefined,
        revision: live ? provider.revision ?? undefined : undefined,
      }]);
    }
    return { live, bindings: Object.fromEntries(entries) };
  }
}
