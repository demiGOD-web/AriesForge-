import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { BootstrapPrismaService } from '../database/bootstrap-prisma.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly tenantDb: PrismaService,
    private readonly bootstrapDb: BootstrapPrismaService,
  ) {}

  @Get('live')
  live() { return { status: 'ok', service: 'ariesforge-api' }; }

  @Get('ready')
  async ready() {
    try {
      await Promise.all([
        this.tenantDb.$queryRaw`SELECT 1`,
        this.bootstrapDb.$queryRaw`SELECT 1`,
      ]);
      return { status: 'ready', checks: { tenantDatabase: 'ok', bootstrapDatabase: 'ok' } };
    } catch {
      throw new ServiceUnavailableException({ status: 'not_ready' });
    }
  }
}
