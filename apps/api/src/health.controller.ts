import { Controller, Get, Header, Inject, ServiceUnavailableException } from '@nestjs/common';
import { runtimePolicy } from '@agentflow/engine';
import type { HealthReport } from '@agentflow/shared';
import { Connections } from './connections';

@Controller('api/health')
export class HealthController {
  constructor(
    @Inject(Connections)
    private readonly connections: Pick<Connections, 'checkPostgres' | 'checkRedis'>,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async health(): Promise<HealthReport> {
    const [postgres, redis] = await Promise.all([
      this.connections.checkPostgres().catch(() => false),
      this.connections.checkRedis().catch(() => false),
    ]);
    const report: HealthReport = {
      status: postgres && redis ? 'ok' : 'unavailable',
      postgres,
      redis,
      runtime: runtimePolicy,
    };
    if (report.status !== 'ok') throw new ServiceUnavailableException(report);
    return report;
  }
}
