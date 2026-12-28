import type { WorkflowGraph } from './graph';

export * from './graph';
export * from './execution';
export * from './models';
export * from './usage';
export * from './demo';
export * from './demo-model';
export * from './dashboard';

export type RuntimePolicy = { mode: 'demo'; externalCalls: false } | { mode: 'live'; externalCalls: true };

export interface HealthReport {
  status: 'ok' | 'unavailable';
  postgres: boolean;
  redis: boolean;
  runtime: RuntimePolicy;
}

export interface WorkflowInput {
  name: string;
  description: string;
}

export interface Workflow extends WorkflowInput {
  id: string;
  createdAt: string;
}

export interface TemplateSummary extends WorkflowInput {
  id: string;
  category: 'Marketing' | 'Development' | 'Business' | 'Research' | 'Support' | 'Productivity' | 'Data' | 'HR';
}

export interface WorkflowTemplate extends TemplateSummary {
  graph: WorkflowGraph;
}

export const nameLimit = 100;
export const descriptionLimit = 500;

export function parseWorkflow(body: unknown): WorkflowInput | { error: string } {
  if (!body || typeof body !== 'object' || !('name' in body) || typeof body.name !== 'string') {
    return { error: 'Enter a workflow name.' };
  }
  const name = body.name.trim();
  const description = 'description' in body ? body.description : '';
  if (!name) return { error: 'Enter a workflow name.' };
  if (name.length > nameLimit || name.includes('\0')) {
    return { error: `Use a valid name of up to ${nameLimit} characters.` };
  }
  if (typeof description !== 'string' || description.trim().length > descriptionLimit ||
      description.includes('\0')) {
    return { error: `Use a valid description of up to ${descriptionLimit} characters.` };
  }
  return { name, description: description.trim() };
}
