import 'reflect-metadata';
import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Connections } from './connections';
import { HealthController } from './health.controller';

@Module({ controllers: [HealthController], providers: [Connections] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();
  app.useStaticAssets(resolve(__dirname, '../../web/dist'));
  await app.listen(8080, '0.0.0.0');
}

void bootstrap();
