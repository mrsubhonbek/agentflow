import { afterEach, expect, test, vi } from 'vitest';
import type { ModelBinding, ProviderKind } from '@agentflow/shared';
import { approvalFor, endpoint, executeWorkflow, openKey, sealKey, streamModel } from '../src';
import { chain, node } from './graphs';

const task = { node: node('write', 'llm', { prompt: 'Explain {{input.topic}}' }),
  input: { topic: 'flowers' }, context: { audience: 'students' } };
const secret = 'synthetic-only-value';
const binding = (kind: ProviderKind): ModelBinding => ({
  providerId: 'p', provider: 'Test', model: 'example', kind, system: 'Be brief.', endpoint: endpoint(kind),
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test('key encryption authenticates the revision and ciphertext; repeated saves use distinct nonces', () => {
  const master = Buffer.alloc(32, 7);
  const encrypted = sealKey(secret, 'one', master);
  expect(encrypted.includes(secret)).toBe(false);
  expect(openKey(encrypted, 'one', master)).toBe(secret);
  expect(sealKey(secret, 'one', master)).not.toEqual(encrypted);
  expect(() => openKey(encrypted, 'two', master)).toThrow();
  encrypted[30] ^= 1;
  expect(() => openKey(encrypted, 'one', master)).toThrow();
});

test.each(['', 'http://user:pass@host', 'https://host/path?token=x', 'file:///path', 'http://host/path',
  'https://host/#frag', 'https://host:99999', 'https://host/../admin'])('refuses unsafe destinations: %s', base => {
  vi.stubEnv('AGENTFLOW_OLLAMA_ORIGIN', base);
  vi.stubEnv('AGENTFLOW_COMPATIBLE_BASE', base);
  expect(endpoint('ollama')).toBeUndefined();
  expect(endpoint('compatible')).toBeUndefined();
});

test('Demo, stale destinations and missing credentials fail before fetch', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  vi.stubEnv('AGENTFLOW_LIVE', '');
  const call = (model: ModelBinding, key = secret) => streamModel(model, task, key, vi.fn());
  await expect(call(binding('openai'))).rejects.toThrow();
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  await expect(call({ ...binding('openai'), endpoint: 'http://127.0.0.1' })).rejects.toThrow();
  await expect(call(binding('openai'), '')).rejects.toThrow();
  await expect(call(binding('ollama'))).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

const responses = {
  openai: 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
  compatible: 'data: {"choices":[{"delta":{"content":"hi"}}]}\r\n\r\ndata: [DONE]\r\n\r\n',
  anthropic: 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\ndata: {"type":"message_stop"}\n\n',
  gemini: 'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"private"},{"text":"hi"}]},"finishReason":"STOP"}]}\n\n',
  ollama: '{"message":{"content":"hi"},"done":false}\n{"done":true}\n',
};

test.each(Object.keys(responses) as ProviderKind[])('%s: parse the native stream, send context, no redirects or key in payload', async kind => {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  vi.stubEnv('AGENTFLOW_OLLAMA_ORIGIN', 'http://ollama.test:11434');
  vi.stubEnv('AGENTFLOW_COMPATIBLE_BASE', 'https://compatible.test/v1');
  const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(responses[kind]));
  vi.stubGlobal('fetch', send);
  const emit = vi.fn();
  expect(await streamModel(binding(kind), task, kind === 'ollama' ? '' : secret, emit)).toBe('hi');
  expect(emit).toHaveBeenCalledWith('hi');
  const [url, init] = send.mock.calls[0];
  expect(init.redirect).toBe('error');
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(url + init.body).not.toContain(secret);
  expect(init.body).toContain('Explain flowers');
  expect(init.body).toContain('students');
  expect(init.body).toContain('Be brief.');
  expect(JSON.stringify(init.headers).includes(secret)).toBe(kind !== 'ollama');
});

test.each(['http', 'truncated', 'malformed', 'echo', 'stream error'])('fails closed on %s without provider diagnostics', async mode => {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  const frame = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
  const body = mode === 'echo' ? frame(secret.slice(0, 3)) + frame(secret.slice(3)) + 'data: [DONE]\n\n'
    : mode === 'truncated' ? frame('partial') : mode === 'malformed' ? `data: ${secret}\n\n`
      : `data: {"error":"${secret}"}\n\n`;
  const send = vi.fn(async () => new Response(body, { status: mode === 'http' ? 401 : 200 }));
  vi.stubGlobal('fetch', send);
  const emit = vi.fn();
  await expect(streamModel(binding('openai'), task, secret, emit)).rejects.toThrow(/^Model request failed\.$/);
  expect(send).toHaveBeenCalledTimes(1);
  if (mode === 'echo') expect(emit).not.toHaveBeenCalled();
});

test.each([
  ['refused', true], ['dns', true], ['timeout', true], ['reset while reading', true],
  ['unauthorized', false], ['rate limit', false], ['server', false], ['malformed', false],
  ['incomplete', false], ['redirect', false], ['unsafe', false], ['persistence', false], ['stale', false],
] as const)('only transport errors mark the safe failed checkpoint: %s', async (mode, connection) => {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  vi.stubEnv('AGENTFLOW_OLLAMA_ORIGIN', 'http://127.0.0.1:11434');
  const model = binding('ollama');
  const refused = new TypeError(secret, { cause: { code: 'ECONNREFUSED' } });
  const send = vi.fn(async () => {
    if (mode === 'refused') throw refused;
    if (mode === 'dns') throw new TypeError(secret, { cause: { code: 'ENOTFOUND' } });
    if (mode === 'timeout') throw new DOMException(secret, 'TimeoutError');
    if (mode === 'reset while reading') {
      return new Response(new ReadableStream({ start(controller) {
        controller.error(new TypeError(secret, { cause: { code: 'ECONNRESET' } }));
      } }));
    }
    if (mode === 'redirect') throw new TypeError('ECONNREFUSED');
    if (mode === 'unauthorized') return new Response(secret, { status: 401 });
    if (mode === 'rate limit') return new Response(secret, { status: 429 });
    if (mode === 'server') return new Response(secret, { status: 503 });
    if (mode === 'malformed') return new Response(secret);
    if (mode === 'incomplete') return new Response('{"message":{"content":"partial"}}\n');
    if (mode === 'unsafe') return new Response('{"message":{"content":"token=private"},"done":true}\n');
    return new Response(responses.ollama);
  });
  vi.stubGlobal('fetch', send);
  if (mode === 'stale') model.endpoint = 'http://127.0.0.1:9999';
  const run = await executeWorkflow(chain(task.node), {
    models: { live: true, bindings: { write: model } },
    executeTask: value => streamModel(model, value, '', async () => { if (mode === 'persistence') throw refused; }),
  });
  expect(send).toHaveBeenCalledTimes(mode === 'stale' ? 0 : 1);
  expect(run.status).toBe('failed');
  const failed = run.steps[1];
  if (failed.status !== 'failed') throw new Error('Expected model failure');
  expect(failed.code).toBe(connection ? 'provider_connection_failed' : undefined);
  expect(failed.message).toBe('Model request failed or was interrupted. Check the provider before retrying.');
  expect(JSON.stringify(failed)).not.toMatch(/ECONNREFUSED|private|synthetic-only|127\.0\.0\.1/);
  expect(run.steps[2].status).toBe('blocked');
});

test('approval binds the saved mode, model and system instructions; live never falls back to Demo', async () => {
  const graph = chain(node('gate', 'approval'), task.node);
  const plan = { live: true, bindings: { write: binding('openai') } };
  const wait = (await executeWorkflow(graph)).steps[1];
  if (wait.status !== 'waiting') throw new Error('Expected waiting');
  const key = approvalFor('run', graph, wait, plan).key;
  const approvals = { executionId: 'run', decisions: new Map([[key, 'approved' as const]]) };
  const original = await executeWorkflow(graph, { models: plan, approvals });
  expect(original.status).toBe('failed');
  for (const change of [{ model: 'other' }, { system: 'Changed' }]) {
    const models = { live: true, bindings: { write: { ...plan.bindings.write, ...change } } };
    expect((await executeWorkflow(graph, { models, approvals })).status).toBe('waiting');
  }
  expect((await executeWorkflow(graph, { models: { ...plan, live: false }, approvals })).status).toBe('waiting');
});
