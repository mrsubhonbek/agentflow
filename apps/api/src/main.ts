import 'reflect-metadata';
import { resolve } from 'node:path';
import { BadRequestException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Connections } from './connections';
import { ApprovalsController } from './approvals.controller';
import { ApprovalStore } from './approval.store';
import { ExecutionsController } from './executions.controller';
import { ExecutionStore } from './execution.store';
import { HealthController } from './health.controller';
import { Models } from './models';
import { ModelsController } from './models.controller';
import { WorkflowStore } from './workflow.store';
import { WorkflowsController } from './workflows.controller';

@Module({
  controllers: [HealthController, WorkflowsController, ExecutionsController, ApprovalsController, ModelsController],
  providers: [Connections, WorkflowStore, ExecutionStore, ApprovalStore, Models],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useBodyParser('json', { limit: '2mb' });
  // JSON syntax errors can include a fragment of a write-only API key.
  app.use((error: unknown, request: unknown, response: unknown, next: (error: unknown) => void) => {
    next(error instanceof SyntaxError ? new BadRequestException('Invalid JSON.') : error);
  });
  app.enableShutdownHooks();
  app.useStaticAssets(resolve(__dirname, '../../web/dist'));
  await app.listen(8080, '0.0.0.0');
}

void bootstrap();
