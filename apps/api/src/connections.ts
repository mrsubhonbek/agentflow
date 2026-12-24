import { readFileSync } from 'node:fs';
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Pool } from 'pg';

@Injectable()
export class Connections implements OnApplicationShutdown {
  private readonly postgres = new Pool({
    host: 'postgres',
    database: 'agentflow',
    user: 'agentflow',
    password: readFileSync('/run/agentflow/db-password', 'utf8').trim(),
    connectionTimeoutMillis: 1500,
    query_timeout: 1500,
  });
  private readonly redis = new Redis({
    host: 'redis',
    enableOfflineQueue: false,
    commandTimeout: 1500,
    maxRetriesPerRequest: 1,
  });

  constructor() {
    this.postgres.on('error', () => console.error('PostgreSQL connection lost'));
    this.redis.on('error', () => console.error('Redis connection error'));
  }

  async checkPostgres(): Promise<boolean> {
    const result = await this.postgres.query('SELECT 1 AS alive');
    return result.rows[0]?.alive === 1;
  }

  async checkRedis(): Promise<boolean> {
    return (await this.redis.ping()) === 'PONG';
  }

  async onApplicationShutdown() {
    this.redis.disconnect();
    await this.postgres.end();
  }
}
