import type { Rates } from './usage';
import type { demoCatalog, DemoTool } from './demo';

export const providers = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini',
  ollama: 'Ollama', compatible: 'OpenAI-compatible',
};
export type ProviderKind = keyof typeof providers;
export type Provider = {
  id: string; name: string; kind: ProviderKind; model: string; hasKey: boolean;
  rates?: Rates | null;
};
export type McpTool = {
  id: string; name: string; endpoint: string; inputSchema: Record<string, unknown>; readOnly: boolean;
};
export type Agent = { id: string; name: string; system: string; providerId: string; toolIds: string[] };
export type Catalog = {
  readonly demo: typeof demoCatalog;
  providers: Provider[]; agents: Agent[]; live: boolean; enabled: ProviderKind[];
  tools: (McpTool & { connected: boolean })[];
};

// Immutable per-run settings. The credential revision is an opaque identifier,
// never a key, ciphertext or a digest of a key.
export type ModelBinding = {
  providerId: string; provider: string; kind: ProviderKind; model: string;
  agentId?: string; agent?: string; system?: string; endpoint?: string; revision?: string;
  rates?: Rates;
};
export type ModelPlan = {
  live: boolean; bindings: Record<string, ModelBinding>; tools?: Record<string, McpTool[]>;
  demoTools?: Record<string, DemoTool>;
};
