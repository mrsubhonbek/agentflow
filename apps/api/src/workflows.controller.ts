import {
  BadRequestException, Body, Controller, Get, Header, Headers, Post, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { parseWorkflow } from '@agentflow/shared';
import { WorkflowStore } from './workflow.store';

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
    if (contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new UnsupportedMediaTypeException('Send a JSON workflow.');
    }
    const input = parseWorkflow(body);
    if ('error' in input) throw new BadRequestException(input.error);
    return this.workflows.create(input);
  }
}
