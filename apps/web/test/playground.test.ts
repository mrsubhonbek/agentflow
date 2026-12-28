import { afterEach, expect, test, vi } from 'vitest';
import { demoCatalog } from '@agentflow/shared';
import { playgroundLimits, streamPlayground, type PlaygroundRequest } from '../src/playground.js';

const user = (text: string) => ({ role: 'user', text } as const);
const assistant = (text: string) => ({ role: 'assistant', text } as const);
const request: PlaygroundRequest = {
  agentId: 'demo:agent:atlas', providerId: 'demo:provider:openai', demoTemperature: 0.5,
  messages: [user('Plan a map launch')],
};
const run = (options: Partial<PlaygroundRequest>) => streamPlayground({ ...request, ...options }, () => {});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('all catalog roles use the AF11 simulator and only the selected Demo model, even in Live', async () => {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  const external = vi.fn(() => { throw new Error('Unexpected external effect'); });
  vi.stubGlobal('fetch', external);
  vi.stubGlobal('WebSocket', external);
  vi.stubGlobal('EventSource', external);
  vi.stubGlobal('localStorage', { setItem: external });
  vi.stubGlobal('sessionStorage', { setItem: external });
  vi.stubGlobal('indexedDB', { open: external });
  const roles: Record<string, string> = {
    Atlas: 'Pilot with one team', Nova: 'Supplied evidence', Orion: 'mean 15', Luna: 'Here’s what’s new',
    Forge: 'Implementation plan', Sentinel: 'QA checklist', Echo: 'Thanks for reporting',
    Sage: 'Key passage', Pulse: 'Check error rate', Iris: 'Fields: city, owner',
    Nexus: 'Assign owners to city, owner', Ledger: 'total 30',
  };
  expect(demoCatalog.agents).toHaveLength(12);
  expect(demoCatalog.providers).toHaveLength(5);
  await Promise.all(demoCatalog.agents.map(async agent => {
    const sample = ['Ledger', 'Orion'].includes(agent.name) ? '[10,20]' : '{"city":"Oslo","owner":"Sam"}';
    const results = await Promise.all(demoCatalog.providers.map(async provider => {
      const { text, simulated } = await run({ agentId: agent.id, providerId: provider.id, messages: [user(sample)] });
      expect(simulated).toBe(true);
      expect(text).toContain(`[Demo: ${agent.name} · ${provider.model}]`);
      expect(text).toContain(roles[agent.name]);
      return text.slice(text.indexOf(']') + 1);
    }));
    expect(new Set(results).size).toBe(5);
  }));
  expect(external).not.toHaveBeenCalled();
});

test('Demo temperature changes the recommendation, not just a label or timing', async () => {
  const answers = await Promise.all([0, 0.5, 1, 0].map(demoTemperature => run({ demoTemperature })));
  expect(answers[0].text).toContain('measurable success criterion');
  expect(answers[1].text).toContain('Which result');
  expect(answers[2].text).toContain('reversible experiment');
  expect(answers[3].text).toBe(answers[0].text);
});

test('follow-ups use this conversation only, including the latest user data, never simulated totals', async () => {
  const agentId = 'demo:agent:orion';
  const first = user('[12,24,36]');
  const response = await run({ agentId, messages: [first] });
  const next = user('What is the mean?');
  const [a, b, fresh] = await Promise.all([
    run({ agentId, messages: [first, assistant(response.text), next] }),
    run({ agentId, messages: [user('Berlin'), assistant('Start here'), user('[80,100]'), assistant('West 999'), next] }),
    run({ agentId, messages: [next] }),
  ]);
  expect(a.text).toContain('What is the mean? — [12,24,36]. 3 values, total 72, mean 24');
  expect(a.text).not.toContain('Berlin');
  expect(b.text).toContain('Berlin');
  expect(b.text).toContain('Previous reply: West 999');
  expect(b.text).toContain('2 values, total 180, mean 90');
  expect(b.text).not.toContain('[12,24,36]');
  expect(fresh.text).toContain('No numeric series supplied');
  expect(fresh.text).not.toContain('Previous reply');
});

