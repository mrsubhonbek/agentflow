import type { RuntimePolicy } from '@agentflow/shared';

export { executeWorkflow } from './execute';
export { approvalFor, approvalMask, safeText as approvalText } from './approval';
export { validateWorkflow, WorkflowValidationError } from './validation';
export type { RunContext, RunOptions, RunResult, StepResult, Task, ValidationIssue, Value } from './types';

export const runtimePolicy: Readonly<RuntimePolicy> = Object.freeze({
  mode: 'demo',
  externalCalls: false,
});
