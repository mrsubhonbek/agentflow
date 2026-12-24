import {
  BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Put,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { parseGraph, parseWorkflow } from '@agentflow/shared';
import { WorkflowStore } from './workflow.store';

function requireJson(contentType?: string) {
  if (contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new UnsupportedMediaTypeException('Send JSON.');
  }
}

@Controller('api/workflows')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowStore) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() {
    return this.workflows.list();
  }

  @Post()
  create(@Body() body: unknown, @Headers('content-type') contentType?: string) {
    requireJson(contentType);
    const input = parseWorkflow(body);
    if ('error' in input) throw new BadRequestException(input.error);
    return this.workflows.create(input);
  }

  @Get(':id/graph')
  @Header('Cache-Control', 'no-store')
  graph(@Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.graph(id);
  }

  @Put(':id/graph')
  saveGraph(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
    @Headers('content-type') contentType?: string) {
    requireJson(contentType);
    const graph = parseGraph(body);
    if ('error' in graph) throw new BadRequestException(graph.error);
    return this.workflows.graph(id, graph);
  }
}
