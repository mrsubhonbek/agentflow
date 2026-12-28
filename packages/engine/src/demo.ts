import type { DemoTool, Value } from '@agentflow/shared';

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
