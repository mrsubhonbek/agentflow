import type { RuntimePolicy } from '@agentflow/shared';

export { executeWorkflow, demoTask } from './execute';
export { endpoint, streamModel } from './providers';
export { allowedTools, callTool, nodeTools } from './mcp';
export { sealKey, openKey } from './credentials';
export { approvalFor, approvalMask, safeText as approvalText } from './approval';
export { validateWorkflow, WorkflowValidationError } from './validation';
export type { RunContext, RunOptions, RunResult, StepResult, Task, ValidationIssue, Value } from './types';

export const runtimePolicy: Readonly<RuntimePolicy> = Object.freeze(process.env.AGENTFLOW_LIVE === '1'
  ? { mode: 'live', externalCalls: true } : { mode: 'demo', externalCalls: false });
