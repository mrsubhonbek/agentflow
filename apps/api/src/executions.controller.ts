import {
  BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Query, Res,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { canResume, parseGraph } from '@agentflow/shared';
import { ExecutionStore } from './execution.store';

function requestGraph(body: unknown, mime?: string, rerun = false) {
  if (mime?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new UnsupportedMediaTypeException('Send JSON.');
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const live = 'live' in body && body.live === true;
    const keys = Object.keys(body).filter(key => key !== 'live' || !live);
    if (!keys.length) return { live, graph: undefined };
    if (!rerun && 'graph' in body && keys.length === 1) {
      const graph = parseGraph(body.graph);
      if (!('error' in graph)) return { live, graph };
    }
  }
  throw new BadRequestException('Invalid execution request.');
}

@Controller('api')
export class ExecutionsController {
  constructor(private readonly store: ExecutionStore) {}

  @Post('workflows/:id/executions')
  start(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('content-type') mime?: string) {
    const { live, graph } = requestGraph(body, mime);
    return this.store.create(id, false, graph, live);
  }

  @Post('executions/:id/rerun')
  rerun(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('content-type') mime?: string) {
    const { live } = requestGraph(body, mime, true);
    return this.store.create(id, true, undefined, live);
  }

  @Get('executions')
  @Header('Cache-Control', 'no-store')
  list(@Query('examples') examples?: string) {
    return this.store.list(examples === 'true');
  }

  @Get('notifications')
  @Header('Cache-Control', 'no-store')
  notifications() {
    return this.store.notifications();
  }

  @Get('dashboard')
  @Header('Cache-Control', 'no-store')
  dashboard(@Query('scope') scope: string = 'examples') {
    if (scope !== 'examples' && scope !== 'demo' && scope !== 'live') {
      throw new BadRequestException('Expected dashboard scope: examples, demo or live.');
    }
    return this.store.dashboard(scope);
  }

  @Get('executions/:id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.store.detail(id);
  }

  @Get('executions/:id/events')
  async stream(@Param('id', ParseUUIDPipe) id: string, @Res() response: ServerResponse,
    @Headers('last-event-id') last?: string, @Query('after') after?: string) {
    const cursor = last || after || '0';
    if (typeof cursor !== 'string' || !/^\d{1,10}$/.test(cursor)) throw new BadRequestException('Invalid event ID.');
    let seq = Number(cursor);
    const run = await this.store.cursor(id, seq);
    if (seq === run.seq && !canResume(run.status)) {
      response.writeHead(204).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no',
    });
    response.write('retry: 1000\n\n');
    let heartbeat = Date.now();
    try {
      // One durable cursor for catch-up and live delivery, no subscribe/read race.
      while (!response.destroyed) {
        const batch = await this.store.read(id, seq);
        for (const event of batch) {
          if (response.destroyed) return;
          response.write(`id: ${event.seq}\ndata: ${JSON.stringify(run.preview(event))}\n\n`);
          seq = event.seq;
          if (event.nodeId === null && !canResume(event.status)) return;
          while (response.writableNeedDrain && !response.destroyed) await delay(50);
        }
        if (Date.now() - heartbeat > 15000) {
          response.write(': keep-alive\n\n');
          heartbeat = Date.now();
        }
        if (!batch.length) await delay(150);
      }
    } catch {
      // A broken stream reconnects with Last-Event-ID. Never emit a synthetic result.
    } finally {
      response.end();
    }
  }
}
