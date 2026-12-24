import type { RuntimePolicy } from '@agentflow/shared';

export const runtimePolicy: Readonly<RuntimePolicy> = Object.freeze({
  mode: 'demo',
  externalCalls: false,
});