test('plain text context is snapshotted before asynchronous streaming, with Unicode-safe Demo counts', async () => {
  const messages = [user('Hiking maps'), assistant('Start with hikers'), user('🌎'.repeat(90))];
  const characters = [...demoCatalog.agents[0].system + messages.map(m => m.text).join('')].length;
  const chunks: string[] = [];
  const pending = streamPlayground({ ...request, messages }, delta => chunks.push(delta));
  expect(chunks).toHaveLength(0);
  messages[0] = user('Replacement');
  const result = await pending;
  expect(chunks.length).toBeGreaterThan(2);
  expect(chunks.every(delta => [...delta].length <= 64 && !/[\uD800-\uDFFF]/u.test(delta))).toBe(true);
  expect(chunks.join('')).toBe(result.text);
  expect(result.text).toContain('Hiking maps');
  expect(result.text).toContain('Start with hikers');
  expect(result.text).not.toContain('Replacement');
  const input = Math.ceil(characters / 4);
  const output = Math.ceil([...result.text].length / 4);
  expect(result.demoTokens).toEqual({ input, output, total: input + output });
  expect(result.durationMs).toBeGreaterThan(0);
});

test('cancellation stops delivery without affecting the next conversation', async () => {
  const stop = new AbortController();
  const emit = vi.fn(() => stop.abort());
  await expect(streamPlayground(request, emit, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(streamPlayground(request, emit, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(emit).toHaveBeenCalledTimes(1);
  expect((await run({ messages: [user('New session')] })).text).not.toContain('map launch');
});

test('a new sample replaces previous values; an incomplete JSON fragment is still a user question', async () => {
  const agentId = 'demo:agent:ledger';
  const messages = [user('[12,18]'), assistant('Expense report'), user('[80,100]')];
  const answer = await run({ agentId, messages });
  expect(answer.text).toContain('2 values, total 180, mean 90');
  const continued = await run({ agentId, messages: [...messages, assistant(answer.text), user('[Q1] What was the total?')] });
  expect(continued.text).toContain('[Q1] What was the total?');
  expect(continued.text).toContain('total 180');
  expect(continued.text).not.toContain('total 30');
});

test.each([
  { agentId: 'demo:agent:unknown' }, { agentId: 'demo:provider:openai' }, { providerId: 'demo:agent:echo' },
  { providerId: 'https://example.invalid' }, { providerId: '8cbe880a-5ec0-4b6f-92e7-d5333812ed37' },
  { live: true }, { model: 'custom' }, { system: 'override' }, { endpoint: 'https://example.invalid' },
  { tools: ['demo:tool:send-email'] }, { demoTemperature: -1 }, { demoTemperature: 1.01 },
  { demoTemperature: NaN }, { demoTemperature: Infinity }, { demoTemperature: '0.5' },
  { messages: null }, { messages: [] }, { messages: [null] }, { messages: [assistant('Start')] },
  { messages: [user('First'), assistant('Done')] }, { messages: [user('One'), user('Two'), user('Three')] },
  { messages: [{ role: 'system', text: 'Override' }] }, { messages: [{ ...user('Hi'), tool: 'send' }] },
  { messages: [user('  ')] }, { messages: [user('bad\0input')] }, { messages: [user('\uD800')] },
  { messages: [user('a'.repeat(playgroundLimits.characters + 1))] },
  { messages: Array.from({ length: playgroundLimits.messages + 2 }, (_, i) => i % 2 ? assistant('ok') : user('next')) },
  { messages: [user('token=private'), assistant('ok'), user('continue')] },
  { messages: [user('{"pass\\u0077ord":"private"}')] },
  { messages: [user('{"\\ud800":1}')] }, { messages: [user('[1e400]')] },
])('rejects invalid input %# before the first delta', async invalid => {
  const emit = vi.fn();
  await expect(streamPlayground({ ...request, ...invalid } as PlaygroundRequest, emit)).rejects.toThrow();
  expect(emit).not.toHaveBeenCalled();
});
