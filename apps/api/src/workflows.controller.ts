import {
  BadRequestException, Body, Controller, Get, Header, Headers, NotFoundException, Param, ParseUUIDPipe, Post, Put,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { parseGraph, parseWorkflow, type TemplateSummary, type WorkflowTemplate } from '@agentflow/shared';
import { templates } from './templates';
import { WorkflowStore } from './workflow.store';

function requireJson(contentType?: string) {
  if (contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new UnsupportedMediaTypeException('Send JSON.');
  }
}

@Controller('api')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowStore) {}

  @Get('templates')
  @Header('Cache-Control', 'no-store')
  templates(): TemplateSummary[] {
    return templates.map(({ id, category, name, description }) => ({ id, category, name, description }));
  }

  @Get('templates/:id')
  @Header('Cache-Control', 'no-store')
  template(@Param('id') id: string): WorkflowTemplate {
    const item = templates.find(t => t.id === id);
    if (!item) throw new NotFoundException('Template not found.');
    return structuredClone(item);
  }

  @Post('templates/:id/use')
  useTemplate(@Param('id') id: string, @Body() body: unknown, @Headers('content-type') contentType?: string) {
    requireJson(contentType);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
      throw new BadRequestException('Expected an empty JSON object.');
    }
    const { name, description, graph } = this.template(id);
    return this.workflows.create({ name, description }, graph);
  }

  @Get('workflows')
  @Header('Cache-Control', 'no-store')
  list() {
    return this.workflows.list();
  }

  @Post('workflows')
  create(@Body() body: unknown, @Headers('content-type') contentType?: string) {
    requireJson(contentType);
    const input = parseWorkflow(body);
    if ('error' in input) throw new BadRequestException(input.error);
    return this.workflows.create(input);
  }

  @Get('workflows/:id/graph')
  @Header('Cache-Control', 'no-store')
  graph(@Param('id', ParseUUIDPipe) id: string) {
    return this.workflows.graph(id);
  }

  @Put('workflows/:id/graph')
  saveGraph(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
    @Headers('content-type') contentType?: string) {
    requireJson(contentType);
    const graph = parseGraph(body);
    if ('error' in graph) throw new BadRequestException(graph.error);
    return this.workflows.graph(id, graph);
  }
}
