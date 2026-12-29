import type { BlockType, WorkflowGraph } from './graph';
import type { ModelPlan } from './models';
import type { Receipt, UsageStep } from './usage';

export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type RunContext = Record<string, Value>;
export type Decision = 'approved' | 'rejected';
export type ToolCall = { tool: string; arguments: Record<string, Value> };
export type Approval = {
  key: string;
  executionId: string;
  nodeId: string;
  label: string;
  request: string;
  input: Value;
  context: Value;
  actions: { id: string; label: string; type: BlockType; port: string; parameters: Record<string, string> }[];
};
export type ApprovalEntry = Approval & {
  live: boolean;
  example: boolean;
  workflow: string;
  requestedAt: string;
  decision: Decision | null;
  decidedAt: string | null;
};

export type StepResult = { nodeId: string } & (
  | { status: 'completed'; output: Value; context: RunContext; branch?: 'true' | 'false' }
  | { status: 'skipped' | 'blocked' }
  | { status: 'waiting'; request: string; input: Value; context: RunContext; call?: ToolCall }
  | { status: 'failed'; message: string; code?: 'provider_connection_failed' }
);

export type ExecutionStatus = 'queued' | 'running' | 'completed' | 'failed' | 'waiting';
export type ExecutionEvent = { seq: number; at: string } & (
  | { status: ExecutionStatus; nodeId: null; message?: string | null }
  | { status: 'delta'; nodeId: string; message: string; result?: null; characters?: number }
  | { status: 'calling'; nodeId: string; message: string; result?: null }
  | { status: 'usage'; nodeId: string; usage: Receipt; result?: null }
  | { status: 'running' | StepResult['status'] | Decision; nodeId: string; result?: StepResult | null }
);

export type Execution = {
  id: string;
  workflowId: string;
  name: string;
  rerunOf: string | null;
  createdAt: string;
  status: ExecutionStatus;
  live?: boolean;
  // Origin of the execution, not its mode. A rerun is a user execution.
  example?: boolean;
};
export type ExecutionDetail = Execution & { graph: WorkflowGraph; events: ExecutionEvent[]; models?: ModelPlan | null };
export type ExecutionNotification = {
  id: string;
  executionId: string;
  seq: number;
  at: string;
  type: 'completed' | 'failed' | 'approval_required' | 'resumed' | 'provider_connection_failed';
  source: 'examples' | 'demo' | 'live';
  historical: boolean;
};
export type HistoryRun = Execution & {
  usage: UsageStep[];
  lastEventAt: string;
  durationMs: number;
  activeMs: number;
  waitingMs: number;
};

export function isActive(status: ExecutionStatus) {
  return status === 'queued' || status === 'running';
}

export function canResume(status: ExecutionStatus) {
  return isActive(status) || status === 'waiting';
}
