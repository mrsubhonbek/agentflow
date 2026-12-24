import type { GraphNode } from '@agentflow/shared';

export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type RunContext = Record<string, Value>;

export type ValidationIssue = {
  code: 'structure' | 'trigger' | 'output' | 'setting' | 'condition' | 'port' | 'unreachable' | 'dead-end' | 'cycle';
  message: string;
  nodeId?: string;
  edgeId?: string;
};

export type Task = { node: GraphNode; input: Value; context: RunContext };
export type RunOptions = {
  context?: RunContext;
  // Only for Agent, LLM and MCP tasks. Routing and approval are always engine-owned.
  executeTask?: (task: Task) => Value | Promise<Value>;
};

export type StepResult = { nodeId: string } & (
  | { status: 'completed'; output: Value; context: RunContext; branch?: 'true' | 'false' }
  | { status: 'skipped' | 'blocked' }
  | { status: 'waiting'; request: string; input: Value; context: RunContext }
  | { status: 'failed'; message: string }
);

export type RunResult = {
  status: 'completed' | 'waiting' | 'failed';
  steps: StepResult[];
};
