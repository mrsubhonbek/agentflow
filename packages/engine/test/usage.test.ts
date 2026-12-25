import { afterEach, expect, test, vi } from 'vitest';
import type { ModelBinding, ProviderKind, Receipt } from '@agentflow/shared';
import { endpoint, streamModel } from '../src';
import { node } from './graphs';

const task = { node: node('ask','llm'), input: 'hello', context: {} };
const rates = { input: 2, output: 6 };
const text = { choices: [{ delta: { content: 'Hi' } }] };
const openai = { choices: [], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } };
const content = { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } };
const finish = { candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] };
const done = { done: true, message: { content: 'Hi' } };

function stream(kind: ProviderKind, frames: unknown[], price: ModelBinding['rates'] = rates) {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  vi.stubEnv('AGENTFLOW_OLLAMA_ORIGIN', 'http://mock:8090');
  vi.stubEnv('AGENTFLOW_COMPATIBLE_BASE', 'https://mock/v1');
  const body = frames.map(f => kind === 'ollama' ? `${JSON.stringify(f)}\n`
    : `data: ${f === '[DONE]' ? f : JSON.stringify(f)}\n\n`).join('');
  const send = vi.fn<typeof fetch>(async () => new Response(body));
  vi.stubGlobal('fetch', send);
  const binding = { providerId: 'p', provider: 'Test', model: 'test', kind, endpoint: endpoint(kind), rates: price };
  const report = vi.fn(async (receipt: Receipt) => { expect(JSON.stringify(receipt)).not.toContain('private'); });
  const result = streamModel(binding, task, 'private-test', vi.fn(), report);
  return { send, report, result };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each(['openai','compatible'] as const)('%s opts into streamed usage, ignores null and duplicate totals', async kind => {
  const { send, report, result } = stream(kind, [{ ...text, usage: null }, openai, openai, '[DONE]']);
  await expect(result).resolves.toBe('Hi');
  expect(send.mock.calls[0][1]?.body).toContain('"include_usage":true');
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: 40, output: 10, total: 50, source: 'estimate', cost: '0.00014' });
});

test('Anthropic counts cache inputs once and uses the last cumulative output, not start or sum', async () => {
  const { report, result } = stream('anthropic', [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 4, cache_read_input_tokens: 1, output_tokens: 1 } } },
    content, { type: 'message_delta', usage: { output_tokens: 3 } },
    { type: 'message_delta', usage: { output_tokens: 7 } }, { type: 'message_stop' },
  ]);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: 15, output: 7, total: 22, source: 'estimate', cost: '0.000072' });
});

test('Gemini handles trailing metadata and does not add cached prompt tokens twice', async () => {
  const { report, result } = stream('gemini', [finish, { usageMetadata: {
    promptTokenCount: 15, cachedContentTokenCount: 5, toolUsePromptTokenCount: 2,
    candidatesTokenCount: 3, thoughtsTokenCount: 5, totalTokenCount: 25,
  } }]);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: 17, output: 8, total: 25, source: 'estimate', cost: '0.000082' });
});

test('Ollama only uses final counts, preserving precision down to one token', async () => {
  const { report, result } = stream('ollama', [{ done: false, prompt_eval_count: 111 },
    { ...done, prompt_eval_count: 1, eval_count: 0 }], { input: 0.000001, output: 0 });
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: 1, output: 0, total: 1, source: 'estimate', cost: '0.000000000001' });
});

test.each([['openai',[text,'[DONE]']], ['compatible',[text,'[DONE]']], ['anthropic',[content,{ type:'message_stop' }]],
  ['gemini',[finish]], ['ollama',[done]]] as [ProviderKind, unknown[]][])('%s: no fabricated token counts or price', async (kind, frames) => {
  const { result, report } = stream(kind, frames);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: null, output: null, total: null, source: 'unknown', cost: null });
});

test.each([null, '4', -1, 0.3, 1e20])('invalid count %# cannot produce an estimate', async bad => {
  const { report, result } = stream('openai', [text, { usage: { prompt_tokens: 5, completion_tokens: bad } }, '[DONE]']);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: 5, output: null, total: null, source: 'unknown', cost: null });
});

test.each([{ cost_usd: 0 }, { currency: 'USD', cost: 0 }])('explicit provider zero overrides a nonzero estimate %#', async data => {
  const { report, result } = stream('compatible', [text, { usage: { ...openai.usage, ...data, note: 'private-test' } }, '[DONE]']);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: 40, output: 10, total: 50, source: 'provider', cost: '0.00' });
});

test('unknown denomination and total alone are not a model price', async () => {
  const { report, result } = stream('compatible', [text, { usage: { total_tokens: 12, cost: 5 } }, '[DONE]']);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({ input: null, output: null, total: 12, source: 'unknown', cost: null });
});

test.each([0,60])('contradictory total %i cannot produce a full estimate', async total => {
  const { report, result } = stream('openai', [text, { usage: { ...openai.usage, total_tokens: total } }, '[DONE]']);
  await result;
  expect(report).toHaveBeenCalledExactlyOnceWith({
    input: 40, output: 10, total: total || null, source: 'unknown', cost: null,
  });
});

test('a provider receipt before disconnect is kept, but partial counters are not final', async () => {
  const first = stream('openai', [text, openai]);
  await expect(first.result).rejects.toThrow('Model request failed.');
  expect(first.report).toHaveBeenCalledTimes(1);
  const second = stream('anthropic', [content, { type: 'message_delta', usage: { output_tokens: 2 } }]);
  await expect(second.result).rejects.toThrow('Model request failed.');
  expect(second.report).not.toHaveBeenCalled();
});
