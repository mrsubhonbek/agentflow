import { containsCredential, type ModelBinding, type ProviderKind, type Receipt } from '@agentflow/shared';
import { meter } from './usage';
import { render } from './condition';
import type { Task } from './types';

// No request, workflow, provider record or model output can supply an origin.
// The worker independently verifies the snapshotted destination before sending a key.
export function endpoint(kind: ProviderKind): string | undefined {
  if (kind === 'openai') return 'https://api.openai.com/v1/chat/completions';
  if (kind === 'anthropic') return 'https://api.anthropic.com/v1/messages';
  if (kind === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta/models';
  if (kind !== 'ollama' && kind !== 'compatible') return;
  const base = kind === 'ollama' ? process.env.AGENTFLOW_OLLAMA_ORIGIN : process.env.AGENTFLOW_COMPATIBLE_BASE;
  if (!base || !/^https?:\/\/[\w.-]+(?::\d+)?(?:\/[\w-]+)*\/?$/.test(base)) return;
  try {
    const url = new URL(base);
    if (kind === 'ollama') return url.pathname === '/' ? `${url.origin}/api/chat` : undefined;
    if (url.protocol === 'https:') return `${url.href.replace(/\/$/, '')}/chat/completions`;
  } catch {
    return;
  }
}

export function modelPrompt({ node, input, context }: Task) {
  const prompt = render(node.data.config.instructions ?? node.data.config.prompt, input, context);
  return `${prompt}\n\nInput: ${JSON.stringify(input)}\nContext: ${JSON.stringify(context)}`;
}

type Emit = (text: string) => Promise<void>;

export class ProviderConnectionError extends Error {
  constructor() { super('Model request failed.'); }
}

// Classify only failures of the network operations themselves. A generic
// TypeError could also be a redirect refusal or an invalid request.
const transportCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function transportFailure(error: unknown): never {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  if ((error instanceof Error && error.name === 'TimeoutError') ||
      (typeof cause === 'object' && cause && 'code' in cause && typeof cause.code === 'string' && transportCodes.has(cause.code))) {
    throw new ProviderConnectionError();
  }
  throw error;
}

type Frame = {
  error?: unknown; type?: string; delta?: { type?: string; text?: string };
  choices?: { delta?: { content?: string }; finish_reason?: string }[];
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  message?: { content?: string }; done?: boolean;
};

export async function* records(body: ReadableStream<Uint8Array>, format: 'sse' | 'ndjson' | 'json') {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read().catch(transportFailure);
      size += value?.length ?? 0;
      if (size > 4_000_000) throw new Error('Response too large.');
      buffer += decoder.decode(value, { stream: !done });
      if (format === 'json') {
        if (!done) continue;
        yield buffer;
        return;
      }
      const ndjson = format === 'ndjson';
      const frames = buffer.split(ndjson ? /\r?\n/ : /\r?\n\r?\n/);
      buffer = frames.pop()!;
      if (done && buffer.trim()) frames.push(buffer);
      for (const frame of frames) {
        const data = ndjson ? frame : frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (data.trim()) yield data.trim();
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

type Report = (usage: Receipt) => Promise<void>;

async function consume(response: Response, binding: ModelBinding, secret: string, emit: Emit, report?: Report) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Provider request failed.');
  }
  const { kind } = binding;
  const usage = meter(binding);
  let complete = false;
  let reported = false;
  let output = '';
  let sent = 0;
  let count = 0;
  for await (const data of records(response.body, kind === 'ollama' ? 'ndjson' : 'sse')) {
    if (++count > 16000) throw new Error('Too many frames.');
    if (data === '[DONE]' && (kind === 'openai' || kind === 'compatible')) {
      complete = true;
      break;
    }
    const frame: Frame = JSON.parse(data);
    if (frame.error || frame.type === 'error') throw new Error('Provider stream failed.');
    usage.observe(frame);
    // The final OpenAI usage chunk can precede a broken [DONE] marker.
    if (report && !reported && (kind === 'openai' || kind === 'compatible') &&
        frame.choices?.length === 0 && 'usage' in frame && frame.usage) {
      await report(usage.receipt());
      reported = true;
    }
    let text: string | undefined;
    if (kind === 'anthropic') {
      if (frame.type === 'content_block_delta' && frame.delta?.type === 'text_delta') text = frame.delta.text;
      complete = frame.type === 'message_stop';
    } else if (kind === 'gemini') {
      const candidate = frame.candidates?.[0];
      text = candidate?.content?.parts?.filter(part => !part.thought).map(part => part.text ?? '').join('');
      complete ||= candidate?.finishReason === 'STOP' || candidate?.finishReason === 'MAX_TOKENS';
    } else if (kind === 'ollama') {
      text = frame.message?.content;
      complete = frame.done === true;
    } else {
      text = frame.choices?.[0]?.delta?.content;
    }
    if (text) {
      if (typeof text !== 'string' || text.includes('\0') || output.length + text.length > 128000) {
        throw new Error('Invalid model text.');
      }
      output += text;
      // Do not publish even a split echo of the authentication header. Hold
      // back the longest suffix that might grow into the key on the next read.
      const pending = output.slice(sent);
      if ((secret && pending.includes(secret)) || containsCredential(pending)) throw new Error('Unsafe model text.');
      let held = Math.min(pending.length, secret.length - 1);
      while (held > 0 && !pending.endsWith(secret.slice(0, held))) held--;
      const ready = pending.slice(0, pending.length - Math.max(0, held));
      if (ready) await emit(ready);
      sent += ready.length;
    }
    if (complete && (kind !== 'gemini' || 'usageMetadata' in frame)) break;
  }
  if (complete && !reported) await report?.(usage.receipt());
  if (!complete || !output) throw new Error('Incomplete model response.');
  if (sent < output.length) await emit(output.slice(sent));
  return output;
}

export async function streamModel(binding: ModelBinding, task: Task, secret: string, emit: Emit, report?: Report) {
  try {
    const { kind, model, system } = binding;
    const url = endpoint(kind);
    if (process.env.AGENTFLOW_LIVE !== '1' || !url || url !== binding.endpoint ||
        !/^[\w][\w.:/-]{0,119}$/.test(model) || (kind === 'gemini' && !/^[\w.-]+$/.test(model)) ||
        (kind !== 'ollama' && !secret)) throw new Error();
    const prompt = modelPrompt(task);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const user = { role: 'user', content: prompt };
    let body;
    let target = url;
    if (kind === 'anthropic') {
      headers['x-api-key'] = secret;
      headers['anthropic-version'] = '2023-06-01';
      body = { model, system, messages: [user], max_tokens: 2048, stream: true };
    } else if (kind === 'gemini') {
      headers['x-goog-api-key'] = secret;
      target += `/${model}:streamGenerateContent?alt=sse`;
      body = {
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      };
    } else {
      if (kind !== 'ollama') headers.Authorization = `Bearer ${secret}`;
      const messages = system ? [{ role: 'system', content: system }, user] : [user];
      body = { model, messages, stream: true, stream_options: kind === 'ollama' ? undefined : { include_usage: true } };
    }
    const response = await fetch(target, {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(60000),
    }).catch(transportFailure);
    return await consume(response, binding, secret, emit, report);
  } catch (error) {
    // Never propagate provider bodies, request details or parser diagnostics.
    if (error instanceof ProviderConnectionError) throw error;
  }
  throw new Error('Model request failed.');
}
