import { isDeepStrictEqual } from 'node:util';
import Ajv from 'ajv';
import { containsCredential, type DemoTool, type McpTool, type ModelPlan, type ToolCall, type Value } from '@agentflow/shared';
import { lookup, render } from './condition';
import type { Task } from './types';
import { records } from './providers';

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid MCP operation.');
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only operator or built-in schemas. Never compile untrusted discovery data.
function validator(schema: McpTool['inputSchema']) {
  check(object(schema) && schema.type === 'object' && !Object.hasOwn(schema, '$async'));
  return new Ajv({ strictKeywords: true, strictNumbers: true, ownProperties: true, logger: false }).compile(schema);
}

export function allowedTools(): McpTool[] {
  if (process.env.AGENTFLOW_LIVE !== '1') return [];
  try {
    const tools = JSON.parse(process.env.AGENTFLOW_MCP_TOOLS || '[]');
    check(Array.isArray(tools));
    const ids = new Set<string>();
    return tools.map(item => {
      check(object(item) && Object.keys(item).every(k => ['id','name','endpoint','inputSchema','readOnly'].includes(k)));
      const { id, name, endpoint, inputSchema, readOnly = false } = item;
      check(typeof id === 'string' && /^[\w-][\w.-]{0,63}$/.test(id) && !ids.has(id));
      ids.add(id);
      check(typeof name === 'string' && /^[\w.-]{1,128}$/.test(name) && typeof readOnly === 'boolean');
      check(typeof endpoint === 'string' && /^https?:\/\/[\w.-]+(?::\d+)?(?:\/[\w-]+)*\/?$/.test(endpoint));
      check(new URL(endpoint).hostname && !containsCredential(JSON.stringify(item)) && object(inputSchema));
      validator(inputSchema);
      return { id, name, endpoint, inputSchema, readOnly };
    });
  } catch {
    return [];
  }
}

export function nodeTools(models: ModelPlan | undefined, id: string) {
  return models?.live && models.tools && Object.hasOwn(models.tools, id) ? models.tools[id] : [];
}

// Approval previews can describe either mode. Live dispatch still accepts only
// operator tools from nodeTools, never a local definition.
export function actionTools(models: ModelPlan | undefined, id: string): (DemoTool | McpTool)[] {
  if (!models?.live && models?.demoTools && Object.hasOwn(models.demoTools, id)) return [models.demoTools[id]];
  return nodeTools(models, id);
}

function resolve(value: Value, task: Task): Value {
  if (Array.isArray(value)) return value.map(item => resolve(item, task));
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, task)]));
  if (typeof value !== 'string') return value;
  const path = value.match(/^\{\{\s*((?:input|context)(?:\.[\w-]+)*)\s*\}\}$/)?.[1];
  if (!path) {
    for (const match of value.matchAll(/\{\{\s*((?:input|context)(?:\.[\w-]+)*)\s*\}\}/g)) {
      check(lookup(match[1], task.input, task.context) !== undefined);
    }
    return render(value, task.input, task.context);
  }
  const result = lookup(path, task.input, task.context);
  check(result !== undefined);
  return result;
}

export function blockCall(task: Task): ToolCall {
  const config = task.node.data.config;
  const args = resolve(JSON.parse(config.arguments), task);
  check(object(args));
  return { tool: config.tool, arguments: args };
}

export function checkedTool<T extends DemoTool | McpTool>(tools: T[], call: ToolCall) {
  check(object(call) && Object.keys(call).length === 2 && object(call.arguments));
  const tool = tools.find(t => t.id === call.tool);
  // Reject values that JSON would silently change (e.g. 1e500 becomes null),
  // unsafe fields, and controls that could obscure the actual approval text.
  const json = JSON.stringify(call.arguments, (field, value) => {
    check(!['__proto__','constructor','prototype'].includes(field));
    check(typeof value !== 'number' || Number.isFinite(value));
    check(!/[\0\u202A-\u202E\u2066-\u2069\uD800-\uDFFF]/u.test(field + (typeof value === 'string' ? value : '')));
    return value;
  });
  check(tool && json.length <= 16000 && !containsCredential(json) && validator(tool.inputSchema)(call.arguments) === true);
  return tool;
}

export function toolParameters(tool: McpTool | DemoTool, call: ToolCall) {
  const destination = 'endpoint' in tool ? tool.endpoint : 'Local simulation';
  return { tool: tool.name, id: tool.id, destination, arguments: JSON.stringify(call.arguments, null, 2) };
}

// Streamable HTTP, one short-lived session per operation. No ambient credentials,
// server-initiated requests, command transports, redirects or HTTP retries.
export async function callTool(snapshot: McpTool, call: ToolCall, beforeDispatch: () => Promise<void>) {
  try {
    const tool = checkedTool(allowedTools(), call);
    check(isDeepStrictEqual(tool, snapshot));
    const signal = AbortSignal.timeout(15000);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    let session = '';
    async function rpc(method: string, id?: number, params?: unknown) {
      const res = await fetch(tool.endpoint, {
        method: 'POST', headers, signal, redirect: 'error',
        body: JSON.stringify({ jsonrpc: '2.0', method, id, params }),
      });
      if (!id) {
        await res.body?.cancel();
        check(res.status === 202);
        return;
      }
      const mime = res.headers.get('content-type')?.split(';')[0].trim();
      if (res.status !== 200 || !res.body || (mime !== 'application/json' && mime !== 'text/event-stream')) {
        await res.body?.cancel();
        throw new Error();
      }
      if (method === 'initialize') {
        session = res.headers.get('mcp-session-id') ?? '';
        if (session) {
          check(/^[!-~]{1,512}$/.test(session));
          headers['MCP-Session-Id'] = session;
        }
      }
      for await (const data of records(res.body, mime === 'application/json' ? 'json' : 'sse')) {
        const reply = JSON.parse(data);
        check(reply.jsonrpc === '2.0');
        if (reply.id === undefined && reply.method) continue;
        check(reply.id === id && !reply.error && object(reply.result));
        return reply.result;
      }
      throw new Error();
    }
    const init = await rpc('initialize', 1, {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'AgentFlow', version: '1' },
    });
    check(init?.capabilities?.tools && ['2025-11-25','2025-06-18','2025-03-26'].includes(init.protocolVersion));
    headers['MCP-Protocol-Version'] = init.protocolVersion;
    await rpc('notifications/initialized');
    const list = await rpc('tools/list', 2, {});
    check(Array.isArray(list?.tools));
    const matches = list.tools.filter((t: McpTool) => t.name === tool.name);
    check(matches.length === 1 && isDeepStrictEqual(matches[0].inputSchema, tool.inputSchema));
    await beforeDispatch();
    const result = await rpc('tools/call', 3, { name: tool.name, arguments: call.arguments });
    check(!result?.isError && Array.isArray(result?.content));
    const text = result.content.map((part: { type: string; text: string }) => {
      check(part.type === 'text' && typeof part.text === 'string');
      return part.text;
    }).join('\n');
    check(text.length <= 128000 && !/[\0\uD800-\uDFFF]/u.test(text) && !containsCredential(text) &&
      (!session || !text.replaceAll('\n', '').includes(session)));
    return text as string;
  } catch {
    throw new Error('MCP request failed.');
  }
}
