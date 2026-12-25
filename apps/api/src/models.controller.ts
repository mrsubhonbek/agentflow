import {
  Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Put, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Models } from './models';

function json(body: unknown, mime?: string) {
  if (mime?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new UnsupportedMediaTypeException('Send JSON.');
  return body;
}

@Controller('api')
export class ModelsController {
  constructor(private readonly models: Models) {}

  @Get('models')
  @Header('Cache-Control', 'no-store')
  catalog() { return this.models.catalog(); }

  @Put('tools/:id')
  connect(@Param('id') id: string, @Body() body: unknown, @Headers('content-type') mime?: string) {
    return this.models.connect(id, json(body, mime));
  }

  @Post('providers')
  addProvider(@Body() body: unknown, @Headers('content-type') mime?: string) {
    return this.models.provider(json(body, mime));
  }

  @Put('providers/:id')
  editProvider(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('content-type') mime?: string) {
    return this.models.provider(json(body, mime), id);
  }

  @Put('providers/:id/rates')
  rates(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('content-type') mime?: string) {
    return this.models.setRates(id, json(body, mime));
  }

  @Post('agents')
  addAgent(@Body() body: unknown, @Headers('content-type') mime?: string) {
    return this.models.agent(json(body, mime));
  }

  @Put('agents/:id')
  editAgent(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('content-type') mime?: string) {
    return this.models.agent(json(body, mime), id);
  }
}
