export const providers = {
  openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini',
  ollama: 'Ollama', compatible: 'OpenAI-compatible',
};
export type ProviderKind = keyof typeof providers;
export type Provider = {
  id: string; name: string; kind: ProviderKind; model: string; hasKey: boolean;
};
export type Agent = { id: string; name: string; system: string; providerId: string };
export type Catalog = {
  providers: Provider[]; agents: Agent[]; live: boolean; enabled: ProviderKind[];
};

// Immutable per-run settings. The credential revision is an opaque identifier,
// never a key, ciphertext or a digest of a key.
export type ModelBinding = {
  providerId: string; provider: string; kind: ProviderKind; model: string;
  agent?: string; system?: string; endpoint?: string; revision?: string;
};
export type ModelPlan = { live: boolean; bindings: Record<string, ModelBinding> };
