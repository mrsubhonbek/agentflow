import type { WorkflowGraph } from './graph';

export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type RunContext = Record<string, Value>;

export type StepResult = { nodeId: string } & (
  | { status: 'completed'; output: Value; context: RunContext; branch?: 'true' | 'false' }
  | { status: 'skipped' | 'blocked' }
  | { status: 'waiting'; request: string; input: Value; context: RunContext }
  | { status: 'failed'; message: string }
);

export type ExecutionStatus = 'queued' | 'running' | 'completed' | 'failed' | 'waiting';
export type ExecutionEvent = { seq: number; at: string } & (
  | { status: ExecutionStatus; nodeId: null; message?: string | null }
  | { status: 'running' | StepResult['status']; nodeId: string; result?: StepResult | null }
);

export type Execution = {
  id: string;
  workflowId: string;
  name: string;
  rerunOf: string | null;
  createdAt: string;
  status: ExecutionStatus;
};
export type ExecutionDetail = Execution & { graph: WorkflowGraph; events: ExecutionEvent[] };

export function isActive(status: ExecutionStatus) {
  return status === 'queued' || status === 'running';
}
