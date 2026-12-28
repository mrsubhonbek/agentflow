import {
  BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Query, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ApprovalStore } from './approval.store';

@Controller('api')
export class ApprovalsController {
  constructor(private readonly store: ApprovalStore) {}

  @Get('approvals')
  @Header('Cache-Control', 'no-store')
  list(@Query('examples') examples?: string) {
    return this.store.list(examples === 'true');
  }

  @Post('executions/:id/approvals/:nodeId')
  decide(@Param('id', ParseUUIDPipe) id: string, @Param('nodeId') nodeId: string,
    @Body() body: unknown, @Headers('content-type') mime?: string) {
    if (mime?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new UnsupportedMediaTypeException('Send JSON.');
    }
    if (!body || typeof body !== 'object' || Object.keys(body).length !== 2 ||
        !('key' in body) || typeof body.key !== 'string' || !/^[a-f0-9]{64}$/.test(body.key) ||
        !('decision' in body) || (body.decision !== 'approved' && body.decision !== 'rejected')) {
      throw new BadRequestException('Expected an approval key and a decision.');
    }
    return this.store.decide(id, nodeId, body.key, body.decision);
  }
}
