export interface RuntimePolicy {
  mode: 'demo';
  externalCalls: false;
}

export interface HealthReport {
  status: 'ok' | 'unavailable';
  postgres: boolean;
  redis: boolean;
  runtime: RuntimePolicy;
}
