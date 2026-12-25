import type { Decision, GraphNode, McpTool, ModelPlan, RunContext, StepResult, ToolCall, Value } from '@agentflow/shared';
export type { RunContext, StepResult, Value } from '@agentflow/shared';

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
  invokeTool?: (nodeId: string, tool: McpTool, call: ToolCall) => Promise<string>;
  models?: ModelPlan;
  // Trusted worker checkpoints for this exact snapshot, never supplied by a launch request.
  checkpoints?: ReadonlyMap<string, StepResult>;
  approvals?: { executionId: string; decisions: ReadonlyMap<string, Decision> };
  onStart?: (nodeId: string) => Promise<void>;
  onResult?: (result: StepResult) => Promise<void>;
};

export type RunResult = {
  status: 'completed' | 'waiting' | 'failed';
  steps: StepResult[];
};
