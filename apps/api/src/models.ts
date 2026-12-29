import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { allowedTools, endpoint, runtimePolicy, sealKey } from '@agentflow/engine';
import { isDeepStrictEqual } from 'node:util';
import {
  containsCredential, demoCatalog, hasDemoBindings, isDemoId, isDemoToolBinding, providers, type Agent, type Catalog,
  type ModelBinding, type ModelPlan, type McpTool, type Provider, type ProviderKind, type WorkflowGraph,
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
  ALTER TABLE ai_providers ADD COLUMN IF NOT EXISTS rates jsonb;
  ALTER TABLE agents ADD COLUMN IF NOT EXISTS tool_ids text[] NOT NULL DEFAULT '{}';
  CREATE TABLE IF NOT EXISTS mcp_connections (id text PRIMARY KEY, descriptor jsonb NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS execution_tool_dispatch
    ON execution_events(execution_id, node_id) WHERE status='calling';
`;

const providerFields = 'id, name, kind, model, rates, encrypted IS NOT NULL AS "hasKey"';
const agentFields = 'id, name, system, provider_id AS "providerId", tool_ids AS "toolIds"';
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
      demo: structuredClone(demoCatalog),
      providers: await this.query<Provider>(`SELECT ${providerFields} FROM ai_providers ORDER BY name,id`),
      agents: await this.query<Agent>(`SELECT ${agentFields} FROM agents ORDER BY name,id`),
      tools: await this.tools(),
      live: runtimePolicy.externalCalls,
      enabled: (Object.keys(providers) as ProviderKind[]).filter(kind => endpoint(kind)),
    };
  }

  private async tools() {
    const saved = await this.query<{ descriptor: McpTool }>('SELECT descriptor FROM mcp_connections');
    return allowedTools().map(tool => ({
      ...tool, connected: saved.some(row => isDeepStrictEqual(row.descriptor, tool)),
    }));
  }

  async connect(id: string, body: unknown) {
    const { connected } = fields(body, ['connected']);
    const tool = allowedTools().find(t => t.id === id);
    if (!tool || typeof connected !== 'boolean') throw new BadRequestException('Tool unavailable.');
    if (connected) {
      await this.query(`INSERT INTO mcp_connections(id,descriptor) VALUES ($1,$2)
        ON CONFLICT (id) DO UPDATE SET descriptor=EXCLUDED.descriptor`, [id, tool]);
    } else await this.query('DELETE FROM mcp_connections WHERE id=$1', [id]);
    return { id, connected };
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
        rates=CASE WHEN model=$4 THEN rates END,
        revision=coalesce($6,revision), destination=coalesce($7,destination)
      WHERE id=$1 AND kind=$3 RETURNING ${providerFields}` : `
      INSERT INTO ai_providers(id,name,kind,model,encrypted,revision,destination)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${providerFields}`,
    [id ?? randomUUID(), name.trim(), kind, model, encrypted, encrypted && revision, encrypted && destination]);
    if (!row) throw new ConflictException('Provider not found or type changed.');
    return row;
  }

  async setRates(id: string, body: unknown) {
    const { model, rates } = fields(body, ['model','rates']);
    if (!valid(model, 120)) throw new BadRequestException('Select a model.');
    if (rates !== null) {
      const { input, output } = fields(rates, ['input','output']);
      if (![input, output].every(n => typeof n === 'number' && n >= 0 && n <= 1e6 && Number(n.toFixed(6)) === n)) {
        throw new BadRequestException('Enter both USD rates from 0 to 1000000, up to six decimal places.');
      }
    }
    const [row] = await this.query<Provider>(
      `UPDATE ai_providers SET rates=$3 WHERE id=$1 AND model=$2 RETURNING ${providerFields}`, [id, model, rates]);
    if (!row) throw new ConflictException('Model changed. Reload settings.');
    return row;
  }

  // A rerun preserves the model, not an outdated price. Never substitute the
  // price of another model that now occupies the same configuration.
  async refreshRates(snapshot: ModelPlan) {
    const providers = await this.query<Provider>(`SELECT ${providerFields} FROM ai_providers`);
    for (const binding of Object.values(snapshot.bindings)) {
      binding.rates = providers.find(p => p.id === binding.providerId && p.model === binding.model)?.rates ?? undefined;
    }
  }

  async agent(body: unknown, id?: string) {
    const { name, system, providerId, toolIds = [] } = fields(body, ['name','system','providerId','toolIds']);
    if (!valid(name, 80) || !valid(system, 4000) || typeof providerId !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(providerId)) {
      throw new BadRequestException('Enter a name, system instructions and provider. Never include secrets.');
    }
    if (!Array.isArray(toolIds) || new Set(toolIds).size !== toolIds.length) {
      throw new BadRequestException('Check connected MCP tools.');
    }
    if (toolIds.length) {
      const tools = await this.tools();
      if (toolIds.some(id => !tools.some(t => t.connected && t.id === id))) throw new BadRequestException('Tool unavailable.');
    }
    const [row] = await this.query<Agent>(id ? `
      UPDATE agents SET name=$2, system=$3, provider_id=$4, tool_ids=$5
      WHERE id=$1 AND EXISTS (SELECT 1 FROM ai_providers WHERE id=$4) RETURNING ${agentFields}` : `
      INSERT INTO agents(id,name,system,provider_id,tool_ids)
      SELECT $1,$2,$3,id,$5 FROM ai_providers WHERE id=$4 RETURNING ${agentFields}`,
    [id ?? randomUUID(), name.trim(), system, providerId, toolIds]);
    if (!row) throw new ConflictException('Agent or provider no longer available.');
    return row;
  }

  async snapshot(graph: WorkflowGraph, live: boolean): Promise<ModelPlan | null> {
    const tasks = graph.nodes.filter(n => n.type === 'llm' || n.type === 'agent' || n.type === 'mcp');
    const builtin = hasDemoBindings(graph);
    if (live && builtin) throw new BadRequestException('Demo bindings cannot run live.');
    if (!live && !builtin && !tasks.some(n => n.data.config.agentId || n.data.config.providerId)) return null;
    if (live && (!runtimePolicy.externalCalls || !tasks.length)) throw new BadRequestException('Live models unavailable.');
    // Both sides of the binding must come from the same database snapshot.
    const needsSettings = tasks.some(({ data: { config } }) => {
      const id = config.agentId ?? config.providerId;
      return id && !isDemoId(id);
    });
    const [settings] = needsSettings ? await this.query<Settings>(`
      SELECT ARRAY(SELECT row_to_json(p) FROM (SELECT ${providerFields},revision,destination FROM ai_providers) p) AS providers,
        ARRAY(SELECT row_to_json(a) FROM (SELECT ${agentFields} FROM agents) a) AS agents`) : [];
    const entries: [string, ModelBinding][] = [];
    const tools: Record<string, McpTool[]> = Object.create(null);
    const demoTools: NonNullable<ModelPlan['demoTools']> = Object.create(null);
    const connected = live && tasks.some(n => n.type !== 'llm') ? await this.tools() : [];
    for (const { id, type, data: { config } } of tasks) {
      if (type === 'mcp' && isDemoToolBinding(config)) {
        const tool = demoCatalog.tools.find(t => t.id === config.tool);
        if (!tool || !config.arguments) throw new BadRequestException('Select a Demo tool and supply arguments.');
        demoTools[id] = structuredClone(tool);
        continue;
      }
      if (!live && !config.agentId && !config.providerId) continue;
      if (isDemoId(config.agentId) || isDemoId(config.providerId)) {
        const agent = demoCatalog.agents.find(a => a.id === config.agentId);
        const provider = demoCatalog.providers.find(p => p.id === (type === 'agent' ? agent?.providerId : config.providerId));
        if (!provider) throw new BadRequestException('Invalid Demo model binding.');
        entries.push([id, {
          providerId: provider.id, provider: provider.name, kind: provider.kind, model: provider.model,
          agentId: agent?.id, agent: agent?.name, system: agent?.system,
        }]);
        continue;
      }
      const agent = settings?.agents.find(a => a.id === config.agentId);
      const ids = type === 'mcp' ? [config.tool] : agent?.toolIds ?? [];
      if (live && ids.length) {
        tools[id] = ids.map(toolId => {
          const tool = connected.find(t => t.connected && t.id === toolId);
          if (!tool || (type === 'mcp' && !config.arguments)) {
            throw new BadRequestException({ message: 'Tool unavailable.', issues: [
              { nodeId: id, message: 'Choose a connected MCP tool and configure its arguments.' },
            ] });
          }
          const { id: key, name, endpoint, inputSchema, readOnly } = tool;
          return { id: key, name, endpoint, inputSchema, readOnly };
        });
      }
      if (type === 'mcp') continue;
      const provider = settings?.providers.find(p => p.id === (type === 'agent' ? agent?.providerId : config.providerId));
      const destination = provider && endpoint(provider.kind);
      if (!provider || (live && (!destination || (provider.kind !== 'ollama' &&
          (!provider.revision || provider.destination !== destination))))) {
        throw new BadRequestException({ message: 'Model unavailable.', issues: [
          { nodeId: id, message: 'Choose a configuration and check its server endpoint and API key.' },
        ] });
      }
      entries.push([id, {
        providerId: provider.id, provider: provider.name, kind: provider.kind, model: provider.model,
        agentId: agent?.id, agent: agent?.name, system: agent?.system, endpoint: live ? destination : undefined,
        revision: live ? provider.revision ?? undefined : undefined,
        rates: live ? provider.rates ?? undefined : undefined,
      }]);
    }
    return {
      live, bindings: Object.fromEntries(entries), tools: live ? tools : undefined,
      demoTools: Object.keys(demoTools).length ? demoTools : undefined,
    };
  }
}
