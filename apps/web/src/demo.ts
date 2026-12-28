import type { DemoTool } from '@agentflow/shared';

// The workflows endpoint returns editable rows, not their seed definitions.
// Match the canonical IDs only (covered against demoWorkflows in tests).
export const demoWorkflowIds = new Set([
  '8cbe880a-5ec0-4b6f-92e7-d5333812ed37',
  'e85bfdfb-ebfe-4db5-8990-0ec421a59715',
  '36a4dd6d-7df2-4366-91e4-6ec220b7803c',
  'adcc7969-3a22-41de-99e6-17ca0072f77e',
  '3d1c6a7d-7c78-4bed-b2ee-806f2adf1ee5',
  '52ef0dd1-7f22-4dff-b8a8-8b87f67f46e7',
]);

// A newly selected simulation should be runnable without guessing its schema.
export function sampleArguments(tool: DemoTool) {
  const samples = {
    'demo:tool:web-search': { query: 'Offline maps' },
    'demo:tool:github-issues': { repository: 'sample/maps', title: 'Review map sync' },
    'demo:tool:send-email': { to: 'team@example.test', subject: 'Map sync', body: 'Ready for review.' },
    'demo:tool:slack-message': { channel: '#team', message: 'Ready for review.' },
    'demo:tool:postgresql-query': { query: 'SELECT region, orders FROM sales' },
    'demo:tool:file-reader': { path: 'checklist.md' },
    'demo:tool:http-request': { method: 'GET', url: 'https://maps.example.test/status' },
    'demo:tool:pdf-extractor': { file: 'report.pdf' },
    'demo:tool:calendar-events': { date: '2026-03-01' },
    'demo:tool:notion-search': { query: 'Roadmap' },
    'demo:tool:jira-tasks': { project: 'QA', summary: 'Test offline search' },
    'demo:tool:calculator': { left: 12, operator: '+', right: 8 },
  };
  return JSON.stringify(samples[tool.id], null, 2);
}
