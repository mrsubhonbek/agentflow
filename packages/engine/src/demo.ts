import type { DemoTool, ModelBinding, Value } from '@agentflow/shared';

// These are deterministic previews, not provider responses. Only the prompt
// (including its resolved placeholders) and the current input are in scope.
export function simulateModel(binding: ModelBinding, prompt: string, input: Value) {
  const source = typeof input === 'string' ? input : JSON.stringify(input);
  // Don't split a private value before the worker's preview redaction runs.
  const topic = prompt.length <= 500 ? prompt : `Request (${prompt.length} characters)`;
  const excerpt = source.length <= 500 ? source : `Input (${source.length} characters)`;
  const fields = source.length <= 500 && input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  const numbers = (Array.isArray(input) ? input : [input]).filter((n): n is number => typeof n === 'number');
  const total = numbers.reduce((sum, n) => sum + n, 0);
  const metrics = numbers.length && Number.isFinite(total)
    ? `${numbers.length} values, total ${total}, mean ${total / numbers.length}`
    : 'No numeric series supplied';
  const brief = `${topic} — ${excerpt}`;
  let text: string;
  switch (binding.agentId) {
    case 'demo:agent:atlas':
      text = `Objective: ${brief}. Pilot with one team before a wider rollout. Track adoption against the baseline.`;
      break;
    case 'demo:agent:nova':
      text = `Research question: ${topic}. Supplied evidence: ${excerpt}. Verify with an independent source before drawing conclusions.`;
      break;
    case 'demo:agent:orion':
      text = `Analysis: ${brief}. ${metrics}. Compare the same period before attributing a trend.`;
      break;
    case 'demo:agent:luna':
      text = `${topic}\nHere’s what’s new: ${excerpt}. Try it in your next project and share your feedback.`;
      break;
    case 'demo:agent:forge':
      text = `Implementation plan: ${brief}. Define the input contract, implement the handler, then test invalid inputs.`;
      break;
    case 'demo:agent:sentinel':
      text = `QA checklist: ${topic}. Reproduce with ${excerpt}; check empty input, repeated submissions and recovery.`;
      break;
    case 'demo:agent:echo':
      text = `Thanks for reporting “${excerpt}”. To help with ${topic}, please share the steps and the expected result.`;
      break;
    case 'demo:agent:sage':
      text = `Document brief: ${topic}. Key passage: ${excerpt}. Confirm ownership and deadlines with the author.`;
      break;
    case 'demo:agent:pulse':
      text = `Monitoring review: ${brief}. Check error rate and latency against the last healthy window.`;
      break;
    case 'demo:agent:iris':
      text = `Extraction: ${topic}. Fields: ${fields.join(', ') || 'unstructured text'}. Source: ${excerpt}`;
      break;
    case 'demo:agent:nexus':
      text = `Handoff: ${brief}. Assign owners to ${fields.join(', ') || 'open tasks'} and confirm dependencies before starting.`;
      break;
    case 'demo:agent:ledger':
      text = `Financial review: ${brief}. ${metrics}. Verify currency and reporting period before posting.`;
      break;
    default:
      text = `Brief: ${topic}\nSource summary: ${excerpt}`;
  }
  return { simulated: true, text: `[Demo: ${binding.agent ?? binding.provider} · ${binding.model}] ${text}` };
}

// The same typed arguments are validated for the approval and execution.
// Paths, SQL, addresses and message bodies are data, never instructions.
export function simulateTool(tool: DemoTool, args: Record<string, Value>) {
  const preview = (text: string) => ({ simulated: true, tool: tool.name, text: `[Demo: ${tool.name}] ${text}` });
  switch (tool.id) {
    case 'demo:tool:web-search':
      return preview(`Results for “${args.query}”: ${args.query} overview · ${args.query} implementation guide`);
    case 'demo:tool:github-issues':
      return preview(`Issue draft in ${args.repository}: ${args.title} · Open · Unassigned`);
    case 'demo:tool:send-email':
      return preview(`Email draft to ${args.to}\nSubject: ${args.subject}\n${args.body}`);
    case 'demo:tool:slack-message':
      return preview(`Post preview for ${args.channel}: ${args.message}`);
    case 'demo:tool:postgresql-query':
      return preview(`Query preview: ${args.query}\nSample rows: [{"region":"West","orders":18},{"region":"East","orders":25}]`);
    case 'demo:tool:file-reader':
      return preview(`${args.path}\nSample file: Release checklist\n- Verify build\n- Review changes`);
    case 'demo:tool:http-request':
      return preview(`${args.method} ${args.url}\nSample response: 200 OK · {"status":"healthy"}`);
    case 'demo:tool:pdf-extractor':
      return preview(`${args.file} · Sample page 1: Quarterly report. Revenue increased by 8% compared with last quarter.`);
    case 'demo:tool:calendar-events':
      return preview(`Agenda for ${args.date}: 09:00 Team sync · 14:30 Project review`);
    case 'demo:tool:notion-search':
      return preview(`Workspace pages for “${args.query}”: ${args.query} roadmap · ${args.query} meeting notes`);
    case 'demo:tool:jira-tasks':
      return preview(`${args.project} backlog · Task draft: ${args.summary} · To Do`);
    case 'demo:tool:calculator': {
      const { left, operator, right } = args;
      if (typeof left !== 'number' || typeof right !== 'number') throw new Error('Expected two numbers.');
      const result = operator === '+' ? left + right : operator === '-' ? left - right :
        operator === '*' ? left * right : operator === '/' ? left / right : NaN;
      if (!Number.isFinite(result)) throw new Error('Invalid calculation.');
      return { ...preview(`${left} ${operator} ${right} = ${result}`), result };
    }
  }
}
