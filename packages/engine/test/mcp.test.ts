import { afterEach, expect, test, vi } from 'vitest';
import type { McpTool, ModelPlan, StepResult, ToolCall } from '@agentflow/shared';
import { allowedTools, approvalFor, callTool, executeWorkflow } from '../src';
import { chain, node } from './graphs';

const tool: McpTool = {
  id: 'notes', name: 'write_note', endpoint: 'https://tools.test/mcp', readOnly: false,
  inputSchema: {
    type: 'object', properties: { score: { type: 'integer', minimum: 1 }, text: { type: 'string' } },
    required: ['score', 'text'], additionalProperties: false,
  },
};
const call: ToolCall = { tool: 'notes', arguments: { score: 7, text: 'briefing' } };
const config = { tool: 'notes', arguments: '{"score":"{{input.score}}","text":"{{context.notes}}"}' };
const graph = () => chain(node('notes', 'context'), node('send', 'mcp', config));
function setup() {
  const decisions = new Map<string, 'approved' | 'rejected'>();
  const models: ModelPlan = { live: true, bindings: {}, tools: { send: [structuredClone(tool)] } };
  const checkpoints = new Map<string, StepResult>();
  return {
    models, approvals: { executionId: 'run', decisions }, checkpoints,
    async onResult(step: StepResult) { checkpoints.set(step.nodeId, step); },
    executeTask: vi.fn(async () => JSON.stringify(call)),
    invokeTool: vi.fn(async () => 'Published'),
  };
}
afterEach(() => vi.unstubAllEnvs());

test.each(['mcp','agent'] as const)('%s waits for typed parameters, resumes once and never repeats a completed call', async type => {
  const g = graph();
  if (type === 'agent') g.nodes[2] = node('send', 'agent');
  const options = setup();
  const first = await executeWorkflow(g, options);
  const step = first.steps[2];
  if (step.status !== 'waiting') throw new Error('Expected review');
  expect(options.invokeTool).not.toHaveBeenCalled();
  const a = approvalFor('run', g, step, options.models);
  expect(a.actions[0].parameters.tool).toBe('write_note');
  expect(JSON.parse(a.actions[0].parameters.arguments)).toEqual(call.arguments);
  expect(approvalFor('other', g, step, options.models).key).not.toBe(a.key);
  options.approvals.decisions.set(a.key, 'approved');
  expect((await executeWorkflow(g, options)).steps[2]).toMatchObject({
    status: 'completed', output: { simulated: false, text: 'Published', tool: 'write_note' },
  });
  await executeWorkflow(g, options);
  expect(options.invokeTool).toHaveBeenCalledExactlyOnceWith('send', tool, call);
  expect(options.executeTask).toHaveBeenCalledTimes(type === 'agent' ? 1 : 0);
});

test('one direct gate covers only its concrete operation, not a changed argument in the same run', async () => {
  const g = chain(node('notes', 'context'), node('gate', 'approval'), node('send', 'mcp', config));
  const options = setup();
  const step = (await executeWorkflow(g, options)).steps[2];
  if (step.status !== 'waiting') throw new Error('Expected review');
  const key = approvalFor('run', g, step, options.models).key;
  options.approvals.decisions.set(key, 'approved');
  g.nodes[3].data.config.arguments = '{"score":8,"text":"briefing"}';
  expect((await executeWorkflow(g, options)).status).toBe('waiting');
  expect(options.invokeTool).not.toHaveBeenCalled();
  g.nodes[3].data.config.arguments = config.arguments;
  expect((await executeWorkflow(g, options)).status).toBe('completed');
  expect(options.invokeTool).toHaveBeenCalledTimes(1);
});

test('approval of agent instructions is not approval of a later proposal; rejection is terminal', async () => {
  const g = chain(node('gate','approval'), node('send','agent'));
  const options = setup();
  for (const [i, decision] of [[1,'approved'],[2,'rejected']] as const) {
    const step = (await executeWorkflow(g, options)).steps[i];
    if (step.status !== 'waiting') throw new Error('Expected review');
    options.approvals.decisions.set(approvalFor('run', g, step, options.models).key, decision);
  }
  expect((await executeWorkflow(g, options)).status).toBe('failed');
  expect(options.invokeTool).not.toHaveBeenCalled();
});

test.each(['{}','null','not JSON','{"text":"ok","score":0}','{"text":"ok","score":"7"}',
  '{"score":2,"text":"{{input.unknown}}"}','{"text":"ok","score":1,"extra":false}'])(
  'block rejects invalid resolved arguments %# without requesting approval', async args => {
    const options = setup();
    const g = graph();
    g.nodes[2].data.config.arguments = args;
    expect((await executeWorkflow(g, options)).status).toBe('failed');
    expect(options.invokeTool).not.toHaveBeenCalled();
  });

test.each([{ ...call, tool: 'unknown' }, { ...call, readOnly: true }, { ...call, arguments: { score: false } },
  { ...call, arguments: { score: 2, text: 'Bearer sensitive' } }])('agent cannot expand permission %#', async proposal => {
  const options = setup();
  options.executeTask.mockResolvedValue(JSON.stringify(proposal));
  expect((await executeWorkflow(chain(node('send','agent')), options)).status).toBe('failed');
  expect(options.invokeTool).not.toHaveBeenCalled();
});

test.each([{ endpoint: 'file:///path' }, { endpoint: 'https://user:pass@tools.test' },
  { endpoint: 'https://tools.test/?query=1' }, { command: 'run' }, { readOnly: 'true' },
  { inputSchema: { type: 'object', invalidKeyword: true } }])('invalid operator policy fails closed %#', extra => {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  vi.stubEnv('AGENTFLOW_MCP_TOOLS', JSON.stringify([{ ...tool, ...extra }]));
  expect(allowedTools()).toEqual([]);
});

test('the client refuses an obsolete snapshot, schema drift and untrusted read-only hints', async () => {
  vi.stubEnv('AGENTFLOW_LIVE', '1');
  vi.stubEnv('AGENTFLOW_MCP_TOOLS', JSON.stringify([tool]));
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } },
  })).mockResolvedValueOnce(new Response(null, { status: 202 })).mockResolvedValueOnce(Response.json({
    jsonrpc: '2.0', id: 2, result: { tools: [{ name: tool.name, inputSchema: {}, annotations: { readOnlyHint: true } }] },
  }));
  try {
    const dispatch = vi.fn(async () => {});
    await expect(callTool({ ...tool, readOnly: true }, call, dispatch)).rejects.toThrow('MCP request failed.');
    expect(send).not.toHaveBeenCalled();
    await expect(callTool(tool, call, dispatch)).rejects.toThrow('MCP request failed.');
    expect(dispatch).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(3);
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe(tool.endpoint);
      expect(init?.redirect).toBe('error');
      expect(init?.body).not.toContain('tools/call');
    }
  } finally { send.mockRestore(); }
});
