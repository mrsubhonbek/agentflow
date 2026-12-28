import { configLimit, containsCredential, demoCatalog, simulateModel, type Value } from '@agentflow/shared';

export type PlaygroundMessage = { role: 'user' | 'assistant'; text: string };
export type PlaygroundRequest = {
  agentId: string;
  providerId: string;
  demoTemperature: number;
  messages: readonly PlaygroundMessage[];
};

// The caller owns the conversation. Send complete pairs followed by the new question.
export const playgroundLimits = { messages: 21, characters: configLimit } as const;

// Deterministic Demo styles, not sampling parameters for a real provider.
// Each model offers a concrete check, a question or an alternative approach.
const suggestions = {
  openai: [
    'Next step: define one measurable success criterion.',
    'Which result would justify moving beyond a pilot?',
    'Try the smallest reversible experiment and compare it with doing nothing.',
  ],
  anthropic: [
    'Review: separate confirmed facts from assumptions.',
    'Which assumption would change the conclusion if it were false?',
    'Write the strongest counterargument and look for evidence that would settle it.',
  ],
  gemini: [
    'Evidence: record the source and date of each observation.',
    'Where could you find a second, independent observation?',
    'Compare two competing explanations and design a check that distinguishes them.',
  ],
  ollama: [
    'Local check: repeat with a small, known input.',
    'Can you reproduce the same result with a different sample?',
    'Reverse one input at a time and note which change has the largest effect.',
  ],
  compatible: [
    'Handoff: document the expected input and output.',
    'What should the recipient do when a required detail is missing?',
    'Swap roles with the recipient and walk through a failure before handing off.',
  ],
};

function exact(value: unknown, keys: string[]) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function excerpt(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function unsafe(text: string) {
  return /[\0\uD800-\uDFFF]/u.test(text) || containsCredential(text);
}

// Only user-supplied data can become observations. Never feed numbers from a
// previous simulated answer (such as its computed total) back into the series.
function observations(text: string): Value | undefined {
  if (!text.startsWith('[') && !text.startsWith('{')) return;
  try {
    const data: Value = JSON.parse(text, (key, value) => {
      if (unsafe(key) || (typeof value === 'string' && unsafe(value)) ||
          (typeof value === 'number' && !Number.isFinite(value))) throw new Error('Invalid sample data.');
      return value;
    });
    if (containsCredential(JSON.stringify(data))) throw new Error('Remove credentials from the sample.');
    return data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

function prepare(request: PlaygroundRequest) {
  if (!exact(request, ['agentId', 'providerId', 'demoTemperature', 'messages'])) throw new Error('Invalid Playground request.');
  const { agentId, providerId, demoTemperature, messages } = request;
  const agent = demoCatalog.agents.find(a => a.id === agentId);
  const provider = demoCatalog.providers.find(p => p.id === providerId);
  if (!agent || !provider) throw new Error('Select a built-in Demo agent and model.');
  if (!Number.isFinite(demoTemperature) || demoTemperature < 0 || demoTemperature > 1) {
    throw new Error('Demo temperature must be between 0 and 1.');
  }
  if (!Array.isArray(messages) || messages.length > playgroundLimits.messages || messages.length % 2 !== 1) {
    throw new Error('Expected completed turns followed by a user message.');
  }
  let characters = [...agent.system].length;
  let sample: Value | undefined;
  let current: Value | undefined;
  for (const [i, message] of messages.entries()) {
    if (!exact(message, ['role', 'text']) || message.role !== (i % 2 ? 'assistant' : 'user') ||
        typeof message.text !== 'string' || message.text.length > playgroundLimits.characters ||
        !message.text.trim() || unsafe(message.text)) {
      throw new Error('Invalid Playground message. Check the role, length and sensitive content.');
    }
    characters += [...message.text].length;
    if (message.role === 'user') {
      current = observations(message.text.trim());
      if (current !== undefined) sample = current;
    }
  }

  const question = excerpt(messages.at(-1)!.text.trim(), 240);
  const previous = messages.at(-3);
  const reply = messages.at(-2);
  const binding = {
    agentId: agent.id, agent: agent.name, system: agent.system,
    providerId: provider.id, provider: provider.name, kind: provider.kind, model: provider.model,
  };
  const analysis = ['demo:agent:orion', 'demo:agent:ledger', 'demo:agent:iris', 'demo:agent:nexus'].includes(agent.id);
  const topic = previous ? `${agent.description} · ${excerpt(previous.text, 100)}` : agent.description;
  const result = analysis && current === undefined && sample !== undefined
    ? simulateModel(binding, question, sample)
    : simulateModel(binding, topic, current ?? question);
  const subject = messages.length > 3 ? `\nOriginal topic: ${excerpt(messages[0].text, 80)}` : '';
  const context = reply ? `${subject}\nPrevious reply: ${excerpt(reply.text.replace(/^\[Demo: [^\]]+\] /, ''), 100)}` : '';
  const suggestion = suggestions[provider.kind][demoTemperature < 1 / 3 ? 0 : demoTemperature < 2 / 3 ? 1 : 2];
  return { text: `${result.text}${context}\n${suggestion}`, input: Math.ceil(characters / 4) };
}

// Match the worker's Demo pacing. No workflow, server session or usage receipt.
export async function streamPlayground(request: PlaygroundRequest, onDelta: (text: string) => void, signal?: AbortSignal) {
  const started = performance.now();
  signal?.throwIfAborted();
  const { text, input } = prepare(request);
  for (const chunk of text.match(/.{1,64}/gsu)!) {
    await new Promise(resolve => setTimeout(resolve, 60));
    signal?.throwIfAborted();
    onDelta(chunk);
  }
  signal?.throwIfAborted();
  const output = Math.ceil([...text].length / 4);
  return {
    simulated: true as const, text, demoTokens: { input, output, total: input + output },
    durationMs: Math.round(performance.now() - started),
  };
}
