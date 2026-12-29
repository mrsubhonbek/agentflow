import { parseGraph, type Workflow, type WorkflowGraph } from '@agentflow/shared';

export type WorkflowDocument = Workflow & { graph: WorkflowGraph };

export async function loadWorkflows(signal: AbortSignal): Promise<Workflow[]> {
  const response = await fetch('/api/workflows', { signal });
  if (!response.ok) throw new Error('Can’t load workflows.');
  return response.json();
}

// The collection is ordered by creation time, then ID, on the server.
export function recentWorkflows(items: readonly Workflow[]) {
  return items.slice(0, 4);
}

export async function loadWorkflow(id: string, signal: AbortSignal): Promise<WorkflowDocument | undefined> {
  const response = await fetch(`/api/workflows/${id}/graph`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (response.status === 404) return;
  if (!response.ok) throw new Error('Can’t load this workflow.');
  const result: WorkflowDocument = await response.json();
  if (result.id !== id || 'error' in parseGraph(result.graph)) throw new Error('Invalid workflow.');
  return result;
}
