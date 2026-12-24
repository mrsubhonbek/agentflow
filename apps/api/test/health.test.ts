import { expect, test } from 'vitest';
import { HealthController } from '../src/health.controller';

test('reports Demo readiness only when both services respond', async () => {
  const controller = new HealthController({
    checkPostgres: async () => true,
    checkRedis: async () => true,
  });
  expect(await controller.health()).toEqual({
    status: 'ok',
    postgres: true,
    redis: true,
    runtime: { mode: 'demo', externalCalls: false },
  });
});

test.each([
  [false, true],
  [true, false],
  [false, false],
])('returns 503 without leaking errors (postgres=%s, redis=%s)', async (postgres, redis) => {
  const controller = new HealthController({
    checkPostgres: async () => {
      if (!postgres) throw new Error('private connection details');
      return true;
    },
    checkRedis: async () => redis,
  });
  await expect(controller.health()).rejects.toMatchObject({
    status: 503,
    response: {
      status: 'unavailable',
      postgres,
      redis,
      runtime: { mode: 'demo', externalCalls: false },
    },
  });
});
